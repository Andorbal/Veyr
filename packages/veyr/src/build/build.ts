/**
 * Turns a recording into the page: one `data.js` the viewer reads, the frames,
 * and the viewer's own files. The result opens straight from disk.
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  linesOf,
  rangesOf,
  type LineRange,
  type ProviderEvent,
  type Rows,
  type Show,
  type SourceRef,
} from '@veyr/sdk';
import { readRecording, type Filed } from '../collector/collector.js';
import { sourceMatcher, type SourceFilter } from '../glob.js';
import { changesSince, type Removed } from './git.js';
import { buildTrace, pathOf, shortIds, type Trace } from './trace.js';

export interface BuildOptions {
  /** The recording directory (holds recording.jsonl, meta.json, frames/). */
  recording: string;
  /** Where the page goes. */
  site: string;
  root: string;
  /** The git ref the change is measured from. Omit for a tour with nothing marked as changed. */
  base?: string | null;
  sources: SourceFilter;
  mask?: string[];
}

export interface BuildSummary {
  site: string;
  scenarios: number;
  steps: number;
  files: number;
  /** Changed lines that can run, and how many of those no step ran. */
  changedExecutable: number;
  neverRan: number;
  problems: string[];
}

interface RanFile {
  path: string;
  process: number;
  lines: Set<number>;
  fns: Map<string, { name: string; line: number; count: number }>;
  anonymous: number;
}

const DEFAULT_MASK = [
  'password',
  'passwd',
  'token',
  'secret',
  'hash',
  'code_verifier',
  'authorization',
  'cookie',
  'api_key',
  'apikey',
];
const KEYWORD = /^(Given|When|Then|And|But)\s+(.*)$/s;

function tidier(mask: string[]): (value: unknown, depth?: number, key?: string) => unknown {
  const secret = new RegExp(mask.map((word) => word.replace(/[^\w]/g, '')).join('|'), 'i');
  const tidy = (value: unknown, depth = 0, key = ''): unknown => {
    if (value === null || value === undefined) return value;
    if (key && secret.test(key)) return '•••';
    if (typeof value === 'string') {
      const text = shortIds(value);
      return text.length > 160 ? `${text.slice(0, 160)}…` : text;
    }
    if (typeof value !== 'object') return value;
    if (depth > 4) return '…';
    if (Array.isArray(value)) {
      const head: unknown[] = value.slice(0, 3).map((item) => tidy(item, depth + 1));
      if (value.length > 3) head.push(`… ${value.length - 3} more`);
      return head;
    }
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, tidy(v, depth + 1, k)]));
  };
  return tidy;
}

