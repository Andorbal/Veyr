import { describe, expect, it } from 'vitest';
import { instrument } from './instrument.js';

type Tracer = (label: string, fn: (n: number) => unknown) => unknown;

/** Run instrumented code with a tracer that records labels in call order. */
function run(code: string, typescript = false): { labels: string[]; exports: Record<string, unknown> } {
  const { code: out } = instrument(code, { relOf: () => 'src/a.ts', typescript });
  const labels: string[] = [];
  let n = 0;
  const trace: Tracer = (label, fn) => {
    labels.push(label);
    return fn(++n);
  };
  const exports: Record<string, unknown> = {};
  const body = out.replace(/^export /gm, '');
  new Function(
    '__veyrT',
    '__veyrH',
    '__veyrR',
    '__veyrE',
    'exports',
    `${body}\nexports.result = typeof main === 'function' ? main() : undefined;`
  )(
    trace,
    (_n: number, value: unknown) => value,
    (_n: number, value: unknown) => value,
    () => undefined,
    exports
  );
  return { labels, exports };
}

describe('instrument', () => {
  it('labels a function with its file, line range and name', () => {
    const { labels, exports } = run(
      'function add(a, b) {\n  return a + b;\n}\nfunction main() { return add(2, 3); }'
    );
    expect(exports.result).toBe(5);
    expect(labels).toEqual(['src/a.ts|4-4|main', 'src/a.ts|1-3|add']);
  });

  it('names arrows by what they are assigned to, and callbacks by who receives them', () => {
    const { labels } = run(
      'const twice = (x) => x * 2;\nfunction main() { return [1].map((x) => twice(x)); }'
    );
    expect(labels).toEqual(['src/a.ts|2-2|main', 'src/a.ts|2-2|(map callback)', 'src/a.ts|1-1|twice']);
  });

  it('keeps this, arguments and async results intact', async () => {
    const { exports } = run(
      'const box = { n: 2, async get() { return (await Promise.resolve(this.n)) + arguments.length; } };\nfunction main() { return box.get(1, 2); }'
    );
    await expect(exports.result).resolves.toBe(4);
  });

  it('accepts TypeScript and reports original lines', () => {
    const { labels, exports } = run(
      'interface Order { qty: number }\n\nfunction total(order: Order): number {\n  return order.qty * 2;\n}\nfunction main(): number { return total({ qty: 4 }); }',
      true
    );
    expect(exports.result).toBe(8);
    expect(labels).toContain('src/a.ts|3-5|total');
  });

  it('leaves generators, accessors and constructors alone', () => {
    const { wrapped } = instrument(
      'function* g() { yield 1; }\nclass A { constructor() {} get x() { return 1; } }',
      {
        relOf: () => 'src/a.ts',
      }
    );
    expect(wrapped).toBe(0);
  });

  it('leaves code from a source that is not recorded alone', () => {
    const { wrapped, code } = instrument('function f() { return 1; }', { relOf: () => null });
    expect(wrapped).toBe(0);
    expect(code).not.toContain('__veyrT');
  });

  it('uses the name a function had before a minifier renamed it', () => {
    // `function t(a){return a}` was `export function add(amount) {` on line 3 of the original.
    const map = {
      version: 3 as const,
      sources: ['src/counter.js'],
      names: ['add'],
      // "function" -> line 3, column 0; the name `t` -> line 3, column 16, name 0.
      mappings: 'AAEA,SAAgBA',
    };
    const { code } = instrument('function t(a){return a}', {
      relOf: () => 'src/counter.js',
      inputMap: map,
    });
    expect(code).toContain('"src/counter.js|3-3|add"');
  });
});
