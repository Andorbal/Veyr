/**
 * The connection a provider holds to the collector.
 *
 * `connect()` reads `VEYR_COLLECTOR`. When it is not set (the app is running
 * normally, not being recorded) every method does nothing, so a provider can
 * stay in a codebase permanently.
 */
import fs from 'node:fs';
import net from 'node:net';
import {
  FORMAT_VERSION,
  type CollectorMessage,
  type Effect,
  type Hello,
  type ProviderEvent,
  type SourceRef,
  type Welcome,
} from './format.js';

export interface ConnectOptions {
  /** What is sending, such as "queue" or "node". */
  provider: string;
  /** The process being recorded, as a reader should see it. */
  process?: string;
  kind?: Hello['kind'];
  /** Where the collector is. Defaults to the `VEYR_COLLECTOR` environment variable. */
  collector?: string;
}

export type MarkHandler = (step: number) => void | Promise<void>;

export interface Provider {
  /** False when nothing is recording; every other method is then a no-op. */
  readonly recording: boolean;
  /** Resolves once the collector has answered `hello`. */
  readonly ready: Promise<Welcome | null>;
  /** Send any event. Events are buffered and written in batches. */
  send(event: ProviderEvent): void;
  /** Milliseconds since the Unix epoch, with fractions: the clock every event uses. */
  now(): number;
  /** A fresh id, unique within this connection. */
  id(): string;
  /** Record an effect: a SQL statement, a queue message, anything worth showing. */
  effect(kind: string, detail?: Omit<Effect, 'type' | 'kind' | 't'> & { t?: number }): void;
  /** Open a scenario. Resolves once every provider has handed over what ran before it. */
  startScenario(title: string, source?: SourceRef): Promise<void>;
  endScenario(status?: string): Promise<void>;
  startStep(title: string, detail?: { keyword?: string; group?: string; source?: SourceRef }): void;
  /**
   * End the step and wait until every provider has reported its counters.
   * Pass `{ status: 'failed', error }` for a step that did not do what it should.
   */
  endStep(result?: { status?: string; error?: string }): Promise<void>;
  /** Run `fn` as one step. If `fn` throws, the step is marked as failed and the error is thrown on. */
  step<T>(title: string, fn: () => T | Promise<T>): Promise<T>;
  /** Run `fn` as one scenario. */
  scenario<T>(title: string, fn: () => T | Promise<T>): Promise<T>;
  /**
   * Called at the end of every step. Send counters (`lines`, `rows`) from it;
   * `marked` is sent for you when it returns.
   */
  onMark(handler: MarkHandler): void;
  /** Write out everything buffered. */
  flush(): Promise<void>;
  close(): Promise<void>;
}

const now = (): number => performance.timeOrigin + performance.now();

const idle: Provider = {
  recording: false,
  ready: Promise.resolve(null),
  send() {},
  now,
  id: () => '',
  effect() {},
  startScenario: () => Promise.resolve(),
  endScenario: () => Promise.resolve(),
  startStep() {},
  endStep: () => Promise.resolve(),
  step: async (_title, fn) => fn(),
  scenario: async (_title, fn) => fn(),
  onMark() {},
  flush: () => Promise.resolve(),
  close: () => Promise.resolve(),
};

