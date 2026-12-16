/**
 * One step's calls, requests and effects as a compact tree the page can draw
 * at any level of detail.
 *
 * Nodes are in time order; each is
 *   [kind, process, parent, flags, file, line, text, label, lane, count]
 * kind    0 call · 1 request sent · 2 request received · 3 response · 4 effect
 * process index into the recording's process list
 * parent  index of the node this one runs beneath, or -1
 * flags   see FLAG
 * file    repository-relative path for a call, else null (replaced by a file id later)
 * text, label, lane  indexes into the string table; lane is the effect's kind
 * count   how many calls a call node stands for (a recorder folds repeats into one); 1 otherwise
 */
import type { ProviderEvent } from '@veyr/sdk';

export const KIND = { call: 0, out: 1, in: 2, response: 3, effect: 4 } as const;

export const FLAG = {
  /** Compiler-generated code: never drawn. */
  generated: 1,
  /** The change being reviewed wrote this function. */
  changed: 2,
  /** Drawn by default: changed, or called from changed code. */
  kept: 4,
  /** Unchanged code a framework ran on the way to changed code. */
  hook: 8,
  /** An error reply, or an effect that went wrong. */
  bad: 32,
  /** Belongs to a request that reaches changed code. */
  relevant: 64,
} as const;

export type TraceNode = [
  kind: number,
  process: number,
  parent: number,
  flags: number,
  file: string | number | null,
  line: number,
  text: number,
  label: number,
  lane: number,
  count: number,
];

export interface Trace {
  s: string[];
  n: TraceNode[];
}

export interface TraceInput {
  /** Index of the provider that sent the event. */
  p: number;
  e: ProviderEvent;
}

export interface TraceContext {
  /** True for a process that receives requests. */
  isServer: (process: number) => boolean;
  /** Did the change write any line of the function at [start, end] of this file? */
  fnChanged: (file: string, start: number, end: number) => boolean;
}

