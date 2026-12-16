/**
 * The collector: a localhost server that providers connect to. It files every
 * event under the scenario and step it belongs to and writes the recording.
 *
 * Filing rule: what a provider has sent since its last `marked` belongs to
 * the step (or gap between steps) that is closing now. At every boundary the
 * collector asks each provider for a `marked`, so nothing is filed by guesswork.
 *
 * One scenario at a time: when several processes report scenarios (a test run
 * over many test projects starts one process per project, at once), a
 * `scenario.start` that arrives while another provider's scenario is open is
 * not answered until that scenario ends. Its sender waits for the answer
 * anyway, so the processes take turns, a scenario each.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import {
  FORMAT_VERSION,
  validateEvent,
  type CollectorMessage,
  type Hello,
  type ProviderEvent,
  type SourceRef,
} from '@veyr/sdk';

/** Something the collector asks directly at each boundary, with no connection of its own. */
export interface Observer {
  name: string;
  start?(): Promise<void>;
  /** Events for whatever happened since the last call. */
  mark(): Promise<ProviderEvent[]>;
  stop?(): Promise<void>;
}

export interface CollectorOptions {
  /** Where the recording is written. */
  dir: string;
  /** The repository root that `file` paths are relative to. */
  root: string;
  observers?: Observer[];
  /** How long to wait for a provider to answer a mark before carrying on. */
  markTimeoutMs?: number;
}

export interface RecordedStep {
  title: string;
  keyword?: string;
  group?: string;
  source?: SourceRef;
  status?: string;
  error?: string;
}

export interface RecordedScenario {
  title: string;
  source?: SourceRef;
  status?: string;
  steps: RecordedStep[];
}

export interface RecordingMeta {
  v: typeof FORMAT_VERSION;
  root: string;
  recordedAt: string;
  providers: { provider: string; process: string; kind: NonNullable<Hello['kind']> }[];
  scenarios: RecordedScenario[];
  /** Events that were refused, in the provider author's terms. */
  problems: string[];
}

/** One line of recording.jsonl. */
export interface Filed {
  /** Index into meta.providers. */
  p: number;
  /** Scenario index, or -1 for before the first scenario. */
  s: number;
  /** Step index within the scenario, or -1 for outside any step. */
  k: number;
  e: ProviderEvent;
}

/** How one provider behaved, for `veyr provider check`. */
export interface ProviderStats {
  provider: string;
  process: string;
  kind: NonNullable<Hello['kind']>;
  /** Marks it was sent, and how many it answered in time. */
  marksAsked: number;
  marksAnswered: number;
  slowestMarkMs: number;
  /** Events accepted from it, and events refused because they did not fit the format. */
  accepted: number;
  refused: number;
}

export interface Collector {
  /** What to put in `VEYR_COLLECTOR`. */
  address: string;
  dir: string;
  /** Who has connected so far and what they have done. */
  stats(): { providers: ProviderStats[]; scenarios: number };
  stop(): Promise<RecordingMeta>;
}

interface Connection {
  index: number;
  socket: net.Socket | null;
  pending: ProviderEvent[];
  marked: Map<number, () => void>;
}

const MAX_PROBLEMS = 50;