/** What to put on `step.end` for something that was thrown. */
export function failure(error: unknown): { status: 'failed'; error: string } {
  const text = error instanceof Error ? error.message : String(error);
  // Test runners colour their messages; the page shows plain text.
  // eslint-disable-next-line no-control-regex
  const plain = text.replace(/\u001b\[[0-9;]*m/g, '').trim();
  return { status: 'failed', error: plain.length > 2000 ? `${plain.slice(0, 2000)}…` : plain };
}

interface Transport {
  /** Keep the process alive (or stop doing so) while an answer is awaited. */
  hold(waiting: boolean): void;
  write(text: string): Promise<void>;
  close(): Promise<void>;
}

function fileTransport(path: string): Transport {
  return {
    hold: () => undefined,
    write: (text) => fs.promises.appendFile(path, text),
    close: () => Promise.resolve(),
  };
}

function socketTransport(host: string, port: number, onLine: (line: string) => void): Transport {
  const socket = net.createConnection({ host, port });
  socket.setNoDelay(true);
  // An app must never be kept alive, or brought down, by its recorder. The
  // socket only holds the process open while an answer is being waited for.
  socket.unref();
  socket.on('error', () => undefined);
  let pending = '';
  socket.setEncoding('utf8');
  socket.on('data', (chunk: string) => {
    pending += chunk;
    let at = pending.indexOf('\n');
    while (at >= 0) {
      const line = pending.slice(0, at).trim();
      pending = pending.slice(at + 1);
      if (line) onLine(line);
      at = pending.indexOf('\n');
    }
  });
  return {
    hold: (waiting) => (waiting ? socket.ref() : socket.unref()),
    write: (text) =>
      new Promise((resolve) => {
        if (socket.destroyed) resolve();
        else socket.write(text, () => resolve());
      }),
    close: () =>
      new Promise((resolve) => {
        if (socket.destroyed) resolve();
        else socket.end(() => resolve());
      }),
  };
}

/**
 * Connect to the collector. The address is `tcp://host:port?token=…`, or
 * `file:/path/events.jsonl` for a provider that can only write a file.
 */
export function connect(options: ConnectOptions): Provider {
  const address = options.collector ?? process.env.VEYR_COLLECTOR;
  if (!address) return idle;

  let buffer: string[] = [];
  let timer: NodeJS.Timeout | null = null;
  let seq = 0;
  let writing: Promise<void> = Promise.resolve();
  const marks: MarkHandler[] = [];
  const waiters: (() => void)[] = [];
  let welcomed: (welcome: Welcome | null) => void = () => undefined;
  const ready = new Promise<Welcome | null>((resolve) => {
    welcomed = resolve;
  });

  const url = new URL(address);
  let transport: Transport;
  if (url.protocol === 'file:') {
    transport = fileTransport(decodeURIComponent(url.pathname));
    welcomed(null);
  } else {
    transport = socketTransport(url.hostname, Number(url.port), (line) => {
      let message: CollectorMessage;
      try {
        message = JSON.parse(line) as CollectorMessage;
      } catch {
        return;
      }
      if (message.type === 'welcome') welcomed(message);
      else if (message.type === 'done') {
        waiters.shift()?.();
        transport.hold(waiters.length > 0);
      } else if (message.type === 'mark') void answerMark(message.step);
    });
  }

  const flush = (): Promise<void> => {
    if (timer) clearTimeout(timer);
    timer = null;
    if (!buffer.length) return writing;
    const text = buffer.join('');
    buffer = [];
    writing = writing.then(() => transport.write(text));
    return writing;
  };

  const send = (event: ProviderEvent): void => {
    buffer.push(`${JSON.stringify(event)}\n`);
    if (buffer.length >= 500) void flush();
    else if (!timer) {
      timer = setTimeout(() => void flush(), 20);
      timer.unref();
    }
  };

  const answerMark = async (step: number): Promise<void> => {
    for (const handler of marks) {
      try {
        await handler(step);
      } catch (error) {
        console.error('[veyr] a mark handler failed:', error);
      }
    }
    send({ type: 'marked', step });
    await flush();
  };

  if (url.protocol !== 'file:') {
    transport.hold(true);
    void ready.then(() => transport.hold(waiters.length > 0));
  }
  send({
    type: 'hello',
    v: FORMAT_VERSION,
    provider: options.provider,
    process: options.process,
    kind: options.kind,
    token: url.searchParams.get('token') ?? undefined,
  });

  /** Send an event the collector answers with `done`, and wait for that answer. */
  const boundary = (event: ProviderEvent): Promise<void> => {
    send(event);
    if (url.protocol === 'file:') return flush();
    const answered = new Promise<void>((resolve) => waiters.push(resolve));
    transport.hold(true);
    void flush();
    return answered;
  };

  const provider: Provider = {
    recording: true,
    ready,
    send,
    now,
    id: () => String(++seq),
    effect(kind, detail = {}) {
      send({ type: 'effect', kind, ...detail, t: detail.t ?? now() });
    },
    startScenario(title, source) {
      return boundary({ type: 'scenario.start', title, source, t: now() });
    },
    endScenario(status) {
      return boundary({ type: 'scenario.end', status, t: now() });
    },
    startStep(title, detail = {}) {
      send({ type: 'step.start', title, ...detail, t: now() });
    },
    endStep(result = {}) {
      return boundary({ type: 'step.end', ...result, t: now() });
    },
    async step(title, fn) {
      provider.startStep(title);
      let result: { status?: string; error?: string } = {};
      try {
        return await fn();
      } catch (error) {
        result = failure(error);
        throw error;
      } finally {
        await provider.endStep(result);
      }
    },
    async scenario(title, fn) {
      await provider.startScenario(title);
      try {
        return await fn();
      } finally {
        await provider.endScenario();
      }
    },
    onMark(handler) {
      marks.push(handler);
    },
    flush,
    async close() {
      await flush();
      await transport.close();
    },
  };
  return provider;
}

/**
 * Report an effect from inside an application a Veyr recorder is attached to.
 * It is filed under the function that is running, so it appears in the
 * sequence at the right place. Does nothing when the app is not being recorded.
 */
export function effect(
  kind: string,
  detail: Omit<Effect, 'type' | 'kind' | 't' | 'parent' | 'id'> = {}
): void {
  const report = (globalThis as { __veyrEffect?: (kind: string, detail: object) => void }).__veyrEffect;
  if (report) report(kind, detail);
}
