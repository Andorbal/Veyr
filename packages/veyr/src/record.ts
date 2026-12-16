/** `veyr record`: start the collector, run the scenarios, build the page. */
import { spawn, type ChildProcess } from 'node:child_process';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildSite, type BuildSummary } from './build/build.js';
import { resolveBase } from './build/git.js';
import { startCollector, type Observer } from './collector/collector.js';
import { loadConfig, sourceFilter, type ProcessConfig } from './config.js';
import { prepareTests, type Command } from './dotnet-tests.js';
import { findTools, hookEnv, restore, weave } from './dotnet.js';
import { postgresRows } from './observers/postgres-rows.js';
import { killTree, startTree } from './processes.js';

export interface RecordOptions {
  cwd: string;
  config?: string;
  base?: string | null;
  out?: string;
  /** The command that runs the scenarios, overriding the config's `steps.run`. */
  command?: string[];
  /**
   * Runs the scenarios in place of a command: called with the environment a
   * command would have been given, resolves with an exit code.
   */
  drive?: (env: NodeJS.ProcessEnv) => Promise<number>;
  log?: (line: string) => void;
}

export interface RecordResult {
  summary: BuildSummary;
  /** Exit code of the command that ran the scenarios. */
  exitCode: number;
  page: string;
}

const here = __dirname;

/**
 * The repository's top folder, as git names it. When git cannot read the repository (a worktree
 * whose `.git` file names a path this machine does not have, a folder git calls unsafe), the
 * nearest folder above cwd that holds a `.git` entry, with a warning that carries git's own words:
 * the root decides which recorded files count as the project's, so falling back to cwd in silence
 * records nothing.
 */
export function repoRoot(cwd: string, warn: (line: string) => void = (line) => console.error(line)): string {
  try {
    const top = execFileSync('git', ['rev-parse', '--show-toplevel'], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
    // Git answers with forward slashes on every system; paths are compared in the system's own form.
    return path.resolve(top);
  } catch (error) {
    const said = String((error as { stderr?: unknown }).stderr ?? '').trim() || (error as Error).message;
    let dir = path.resolve(cwd);
    while (!fs.existsSync(path.join(dir, '.git')) && path.dirname(dir) !== dir) dir = path.dirname(dir);
    const found = fs.existsSync(path.join(dir, '.git'));
    const root = found ? dir : path.resolve(cwd);
    warn(
      `veyr: git cannot read the repository here: ${said.split('\n')[0]}\n` +
        `veyr: using ${root} as the repository root${found ? ' (it holds .git)' : ''}; ` +
        'without git, changed lines cannot be shown. See "git cannot read the repository" in docs/using-veyr.md.'
    );
    return root;
  }
}

/** How long a process has to answer at its "ready" URL, unless its config says otherwise. */
const READY_SECONDS = 60;
const READY_ATTEMPT_MS = 10_000;

/** True once the URL answers at all: any status counts, since only "is it up" is asked. */
async function waitFor(url: string, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      // Long enough for the first page of a cold site, short enough to ask again if one attempt hangs.
      await fetch(url, { signal: AbortSignal.timeout(READY_ATTEMPT_MS) });
      return true;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
  }
  return false;
}

function stop(child: ChildProcess): Promise<void> {
  return new Promise((resolve) => {
    if (child.exitCode !== null || child.pid === undefined) return resolve();
    child.once('exit', () => resolve());
    killTree(child);
    setTimeout(() => {
      killTree(child, 'SIGKILL');
      resolve();
    }, 4000).unref();
  });
}

