/**
 * The Playwright recorder, one per worker process. It is the step source
 * (scenarios are tests; steps are `test.step` blocks, or single actions when a
 * test has none) and the browser's recorder (calls, lines, screens, requests).
 */
import fs from 'node:fs';
import path from 'node:path';
import type {
  APIResponse,
  BrowserContext,
  CDPSession,
  Page,
  Request,
  Response,
  Route,
  TestInfo,
} from '@playwright/test';
import { connect, failure, rangesOf, type Provider, type SourceRef } from '@veyr/sdk';
import { CoverageMapper, type ScriptCoverage } from '../coverage/lines.js';
import { DEFAULT_SOURCES, sourceMatcher, type SourceFilter } from '../glob.js';
import { inlineMapOf, instrument, withInlineMap, type RawMap } from '../instrument/instrument.js';
import { SourceLocator } from './sources.js';
import { featureStep, isHookStep } from './bdd.js';
import { callerLocation, type Location } from './location.js';

type BrowserEvent = [id: string, label: string, parent: string | 0, t: number];

const here = __dirname;
const SKIP_SCRIPT = /\/node_modules\/|\/@vite\/|\/@id\/|\/@react-refresh|[?&]type=style|\.css(\?|$)/;
const SECRET = /pass|secret|token|card|cvv|ssn/i;

export class Recorder {
  readonly provider: Provider;
  /** How deep inside a recorded step the test currently is. */
  depth = 0;
  inScenario = false;
  /** Raised while the recorder itself is making requests, so they are not recorded. */
  internal = 0;

  private root = process.env.VEYR_ROOT ?? process.cwd();
  private dir: string | null = null;
  private wanted: (rel: string) => boolean;
  private locator: SourceLocator;
  private mapper = new CoverageMapper();
  private tracer: string;
  private attached = new WeakSet<BrowserContext>();
  private sessions = new Map<Page, CDPSession>();
  private configDir = process.cwd();
  private page: Page | null = null;
  private inFlight = 0;
  private bodyReads: Promise<void>[] = [];
  private frameCount = 0;
  private instrumented = new Map<string, { text: string; body: string | null }>();
  private patchedProtos = new WeakSet<object>();
  /** Explore mode: a person is clicking, and steps are cut where the app goes quiet. */
  private exploring = false;
  private actions: string[] = [];
  private lastActivity = 0;
  private lastAction = 0;
  private closing: Promise<void> | null = null;
  private quietTimer: NodeJS.Timeout | null = null;

  constructor() {
    let filter: SourceFilter = DEFAULT_SOURCES;
    try {
      if (process.env.VEYR_SOURCES) filter = JSON.parse(process.env.VEYR_SOURCES) as SourceFilter;
    } catch {
      /* defaults */
    }
    this.wanted = sourceMatcher(filter);
    this.locator = new SourceLocator(this.root, this.wanted);
    this.tracer = fs.readFileSync(path.join(here, 'browser-tracer.js'), 'utf8');
    this.provider = connect({ provider: 'playwright', process: 'browser', kind: 'browser' });
    void this.provider.ready.then((welcome) => {
      this.dir = welcome?.dir ?? null;
    });
  }

  private rel(file: string): string {
    return path.relative(this.root, file).split(path.sep).join('/');
  }

  private source(location: Location | undefined): SourceRef | undefined {
    return location ? { file: this.rel(location.file), line: location.line } : undefined;
  }

  // ------------------------------------------------------------ scenarios

  async startScenario(testInfo: TestInfo): Promise<void> {
    await this.provider.ready;
    const { configFile, rootDir } = testInfo.config;
    this.configDir = configFile ? path.dirname(configFile) : rootDir;
    this.inScenario = true;
    this.depth = 0;
    await this.provider.startScenario(testInfo.title, { file: this.rel(testInfo.file), line: testInfo.line });
  }

  async endScenario(testInfo: TestInfo): Promise<void> {
    this.inScenario = false;
    await this.provider.endScenario(testInfo.status ?? 'unknown');
    this.page = null;
  }

