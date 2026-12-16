/**
 * `veyr report`: a recording as text, for a reader with no browser: an agent,
 * a terminal, a build log. It reads the same data the page does, so the two
 * never disagree.
 */
import fs from 'node:fs';
import path from 'node:path';
import { linesOf, type LineRange } from '@veyr/sdk';
import { FLAG, KIND, type Trace } from './build/trace.js';

interface MetaRecord {
  kind: 'meta';
  repo: string;
  branch: string | null;
  head: string | null;
  base: string | null;
  tour: boolean;
  recordedAt: string;
  processes: { name: string; kind: string; provider: string }[];
  problems: string[];
  notLoaded: number[];
}
interface StepRecord {
  keyword: string;
  text: string;
  failed: boolean;
  error: string | null;
  calls: { method: string; path: string; status: number; requestBody: unknown; responseBody: unknown }[];
  db: { table: string; op: string }[];
  effects: { kind: string; title: string; text: string | null; show: { value: unknown } | null }[];
  trace: Trace | null;
  ranFiles: {
    file: number;
    side: number;
    lines: LineRange[];
    fns: { name: string; line: number; count: number }[];
  }[];
}
interface ScenarioRecord {
  kind: 'scenario';
  title: string;
  status: string | null;
  steps: StepRecord[];
}
interface FileRecord {
  kind: 'file';
  id: number;
  path: string;
  status: 'new' | 'edited' | 'as-is';
  prLines: LineRange[];
  executable: LineRange[];
  unreached: LineRange[];
}

export interface ReportStep {
  /** "2.3": scenario 2, step 3. What `--step` takes. */
  id: string;
  title: string;
  failed: boolean;
  error: string | null;
  /** Requests as the scenario saw them: "POST /orders 201". */
  requests: string[];
  /** Requests a recorded server received: "api: POST /orders". */
  received: string[];
  /** Your own functions that ran, by process. */
  code: { process: string; files: number; functions: string[] }[];
  /** A few words per SQL statement: "INSERT orders". */
  sql: string[];
  /** "orders insert ×1". */
  rows: string[];
  /** Effects other than SQL: "email: Order 1 confirmed". */
  effects: string[];
}
export interface Report {
  repo: string;
  branch: string | null;
  head: string | null;
  base: string | null;
  recordedAt: string;
  /** Each process that connected, and how much it reported inside steps. */
  processes: { name: string; kind: string; calls: number; requests: number; sql: number; files: number }[];
  problems: string[];
  scenarios: { id: string; title: string; status: string | null; steps: ReportStep[] }[];
  /** Only with a base: the change's lines of code, and the ones no step ran. */
  changed: {
    lines: number;
    neverRan: number;
    files: { path: string; neverRan: string }[];
    notLoaded: string[];
  } | null;
}

interface Loaded {
  meta: MetaRecord;
  scenarios: ScenarioRecord[];
  files: FileRecord[];
}

function load(site: string): Loaded {
  const file = path.join(site, 'data.js');
  if (!fs.existsSync(file)) {
    throw new Error(`No recording to report on at ${site}. Run "veyr record" first.`);
  }
  const text = fs.readFileSync(file, 'utf8');
  const records = JSON.parse(text.slice(text.indexOf('['), text.lastIndexOf(']') + 1)) as { kind: string }[];
  const meta = records.find((r) => r.kind === 'meta') as MetaRecord | undefined;
  if (!meta) throw new Error(`${file} is not a Veyr page's data.`);
  return {
    meta,
    scenarios: records.filter((r) => r.kind === 'scenario') as ScenarioRecord[],
    files: records.filter((r) => r.kind === 'file') as FileRecord[],
  };
}

/** "3-5, 9": line ranges as a person writes them. */
function ranges(list: LineRange[]): string {
  return list
    .map((r) => (typeof r === 'number' ? String(r) : r[0] === r[1] ? String(r[0]) : `${r[0]}-${r[1]}`))
    .join(', ');
}