interface Node {
  id: string;
  kind: keyof typeof KIND;
  process: number;
  t: number;
  order: number;
  parentId: string | null;
  indirect: boolean;
  file: string;
  line: number;
  end: number;
  name: string;
  text: string;
  lane: string;
  link: string | null;
  /** Why an effect went wrong; empty when it did not. */
  error: string;
  changed: boolean;
  index: number;
  count: number;
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
export const shortIds = (text: string): string => text.replace(UUID, (id) => `${id.slice(0, 8)}…`);

/** The path and query of a URL, whether it came with an origin or not. */
export function pathOf(url: string): string {
  const match = url.match(/^[a-z][a-z0-9+.-]*:\/\/[^/]+(.*)$/i);
  const path = match ? match[1] : url;
  return path || '/';
}

/** "POST …/orders/items": the last two parts of the path that are not ids. */
export function shortRoute(method: string, url: string): string {
  const parts = (pathOf(url).split('?')[0] ?? '')
    .split('/')
    .filter((part) => part && !/^[0-9a-f-]{36}$/i.test(part) && !/^\d+$/.test(part));
  return parts.length <= 2 ? `${method} /${parts.join('/')}` : `${method} …/${parts.slice(-2).join('/')}`;
}

/** A few words for a SQL statement: the verb and the tables. */
export function sqlLabel(text: string): string {
  const sql = text.trim().replace(/\s+/g, ' ');
  const name = '(?:[\\w$]+\\.)?[`"\\[]?([\\w$]+)[`"\\]]?';
  const tables = (pattern: string): string[] =>
    [...sql.matchAll(new RegExp(pattern + name, 'gi'))].map((m) => m[1] as string);
  if (/^(begin|start transaction)/i.test(sql)) return 'BEGIN';
  if (/^commit/i.test(sql)) return 'COMMIT';
  if (/^rollback/i.test(sql)) return 'ROLLBACK';
  if (/pg_advisory(_xact)?_lock/i.test(sql)) return 'LOCK (advisory)';
  if (/^insert\s+into/i.test(sql)) return `INSERT ${tables('insert\\s+into\\s+')[0] ?? ''}`.trim();
  if (/^update/i.test(sql)) return `UPDATE ${tables('update\\s+')[0] ?? ''}`.trim();
  if (/^delete/i.test(sql)) return `DELETE ${tables('delete\\s+from\\s+')[0] ?? ''}`.trim();
  if (/^(select|with)\b/i.test(sql)) {
    const names = [...new Set([...tables('\\bfrom\\s+'), ...tables('\\bjoin\\s+')])];
    return `SELECT ${names.slice(0, 2).join(' + ') || '…'}`;
  }
  return (sql.split(' ')[0] ?? '').toUpperCase();
}

const baseName = (file: string): string => (file.split('/').pop() ?? file).replace(/\.[^.]+$/, '');

/** A Svelte component's render function: generated, but it stands for the component. */
const isComponent = (n: Node): boolean => n.file.endsWith('.svelte') && n.name === baseName(n.file);

/** Compiler-generated code: no source line, or Svelte's numbered element helpers. */
const isGenerated = (n: Node): boolean =>
  n.kind === 'call' &&
  ((n.line === 0 && !isComponent(n)) || (n.file.endsWith('.svelte') && /_\d+$/.test(n.name)));

function callLabel(n: Node): string {
  if (isComponent(n)) return 'render';
  const verb = n.name.match(/^\((get|post|put|patch|delete|head|options|all) callback\)$/i);
  if (verb?.[1]) return `${verb[1].toUpperCase()} handler`;
  if (/^\((user_effect|effect|user_pre_effect) callback\)$/.test(n.name)) return '$effect';
  return n.name || '(function)';
}

export function buildTrace(inputs: TraceInput[], context: TraceContext): Trace | null {
  const nodes: Node[] = [];
  const byId = new Map<string, Node>();
  const blank = {
    parentId: null,
    indirect: false,
    file: '',
    line: 0,
    end: 0,
    name: '',
    text: '',
    lane: '',
    link: null,
    error: '',
    changed: false,
    index: -1,
    count: 1,
  };
  inputs.forEach(({ p, e }, order) => {
    const ns = (id: string | undefined): string | null => (id ? `${p}:${id}` : null);
    let node: Node | null = null;
    if (e.type === 'call') {
      node = {
        ...blank,
        id: `${p}:${e.id}`,
        kind: 'call',
        process: p,
        t: e.t,
        order,
        parentId: ns(e.parent),
        indirect: Boolean(e.indirect),
        file: e.file,
        line: e.line,
        end: e.end ?? e.line,
        name: e.name,
        changed: context.fnChanged(e.file, e.line, e.end ?? e.line),
        count: e.count ?? 1,
      };
    } else if (e.type === 'request.out' || e.type === 'request.in') {
      node = {
        ...blank,
        id: `${p}:${e.id}`,
        kind: e.type === 'request.out' ? 'out' : 'in',
        process: p,
        t: e.t,
        order,
        parentId: e.type === 'request.out' ? ns(e.parent) : null,
        text: `${e.method.toUpperCase()} ${pathOf(e.url)}`,
        link: e.link ?? null,
      };
    } else if (e.type === 'response') {
      node = {
        ...blank,
        id: `${p}:r${order}`,
        kind: 'response',
        process: p,
        t: e.t,
        order,
        parentId: ns(e.request),
        text: String(e.status),
      };
    } else if (e.type === 'effect') {
      node = {
        ...blank,
        id: `${p}:${e.id ?? `e${order}`}`,
        kind: 'effect',
        process: p,
        t: e.t,
        order,
        parentId: ns(e.parent),
        name: e.title ?? '',
        text: e.text ?? e.title ?? e.kind,
        lane: e.kind,
        error: e.error ?? '',
      };
    }
    if (node) {
      nodes.push(node);
      byId.set(node.id, node);
    }
  });
  if (!nodes.length) return null;

  // Pair each request a process sent with the request another one received:
  // by the link both sides carry when there is one, else by method, path and time.
  const received = nodes.filter((n) => n.kind === 'in');
  const taken = new Set<string>();
  const sentFor = new Map<string, Node>();
  const receivedFor = new Map<string, Node>();
  const skew = new Map<number, number>();
  for (const sent of nodes.filter((n) => n.kind === 'out')) {
    const match =
      (sent.link ? received.find((r) => !taken.has(r.id) && r.link === sent.link) : undefined) ??
      received.find((r) => !taken.has(r.id) && !r.link && r.t >= sent.t - 5 && r.text === sent.text);
    if (!match) continue;
    taken.add(match.id);
    sentFor.set(match.id, sent);
    receivedFor.set(sent.id, match);
    skew.set(match.process, Math.max(skew.get(match.process) ?? 0, sent.t - match.t));
  }
  // Two processes, two clocks: never let a request sort before the call that sent it.
  for (const n of nodes) {
    const late = skew.get(n.process) ?? 0;
    if (late > 0) n.t += late + 0.01;
  }

  const parentOf = (n: Node): Node | null => {
    if (n.kind === 'in') return sentFor.get(n.id) ?? null;
    return (n.parentId && byId.get(n.parentId)) || null;
  };
  const requestOf = (n: Node): Node | null => {
    let at: Node | null = n;
    for (let hops = 0; at && hops < 2000; hops++) {
      if (at.kind === 'in') return at;
      at = parentOf(at);
    }
    return null;
  };

  const relevant = new Set<string>();
  for (const n of nodes) {
    if (n.kind === 'call' && n.changed && context.isServer(n.process)) {
      const request = requestOf(n);
      if (request) relevant.add(request.id);
    }
  }
  const inRelevant = (n: Node): boolean => {
    if (n.kind === 'out') {
      const match = receivedFor.get(n.id);
      return Boolean(match && relevant.has(match.id));
    }
    const request = requestOf(n);
    return Boolean(request && relevant.has(request.id));
  };
  const kept = (n: Node): boolean => {
    if (n.kind !== 'call' || isGenerated(n)) return false;
    if (n.changed) return true;
    const caller = parentOf(n);
    return Boolean(caller && caller.kind === 'call' && caller.changed && !isGenerated(caller));
  };
  const isHook = (n: Node): boolean =>
    n.kind === 'call' &&
    n.indirect &&
    context.isServer(n.process) &&
    !isGenerated(n) &&
    !kept(n) &&
    inRelevant(n);

  nodes.sort((a, b) => a.t - b.t || a.order - b.order);
  nodes.forEach((n, index) => (n.index = index));
  const strings: string[] = [];
  const stringIds = new Map<string, number>();
  const intern = (text: string): number => {
    let id = stringIds.get(text);
    if (id === undefined) stringIds.set(text, (id = strings.push(text) - 1));
    return id;
  };

  const out = nodes.map((n): TraceNode => {
    const parent = parentOf(n);
    let flags = 0;
    let text: string;
    let label: string;
    if (n.kind === 'call') {
      if (isGenerated(n)) flags |= FLAG.generated;
      if (n.changed) flags |= FLAG.changed;
      if (kept(n)) flags |= FLAG.kept;
      if (isHook(n)) flags |= FLAG.hook;
      text = n.name;
      label = callLabel(n);
    } else if (n.kind === 'out' || n.kind === 'in') {
      const [method = '', url = ''] = n.text.split(' ');
      text = shortIds(n.text);
      label = shortRoute(method, url);
    } else if (n.kind === 'effect') {
      text = n.text.replace(/\s+/g, ' ').slice(0, 600);
      label = n.lane === 'sql' ? sqlLabel(n.text) : n.name || n.lane;
      if (n.error) {
        flags |= FLAG.bad;
        const why = n.error.replace(/\s+/g, ' ');
        label += ` failed: ${why.length > 90 ? `${why.slice(0, 90)}…` : why}`;
        text += ` (failed: ${why})`;
      }
    } else {
      text = label = n.text;
      if (Number(n.text) >= 400) flags |= FLAG.bad;
    }
    if (n.kind !== 'call' && inRelevant(n)) flags |= FLAG.relevant;
    return [
      KIND[n.kind],
      n.process,
      parent && parent.index < n.index ? parent.index : -1,
      flags,
      n.kind === 'call' ? n.file : null,
      n.line,
      intern(text),
      intern(label),
      intern(n.lane),
      n.count,
    ];
  });
  return { s: strings, n: out };
}
