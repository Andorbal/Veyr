/**
 * The Veyr recording format, version 0.
 *
 * A provider sends events to the collector as JSON, one per line. Every type
 * here is one such line. `docs/format.md` describes them in prose and
 * `schema/events.schema.json` is the machine-readable form.
 */

export const FORMAT_VERSION = 0;

/** A place in a source file. `file` is relative to the repository root. */
export interface SourceRef {
  file: string;
  line?: number;
}

/** One line number, or an inclusive [first, last] range. */
export type LineRange = number | [number, number];

/** How a custom effect should be drawn. The viewer needs no code for a new `kind`. */
export interface Show {
  as: 'text' | 'json' | 'table' | 'image' | 'diff';
  value: unknown;
}

// ----------------------------------------------------------- provider → collector

/** First line on every connection. */
export interface Hello {
  type: 'hello';
  v: typeof FORMAT_VERSION;
  /** What is sending: "node", "browser", "dotnet", or a project's own name. */
  provider: string;
  /** The process being recorded, as a reader should see it: "api", "web". */
  process?: string;
  /** Where the process sits. Decides which lifeline its calls are drawn on. */
  kind?: 'browser' | 'server' | 'runner' | 'other';
  token?: string;
}

export interface ScenarioStart {
  type: 'scenario.start';
  title: string;
  source?: SourceRef;
  t?: number;
}

export interface ScenarioEnd {
  type: 'scenario.end';
  status?: string;
  t?: number;
}

export interface StepStart {
  type: 'step.start';
  title: string;
  /** "Given", "When", "Then": shown apart from the title when present. */
  keyword?: string;
  /** A heading the step list groups by, such as "Background". */
  group?: string;
  source?: SourceRef;
  t?: number;
}

/** Ends the open step. The collector answers `done` once every provider has reported. */
export interface StepEnd {
  type: 'step.end';
  /** Free text. Leave out for a step that did what it should; `failed` marks one that did not. */
  status?: string;
  /** Why it failed, in the words of whatever threw. */
  error?: string;
  t?: number;
}

/** One function call. */
export interface Call {
  type: 'call';
  id: string;
  /** The call (or request) this one ran beneath. Omit for a call nothing recorded led to. */
  parent?: string;
  /**
   * True when a library or the runtime invoked the function (a route handler, a
   * hook, a timer) and no recorded function called it directly. `parent` is then
   * the nearest known cause, usually the request.
   */
  indirect?: boolean;
  file: string;
  /** First line of the function in the original source. 0 for compiler-generated code. */
  line: number;
  /** Last line of the function. */
  end?: number;
  name: string;
  /**
   * How many calls this one stands for. A recorder may fold the same function
   * called again from the same parent, within one step, into its first call:
   * one event, with what every one of those calls did beneath it. Default 1.
   */
  count?: number;
  t: number;
}

/** This process sent a request. */
export interface RequestOut {
  type: 'request.out';
  id: string;
  parent?: string;
  method: string;
  url: string;
  /** Same value as the receiving side's `link`, when the provider could pass one along. */
  link?: string;
  t: number;
}

/** This process received a request. */
export interface RequestIn {
  type: 'request.in';
  id: string;
  method: string;
  url: string;
  link?: string;
  t: number;
}

/** This process answered a request it received. */
export interface ResponseOut {
  type: 'response';
  /** The `id` of the `request.in` being answered. */
  request: string;
  status: number;
  t: number;
}

/** Something the code did to the outside world: a SQL statement, a queue message, a file write. */
export interface Effect {
  type: 'effect';
  /** "sql" is drawn on the Database lifeline. Any other kind gets a lifeline named after it. */
  kind: string;
  id?: string;
  parent?: string;
  /** A short label. For SQL the viewer derives one from `text` when this is missing. */
  title?: string;
  text?: string;
  show?: Show;
  /** Set when it went wrong: the statement was refused, the message was not accepted. */
  error?: string;
  t: number;
}

/** A request and its answer as seen from outside, with bodies. Shown in the Requests panel. */
export interface Exchange {
  type: 'exchange';
  method: string;
  url: string;
  status: number;
  requestBody?: unknown;
  responseBody?: unknown;
  t: number;
}

/** A picture of the screen. `file` is relative to the recording directory. */
export interface Frame {
  type: 'frame';
  file: string;
  caption?: string;
  /** The address the page was showing. */
  url?: string;
  t: number;
}

/** Counter: lines of one file that ran since the last mark. */
export interface Lines {
  type: 'lines';
  file: string;
  ran: LineRange[];
}

/** Sent once per file: the lines that can run at all. Needed to say which changed lines never ran. */
export interface Source {
  type: 'source';
  file: string;
  executable: LineRange[];
}

/** Counter: one row that was added, changed or removed since the last mark. */
export interface Rows {
  type: 'rows';
  table: string;
  op: 'insert' | 'update' | 'delete';
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
}

/** The answer to `mark`: everything for that step has been sent. */
export interface Marked {
  type: 'marked';
  step: number;
}