  // -------------------------------------------------------------- explore

  /**
   * Begin a session a person clicks through. There is no test to say where a
   * step ends, so a step is a burst: what the person did, and everything the
   * application did until it went quiet.
   */
  async startExploring(title: string, quietMs = 400, longestMs = 2000): Promise<void> {
    await this.provider.ready;
    this.exploring = true;
    this.inScenario = true;
    this.depth = 0;
    await this.provider.startScenario(title);
    this.quietTimer = setInterval(() => {
      if (!this.actions.length || this.inFlight > 0 || this.closing) return;
      const now = Date.now();
      // Some applications never go quiet (a clock, a poll). For those a step ends a
      // while after the last thing the person did, once no request is in flight.
      if (now - this.lastActivity >= quietMs || now - this.lastAction >= longestMs) {
        void this.closeBurst();
      }
    }, 100);
  }

  /** Something the person did, in words: "click Save". */
  noteAction(title: string): void {
    if (!this.exploring || !this.inScenario) return;
    this.actions.push(title);
    this.lastActivity = this.lastAction = Date.now();
  }

  private closeBurst(): Promise<void> {
    if (this.closing) return this.closing;
    const actions = this.actions.splice(0);
    if (!actions.length) return Promise.resolve();
    const shown = actions.slice(0, 3).join(', then ');
    const more = actions.length > 3 ? ` (+${actions.length - 3} more)` : '';
    // Events are filed by when a step closes, so the step can be named once it is over.
    this.provider.startStep(shown + more);
    this.closing = this.endStep().finally(() => {
      this.closing = null;
    });
    return this.closing;
  }

  async stopExploring(): Promise<void> {
    if (this.quietTimer) clearInterval(this.quietTimer);
    await this.closing;
    await this.closeBurst();
    this.inScenario = false;
    this.exploring = false;
    // No status: nothing was being tested, so there is nothing to pass or fail.
    await this.provider.endScenario();
    this.page = null;
  }

  // ---------------------------------------------------------------- steps

  /** Run `body` as one recorded step, unless it is already inside one. */
  async asStep<T>(title: string, location: Location | undefined, body: () => Promise<T>): Promise<T> {
    // A hook's work is setup: it is filed with the step that follows it.
    if (!this.inScenario || this.depth > 0 || this.internal > 0 || isHookStep(title)) {
      this.depth++;
      try {
        return await body();
      } finally {
        this.depth--;
      }
    }
    this.depth++;
    const feature = featureStep(location, this.configDir);
    this.provider.startStep(title, {
      source: this.source(feature?.source ?? location),
      ...(feature?.group ? { group: feature.group } : {}),
    });
    let result: { status?: string; error?: string } = {};
    try {
      return await body();
    } catch (error) {
      result = failure(error);
      throw error;
    } finally {
      this.depth--;
      await this.endStep(result);
    }
  }

  private async endStep(result: { status?: string; error?: string } = {}): Promise<void> {
    try {
      const page = this.page && !this.page.isClosed() ? this.page : null;
      if (page) {
        const deadline = Date.now() + 2000;
        while (this.inFlight > 0 && Date.now() < deadline) await page.waitForTimeout(50);
        await page.waitForTimeout(150);
        await Promise.allSettled(this.bodyReads);
        this.bodyReads = [];
        if (page.url() !== 'about:blank') await this.shoot(page, 'end of step');
        await page.evaluate('globalThis.__veyrFlush && globalThis.__veyrFlush()').catch(() => undefined);
        await page.waitForTimeout(30);
      }
      await this.sendLines();
    } catch (error) {
      console.error(
        '[veyr] could not finish recording a step:',
        error instanceof Error ? error.message : error
      );
    }
    await this.provider.endStep(result);
  }

  private async shoot(page: Page, caption: string): Promise<void> {
    if (!this.dir) return;
    const file = `frames/${process.pid}-${++this.frameCount}.jpg`;
    try {
      await page.screenshot({ path: path.join(this.dir, file), type: 'jpeg', quality: 72, timeout: 5000 });
      this.provider.send({ type: 'frame', file, caption, url: page.url(), t: this.provider.now() });
    } catch {
      /* the page went away */
    }
  }