export function buildSite(options: BuildOptions): BuildSummary {
  const { root } = options;
  const { meta, filed } = readRecording(options.recording);
  const changes = changesSince(root, options.base ?? null);
  const isSource = sourceMatcher(options.sources);
  const tidy = tidier([...DEFAULT_MASK, ...(options.mask ?? [])]);
  const processes = meta.providers.map((p) => ({ name: p.process, kind: p.kind, provider: p.provider }));

  // --------------------------------------------------------- changed lines
  const textCache = new Map<string, string | null>();
  const textOf = (rel: string): string | null => {
    if (!textCache.has(rel)) {
      const abs = path.join(root, rel);
      let text: string | null = null;
      try {
        if (fs.statSync(abs).size < 2_000_000) text = fs.readFileSync(abs, 'utf8');
      } catch {
        /* deleted, or not a file */
      }
      textCache.set(rel, text);
    }
    return textCache.get(rel) ?? null;
  };
  const changedLines = (rel: string): Set<number> => {
    const lines = changes.lines.get(rel);
    if (!lines) return new Set();
    if (lines.has(Infinity)) {
      // An untracked file: every line is new.
      const count = (textOf(rel) ?? '').split('\n').length;
      lines.clear();
      for (let n = 1; n <= count; n++) lines.add(n);
    }
    return lines;
  };
  const fnChanged = (rel: string, start: number, end: number): boolean => {
    if (!changes.status.has(rel) || !isSource(rel)) return false;
    const lines = changedLines(rel);
    if (!start) return changes.status.get(rel) === 'new';
    for (let n = start; n <= end; n++) if (lines.has(n)) return true;
    return false;
  };

  // --------------------------------------------------------------- per file
  const executable = new Map<string, Set<number>>();
  const ran = new Map<string, Set<number>>();
  const ranAtStartup = new Map<string, Set<number>>();
  const into = (map: Map<string, Set<number>>, rel: string): Set<number> => {
    let set = map.get(rel);
    if (!set) map.set(rel, (set = new Set()));
    return set;
  };
  const addAll = (set: Set<number>, ranges: LineRange[]): void => {
    for (const n of linesOf(ranges)) set.add(n);
  };

  // ------------------------------------------------------------- per step
  const buckets = new Map<string, Filed[]>();
  for (const item of filed) {
    const { e } = item;
    if (e.type === 'source') addAll(into(executable, e.file), e.executable);
    else if (e.type === 'lines' && item.s < 0) addAll(into(ranAtStartup, e.file), e.ran);
    else if (e.type === 'lines') addAll(into(ran, e.file), e.ran);
    if (item.s >= 0 && item.k >= 0) {
      const key = `${item.s}:${item.k}`;
      const bucket = buckets.get(key);
      if (bucket) bucket.push(item);
      else buckets.set(key, [item]);
    }
  }

  fs.rmSync(options.site, { recursive: true, force: true });
  fs.mkdirSync(path.join(options.site, 'frames'), { recursive: true });

  const exchangeSeen = new Map<string, number>();
  const shapeOf = (method: string, url: string): string =>
    `${method} ${(pathOf(url).split('?')[0] ?? '').replace(/[0-9a-f]{8}-[0-9a-f-]{27}|\b\d+\b/gi, ':id')}`;

  const scenarios = meta.scenarios.map((scenario, s) => {
    const steps = scenario.steps.map((step, k) => {
      const events = buckets.get(`${s}:${k}`) ?? [];
      const ranFiles = new Map<string, RanFile>();
      const ranFile = (rel: string, process: number): RanFile => {
        const key = `${process}:${rel}`;
        let entry = ranFiles.get(key);
        if (!entry)
          ranFiles.set(key, (entry = { path: rel, process, lines: new Set(), fns: new Map(), anonymous: 0 }));
        return entry;
      };
      const frames: { file: string; caption: string }[] = [];
      const exchanges: {
        method: string;
        path: string;
        shape: string;
        status: number;
        requestBody: unknown;
        responseBody: unknown;
        routine?: boolean;
      }[] = [];
      const db: { table: string; op: Rows['op']; fields: unknown[] }[] = [];
      const effects: { kind: string; title: string; text: string | null; show: Show | null }[] = [];
      let pageUrl: string | null = null;
      const traceInput: { p: number; e: ProviderEvent }[] = [];

      for (const { p, e } of events) {
        if (e.type === 'lines') addAll(ranFile(e.file, p).lines, e.ran);
        else if (e.type === 'call') {
          traceInput.push({ p, e });
          const entry = ranFile(e.file, p);
          if (e.line === 0) continue;
          if (!e.name || e.name.startsWith('(')) entry.anonymous++;
          else {
            const key = `${e.name}:${e.line}`;
            const fn = entry.fns.get(key);
            if (fn) fn.count += e.count ?? 1;
            else entry.fns.set(key, { name: e.name, line: e.line, count: e.count ?? 1 });
          }
        } else if (e.type === 'request.in' || e.type === 'request.out' || e.type === 'response')
          traceInput.push({ p, e });
        else if (e.type === 'effect') {
          traceInput.push({ p, e });
          if (e.kind !== 'sql') {
            effects.push({
              kind: e.kind,
              title: e.title ?? e.kind,
              text: e.text ?? null,
              show: e.show ? { as: e.show.as, value: tidy(e.show.value) } : null,
            });
          }
        } else if (e.type === 'frame') {
          const from = path.join(options.recording, e.file);
          if (fs.existsSync(from)) {
            const name = `s${s + 1}-${String(k).padStart(2, '0')}-${frames.length}${path.extname(e.file)}`;
            fs.copyFileSync(from, path.join(options.site, 'frames', name));
            frames.push({ file: name, caption: e.caption ?? '' });
            if (e.url) pageUrl = shortIds(pathOf(e.url));
          }
        } else if (e.type === 'exchange') {
          const shape = shapeOf(e.method, e.url);
          exchangeSeen.set(shape, (exchangeSeen.get(shape) ?? 0) + 1);
          exchanges.push({
            method: e.method,
            path: shortIds(pathOf(e.url)),
            shape,
            status: e.status,
            requestBody: tidy(e.requestBody) ?? null,
            responseBody: tidy(e.responseBody) ?? null,
          });
        } else if (e.type === 'rows') db.push(tidyRows(e, tidy));
      }

      const keyword = step.keyword ?? step.title.match(KEYWORD)?.[1] ?? '';
      const text = step.keyword ? step.title : (step.title.match(KEYWORD)?.[2] ?? step.title);
      return {
        index: k,
        keyword,
        text,
        group: step.group ?? null,
        source: step.source ?? null,
        pageUrl,
        // Anything but a plain end is worth a reader's eye; the words come from whatever threw.
        failed: Boolean(step.status && step.status !== 'passed'),
        error: step.error ?? null,
        frames,
        calls: exchanges,
        db,
        effects,
        trace: buildTrace(traceInput, {
          isServer: (p) => processes[p]?.kind === 'server',
          fnChanged,
        }) as Trace | null,
        ranFiles: [...ranFiles.values()] as unknown[],
      };
    });
    return {
      kind: 'scenario',
      id: `s${s + 1}`,
      title: scenario.title,
      source: scenario.source ?? null,
      status: scenario.status ?? null,
      steps,
    };
  });

  // ------------------------------------------------------------ emit files
  interface FileOut {
    kind: 'file';
    id: number;
    path: string;
    status: 'new' | 'edited' | 'as-is';
    loaded: boolean;
    text: string | null;
    prLines: LineRange[];
    executable: LineRange[];
    ranInScenarios: LineRange[];
    ranAtStartup: LineRange[];
    unreached: LineRange[];
    /** Lines the change removed, where they stood; only on a changed file that lost lines. */
    removed?: Removed[];
  }
  const fileOut: FileOut[] = [];
  const fileIds = new Map<string, number>();
  const emitFile = (rel: string): number => {
    const known = fileIds.get(rel);
    if (known !== undefined) return known;
    const text = textOf(rel);
    const status = isSource(rel) ? (changes.status.get(rel) ?? 'as-is') : 'as-is';
    const pr = status === 'as-is' ? new Set<number>() : changedLines(rel);
    const exec = executable.get(rel) ?? new Set<number>();
    const unreached = new Set<number>();
    for (const line of pr) {
      if (exec.has(line) && !ran.get(rel)?.has(line) && !ranAtStartup.get(rel)?.has(line))
        unreached.add(line);
    }
    const id = fileOut.length;
    fileIds.set(rel, id);
    fileOut.push({
      kind: 'file',
      id,
      path: rel,
      status,
      loaded: executable.has(rel) || ran.has(rel) || ranAtStartup.has(rel),
      text,
      prLines: rangesOf(pr),
      executable: rangesOf(exec),
      ranInScenarios: rangesOf(ran.get(rel) ?? []),
      ranAtStartup: rangesOf(ranAtStartup.get(rel) ?? []),
      unreached: rangesOf(unreached),
      ...(status !== 'as-is' && changes.removed.get(rel)?.length
        ? { removed: changes.removed.get(rel) }
        : {}),
    });
    return id;
  };

  // The change's own source files first, then every file a step ran.
  for (const rel of changes.status.keys()) if (isSource(rel) && textOf(rel) !== null) emitFile(rel);
  let stepCount = 0;
  for (const scenario of scenarios) {
    for (const step of scenario.steps) {
      stepCount++;
      step.ranFiles = (step.ranFiles as RanFile[])
        .filter((f) => textOf(f.path) !== null)
        .map((f) => {
          const id = emitFile(f.path);
          const pr = linesOf((fileOut[id] as FileOut).prLines);
          let prLinesRun = 0;
          for (const line of f.lines) if (pr.has(line)) prLinesRun++;
          return {
            file: id,
            side: f.process,
            lines: rangesOf(f.lines),
            prLinesRun,
            fns: [...f.fns.values()].sort((a, b) => a.line - b.line),
            anonymous: f.anonymous,
          };
        });
      if (step.trace) {
        for (const node of step.trace.n) {
          if (typeof node[4] === 'string') node[4] = textOf(node[4]) === null ? null : emitFile(node[4]);
        }
      }
      for (const call of step.calls) {
        call.routine = call.method === 'GET' && (exchangeSeen.get(call.shape) ?? 0) >= 4;
      }
    }
  }

  let changedExecutable = 0;
  let neverRan = 0;
  for (const f of fileOut) {
    if (f.status === 'as-is') continue;
    const exec = linesOf(f.executable);
    for (const line of linesOf(f.prLines)) if (exec.has(line)) changedExecutable++;
    neverRan += linesOf(f.unreached).size;
  }

  const head = {
    kind: 'meta',
    v: meta.v,
    repo: path.basename(root),
    branch: changes.branch,
    head: changes.head,
    base: options.base ?? null,
    baseCommit: changes.base,
    tour: !options.base,
    recordedAt: meta.recordedAt,
    processes,
    problems: meta.problems,
    notLoaded: fileOut.filter((f) => f.status !== 'as-is' && !f.loaded).map((f) => f.id),
    otherChanged: [...changes.status.entries()]
      .filter(([rel]) => !isSource(rel))
      .map(([rel, status]) => ({ path: rel, status })),
  };

  // A script, not fetch(): the page then opens straight from disk.
  const records: unknown[] = [head, ...scenarios, ...fileOut];
  fs.writeFileSync(
    path.join(options.site, 'data.js'),
    `window.VEYR_DATA = [\n${records.map((r) => JSON.stringify(r).replace(/<\/script/gi, '<\\/script')).join(',\n')}\n];\n`
  );
  const viewer = path.join(__dirname, '..', 'viewer');
  for (const name of fs.readdirSync(viewer))
    fs.copyFileSync(path.join(viewer, name), path.join(options.site, name));

  return {
    site: options.site,
    scenarios: scenarios.length,
    steps: stepCount,
    files: fileOut.length,
    changedExecutable,
    neverRan,
    problems: meta.problems,
  };
}

function tidyRows(
  change: Rows,
  tidy: (value: unknown, depth?: number, key?: string) => unknown
): { table: string; op: Rows['op']; fields: unknown[] } {
  const fields: unknown[] = [];
  const before = change.before ?? {};
  const after = change.after ?? {};
  if (change.op === 'update') {
    for (const name of Object.keys(after)) {
      if (JSON.stringify(before[name]) !== JSON.stringify(after[name])) {
        fields.push({ name, before: tidy(before[name], 0, name), after: tidy(after[name], 0, name) });
      }
    }
  } else {
    for (const [name, value] of Object.entries(change.op === 'insert' ? after : before)) {
      if (value !== null) fields.push({ name, value: tidy(value, 0, name) });
    }
  }
  return { table: change.table, op: change.op, fields };
}

export type { SourceRef };
