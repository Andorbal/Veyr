/** Shared by e2e.mjs and bench.mjs: where things are, and how to start the fixture app. */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const here = path.dirname(fileURLToPath(import.meta.url));
export const dotnetRoot = path.resolve(here, '..');
/** The repository root: every `file` in an event is relative to this. */
export const repoRoot = path.resolve(dotnetRoot, '../..');
export const outDir = path.join(dotnetRoot, 'out');
export const unwovenDir = path.join(outDir, 'unwoven');
export const wovenDir = path.join(outDir, 'woven');
export const hookPath = path.join(dotnetRoot, 'src/Veyr.StartupHook/bin/Release/net8.0/Veyr.StartupHook.dll');
export const fixtureSource = path.join(dotnetRoot, 'fixtures/Shop.Api');

export function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Start Shop.Api from `dir` and wait until it answers.
 * `recording`: { collector, hook } adds VEYR_COLLECTOR / VEYR_ROOT and, with hook, DOTNET_STARTUP_HOOKS.
 */
export async function startApp({ dir, name, recording = null, latencyMs = 0 }) {
  const port = await freePort();
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith('VEYR_') || key === 'DOTNET_STARTUP_HOOKS') delete env[key];
  }
  env.Shop__DbPath = path.join(outDir, `${name}.db`);
  env.Shop__WarehouseLatencyMs = String(latencyMs);
  env.DOTNET_ENVIRONMENT = 'Production';
  if (recording) {
    env.VEYR_COLLECTOR = recording.collector;
    env.VEYR_ROOT = repoRoot;
    env.VEYR_PROCESS = 'api';
    env.VEYR_DEBUG = '1';
    if (recording.hook) env.DOTNET_STARTUP_HOOKS = hookPath;
    // E2E_SETTLE_MS=0 shows what the settle wait is for: check "(b) each step holds the response..." then fails.
    if (process.env.E2E_SETTLE_MS) env.VEYR_MARK_SETTLE_MS = process.env.E2E_SETTLE_MS;
  }

  const child = spawn('dotnet', ['Shop.Api.dll', '--urls', `http://127.0.0.1:${port}`], { cwd: dir, env });
  let output = '';
  child.stdout.on('data', (chunk) => (output += chunk));
  child.stderr.on('data', (chunk) => (output += chunk));
  let exited = false;
  const exit = new Promise((resolve) => child.on('exit', (code) => ((exited = true), resolve(code))));

  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 30_000;
  for (;;) {
    if (exited) throw new Error(`${name}: the app exited while starting:\n${output}`);
    if (Date.now() > deadline) throw new Error(`${name}: the app did not start in 30 s:\n${output}`);
    try {
      // Any answer means Kestrel is up. An unknown path, so no shop code runs before the first step.
      await fetch(`${base}/__ready`);
      break;
    } catch {
      await sleep(50);
    }
  }

  return {
    base,
    name,
    output: () => output,
    async stop() {
      if (!exited) child.kill('SIGTERM');
      await Promise.race([exit, sleep(5000)]);
      if (!exited) child.kill('SIGKILL');
    },
  };
}

export function requireBuilt() {
  for (const needed of [path.join(unwovenDir, 'Shop.Api.dll'), path.join(wovenDir, 'Shop.Api.dll'), hookPath]) {
    if (!fs.existsSync(needed)) throw new Error(`${needed} is missing: run recorders/dotnet/e2e/run.sh, which builds everything`);
  }
}
