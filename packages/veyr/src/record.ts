/** `veyr record`: start the collector, run the scenarios, build the page. */
import { spawn, type ChildProcess } from 'node:child_process';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildSite, type BuildSummary } from './build/build.js';
import { startCollector, type Observer } from './collector/collector.js';
import { loadConfig, sourceFilter, type ProcessConfig } from './config.js';
import { findTools, hookEnv, restore, weave } from './dotnet.js';
import { postgresRows } from './observers/postgres-rows.js';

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

export function repoRoot(cwd: string): string {
  try {
    return execFileSync('git', ['rev-parse', '--show-toplevel'], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return cwd;
  }
}

async function waitFor(url: string, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      await fetch(url, { signal: AbortSignal.timeout(2000) });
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
    try {
      process.kill(-child.pid, 'SIGTERM');
    } catch {
      child.kill('SIGTERM');
    }
    setTimeout(() => {
      try {
        if (child.pid !== undefined) process.kill(-child.pid, 'SIGKILL');
      } catch {
        /* already gone */
      }
      resolve();
    }, 4000).unref();
  });
}

export async function record(options: RecordOptions): Promise<RecordResult> {
  const log = options.log ?? ((line: string) => console.log(line));
  const { config, dir: configDir } = loadConfig(options.cwd, options.config);
  const root = repoRoot(options.cwd);
  const out = path.resolve(options.cwd, options.out ?? config.out ?? '.veyr');
  const recording = path.join(out, 'recording');
  const site = path.join(out, 'site');
  fs.rmSync(recording, { recursive: true, force: true });

  const command = options.command?.length ? options.command.join(' ') : config.steps?.run;
  if (!command && !options.drive) {
    throw new Error(
      'Nothing to run. Give the command that runs your scenarios after "--", or set steps.run in veyr.config.json.'
    );
  }

  const sources = sourceFilter(config);
  const observers: Observer[] = [];
  for (const observer of config.observers ?? []) {
    if (observer.use === 'postgres-rows') observers.push(postgresRows(observer, root));
    else throw new Error(`Unknown observer "${observer.use}". Built in: postgres-rows.`);
  }

  // .NET: checked before anything is started, so a missing build stops the run early.
  const dotnet = config.dotnet ? findTools(config.dotnet.tools, configDir) : null;

  const collector = await startCollector({ dir: recording, root, observers });
  const register = pathToFileURL(path.join(here, 'node', 'register.js')).href;
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    VEYR_COLLECTOR: collector.address,
    VEYR_ROOT: root,
    VEYR_SOURCES: JSON.stringify(sources),
    VEYR_PLAYWRIGHT: pathToFileURL(path.join(here, 'playwright', 'shim.js')).href,
    NODE_OPTIONS: [process.env.NODE_OPTIONS, `--import=${register}`].filter(Boolean).join(' '),
    ...(dotnet ? hookEnv(dotnet, process.env.DOTNET_STARTUP_HOOKS) : {}),
  };

  const started: ChildProcess[] = [];
  let woven: string[] = [];
  // Ctrl-C must not leave an application running, or its assemblies rewritten.
  const tidy = (): void => {
    for (const child of started) {
      try {
        if (child.pid !== undefined && child.exitCode === null) process.kill(-child.pid, 'SIGTERM');
      } catch {
        /* already gone */
      }
    }
    if (dotnet) restore(dotnet, woven);
    woven = [];
  };
  const interrupted = (): never => process.exit(130);
  process.once('exit', tidy);
  process.once('SIGINT', interrupted);
  process.once('SIGTERM', interrupted);

  let exitCode: number;
  try {
    if (dotnet && config.dotnet) woven = weave(dotnet, config.dotnet.weave, configDir, log);
    for (const [name, spec] of Object.entries<ProcessConfig>(config.processes ?? {})) {
      log(`veyr: starting ${name}: ${spec.run}`);
      const child = spawn(spec.run, {
        cwd: path.resolve(configDir, spec.cwd ?? '.'),
        env: { ...env, ...spec.env, VEYR_PROCESS: name },
        shell: true,
        detached: true,
        stdio: ['ignore', 'inherit', 'inherit'],
      });
      started.push(child);
      if (spec.ready && !(await waitFor(spec.ready, 60_000))) {
        throw new Error(`${name} did not answer at ${spec.ready} within 60 seconds`);
      }
    }
    for (const [name, spec] of Object.entries(config.providers ?? {})) {
      log(`veyr: starting provider ${name}: ${spec.run}`);
      const before = collector.stats().providers.length;
      const child = spawn(spec.run, {
        cwd: path.resolve(configDir, spec.cwd ?? '.'),
        // A provider is not application code: it is not recorded itself.
        env: { ...env, NODE_OPTIONS: process.env.NODE_OPTIONS ?? '', ...spec.env },
        shell: true,
        detached: true,
        stdio: ['ignore', 'inherit', 'inherit'],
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
      log(`veyr: recording: ${command}`);
      exitCode = await new Promise<number>((resolve) => {
        const child = spawn(command as string, {
          cwd: path.resolve(configDir, config.steps?.cwd ?? '.'),
          env: { ...env, ...config.steps?.env },
          shell: true,
          stdio: 'inherit',
        });
        child.on('exit', (code) => resolve(code ?? 1));
        child.on('error', () => resolve(1));
      });
    }
  } finally {
    const meta = await collector.stop().catch(() => null);
    await Promise.all(started.map(stop));
    tidy();
    process.off('exit', tidy);
    process.off('SIGINT', interrupted);
    process.off('SIGTERM', interrupted);
    if (meta && !meta.scenarios.length) {
      log('veyr: no scenario was reported. Is a step source set up? See docs/providers.md.');
    }
  }

  const summary = buildSite({
    recording,
    site,
    root,
    base: options.base ?? null,
    sources,
    mask: config.mask,
  });
  return { summary, exitCode, page: path.join(site, 'index.html') };
}