export type ProviderEvent =
  | Hello
  | ScenarioStart
  | ScenarioEnd
  | StepStart
  | StepEnd
  | Call
  | RequestOut
  | RequestIn
  | ResponseOut
  | Effect
  | Exchange
  | Frame
  | Lines
  | Source
  | Rows
  | Marked;

// ----------------------------------------------------------- collector → provider

/** Sent after `hello`. `dir` is where a provider may write files such as frames. */
export interface Welcome {
  type: 'welcome';
  v: typeof FORMAT_VERSION;
  dir: string;
  /** The repository root that `file` paths are relative to. */
  root: string;
}

/**
 * "A boundary was reached: send what you have buffered and your counters, then
 * `marked`." Sent to every provider except the one that reported the boundary.
 * `step` is a number to echo back, not a step index.
 */
export interface Mark {
  type: 'mark';
  step: number;
}

/**
 * The answer to a boundary event (`scenario.start`, `step.end`, `scenario.end`):
 * every provider has reported, and the sender may carry on.
 */
export interface Done {
  type: 'done';
  of: 'scenario.start' | 'step.end' | 'scenario.end';
}

export type CollectorMessage = Welcome | Mark | Done;

// --------------------------------------------------------------------- validation

type Check = 'string' | 'number' | 'boolean' | 'ranges' | 'source' | 'show' | 'record' | 'any';
type Field = [name: string, check: Check, required: boolean];

const req = (name: string, check: Check): Field => [name, check, true];
const opt = (name: string, check: Check): Field => [name, check, false];

const SHAPES: Record<ProviderEvent['type'], Field[]> = {
  hello: [
    req('v', 'number'),
    req('provider', 'string'),
    opt('process', 'string'),
    opt('kind', 'string'),
    opt('token', 'string'),
  ],
  'scenario.start': [req('title', 'string'), opt('source', 'source'), opt('t', 'number')],
  'scenario.end': [opt('status', 'string'), opt('t', 'number')],
  'step.start': [
    req('title', 'string'),
    opt('keyword', 'string'),
    opt('group', 'string'),
    opt('source', 'source'),
    opt('t', 'number'),
  ],
  'step.end': [opt('status', 'string'), opt('error', 'string'), opt('t', 'number')],
  call: [
    req('id', 'string'),
    opt('parent', 'string'),
    opt('indirect', 'boolean'),
    req('file', 'string'),
    req('line', 'number'),
    opt('end', 'number'),
    req('name', 'string'),
    opt('count', 'number'),
    req('t', 'number'),
  ],
  'request.out': [
    req('id', 'string'),
    opt('parent', 'string'),
    req('method', 'string'),
    req('url', 'string'),
    opt('link', 'string'),
    req('t', 'number'),
  ],
  'request.in': [
    req('id', 'string'),
    req('method', 'string'),
    req('url', 'string'),
    opt('link', 'string'),
    req('t', 'number'),
  ],
  response: [req('request', 'string'), req('status', 'number'), req('t', 'number')],
  effect: [
    req('kind', 'string'),
    opt('id', 'string'),
    opt('parent', 'string'),
    opt('title', 'string'),
    opt('text', 'string'),
    opt('show', 'show'),
    opt('error', 'string'),
    req('t', 'number'),
  ],
  exchange: [
    req('method', 'string'),
    req('url', 'string'),
    req('status', 'number'),
    opt('requestBody', 'any'),
    opt('responseBody', 'any'),
    req('t', 'number'),
  ],
  frame: [req('file', 'string'), opt('caption', 'string'), opt('url', 'string'), req('t', 'number')],
  lines: [req('file', 'string'), req('ran', 'ranges')],
  source: [req('file', 'string'), req('executable', 'ranges')],
  rows: [req('table', 'string'), req('op', 'string'), opt('before', 'record'), opt('after', 'record')],
  marked: [req('step', 'number')],
};

const SHOW_AS = ['text', 'json', 'table', 'image', 'diff'];
const ROW_OPS = ['insert', 'update', 'delete'];
const KINDS = ['browser', 'server', 'runner', 'other'];

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isRange = (value: unknown): boolean =>
  (typeof value === 'number' && Number.isInteger(value) && value >= 0) ||
  (Array.isArray(value) &&
    value.length === 2 &&
    value.every((n) => typeof n === 'number' && Number.isInteger(n)) &&
    (value[0] as number) <= (value[1] as number));

function checkField(value: unknown, check: Check): string | null {
  switch (check) {
    case 'string':
      return typeof value === 'string' ? null : 'must be a string';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value) ? null : 'must be a number';
    case 'boolean':
      return typeof value === 'boolean' ? null : 'must be true or false';
    case 'ranges':
      return Array.isArray(value) && value.every(isRange)
        ? null
        : 'must be a list of line numbers or [first, last] pairs';
    case 'source':
      return isObject(value) && typeof value.file === 'string' ? null : 'must be { file, line? }';
    case 'show':
      return isObject(value) && SHOW_AS.includes(value.as as string) && 'value' in value
        ? null
        : `must be { as, value } with "as" one of ${SHOW_AS.join(', ')}`;
    case 'record':
      return value === null || isObject(value) ? null : 'must be an object or null';
    case 'any':
      return null;
  }
}

