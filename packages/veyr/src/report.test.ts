import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { formatReport, formatStep, summarize } from './report.js';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

/** A page's data.js, as `veyr build` writes it. */
function site(base: string | null): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'veyr-report-'));
  dirs.push(dir);
  const records = [
    {
      kind: 'meta',
      repo: 'shop',
      branch: 'orders',
      head: 'abcdef0123',
      base,
      tour: !base,
      recordedAt: '2026-01-01T00:00:00Z',
      processes: [
        { name: 'api', kind: 'server', provider: 'node' },
        { name: 'tests', kind: 'runner', provider: 'scenarios' },
        { name: 'worker', kind: 'server', provider: 'node' },
        { name: 'api', kind: 'server', provider: 'node' },
        { name: 'rows', kind: 'other', provider: 'postgres-rows' },
      ],
      problems: [],
      notLoaded: [1],
    },
    {
      kind: 'scenario',
      title: 'A customer places an order',
      status: 'failed',
      steps: [
        {
          keyword: '',
          text: 'POST /orders',
          failed: true,
          error: 'expected 201\nat somewhere',
          calls: [
            {
              method: 'POST',
              path: '/orders',
              status: 500,
              requestBody: { quantity: 2 },
              responseBody: 'no',
            },
          ],
          db: [{ table: 'orders', op: 'insert' }],
          effects: [
            { kind: 'email', title: 'Order confirmed', text: 'Dear customer', show: null },
            { kind: 'store-write', title: 'orders.1', text: null, show: null },
          ],
          trace: {
            s: ['POST /orders', 'place', 'insert into orders', 'INSERT orders', 'sql', '', '500', 'helper'],
            n: [
              [2, 0, -1, 0, null, 0, 0, 0, 5],
              [0, 0, 0, 2, 0, 3, 1, 1, 5],
              [0, 0, 1, 1, 0, 0, 7, 7, 5],
              [4, 0, 1, 32, null, 0, 2, 3, 4],
              [3, 0, 0, 32, null, 0, 6, 6, 5],
            ],
          },
          ranFiles: [{ file: 0, side: 0, lines: [[3, 5], 9], fns: [{ name: 'place', line: 3, count: 2 }] }],
        },
      ],
    },
    {
      kind: 'file',
      id: 0,
      path: 'src/orders.ts',
      status: 'edited',
      prLines: [[3, 9]],
      executable: [[3, 9]],
      unreached: [[6, 8]],
    },
    {
      kind: 'file',
      id: 1,
      path: 'src/unused.ts',
      status: 'new',
      prLines: [1],
      executable: [1],
      unreached: [1],
    },
  ];
  fs.writeFileSync(
    path.join(dir, 'data.js'),
    `window.VEYR_DATA = [\n${records.map((r) => JSON.stringify(r)).join(',\n')}\n];\n`
  );
  return dir;
}

describe('veyr report', () => {
  it('says which processes reported and what each step ran', () => {
    const report = summarize(site(null));
    expect(report.processes).toEqual([
      { name: 'api', kind: 'server', calls: 1, requests: 1, sql: 1, files: 1 },
      { name: 'tests', kind: 'runner', calls: 0, requests: 0, sql: 0, files: 0 },
      { name: 'worker', kind: 'server', calls: 0, requests: 0, sql: 0, files: 0 },
      { name: 'rows', kind: 'other', calls: 0, requests: 0, sql: 0, files: 0 },
    ]);
    expect(report.scenarios[0]?.steps[0]).toMatchObject({
      id: '1.1',
      failed: true,
      requests: ['POST /orders 500'],
      received: ['api: POST /orders'],
      code: [{ process: 'api', files: 1, functions: ['place ×2'] }],
      sql: ['INSERT orders'],
      rows: ['orders insert'],
      effects: ['email: Order confirmed', 'store-write: orders.1'],
    });
    expect(report.changed).toBeNull();
    const text = formatReport(report);
    expect(text).toContain('worker (server): NOTHING inside any step');
    expect(text).toContain('tests (runner): the scenarios and steps');
    expect(text).toContain('rows (other): no code of the application inside any step');
    expect(text.match(/api \(server\)/g)).toHaveLength(1);
    expect(text).toContain('1.1 POST /orders  [FAILED]');
    expect(text).toContain('error: expected 201');
  });

  it('lists the changed lines no step ran when there is a base', () => {
    const report = summarize(site('main'));
    expect(report.changed).toEqual({
      lines: 8,
      neverRan: 4,
      files: [
        { path: 'src/orders.ts', neverRan: '6-8' },
        { path: 'src/unused.ts', neverRan: '1' },
      ],
      notLoaded: ['src/unused.ts'],
    });
    expect(formatReport(report)).toContain('Changed lines of code: 8; never ran in any step: 4');
  });

  it('prints one step as a tree, without compiler-generated calls', () => {
    const text = formatStep(site('main'), '1.1');
    expect(text).toContain('  [api] receives POST /orders');
    expect(text).toContain('    [api] place  src/orders.ts:3  (changed)');
    expect(text).toContain('      [api] sql: insert into orders  (failed)');
    expect(text).not.toContain('helper');
    expect(text).toContain('[api] src/orders.ts: 3-5, 9');
    expect(text).toContain('sent:     {"quantity":2}');
    expect(text).toContain('Effect email: Order confirmed\n  Dear customer');
    expect(text).toMatch(/Effect store-write: orders\.1$/);
    expect(() => formatStep(site(null), '4.1')).toThrow(/No step 4.1/);
  });

  it('explains a missing recording', () => {
    expect(() => summarize(path.join(os.tmpdir(), 'veyr-no-such-site'))).toThrow(/veyr record/);
  });
});