function count<T>(items: T[], key: (item: T) => string): string[] {
  const seen = new Map<string, number>();
  for (const item of items) seen.set(key(item), (seen.get(key(item)) ?? 0) + 1);
  return [...seen].map(([name, n]) => (n > 1 ? `${name} ×${n}` : name));
}

const titleOf = (step: StepRecord): string => [step.keyword, step.text].filter(Boolean).join(' ');

export function summarize(site: string): Report {
  const { meta, scenarios, files } = load(site);
  const totals = meta.processes.map((p) => ({
    name: p.name,
    kind: p.kind,
    calls: 0,
    requests: 0,
    sql: 0,
    files: 0,
  }));
  const filesBy = meta.processes.map(() => new Set<number>());

  const out = scenarios.map((scenario, s) => ({
    id: String(s + 1),
    title: scenario.title,
    status: scenario.status,
    steps: scenario.steps.map((step, k): ReportStep => {
      const sql: string[] = [];
      const received: string[] = [];
      for (const node of step.trace?.n ?? []) {
        const total = totals[node[1]];
        if (!total) continue;
        if (node[0] === KIND.call && !(node[3] & FLAG.generated)) total.calls += node[9] ?? 1;
        else if (node[0] === KIND.in) {
          total.requests++;
          received.push(`${total.name}: ${step.trace?.s[node[6]] ?? ''}`);
        } else if (node[0] === KIND.effect && step.trace?.s[node[8]] === 'sql') {
          total.sql++;
          sql.push(step.trace.s[node[7]] ?? 'sql');
        }
      }
      const bySide = new Map<number, { files: number; functions: string[] }>();
      for (const ran of step.ranFiles) {
        filesBy[ran.side]?.add(ran.file);
        const entry = bySide.get(ran.side) ?? { files: 0, functions: [] };
        entry.files++;
        for (const fn of ran.fns) for (let i = 0; i < fn.count; i++) entry.functions.push(fn.name);
        bySide.set(ran.side, entry);
      }
      return {
        id: `${s + 1}.${k + 1}`,
        title: titleOf(step),
        failed: step.failed,
        error: step.error,
        requests: step.calls.map((c) => `${c.method} ${c.path} ${c.status}`),
        received,
        code: [...bySide].map(([side, entry]) => ({
          process: meta.processes[side]?.name ?? `process ${side}`,
          files: entry.files,
          functions: count(entry.functions, (name) => name),
        })),
        sql: count(sql, (label) => label),
        rows: count(step.db, (row) => `${row.table} ${row.op}`),
        effects: step.effects.map((e) => `${e.kind}: ${e.title}`),
      };
    }),
  }));
  // A test run opens many browser contexts and workers, each its own connection with the same
  // name. A reader wants one line per name.
  const merged = new Map<string, { total: (typeof totals)[number]; files: Set<number> }>();
  totals.forEach((total, index) => {
    const key = `${total.kind}:${total.name}`;
    const entry = merged.get(key) ?? { total: { ...total, calls: 0, requests: 0, sql: 0 }, files: new Set() };
    entry.total.calls += total.calls;
    entry.total.requests += total.requests;
    entry.total.sql += total.sql;
    for (const file of filesBy[index] ?? []) entry.files.add(file);
    merged.set(key, entry);
  });
  const processes = [...merged.values()].map(({ total, files: ran }) => ({ ...total, files: ran.size }));

  let changed: Report['changed'] = null;
  if (meta.base) {
    changed = {
      lines: 0,
      neverRan: 0,
      files: [],
      notLoaded: meta.notLoaded.map((id) => files[id]?.path ?? ''),
    };
    for (const file of files) {
      if (file.status === 'as-is') continue;
      const executable = linesOf(file.executable);
      for (const line of linesOf(file.prLines)) if (executable.has(line)) changed.lines++;
      const missed = linesOf(file.unreached).size;
      changed.neverRan += missed;
      if (missed) changed.files.push({ path: file.path, neverRan: ranges(file.unreached) });
    }
  }
  return {
    repo: meta.repo,
    branch: meta.branch,
    head: meta.head,
    base: meta.base,
    recordedAt: meta.recordedAt,
    processes,
    problems: meta.problems,
    scenarios: out,
    changed,
  };
}

