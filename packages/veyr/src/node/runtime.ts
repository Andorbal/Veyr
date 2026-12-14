/**
 * The Node recorder: loaded on demand by register.ts when the first recorded
 * file is about to run. It reports
 *   - calls, through the wrappers the rewrite put around every function
 *   - requests received and answered, by watching http.Server
 *   - SQL statements, by watching the `pg` client if the app uses it
 *   - lines that ran, from V8's own counters through an in-process inspector session
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import http from 'node:http';
import https from 'node:https';
import inspector from 'node:inspector';
import { createRequire } from 'node:module';
import path from 'node:path';
import { connect, rangesOf, type Provider } from '@veyr/sdk';
import { CoverageMapper, type ScriptCoverage } from '../coverage/lines.js';
import { instrument, withInlineMap } from '../instrument/instrument.js';

/** What is known about a running call or request while it is on a stack or in an async context. */
interface Node {
  id: string;
  /** False for a request. */
  call: boolean;
  file: string;
  /** The request this ran for, if any. */
  request: string | undefined;
}

interface Label {
  file: string;
  line: number;
  end: number;
  name: string;
}

let provider: Provider | null = null;
const mapper = new CoverageMapper();
let seq = 0;

export function instrumentModule(url: string, rel: string, source: string, format: string): string {
  const { code, map } = instrument(source, { relOf: () => rel, typescript: format.endsWith('-typescript') });
  const text = withInlineMap(code, map);
  mapper.add(
    url,
    text,
    map,
    (map.sources ?? []).map(() => rel)
  );
  return text;
}

function processName(root: string): string {
  if (process.env.VEYR_PROCESS) return process.env.VEYR_PROCESS;
  const rel = path.relative(root, process.cwd());
  return path.basename(rel && !rel.startsWith('..') ? rel : root);
}