  // -------------------------------------------------------------- browser

  async attach(context: BrowserContext): Promise<void> {
    if (this.attached.has(context)) return;
    this.attached.add(context);
    try {
      await context.exposeBinding('__veyrEmit', (_source, batch: BrowserEvent[]) =>
        this.onBrowserEvents(batch)
      );
      await context.addInitScript({ content: this.tracer });
      // `page.request` and `context.request` are the same kind of object as the `request` fixture.
      this.patchApi(context.request);
      if (this.exploring) {
        await context.exposeBinding('__veyrAction', (source, title: string) => {
          if (source.page) this.page = source.page;
          this.noteAction(String(title).slice(0, 160));
        });
        await context.addInitScript({
          content: fs.readFileSync(path.join(here, 'action-reporter.js'), 'utf8'),
        });
      }
      const counted = (request: Request): boolean => ['fetch', 'xhr'].includes(request.resourceType());
      context.on('request', (request) => {
        if (counted(request)) this.inFlight++;
      });
      const settle = (request: Request): void => {
        if (counted(request)) this.inFlight = Math.max(0, this.inFlight - 1);
      };
      context.on('requestfinished', settle);
      context.on('requestfailed', settle);
      context.on('response', (response) => this.onResponse(response));
      context.on('page', (page) => void this.onPage(page));
      for (const page of context.pages()) await this.onPage(page);
      await context.route('**/*', (route) => this.onRoute(route));
    } catch (error) {
      console.error(
        '[veyr] could not attach to the browser:',
        error instanceof Error ? error.message : error
      );
    }
  }

  private async onPage(page: Page): Promise<void> {
    this.page ??= page;
    page.on('close', () => {
      this.sessions.delete(page);
      if (this.page === page) this.page = null;
    });
    // A test's actions are steps. A person's actions are reported by the page itself.
    if (!this.exploring) this.patchActions(page);
    try {
      // V8's line counters: Chromium only. Other browsers still report calls.
      const session = await page.context().newCDPSession(page);
      await session.send('Profiler.enable');
      await session.send('Profiler.startPreciseCoverage', { callCount: true, detailed: true });
      this.sessions.set(page, session);
    } catch {
      /* not Chromium */
    }
  }

  private onBrowserEvents(batch: BrowserEvent[]): void {
    this.lastActivity = Date.now();
    for (const [id, label, parent, t] of batch) {
      if (label.startsWith('\u0001')) {
        const [method = 'GET', url = ''] = label.slice(1).split(' ');
        this.provider.send({
          type: 'request.out',
          id,
          parent: parent || undefined,
          method,
          url,
          link: id,
          t,
        });
        continue;
      }
      const [file = '', lines = '0-0', ...name] = label.split('|');
      const [line = 0, end = 0] = lines.split('-').map(Number);
      this.provider.send({
        type: 'call',
        id,
        parent: parent || undefined,
        indirect: parent ? undefined : true,
        file,
        line,
        end: end || line,
        name: name.join('|'),
        t,
      });
    }
  }

  private onResponse(response: Response): void {
    const request = response.request();
    if (!['fetch', 'xhr'].includes(request.resourceType()) || this.internal > 0) return;
    const event = {
      type: 'exchange' as const,
      method: request.method(),
      url: request.url(),
      status: response.status(),
      requestBody: parseBody(request.postData()),
      responseBody: null as unknown,
      t: this.provider.now(),
    };
    this.bodyReads.push(
      response
        .text()
        .then((text) => {
          event.responseBody = parseBody(text);
        })
        .catch(() => undefined)
        .then(() => this.provider.send(event))
    );
  }