const fileCount = (n: number): string => (n === 1 ? '1 file' : `${n} files`);

const few = (items: string[], most = 8): string =>
  items.length <= most
    ? items.join(', ')
    : `${items.slice(0, most).join(', ')}, and ${items.length - most} more`;

/** The whole recording, a few lines per step. */
export function formatReport(report: Report): string {
  const lines: string[] = [];
  const where = [report.branch && `branch ${report.branch}`, report.head && `at ${report.head.slice(0, 7)}`];
  lines.push(`Veyr report: ${[report.repo, ...where].filter(Boolean).join(', ')}`);
  lines.push(
    report.base
      ? `Review: changes since ${report.base}`
      : 'Tour: no base given, so no lines are marked as changed'
  );
  lines.push('', 'Processes that reported (inside steps):');
  for (const p of report.processes) {
    const sent = [
      p.calls && `${p.calls} calls`,
      p.requests && `${p.requests} requests received`,
      p.sql && `${p.sql} SQL statements`,
      p.files && fileCount(p.files),
    ].filter(Boolean);
    // A runner's work is the steps themselves, and an observer's is rows and effects. A server
    // that sent nothing was not recorded, which is the thing a reader must not miss.
    const nothing =
      p.kind === 'runner'
        ? 'the scenarios and steps'
        : p.kind === 'server'
          ? 'NOTHING inside any step'
          : 'no code of the application inside any step';
    lines.push(`  ${p.name} (${p.kind}): ${sent.length ? sent.join(', ') : nothing}`);
  }
  lines.push('', report.problems.length ? 'Problems:' : 'Problems: none');
  for (const problem of report.problems) lines.push(`  ${problem}`);

  if (!report.scenarios.length) {
    lines.push(
      '',
      'NO SCENARIO WAS RECORDED. Nothing told Veyr where a scenario or a step starts:',
      'the command that runs the scenarios failed before its first one, or it is not',
      'a step source (Playwright tests, NUnit tests whose test assembly is in',
      'dotnet.weave, or a script written with @veyr/sdk).'
    );
  }
  for (const scenario of report.scenarios) {
    lines.push('', `${scenario.id}. ${scenario.title}${scenario.status ? `  [${scenario.status}]` : ''}`);
    for (const step of scenario.steps) {
      lines.push(`  ${step.id} ${step.title}${step.failed ? '  [FAILED]' : ''}`);
      if (step.error) lines.push(`      error: ${step.error.split('\n')[0] ?? ''}`);
      if (step.requests.length) lines.push(`      requests: ${few(step.requests, 6)}`);
      if (step.received.length) lines.push(`      received: ${few(step.received, 6)}`);
      for (const code of step.code) {
        lines.push(
          `      ${code.process}: ${fileCount(code.files)}; ${few(code.functions) || 'no named functions'}`
        );
      }
      if (step.sql.length) lines.push(`      sql: ${few(step.sql)}`);
      if (step.rows.length) lines.push(`      rows: ${few(step.rows)}`);
      if (step.effects.length) lines.push(`      effects: ${few(step.effects)}`);
      if (
        !step.requests.length &&
        !step.received.length &&
        !step.code.length &&
        !step.sql.length &&
        !step.rows.length &&
        !step.effects.length
      ) {
        lines.push('      nothing was recorded in this step');
      }
    }
  }

  if (report.changed) {
    const { changed } = report;
    lines.push('', `Changed lines of code: ${changed.lines}; never ran in any step: ${changed.neverRan}`);
    for (const file of changed.files) lines.push(`  ${file.path}: ${file.neverRan}`);
    if (changed.notLoaded.length) {
      lines.push('Changed files no process loaded:');
      for (const file of changed.notLoaded) lines.push(`  ${file}`);
    }
  }
  lines.push('', 'One step in full: veyr report --step <id>, for example --step 1.1');
  return lines.join('\n');
}

