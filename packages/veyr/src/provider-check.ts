/**
 * `veyr provider check`: run one provider against a real collector and say,
 * in the provider author's terms, what arrived and what was wrong with it.
 *
 * A provider that reports scenarios itself (a step source) is simply run. Any
 * other provider is given a small session to answer: one scenario, a few
 * steps, each ended with a `mark` the provider has to answer.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { connect } from '@veyr/sdk';
import { readRecording, startCollector, type Filed, type ProviderStats } from './collector/collector.js';
import { DEFAULT_SOURCES } from './glob.js';

export interface CheckOptions {
  cwd: string;
  root: string;
  /** The command that starts the provider. */
  command: string;
  /** How many steps to drive when the provider is not a step source. */
  steps?: number;
  /** A command to run inside each driven step, to give the provider something to see. */
  during?: string;
  /** How long to wait for the provider to connect. */
  helloTimeoutMs?: number;
  log?: (line: string) => void;
}

export interface CheckResult {
  ok: boolean;
  lines: string[];
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function run(command: string, cwd: string, env: NodeJS.ProcessEnv): ChildProcess {
  return spawn(command, { cwd, env, shell: true, detached: true, stdio: ['ignore', 'inherit', 'inherit'] });
}

function kill(child: ChildProcess): void {
  if (child.exitCode !== null || child.pid === undefined) return;
  try {
    process.kill(-child.pid, 'SIGTERM');
  } catch {
    child.kill('SIGTERM');
  }
}

/** Things that fit the format but will not show up the way the author expects. */
function advise(filed: Filed[], index: number, root: string): string[] {
  const advice: string[] = [];
  const own = filed.filter((f) => f.p === index).map((f) => f.e);
  const missing = new Map<string, number>();
  const callIds = new Set<string>();
  let orphans = 0;
  for (const event of own) {
    if (event.type === 'call' || event.type === 'request.out' || event.type === 'request.in') {
      callIds.add(event.id);
    }
    if (event.type === 'effect' && event.id) callIds.add(event.id);
  }
  for (const event of own) {
    if (event.type === 'call' || event.type === 'lines' || event.type === 'source') {
      if (!fs.existsSync(path.join(root, event.file))) {
        missing.set(event.file, (missing.get(event.file) ?? 0) + 1);
      }
    }
    if ((event.type === 'call' || event.type === 'effect' || event.type === 'request.out') && event.parent) {
      if (!callIds.has(event.parent)) orphans++;
    }
  }
  for (const [file, count] of [...missing].slice(0, 5)) {
    advice.push(
      `"${file}" is named by ${count} ${count === 1 ? 'event' : 'events'} but is not a file under ${root}. Paths must be relative to the repository root, with forward slashes.`
    );
  }
  if (missing.size > 5) advice.push(`…and ${missing.size - 5} more files that do not exist.`);
  if (orphans) {
    advice.push(
      `${orphans} ${orphans === 1 ? 'event names' : 'events name'} a "parent" this provider never sent. A parent is the "id" of an earlier call, request or effect from the same provider.`
    );
  }
  const ran = new Set(own.filter((e) => e.type === 'lines').map((e) => (e as { file: string }).file));
  const known = new Set(own.filter((e) => e.type === 'source').map((e) => (e as { file: string }).file));
  const unknown = [...ran].filter((file) => !known.has(file));
  if (unknown.length) {
    advice.push(
      `"lines" was sent for ${unknown.length} ${unknown.length === 1 ? 'file' : 'files'} with no "source" event (first: ${unknown[0]}). Without "source", Veyr cannot tell which changed lines never ran.`
    );
  }
  return advice;
}

export async function checkProvider(options: CheckOptions): Promise<CheckResult> {
  const log = options.log ?? ((line: string) => console.log(line));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'veyr-check-'));
  const collector = await startCollector({ dir, root: options.root, markTimeoutMs: 3000 });
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    VEYR_COLLECTOR: collector.address,
    VEYR_ROOT: options.root,
    VEYR_SOURCES: JSON.stringify(DEFAULT_SOURCES),
  };
  const lines: string[] = [];
  let ok = true;
  const good = (text: string): void => void lines.push(`  ok    ${text}`);
  const bad = (text: string): void => {
    ok = false;
    lines.push(`  FAIL  ${text}`);
  };
  const note = (text: string): void => void lines.push(`  note  ${text}`);

  log(`veyr: starting the provider: ${options.command}`);
  const child = run(options.command, options.cwd, env);
  let exited = false;
  child.on('exit', () => (exited = true));
  let drove = false;
  try {
    const deadline = Date.now() + (options.helloTimeoutMs ?? 10_000);
    while (!collector.stats().providers.length && !exited && Date.now() < deadline) await wait(50);
    if (!collector.stats().providers.length) {
      bad(
        exited
          ? 'The command exited without connecting. A provider connects to the address in VEYR_COLLECTOR and sends {"type":"hello",…} first.'
          : 'Nothing connected within 10 seconds. A provider connects to the address in VEYR_COLLECTOR and sends {"type":"hello",…} first.'
      );
    } else {
      // A step source starts a scenario by itself, soon after connecting.
      const settle = Date.now() + 1500;
      while (!collector.stats().scenarios && !exited && Date.now() < settle) await wait(50);
      if (!collector.stats().scenarios && !exited) {
        drove = true;
        const steps = options.steps ?? 2;
        log(`veyr: it reports no scenarios, so driving one with ${steps} steps`);
        process.env.VEYR_COLLECTOR = collector.address;
        const driver = connect({ provider: 'veyr-check', process: 'check', kind: 'runner' });
        await driver.ready;
        await driver.startScenario('provider check');
        for (let i = 1; i <= steps; i++) {
          driver.startStep(`step ${i}`);
          if (options.during) {
            await new Promise<void>((resolve) => {
              const during = spawn(options.during as string, {
                cwd: options.cwd,
                env,
                shell: true,
                stdio: 'inherit',
              });
              during.on('exit', () => resolve());
              during.on('error', () => resolve());
            });
          } else await wait(300);
          await driver.endStep();
        }
        await driver.endScenario('passed');
        await driver.close();
      } else if (!exited) {
        // A step source: let it finish its run.
        const limit = Date.now() + 120_000;
        while (!exited && Date.now() < limit) await wait(100);
      }
    }
  } finally {
    const stats = collector.stats();
    const meta = await collector.stop();
    kill(child);
    const { filed } = readRecording(dir);
    const report = (who: ProviderStats, index: number): void => {
      if (who.provider === 'veyr-check') return;
      lines.push('', `Provider "${who.provider}" (process "${who.process}", kind ${who.kind})`);
      good('connected and said hello');
      const own = filed.filter((f) => f.p === index);
      const counts = new Map<string, number>();
      for (const f of own) counts.set(f.e.type, (counts.get(f.e.type) ?? 0) + 1);
      const summary = [...counts].map(([type, n]) => `${type} ${n}`).join(', ');
      if (own.length) good(`${own.length} events were filed: ${summary}`);
      else if (!meta.scenarios.length || drove)
        note('no events were filed from it (beyond scenario and step boundaries)');
      if (who.refused)
        bad(`${who.refused} ${who.refused === 1 ? 'event was' : 'events were'} refused (listed below)`);
      if (who.marksAsked) {
        if (who.marksAnswered === who.marksAsked) {
          good(`answered ${who.marksAnswered} of ${who.marksAsked} marks (slowest ${who.slowestMarkMs} ms)`);
        } else {
          bad(
            `answered ${who.marksAnswered} of ${who.marksAsked} marks. On {"type":"mark","step":n}, send what you hold, then {"type":"marked","step":n}. Until then every step waits.`
          );
        }
      }
      for (const text of advise(filed, index, options.root)) {
        ok = false;
        lines.push(`  FAIL  ${text}`);
      }
    };
    stats.providers.forEach(report);
    if (meta.problems.length) {
      lines.push('', 'Refused or out of place:');
      for (const problem of meta.problems) lines.push(`  - ${problem}`);
      ok = false;
    }
    lines.push('', 'What a page would show:');
    if (!meta.scenarios.length) lines.push('  nothing: no scenario was reported');
    meta.scenarios.forEach((scenario, s) => {
      lines.push(`  scenario "${scenario.title}"${scenario.status ? ` (${scenario.status})` : ''}`);
      scenario.steps.forEach((step, k) => {
        const counts = new Map<string, number>();
        for (const f of filed) {
          if (f.s === s && f.k === k) counts.set(f.e.type, (counts.get(f.e.type) ?? 0) + 1);
        }
        const what = [...counts].map(([type, n]) => `${type} ${n}`).join(', ') || 'nothing';
        lines.push(`    step "${step.title}": ${what}`);
      });
    });
    fs.rmSync(dir, { recursive: true, force: true });
  }
  lines.push('', ok ? 'The provider follows the format.' : 'The provider needs the fixes marked FAIL above.');
  return { ok, lines };
}