/** Run one command of the scenarios, a shell command or a program with its arguments; resolve with its exit code. */
function runStep(
  step: Command | string,
  cwd: string,
  env: NodeJS.ProcessEnv,
  log: (line: string) => void
): Promise<number> {
  const shown =
    typeof step === 'string'
      ? step
      : [step.file, ...step.args.map((arg) => (/[\s"|&<>]/.test(arg) ? `"${arg}"` : arg))].join(' ');
  log(`veyr: recording: ${shown}`);
  return new Promise<number>((resolve) => {
    const child =
      typeof step === 'string'
        ? spawn(step, { cwd, env, shell: true, stdio: 'inherit' })
        : spawn(step.file, step.args, { cwd: step.cwd, env, stdio: 'inherit' });
    child.on('exit', (code) => resolve(code ?? 1));
    child.on('error', () => resolve(1));
  });
}

export async function record(options: RecordOptions): Promise<RecordResult> {
  const log = options.log ?? ((line: string) => console.log(line));
  const { config, dir: configDir } = loadConfig(options.cwd, options.config);
  const root = repoRoot(options.cwd, log);
  // Before anything runs: a base git cannot find would otherwise fail only after the whole recording.
  const base = options.base ? resolveBase(root, options.base) : null;
  if (base && base !== options.base) log(`veyr: --base ${options.base}: comparing with ${base}`);
  const out = path.resolve(options.cwd, options.out ?? config.out ?? '.veyr');
  const recording = path.join(out, 'recording');
  const site = path.join(out, 'site');
  fs.rmSync(recording, { recursive: true, force: true });

  // The commands that run the scenarios, in order: from "--", else steps.run, else the test projects'.
  const given = options.command?.length ? [options.command.join(' ')] : [config.steps?.run ?? []].flat();
  const tests = config.dotnet?.tests ?? [];
  if (!given.length && !tests.length && !options.drive) {
    throw new Error(
      'Nothing to run. Give the command that runs your scenarios after "--", set steps.run in veyr.config.json, ' +
        'or name .NET test projects in dotnet.tests.'
    );
  }

  const sources = sourceFilter(config);
  const observers: Observer[] = [];
  for (const observer of config.observers ?? []) {
    if (observer.use === 'postgres-rows') observers.push(postgresRows(observer, root));
    else throw new Error(`Unknown observer "${observer.use}". Built in: postgres-rows.`);
  }

  // .NET: before anything is started, so a build that fails stops the run early. The recorder's own
  // tools are built when they are missing or older than their sources; then the test projects.
  const dotnet = config.dotnet ? findTools(config.dotnet.tools, configDir, log) : null;
  const prepared = tests.length
    ? prepareTests(tests, configDir, config.dotnet?.configuration ?? 'Debug', log)
    : { assemblies: [], commands: [] as Command[] };
  const steps: (Command | string)[] = given.length ? given : prepared.commands;

  const collector = await startCollector({ dir: recording, root, observers });
  // Preloaded with --require, not --import: --import makes Node run even a CommonJS entry point
  // through its ES module loader, where a test runner's own require hooks (the ones that compile
  // TypeScript on the fly in a CommonJS project) are never reached. Forward slashes and quotes,
  // so that a Windows path, or one with a space in it, survives NODE_OPTIONS.
  const register = `"${path.join(here, 'node', 'register.js').split(path.sep).join('/')}"`;
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    VEYR_COLLECTOR: collector.address,
    VEYR_ROOT: root,
    VEYR_SOURCES: JSON.stringify(sources),
    VEYR_PLAYWRIGHT: pathToFileURL(path.join(here, 'playwright', 'shim.js')).href,
    NODE_OPTIONS: [process.env.NODE_OPTIONS, `--require=${register}`].filter(Boolean).join(' '),
    ...(dotnet ? hookEnv(dotnet, process.env.DOTNET_STARTUP_HOOKS) : {}),
  };

  const started: ChildProcess[] = [];
  let woven: string[] = [];
  // Ctrl-C must not leave an application running, or its assemblies rewritten.
  const tidy = (): void => {
    for (const child of started) killTree(child);
    if (dotnet) restore(dotnet, woven);
    woven = [];
  };
  const interrupted = (): never => process.exit(130);
  process.once('exit', tidy);
  process.once('SIGINT', interrupted);
  process.once('SIGTERM', interrupted);

  let exitCode: number;
  try {
    if (dotnet && config.dotnet) {
      woven = weave(dotnet, config.dotnet.weave ?? [], prepared.assemblies, configDir, log, root);
    }
    for (const [name, spec] of Object.entries<ProcessConfig>(config.processes ?? {})) {
      log(`veyr: starting ${name}: ${spec.run}`);
      const child = startTree(spec.run, path.resolve(configDir, spec.cwd ?? '.'), {
        ...env,
        ...spec.env,
        VEYR_PROCESS: name,
      });
      started.push(child);
      const seconds = spec.readyTimeout ?? READY_SECONDS;
      if (spec.ready && !(await waitFor(spec.ready, seconds * 1000))) {
        throw new Error(
          `${name} did not answer at ${spec.ready} within ${seconds} seconds. ` +
            `A slow start can be given longer: "readyTimeout" (seconds) beside "ready" in the config`
        );
      }
    }
    for (const [name, spec] of Object.entries(config.providers ?? {})) {
      log(`veyr: starting provider ${name}: ${spec.run}`);
      const before = collector.stats().providers.length;
      // A provider is not application code: it is not recorded itself.
      const child = startTree(spec.run, path.resolve(configDir, spec.cwd ?? '.'), {
        ...env,
        NODE_OPTIONS: process.env.NODE_OPTIONS ?? '',
        ...spec.env,
      });
      started.push(child);
      const deadline = Date.now() + 10_000;
      while (collector.stats().providers.length === before && Date.now() < deadline) {
        if (child.exitCode !== null) break;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      if (collector.stats().providers.length === before) {
        throw new Error(
          `provider ${name} did not connect within 10 seconds. Try: veyr provider check -- ${spec.run}`
        );
      }
    }
    if (options.drive) {
      exitCode = await options.drive(env);
    } else {
      // Every command runs, even after one fails: each test project is its own part of the page.
      exitCode = 0;
      for (const step of steps) {
        const code = await runStep(
          step,
          path.resolve(configDir, config.steps?.cwd ?? '.'),
          {
            ...env,
            ...config.steps?.env,
          },
          log
        );
        if (exitCode === 0) exitCode = code;
      }
    }
  } finally {
    const meta = await collector.stop().catch(() => null);
    await Promise.all(started.map(stop));
    tidy();
    process.off('exit', tidy);
    process.off('SIGINT', interrupted);
    process.off('SIGTERM', interrupted);
    if (meta && !meta.scenarios.length) {
      log(
        'veyr: no scenario was reported. Is a step source set up? Playwright tests, NUnit test projects in ' +
          'dotnet.tests (or test assemblies in dotnet.weave), or a script written with @veyr/sdk. See docs/using-veyr.md.'
      );
    }
  }

  const summary = buildSite({
    recording,
    site,
    root,
    base,
    sources,
    mask: config.mask,
  });
  return { summary, exitCode, page: path.join(site, 'index.html') };
}