function body(value: unknown): string {
  if (value === null || value === undefined) return '(none)';
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return text.length > 600 ? `${text.slice(0, 600)}… (${text.length} characters)` : text;
}

/** One step: its requests with bodies, the call tree in time order, and the lines that ran. */
export function formatStep(site: string, id: string): string {
  const { meta, scenarios, files } = load(site);
  const [s, k] = id.split('.').map((part) => Number(part) - 1);
  const scenario = scenarios[s ?? -1];
  const step = scenario?.steps[k ?? -1];
  if (!scenario || !step) {
    throw new Error(`No step ${id}. Steps are numbered <scenario>.<step>, as "veyr report" lists them.`);
  }
  const lines = [`${id} ${titleOf(step)}${step.failed ? '  [FAILED]' : ''}`, `Scenario: ${scenario.title}`];
  if (step.error) lines.push('', 'Error:', ...step.error.split('\n').map((line) => `  ${line}`));

  if (step.calls.length) lines.push('', 'Requests, as the scenario saw them:');
  for (const call of step.calls) {
    lines.push(`  ${call.method} ${call.path} -> ${call.status}`);
    if (call.requestBody !== null) lines.push(`    sent:     ${body(call.requestBody)}`);
    lines.push(`    received: ${body(call.responseBody)}`);
  }

  if (step.trace) {
    lines.push('', 'Sequence (indented under what caused it; [process]):');
    const { n, s: strings } = step.trace;
    const depth: number[] = [];
    n.forEach((node, index) => {
      const [kind, process, parent, flags, file, line, text, label] = node;
      depth[index] = parent >= 0 ? (depth[parent] ?? 0) + 1 : 0;
      if (flags & FLAG.generated) return;
      const pad = '  '.repeat(depth[index] + 1);
      const who = `[${meta.processes[process]?.name ?? process}]`;
      const mark = `${flags & FLAG.changed ? '  (changed)' : ''}${flags & FLAG.bad ? '  (failed)' : ''}`;
      if (kind === KIND.call) {
        const at = typeof file === 'number' ? `  ${files[file]?.path ?? ''}:${line}` : '';
        lines.push(`${pad}${who} ${strings[label] ?? ''}${at}${mark}`);
      } else if (kind === KIND.out) lines.push(`${pad}${who} sends ${strings[text] ?? ''}`);
      else if (kind === KIND.in) lines.push(`${pad}${who} receives ${strings[text] ?? ''}`);
      else if (kind === KIND.response) lines.push(`${pad}${who} replies ${strings[text] ?? ''}${mark}`);
      else lines.push(`${pad}${who} ${strings[node[8]] ?? 'effect'}: ${strings[text] ?? ''}${mark}`);
    });
  }

  if (step.ranFiles.length) lines.push('', 'Lines that ran:');
  for (const ran of step.ranFiles) {
    lines.push(
      `  [${meta.processes[ran.side]?.name ?? ran.side}] ${files[ran.file]?.path ?? ''}: ${ranges(ran.lines)}`
    );
  }
  if (step.db.length)
    lines.push('', `Rows changed: ${count(step.db, (row) => `${row.table} ${row.op}`).join(', ')}`);
  for (const effect of step.effects) {
    lines.push('', `Effect ${effect.kind}: ${effect.title}`);
    const shown = effect.text ?? effect.show?.value ?? null;
    if (shown !== null) lines.push(`  ${body(shown)}`);
  }
  return lines.join('\n');
}
