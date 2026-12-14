/**
 * Turns V8 precise coverage (character offsets into the script V8 ran) into
 * lines of the original source files, through each script's source map.
 */
import { TraceMap, decodedMappings } from '@jridgewell/trace-mapping';
import type { RawMap } from '../instrument/instrument.js';

export interface CoverageRange {
  startOffset: number;
  endOffset: number;
  count: number;
}

export interface ScriptCoverage {
  url: string;
  functions: { functionName: string; ranges: CoverageRange[] }[];
}

interface Segment {
  offset: number;
  file: string;
  line: number;
  fn: string | null;
}

interface KnownFunction {
  start: number;
  end: number;
}

interface Script {
  segments: Segment[];
  functions: Map<string, KnownFunction>;
  byFn: Map<string, Segment[]>;
  assigned: boolean;
  announced: boolean;
}

export interface Take {
  /** Lines that ran since the previous take, per original file. */
  ran: Map<string, Set<number>>;
  /** Every line that can run, for files seen for the first time in this take. */
  executable: Map<string, Set<number>>;
}

const fnKey = (start: number, end: number): string => `${start}:${end}`;

export class CoverageMapper {
  private scripts = new Map<string, Script>();

  has(url: string): boolean {
    return this.scripts.has(url);
  }

  /**
   * Register a script V8 will report on.
   * @param text    exactly what V8 compiled
   * @param map     source map from `text` to the originals
   * @param sources repository-relative path for each of `map.sources`; null for one that is not recorded
   */
  add(url: string, text: string, map: RawMap, sources: (string | null)[]): void {
    const lineStarts = [0];
    for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) lineStarts.push(i + 1);
    const segments: Segment[] = [];
    decodedMappings(new TraceMap(map)).forEach((line, generatedLine) => {
      const lineStart = lineStarts[generatedLine];
      if (lineStart === undefined) return;
      for (const segment of line) {
        if (segment.length < 4) continue;
        const file = sources[segment[1] as number];
        if (!file) continue;
        segments.push({ offset: lineStart + segment[0], file, line: (segment[2] as number) + 1, fn: null });
      }
    });
    segments.sort((a, b) => a.offset - b.offset);
    this.scripts.set(url, {
      segments,
      functions: new Map(),
      byFn: new Map(),
      assigned: false,
      announced: false,
    });
  }

  /** Tag each segment with the innermost function that contains it. */
  private assign(script: Script): void {
    if (script.assigned) return;
    const fns = [...script.functions.values()].sort((a, b) => a.start - b.start || b.end - a.end);
    const stack: KnownFunction[] = [];
    let next = 0;
    for (const segment of script.segments) {
      for (let fn = fns[next]; fn && fn.start <= segment.offset; fn = fns[++next]) stack.push(fn);
      for (let i = stack.length - 1; i >= 0; i--) {
        if ((stack[i] as KnownFunction).end <= segment.offset) stack.splice(i, 1);
      }
      const inner = stack[stack.length - 1];
      segment.fn = inner ? fnKey(inner.start, inner.end) : null;
    }
    script.byFn = new Map();
    for (const segment of script.segments) {
      if (!segment.fn) continue;
      const list = script.byFn.get(segment.fn);
      if (list) list.push(segment);
      else script.byFn.set(segment.fn, [segment]);
    }
    script.assigned = true;
  }

  take(coverage: ScriptCoverage[]): Take {
    const ran = new Map<string, Set<number>>();
    const executable = new Map<string, Set<number>>();
    const into = (map: Map<string, Set<number>>, file: string): Set<number> => {
      let set = map.get(file);
      if (!set) map.set(file, (set = new Set()));
      return set;
    };
    for (const entry of coverage) {
      const script = this.scripts.get(entry.url);
      if (!script) continue;
      if (!script.announced) {
        for (const segment of script.segments) into(executable, segment.file).add(segment.line);
        script.announced = true;
      }
      for (const fn of entry.functions) {
        const outer = fn.ranges[0];
        if (!outer) continue;
        const key = fnKey(outer.startOffset, outer.endOffset);
        if (!script.functions.has(key)) {
          script.functions.set(key, { start: outer.startOffset, end: outer.endOffset });
          script.assigned = false;
        }
      }
      this.assign(script);
      for (const fn of entry.functions) {
        const outer = fn.ranges[0];
        if (!outer) continue;
        for (const segment of script.byFn.get(fnKey(outer.startOffset, outer.endOffset)) ?? []) {
          let count = 0;
          for (const range of fn.ranges) {
            if (range.startOffset <= segment.offset && segment.offset < range.endOffset) count = range.count;
          }
          if (count > 0) into(ran, segment.file).add(segment.line);
        }
      }
    }
    return { ran, executable };
  }
}