export async function startCollector(options: CollectorOptions): Promise<Collector> {
  const { dir, root } = options;
  const observers = options.observers ?? [];
  const markTimeoutMs = options.markTimeoutMs ?? 5000;
  const token = crypto.randomBytes(12).toString('hex');
  fs.mkdirSync(path.join(dir, 'frames'), { recursive: true });
  const out = fs.createWriteStream(path.join(dir, 'recording.jsonl'));

  const meta: RecordingMeta = {
    v: FORMAT_VERSION,
    root,
    recordedAt: new Date().toISOString(),
    providers: [],
    scenarios: [],
    problems: [],
  };
  const connections = new Set<Connection>();
  const observerIndex = new Map<Observer, number>();
  let scenario = -1;
  let step = -1;
  let stepOpen = false;
  /** The provider whose scenario is open, and the scenario starts waiting for it to end. */
  let owner: Connection | null = null;
  const waiting: { connection: Connection; event: ProviderEvent }[] = [];
  let markSeq = 0;
  let queue: Promise<void> = Promise.resolve();
  const stats: Omit<ProviderStats, 'provider' | 'process' | 'kind'>[] = [];
  const statsOf = (index: number): Omit<ProviderStats, 'provider' | 'process' | 'kind'> =>
    (stats[index] ??= { marksAsked: 0, marksAnswered: 0, slowestMarkMs: 0, accepted: 0, refused: 0 });

  const problem = (text: string): void => {
    if (meta.problems.length < MAX_PROBLEMS) meta.problems.push(text);
  };
  const file = (p: number, s: number, k: number, events: ProviderEvent[]): void => {
    for (const e of events) out.write(`${JSON.stringify({ p, s, k, e } satisfies Filed)}\n`);
  };
  const tell = (connection: Connection, message: CollectorMessage): void => {
    if (connection.socket && !connection.socket.destroyed)
      connection.socket.write(`${JSON.stringify(message)}\n`);
  };

  /** Ask everyone but `source` for what they hold, and file it under (s, k). */
  const gather = async (source: Connection | null, s: number, k: number): Promise<void> => {
    const seq = ++markSeq;
    const waits: Promise<void>[] = [];
    for (const connection of connections) {
      if (connection === source || connection.index < 0) continue;
      waits.push(
        new Promise<void>((resolve) => {
          const timer = setTimeout(() => {
            connection.marked.delete(seq);
            const who = meta.providers[connection.index];
            problem(
              `${who?.provider ?? 'a provider'} (${who?.process ?? '?'}) did not answer a mark within ${markTimeoutMs} ms`
            );
            resolve();
          }, markTimeoutMs);
          const alive = Boolean(connection.socket && !connection.socket.destroyed);
          const asked = Date.now();
          if (alive) statsOf(connection.index).marksAsked++;
          connection.marked.set(seq, () => {
            clearTimeout(timer);
            if (alive && connection.socket) {
              const own = statsOf(connection.index);
              own.marksAnswered++;
              own.slowestMarkMs = Math.max(own.slowestMarkMs, Date.now() - asked);
            }
            resolve();
          });
          if (!alive) connection.marked.get(seq)?.();
          else tell(connection, { type: 'mark', step: seq });
        })
      );
    }
    const observed = Promise.all(
      observers.map(async (observer) => {
        try {
          const events = await observer.mark();
          const index = observerIndex.get(observer);
          if (index !== undefined) file(index, s, k, events);
        } catch (error) {
          problem(
            `observer ${observer.name} failed: ${error instanceof Error ? error.message : String(error)}`
          );
        }
      })
    );
    await Promise.all([...waits, observed]);
    for (const connection of connections) {
      if (connection.index < 0 || !connection.pending.length) continue;
      file(connection.index, s, k, connection.pending);
      connection.pending = [];
    }
  };

  /** The open scenario is over: let the next provider that is waiting start its own. */
  const release = (): void => {
    owner = null;
    const next = waiting.shift();
    if (next) queue = queue.then(() => onBoundary(next.connection, next.event));
  };

  const onBoundary = async (connection: Connection, event: ProviderEvent): Promise<void> => {
    if (event.type === 'scenario.start') {
      if (owner && owner !== connection && owner.socket && !owner.socket.destroyed) {
        waiting.push({ connection, event });
        return;
      }
      // Whatever ran before this scenario: start-up, or the gap after the last one.
      await gather(connection, scenario, -1);
      scenario = meta.scenarios.push({ title: event.title, source: event.source, steps: [] }) - 1;
      step = -1;
      stepOpen = false;
      owner = connection;
      tell(connection, { type: 'done', of: 'scenario.start' });
    } else if (event.type === 'step.start') {
      const current = meta.scenarios[scenario];
      if (!current) return problem('step.start arrived outside a scenario and was ignored');
      if (stepOpen)
        return problem(`step.start "${event.title}" arrived while a step was open and was ignored`);
      step =
        current.steps.push({
          title: event.title,
          keyword: event.keyword,
          group: event.group,
          source: event.source,
        }) - 1;
      stepOpen = true;
    } else if (event.type === 'step.end') {
      const ended = stepOpen ? meta.scenarios[scenario]?.steps[step] : undefined;
      if (ended && event.status) ended.status = event.status;
      if (ended && event.error) ended.error = event.error;
      if (stepOpen) await gather(null, scenario, step);
      else problem('step.end arrived with no step open');
      stepOpen = false;
      tell(connection, { type: 'done', of: 'step.end' });
    } else if (event.type === 'scenario.end') {
      const current = meta.scenarios[scenario];
      if (current) current.status = event.status;
      // A step left open (a failed test) still gets what ran in it.
      await gather(null, scenario, stepOpen ? step : -1);
      stepOpen = false;
      tell(connection, { type: 'done', of: 'scenario.end' });
      if (owner === connection) release();
    }
  };

  const onEvent = (connection: Connection, event: ProviderEvent): void => {
    if (event.type === 'hello') {
      if (event.token !== token) {
        connection.socket?.destroy();
        return;
      }
      if (connection.index < 0) {
        connection.index =
          meta.providers.push({
            provider: event.provider,
            process: event.process ?? event.provider,
            kind: event.kind ?? 'other',
          }) - 1;
      }
      tell(connection, { type: 'welcome', v: FORMAT_VERSION, dir, root });
      return;
    }
    if (connection.index < 0) return;
    if (event.type === 'marked') {
      connection.marked.get(event.step)?.();
      connection.marked.delete(event.step);
      return;
    }
    if (
      event.type === 'scenario.start' ||
      event.type === 'scenario.end' ||
      event.type === 'step.start' ||
      event.type === 'step.end'
    ) {
      // Boundaries are handled one at a time, in arrival order.
      queue = queue.then(() => onBoundary(connection, event));
      return;
    }
    connection.pending.push(event);
  };

  const server = net.createServer((socket) => {
    const connection: Connection = { index: -1, socket, pending: [], marked: new Map() };
    connections.add(connection);
    socket.setEncoding('utf8');
    socket.setNoDelay(true);
    let text = '';
    socket.on('data', (chunk: string) => {
      text += chunk;
      let at = text.indexOf('\n');
      while (at >= 0) {
        const line = text.slice(0, at).trim();
        text = text.slice(at + 1);
        at = text.indexOf('\n');
        if (!line) continue;
        let event: unknown;
        try {
          event = JSON.parse(line);
        } catch {
          problem(`a line that is not JSON was dropped: ${line.slice(0, 80)}`);
          continue;
        }
        const problems = validateEvent(event);
        if (problems.length) {
          const who = meta.providers[connection.index]?.provider ?? 'a provider';
          for (const text of problems) problem(`${who}: ${text}`);
          if (connection.index >= 0) statsOf(connection.index).refused++;
          continue;
        }
        if (connection.index >= 0) statsOf(connection.index).accepted++;
        onEvent(connection, event as ProviderEvent);
      }
    });
    const gone = (): void => {
      if (!connection.socket) return;
      connection.socket = null;
      // Anyone waiting on this provider stops waiting; what it sent is kept.
      for (const resolve of connection.marked.values()) resolve();
      connection.marked.clear();
      for (let i = waiting.length - 1; i >= 0; i--)
        if (waiting[i]?.connection === connection) waiting.splice(i, 1);
      // A process that ended inside its scenario (it crashed, or was killed) no longer holds the others back.
      queue = queue.then(() => {
        if (owner === connection) release();
      });
    };
    socket.on('close', gone);
    socket.on('error', gone);
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address() as net.AddressInfo;

  for (const observer of observers) {
    observerIndex.set(
      observer,
      meta.providers.push({ provider: observer.name, process: observer.name, kind: 'other' }) - 1
    );
    await observer.start?.();
  }

  return {
    address: `tcp://127.0.0.1:${port}?token=${token}`,
    dir,
    stats: () => ({
      providers: meta.providers.map((who, index) => ({ ...who, ...statsOf(index) })),
      scenarios: meta.scenarios.length,
    }),
    async stop() {
      await queue;
      // Give providers that are still alive one last chance to hand over.
      await gather(null, scenario, -1);
      for (const observer of observers) await observer.stop?.().catch(() => undefined);
      for (const connection of connections) connection.socket?.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await new Promise<void>((resolve) => out.end(() => resolve()));
      fs.writeFileSync(path.join(dir, 'meta.json'), `${JSON.stringify(meta, null, 2)}\n`);
      return meta;
    },
  };
}

/** Read a recording back from disk. */
export function readRecording(dir: string): { meta: RecordingMeta; filed: Filed[] } {
  const meta = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8')) as RecordingMeta;
  const filed = fs
    .readFileSync(path.join(dir, 'recording.jsonl'), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Filed);
  return { meta, filed };
}
