import { describe, expect, it } from 'vitest';
import { buildTrace, FLAG, type TraceInput } from './trace.js';

const context = { isServer: () => true, fnChanged: () => false };

describe('buildTrace', () => {
  it('puts events in time order and points each at what led to it', () => {
    const inputs: TraceInput[] = [
      { p: 0, e: { type: 'effect', kind: 'sql', parent: 'c1', text: 'select 1', t: 30 } },
      { p: 0, e: { type: 'call', id: 'c1', parent: 'r1', file: 'src/a.ts', line: 3, name: 'load', t: 20 } },
      { p: 0, e: { type: 'request.in', id: 'r1', method: 'GET', url: '/things', t: 10 } },
    ];
    const trace = buildTrace(inputs, context);
    expect(trace?.n.map((n) => trace.s[n[6]])).toEqual(['GET /things', 'load', 'select 1']);
    expect(trace?.n.map((n) => n[2])).toEqual([-1, 0, 1]);
  });

  it('marks an effect that went wrong and says why', () => {
    const inputs: TraceInput[] = [
      { p: 0, e: { type: 'effect', kind: 'sql', text: 'select "id" from "orders"', t: 1 } },
      {
        p: 0,
        e: {
          type: 'effect',
          kind: 'sql',
          text: 'insert into "email_suppressions" ("email") values ($1)',
          error: 'relation "email_suppressions" does not exist',
          t: 2,
        },
      },
    ];
    const trace = buildTrace(inputs, context);
    const [fine, refused] = trace?.n ?? [];
    expect((fine?.[3] ?? 0) & FLAG.bad).toBe(0);
    expect((refused?.[3] ?? 0) & FLAG.bad).toBe(FLAG.bad);
    expect(trace?.s[refused?.[7] ?? -1]).toContain('failed: relation "email_suppressions" does not exist');
  });
});