  private async onRoute(route: Route): Promise<void> {
    const request = route.request();
    const type = request.resourceType();
    try {
      if (type === 'script' && !SKIP_SCRIPT.test(request.url())) {
        const response = await route.fetch();
        const contentType = response.headers()['content-type'] ?? '';
        if (response.status() !== 200 || !/javascript|ecmascript/.test(contentType)) {
          return await route.fulfill({ response });
        }
        const text = await response.text();
        const body = await this.prepare(request.url(), text, route);
        return await route.fulfill({ response, body: body ?? text });
      }
      if ((type === 'fetch' || type === 'xhr') && request.method() !== 'GET' && this.inScenario) {
        // One extra frame at the moment a write leaves the browser: the form
        // is filled in and nothing has come back yet.
        const page = request.frame().page();
        const { pathname } = new URL(request.url());
        await this.shoot(
          page,
          `as ${request.method()} …/${pathname.split('/').filter(Boolean).pop() ?? ''} is sent`
        );
      }
    } catch {
      /* fall through: the page must get its response whatever happened here */
    }
    await route.fallback().catch(() => undefined);
  }

  /** Instrument a script if it comes from recorded source files. Null means "serve it as it is". */
  private async prepare(url: string, text: string, route: Route): Promise<string | null> {
    const cached = this.instrumented.get(url);
    if (cached && cached.text === text) return cached.body;
    let body: string | null = null;
    try {
      let { map } = inlineMapOf(text);
      if (!map) {
        const external = text.match(/\/\/# sourceMappingURL=(\S+)\s*$/)?.[1];
        if (external && !external.startsWith('data:')) {
          this.internal++;
          try {
            const response = await route
              .request()
              .frame()
              .page()
              .context()
              .request.get(new URL(external, url).href);
            if (response.ok()) map = (await response.json()) as RawMap;
          } finally {
            this.internal--;
          }
        }
      }
      const relOf = (source: string | null): string | null => this.locator.locate(url, source);
      const known = map ? (map.sources ?? []).some((source) => relOf(source)) : relOf(null) !== null;
      if (known) {
        const result = instrument(text, {
          relOf: map ? relOf : () => relOf(null),
          inputMap: map ?? undefined,
        });
        body = withInlineMap(result.code, result.map);
        const sources = map ? (result.map.sources ?? []).map((source) => relOf(source)) : [relOf(null)];
        this.mapper.add(url, body, result.map, sources);
      }
    } catch (error) {
      console.error(
        `[veyr] left untouched: ${url}: ${error instanceof Error ? error.message : String(error)}`
      );
    }
    this.instrumented.set(url, { text, body });
    return body;
  }

  private async sendLines(): Promise<void> {
    for (const [page, session] of this.sessions) {
      if (page.isClosed()) continue;
      let result: ScriptCoverage[];
      try {
        result = ((await session.send('Profiler.takePreciseCoverage')) as { result: ScriptCoverage[] })
          .result;
      } catch {
        continue;
      }
      const { ran, executable } = this.mapper.take(result.filter((script) => this.mapper.has(script.url)));
      for (const [file, lines] of executable)
        this.provider.send({ type: 'source', file, executable: rangesOf(lines) });
      for (const [file, lines] of ran) this.provider.send({ type: 'lines', file, ran: rangesOf(lines) });
    }
  }

  // -------------------------------------------------------------- actions

  /** Make each user-level action a step of its own when the test did not group it into one. */
  private patchActions(page: Page): void {
    const describeTarget = (target: unknown): string => {
      const text = String(target);
      return text.replace(/^Locator@/, '').replace(/^locator\('(.*)'\)$/, '$1');
    };
    const patch = (
      proto: object,
      names: string[],
      title: (name: string, self: unknown, args: unknown[]) => string
    ): void => {
      if (this.patchedProtos.has(proto)) return;
      this.patchedProtos.add(proto);
      const methods = proto as Record<string, (...args: unknown[]) => Promise<unknown>>;
      for (const name of names) {
        const original = methods[name];
        if (typeof original !== 'function') continue;
        // eslint-disable-next-line @typescript-eslint/no-this-alias
        const recorder = this;
        methods[name] = function (this: unknown, ...args: unknown[]): Promise<unknown> {
          if (!recorder.inScenario || recorder.depth > 0 || recorder.internal > 0)
            return original.apply(this, args);
          const owner = (this as { page?: () => Page }).page?.() ?? (this as Page);
          if (owner && typeof (owner as Page).url === 'function') recorder.page = owner as Page;
          return recorder.asStep(title(name, this, args), callerLocation(), () => original.apply(this, args));
        };
      }
    };
    const value = (target: string, args: unknown[], at: number): string => {
      const given = args[at];
      if (typeof given !== 'string') return '';
      return SECRET.test(target)
        ? ' with •••'
        : ` with "${given.length > 40 ? `${given.slice(0, 40)}…` : given}"`;
    };
    patch(
      Object.getPrototypeOf(page) as object,
      [
        'goto',
        'reload',
        'goBack',
        'goForward',
        'click',
        'dblclick',
        'fill',
        'type',
        'press',
        'check',
        'uncheck',
        'selectOption',
        'setInputFiles',
        'tap',
        'dragAndDrop',
      ],
      (name, _self, args) => {
        if (name === 'goto') return `go to ${shortUrl(String(args[0]))}`;
        if (['reload', 'goBack', 'goForward'].includes(name))
          return name.replace(/([A-Z])/g, ' $1').toLowerCase();
        const target = String(args[0]);
        return `${name} ${target}${name === 'fill' || name === 'type' || name === 'press' ? value(target, args, 1) : ''}`;
      }
    );
    patch(
      Object.getPrototypeOf(page.locator('html')) as object,
      [
        'click',
        'dblclick',
        'fill',
        'type',
        'pressSequentially',
        'press',
        'check',
        'uncheck',
        'setChecked',
        'selectOption',
        'setInputFiles',
        'tap',
        'dragTo',
        'clear',
      ],
      (name, self, args) => {
        const target = describeTarget(self);
        const words = name === 'pressSequentially' ? 'type' : name.replace(/([A-Z])/g, ' $1').toLowerCase();
        return `${words} ${target}${['fill', 'type', 'pressSequentially', 'press'].includes(name) ? value(target, args, 0) : ''}`;
      }
    );
  }

  /** Requests a test makes itself (the `request` fixture): each is a step, with its bodies. */
  patchApi(api: object): void {
    const proto = Object.getPrototypeOf(api) as Record<string, (...args: unknown[]) => Promise<APIResponse>>;
    if (this.patchedProtos.has(proto)) return;
    this.patchedProtos.add(proto);
    for (const name of ['get', 'post', 'put', 'patch', 'delete', 'head']) {
      const original = proto[name];
      if (typeof original !== 'function') continue;
      // eslint-disable-next-line @typescript-eslint/no-this-alias
      const recorder = this;
      proto[name] = function (this: unknown, ...args: unknown[]): Promise<APIResponse> {
        if (!recorder.inScenario || recorder.internal > 0) return original.apply(this, args);
        const method = name.toUpperCase();
        const url = String(args[0]);
        const options = (args[1] ?? {}) as { data?: unknown; form?: unknown };
        const run = async (): Promise<APIResponse> => {
          const response = await original.apply(this, args);
          let responseBody: unknown = null;
          try {
            responseBody = parseBody(await response.text());
          } catch {
            /* body already disposed */
          }
          recorder.provider.send({
            type: 'exchange',
            method,
            url: response.url() || url,
            status: response.status(),
            requestBody: options.data ?? options.form ?? null,
            responseBody,
            t: recorder.provider.now(),
          });
          return response;
        };
        return recorder.depth > 0
          ? run()
          : recorder.asStep(`${method} ${shortUrl(url)}`, callerLocation(), run);
      };
    }
  }
}

function shortUrl(url: string): string {
  try {
    const parsed = new URL(url);
    return parsed.pathname + parsed.search;
  } catch {
    return url;
  }
}

function parseBody(text: string | null): unknown {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text.length > 2000 ? `${text.slice(0, 2000)}…` : text;
  }
}

let shared: Recorder | null = null;
export const recorder = (): Recorder => (shared ??= new Recorder());