/**
 * Check one event. Returns the problems found, in words a provider author can
 * act on; an empty list means the event is valid.
 */
export function validateEvent(event: unknown): string[] {
  if (!isObject(event)) return ['an event must be a JSON object'];
  const type = event.type;
  if (typeof type !== 'string') return ['"type" is missing'];
  if (!Object.hasOwn(SHAPES, type)) {
    return [`"${type}" is not an event type. Known types: ${Object.keys(SHAPES).join(', ')}`];
  }
  const problems: string[] = [];
  for (const [name, check, required] of SHAPES[type as ProviderEvent['type']]) {
    const value = event[name];
    if (value === undefined) {
      if (required) problems.push(`${type}: "${name}" is missing`);
      continue;
    }
    const problem = checkField(value, check);
    if (problem) problems.push(`${type}: "${name}" ${problem}`);
  }
  if (type === 'hello' && event.v !== FORMAT_VERSION) {
    problems.push(`hello: "v" is ${String(event.v)}, and this collector reads version ${FORMAT_VERSION}`);
  }
  if (type === 'hello' && event.kind !== undefined && !KINDS.includes(event.kind as string)) {
    problems.push(`hello: "kind" must be one of ${KINDS.join(', ')}`);
  }
  if (type === 'rows' && !ROW_OPS.includes(event.op as string)) {
    problems.push(`rows: "op" must be one of ${ROW_OPS.join(', ')}`);
  }
  if ((type === 'call' || type === 'lines' || type === 'source') && typeof event.file === 'string') {
    if (event.file.startsWith('/') || /^[A-Za-z]:[\\/]/.test(event.file)) {
      problems.push(`${type}: "file" must be relative to the repository root, not "${event.file}"`);
    }
  }
  return problems;
}

/**
 * The format as a JSON Schema (draft 2020-12), built from the same table the
 * validator reads, so the two cannot disagree. `schema/events.schema.json` is
 * this, written to a file for tools in other languages.
 */
export function jsonSchema(): Record<string, unknown> {
  const fieldSchema = (type: string, name: string, check: Check): Record<string, unknown> => {
    if (type === 'hello' && name === 'kind') return { enum: KINDS };
    if (type === 'hello' && name === 'v') return { const: FORMAT_VERSION };
    if (type === 'rows' && name === 'op') return { enum: ROW_OPS };
    switch (check) {
      case 'string':
        return { type: 'string' };
      case 'number':
        return { type: 'number' };
      case 'boolean':
        return { type: 'boolean' };
      case 'ranges':
        return { type: 'array', items: { $ref: '#/$defs/range' } };
      case 'source':
        return { $ref: '#/$defs/source' };
      case 'show':
        return { $ref: '#/$defs/show' };
      case 'record':
        return { type: ['object', 'null'] };
      case 'any':
        return {};
    }
  };
  const events = Object.entries(SHAPES).map(([type, fields]) => ({
    title: type,
    type: 'object',
    properties: {
      type: { const: type },
      ...Object.fromEntries(fields.map(([name, check]) => [name, fieldSchema(type, name, check)])),
    },
    required: ['type', ...fields.filter(([, , required]) => required).map(([name]) => name)],
  }));
  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    title: `Veyr recording format, version ${FORMAT_VERSION}: one event a provider sends`,
    description:
      'A provider sends one of these per line, as JSON. Paths in "file" are relative to the repository root.',
    oneOf: events,
    $defs: {
      range: {
        description: 'One line number, or an inclusive [first, last] pair.',
        oneOf: [
          { type: 'integer', minimum: 0 },
          { type: 'array', items: { type: 'integer' }, minItems: 2, maxItems: 2 },
        ],
      },
      source: {
        type: 'object',
        properties: { file: { type: 'string' }, line: { type: 'integer' } },
        required: ['file'],
      },
      show: {
        type: 'object',
        properties: { as: { enum: SHOW_AS }, value: {} },
        required: ['as', 'value'],
      },
    },
  };
}

/** Expand a list of line ranges into a set of line numbers. */
export function linesOf(ranges: LineRange[]): Set<number> {
  const lines = new Set<number>();
  for (const range of ranges) {
    if (typeof range === 'number') lines.add(range);
    else for (let n = range[0]; n <= range[1]; n++) lines.add(n);
  }
  return lines;
}

/** Collapse line numbers into the shortest list of ranges. */
export function rangesOf(lines: Iterable<number>): LineRange[] {
  const sorted = [...new Set(lines)].sort((a, b) => a - b);
  const ranges: [number, number][] = [];
  for (const n of sorted) {
    const last = ranges[ranges.length - 1];
    if (last && last[1] === n - 1) last[1] = n;
    else ranges.push([n, n]);
  }
  return ranges.map(([a, b]) => (a === b ? a : [a, b]));
}
