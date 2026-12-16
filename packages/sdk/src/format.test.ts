import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { jsonSchema, linesOf, rangesOf, validateEvent } from './format.js';

describe('validateEvent', () => {
  it('accepts a call', () => {
    expect(
      validateEvent({ type: 'call', id: '1', file: 'src/a.ts', line: 3, end: 9, name: 'save', t: 1 })
    ).toEqual([]);
  });

  it('names the missing field', () => {
    expect(validateEvent({ type: 'call', id: '1', file: 'src/a.ts', name: 'save', t: 1 })).toEqual([
      'call: "line" is missing',
    ]);
  });

  it('refuses an absolute path', () => {
    const problems = validateEvent({ type: 'lines', file: '/repo/src/a.ts', ran: [1] });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('relative to the repository root');
  });

  it('lists the known types for an unknown one', () => {
    expect(validateEvent({ type: 'nope' })[0]).toContain('Known types: hello');
  });

  it('accepts a custom effect with a show hint', () => {
    expect(
      validateEvent({
        type: 'effect',
        kind: 'queue-message',
        title: 'OrderPlaced',
        show: { as: 'json', value: { id: 7 } },
        t: 1,
      })
    ).toEqual([]);
  });

  it('refuses a show hint it cannot draw', () => {
    expect(validateEvent({ type: 'effect', kind: 'x', show: { as: 'video', value: 1 }, t: 1 })).toHaveLength(
      1
    );
  });

  it('refuses a hello from another format version', () => {
    expect(validateEvent({ type: 'hello', v: 9, provider: 'x' })[0]).toContain('version 0');
  });
});

describe('line ranges', () => {
  it('round-trips', () => {
    const ranges = rangesOf([5, 1, 2, 3, 9, 5]);
    expect(ranges).toEqual([[1, 3], 5, 9]);
    expect([...linesOf(ranges)]).toEqual([1, 2, 3, 5, 9]);
  });
});

describe('jsonSchema', () => {
  it('matches schema/events.schema.json (run "pnpm schema" after changing the format)', () => {
    const file = path.join(__dirname, '..', '..', '..', 'schema', 'events.schema.json');
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual(jsonSchema());
  });

  it('describes every event type the validator accepts', () => {
    const schema = jsonSchema() as { oneOf: { title: string; required: string[] }[] };
    const call = schema.oneOf.find((event) => event.title === 'call');
    expect(call?.required).toEqual(['type', 'id', 'file', 'line', 'name', 't']);
    expect(schema.oneOf.map((event) => event.title)).toContain('marked');
  });
});
