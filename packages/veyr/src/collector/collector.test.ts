import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { connect } from '@veyr/sdk';
import { readRecording, startCollector } from './collector.js';

const dirs: string[] = [];
const tempDir = (): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'veyr-collector-'));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('collector', () => {
  it('files each provider’s events under the step they ran in', async () => {
    const collector = await startCollector({ dir: tempDir(), root: '/repo' });
    const runner = connect({ provider: 'test', kind: 'runner', collector: collector.address });
    const app = connect({ provider: 'app', process: 'api', kind: 'server', collector: collector.address });
    let taken = 0;
    app.onMark(() => {
      app.send({ type: 'lines', file: 'src/a.ts', ran: [++taken] });
    });
    await Promise.all([runner.ready, app.ready]);

    app.effect('sql', { text: 'select 0' }); // start-up
    await runner.scenario('Orders', async () => {
      await runner.step('place an order', () => {
        app.effect('sql', { text: 'insert 1' });
      });
      await runner.step('look at it', () => {
        app.effect('sql', { text: 'select 2' });
      });
    });
    await runner.close();
    await app.close();
    const meta = await collector.stop();

    expect(meta.scenarios).toHaveLength(1);
    expect(meta.scenarios[0]?.steps.map((s) => s.title)).toEqual(['place an order', 'look at it']);
    const { filed } = readRecording(collector.dir);
    const where = (text: string) => {
      const found = filed.find((f) => f.e.type === 'effect' && f.e.text === text);
      return found ? [found.s, found.k] : null;
    };
    expect(where('select 0')).toEqual([-1, -1]);
    expect(where('insert 1')).toEqual([0, 0]);
    expect(where('select 2')).toEqual([0, 1]);
    const lines = filed.filter((f) => f.e.type === 'lines').map((f) => [f.s, f.k]);
    expect(lines).toContainEqual([0, 0]);
    expect(lines).toContainEqual([0, 1]);
  });

  it('reports a refused event in the provider author’s terms', async () => {
    const collector = await startCollector({ dir: tempDir(), root: '/repo' });
    const app = connect({ provider: 'queue', collector: collector.address });
    await app.ready;
    app.send({ type: 'call', id: '1', file: '/abs/a.ts', line: 1, name: 'x', t: 1 });
    await app.close();
    const meta = await collector.stop();
    expect(meta.problems.join('\n')).toContain('queue: call: "file" must be relative');
  });

  it('keeps why a step failed, and still files what ran in it', async () => {
    const collector = await startCollector({ dir: tempDir(), root: '/repo' });
    const runner = connect({ provider: 'test', kind: 'runner', collector: collector.address });
    await runner.ready;
    const thrown = await runner
      .scenario('Orders', async () => {
        await runner.step('open the shop', () => undefined);
        await runner.step('place an order', () => {
          runner.effect('sql', { text: 'insert 1' });
          throw new Error('\u001b[31mexpected 201\u001b[39m, got 500');
        });
      })
      .catch((error: unknown) => error);
    await runner.close();
    const meta = await collector.stop();

    expect(thrown).toBeInstanceOf(Error); // the test runner still sees the failure
    const [open, place] = meta.scenarios[0]?.steps ?? [];
    expect(open?.status).toBeUndefined();
    expect(place?.status).toBe('failed');
    expect(place?.error).toBe('expected 201, got 500');
    const { filed } = readRecording(collector.dir);
    expect(filed.find((f) => f.e.type === 'effect')?.k).toBe(1);
  });

  it('runs one scenario at a time when several processes report scenarios at once', async () => {
    const collector = await startCollector({ dir: tempDir(), root: '/repo' });
    const first = connect({
      provider: 'nunit',
      process: 'A.Tests',
      kind: 'runner',
      collector: collector.address,
    });
    const second = connect({
      provider: 'nunit',
      process: 'B.Tests',
      kind: 'runner',
      collector: collector.address,
    });
    await Promise.all([first.ready, second.ready]);

    await first.startScenario('A1');
    let secondStarted = false;
    const started = second.startScenario('B1').then(() => (secondStarted = true));
    first.startStep('a step');
    first.effect('sql', { text: 'from A' });
    await first.endStep();
    // Held back for as long as A's scenario is open.
    expect(secondStarted).toBe(false);
    await first.endScenario('passed');
    await started;
    second.startStep('b step');
    second.effect('sql', { text: 'from B' });
    await second.endStep();
    await second.endScenario('passed');

    // A process that dies inside its scenario does not hold the others back for ever.
    await first.startScenario('A2');
    const third = second.startScenario('B2');
    await first.close();
    await third;
    await second.endScenario('passed');
    await second.close();
    const meta = await collector.stop();

    expect(meta.scenarios.map((s) => `${s.title}: ${s.steps.map((step) => step.title).join(', ')}`)).toEqual([
      'A1: a step',
      'B1: b step',
      'A2: ',
      'B2: ',
    ]);
    const { filed } = readRecording(collector.dir);
    const where = (text: string) =>
      filed.filter((f) => f.e.type === 'effect' && f.e.text === text).map((f) => [f.s, f.k]);
    expect(where('from A')).toEqual([[0, 0]]);
    expect(where('from B')).toEqual([[1, 0]]);
  });

  it('carries on when a provider never answers a mark', async () => {
    const collector = await startCollector({ dir: tempDir(), root: '/repo', markTimeoutMs: 100 });
    const runner = connect({ provider: 'test', collector: collector.address });
    const stuck = connect({ provider: 'stuck', collector: collector.address });
    stuck.onMark(() => new Promise(() => undefined));
    await Promise.all([runner.ready, stuck.ready]);
    await runner.scenario('s', () => runner.step('one', () => undefined));
    await runner.close();
    const meta = await collector.stop();
    expect(meta.problems.some((p) => p.includes('did not answer a mark'))).toBe(true);
    expect(meta.scenarios[0]?.steps).toHaveLength(1);
  });
});