export function activate(root: string): void {
  if (provider) return;
  // A test runner's worker that imports application code is not the application.
  const runner = process.env.TEST_WORKER_INDEX !== undefined || process.env.VITEST !== undefined;
  const connection = connect({
    provider: 'node',
    process: runner ? 'tests' : processName(root),
    kind: runner ? 'runner' : 'server',
  });
  provider = connection;
  const now = connection.now;

  // ------------------------------------------------------------------ calls
  const als = new AsyncLocalStorage<Node>();
  const stack: Node[] = [];
  const resumed = new Set<Node>();
  const labels = new Map<string, Label>();
  const top = (): Node | undefined => stack[stack.length - 1];
  const drop = (node: Node): void => {
    const i = stack.lastIndexOf(node);
    if (i >= 0) stack.splice(i, 1);
  };
  const parse = (label: string): Label => {
    let known = labels.get(label);
    if (!known) {
      const [file = '', lines = '0-0', ...name] = label.split('|');
      const [line = 0, end = 0] = lines.split('-').map(Number);
      known = { file, line, end: end || line, name: name.join('|') };
      labels.set(label, known);
    }
    return known;
  };

  const globals = globalThis as Record<string, unknown>;
  globals.__veyrT = (label: string, fn: (node: Node) => unknown): unknown => {
    const direct = top();
    const context = als.getStore();
    const info = parse(label);
    const node: Node = {
      id: String(++seq),
      call: true,
      file: info.file,
      request: (direct ?? context)?.request,
    };
    // Called by recorded code: that caller. Otherwise a library ran it: the
    // function whose async context this is, when it is in the same file (a
    // callback handed to a transaction or a timer), else the request.
    const parent = direct
      ? direct.id
      : context?.call && context.file === info.file
        ? context.id
        : node.request;
    connection.send({
      type: 'call',
      id: node.id,
      parent,
      indirect: direct ? undefined : true,
      file: info.file,
      line: info.line,
      end: info.end,
      name: info.name,
      t: now(),
    });
    stack.push(node);
    try {
      return als.run(node, fn, node);
    } finally {
      drop(node);
    }
  };
  globals.__veyrH = (node: Node, value: unknown): unknown => {
    if (resumed.has(node)) drop(node);
    return value;
  };
  // A continuation always starts on an empty JavaScript stack, so anything
  // still listed here was left behind by a segment that ended unseen.
  globals.__veyrR = (node: Node, value: unknown): unknown => {
    stack.length = 0;
    resumed.add(node);
    stack.push(node);
    return value;
  };
  globals.__veyrE = (node: Node): void => {
    if (resumed.delete(node)) drop(node);
  };

  // An app's own code can report an effect onto the call that is running:
  // `effect()` from @veyr/sdk finds this.
  globals.__veyrEffect = (kind: string, detail: Record<string, unknown> = {}): void => {
    connection.send({ ...detail, type: 'effect', kind, parent: (top() ?? als.getStore())?.id, t: now() });
  };

  // --------------------------------------------------------------- requests
  const watch = (server: { prototype: { emit: (...args: unknown[]) => boolean } }): void => {
    const emit = server.prototype.emit;
    server.prototype.emit = function (this: unknown, ...args: unknown[]): boolean {
      if (args[0] !== 'request') return emit.apply(this, args);
      const req = args[1] as http.IncomingMessage;
      const res = args[2] as http.ServerResponse;
      const id = String(++seq);
      const link = req.headers['x-veyr-link'];
      connection.send({
        type: 'request.in',
        id,
        method: req.method ?? 'GET',
        url: req.url ?? '/',
        link: typeof link === 'string' ? link : undefined,
        t: now(),
      });
      res.on('finish', () => {
        connection.send({ type: 'response', request: id, status: res.statusCode, t: now() });
      });
      return als.run({ id, call: false, file: '', request: id }, () => emit.apply(this, args));
    };
  };
  watch(http.Server as never);
  watch(https.Server as never);

  // -------------------------------------------------------------------- SQL
  for (const from of [process.cwd(), root]) {
    try {
      const pg = createRequire(path.join(from, 'package.json'))('pg') as {
        Client: { prototype: { query: (...args: unknown[]) => unknown; __veyr?: boolean } };
      };
      if (pg.Client.prototype.__veyr) break;
      const query = pg.Client.prototype.query;
      pg.Client.prototype.query = function (this: unknown, ...args: unknown[]): unknown {
        const config = args[0] as string | { text?: string } | undefined;
        const text = typeof config === 'string' ? config : config?.text;
        if (!text) return query.apply(this, args);
        // Sent when the statement settles, so a refused one can say why. `t` is when it
        // was sent to the database, which is what orders it among the calls.
        const parent = (top() ?? als.getStore())?.id;
        const t = now();
        let reported = false;
        const report = (error?: unknown): void => {
          if (reported) return;
          reported = true;
          const message = error instanceof Error ? error.message : error ? String(error) : '';
          connection.send({
            type: 'effect',
            kind: 'sql',
            parent,
            text: text.slice(0, 4000),
            ...(message ? { error: message.slice(0, 500) } : {}),
            t,
          });
        };
        const last = args[args.length - 1];
        if (typeof last === 'function') {
          const callback = last as (...results: unknown[]) => unknown;
          args[args.length - 1] = function (this: unknown, ...results: unknown[]): unknown {
            report(results[0]);
            return callback.apply(this, results);
          };
        }
        let result: unknown;
        try {
          result = query.apply(this, args);
        } catch (error) {
          report(error);
          throw error;
        }
        const settles = result as { then?: (ok: () => void, failed: (error: unknown) => void) => unknown };
        if (typeof last !== 'function' && typeof settles?.then === 'function') {
          // A side branch: the caller's own promise, and its rejection, are left as they were.
          settles.then(
            () => report(),
            (error) => report(error ?? 'failed')
          );
        } else if (typeof last !== 'function') report();
        return result;
      };
      pg.Client.prototype.__veyr = true;
      break;
    } catch {
      /* this app does not use pg */
    }
  }

  // ------------------------------------------------------------------ lines
  const session = new inspector.Session();
  session.connect();
  session.post('Profiler.enable');
  session.post('Profiler.startPreciseCoverage', { callCount: true, detailed: true });
  const takeCoverage = (): Promise<ScriptCoverage[]> =>
    new Promise((resolve) => {
      session.post('Profiler.takePreciseCoverage', (error, result) => {
        resolve(error ? [] : (result.result as ScriptCoverage[]));
      });
    });

  connection.onMark(async () => {
    const coverage = await takeCoverage();
    const { ran, executable } = mapper.take(coverage.filter((script) => mapper.has(script.url)));
    for (const [file, lines] of executable)
      connection.send({ type: 'source', file, executable: rangesOf(lines) });
    for (const [file, lines] of ran) connection.send({ type: 'lines', file, ran: rangesOf(lines) });
  });
}
