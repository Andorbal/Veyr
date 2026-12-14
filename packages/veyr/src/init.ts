/** `veyr init`: look at a project and write a first veyr.config.json for it. */
import fs from 'node:fs';
import path from 'node:path';
import type { VeyrConfig } from './config.js';

export interface Suggestion {
  config: VeyrConfig;
  /** What was found, and what the person may want to add by hand. */
  notes: string[];
}

const PLAYWRIGHT_CONFIGS = ['playwright.config.ts', 'playwright.config.js', 'playwright.config.mjs'];

function readJson(file: string): Record<string, unknown> | null {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function dependencies(manifest: Record<string, unknown> | null): Set<string> {
  const names = new Set<string>();
  for (const key of ['dependencies', 'devDependencies']) {
    for (const name of Object.keys((manifest?.[key] as Record<string, string> | undefined) ?? {})) {
      names.add(name);
    }
  }
  return names;
}

/** Work out a starting config from what is on disk. Reads only; writes nothing. */
export function suggest(cwd: string): Suggestion {
  const notes: string[] = [];
  const config: VeyrConfig = {};
  const manifest = readJson(path.join(cwd, 'package.json'));
  const deps = dependencies(manifest);
  const runner = fs.existsSync(path.join(cwd, 'pnpm-lock.yaml'))
    ? 'pnpm exec'
    : fs.existsSync(path.join(cwd, 'yarn.lock'))
      ? 'yarn'
      : 'npx';

  let playwright: string | null = null;
  for (const dir of ['.', 'e2e', 'tests', 'test']) {
    for (const name of PLAYWRIGHT_CONFIGS) {
      if (!playwright && fs.existsSync(path.join(cwd, dir, name))) playwright = path.posix.join(dir, name);
    }
  }
  if (playwright) {
    const where = playwright.includes('/') ? ` --config ${playwright}` : '';
    const bdd = deps.has('playwright-bdd') ? `${runner} bddgen${where} && ` : '';
    config.steps = { run: `${bdd}${runner} playwright test${where} --workers 1` };
    notes.push(`Found ${playwright}: its tests will be the scenarios.`);
    if (bdd) notes.push('Found playwright-bdd: steps will point at your .feature files.');
    notes.push(
      'Record a few tests at a time, for example: veyr record -- ' +
        `${runner} playwright test${where} --workers 1 <file or title>`
    );
  } else {
    notes.push(
      'No Playwright config found. Set "steps.run" to the command that runs your scenarios, or use ' +
        '"veyr explore <url>" to click through the application yourself. docs/providers.md shows how ' +
        'to report scenarios from another test runner.'
    );
  }

  const workspaces = ['packages', 'apps', 'services'].filter((dir) => {
    try {
      return fs
        .readdirSync(path.join(cwd, dir), { withFileTypes: true })
        .some((entry) => entry.isDirectory() && fs.existsSync(path.join(cwd, dir, entry.name, 'src')));
    } catch {
      return false;
    }
  });
  if (workspaces.length) {
    notes.push(
      `Found source folders under ${workspaces.join(', ')}: the default "sources" already cover them.`
    );
  } else if (!fs.existsSync(path.join(cwd, 'src')) && !fs.existsSync(path.join(cwd, 'app'))) {
    notes.push(
      'No src/ or app/ folder here. Set "sources.include" to where your application code is, for example ["server/**"].'
    );
  }

  const usesPostgres =
    deps.has('pg') ||
    workspaces.some((dir) =>
      fs
        .readdirSync(path.join(cwd, dir))
        .some((name) => dependencies(readJson(path.join(cwd, dir, name, 'package.json'))).has('pg'))
    );
  if (usesPostgres) {
    notes.push(
      'This project uses PostgreSQL. To see the rows each step changed, add to the config (a test database only):\n' +
        '    "observers": [{ "use": "postgres-rows", "connection": "env:DATABASE_URL" }]'
    );
  }
  const dotnet = [cwd, ...['src', 'apps', 'services'].map((dir) => path.join(cwd, dir))].some((dir) => {
    try {
      return fs
        .readdirSync(dir, { recursive: true })
        .some(
          (name) =>
            /\.(csproj|sln|slnx)$/.test(String(name)) &&
            !/(^|[\\/])(bin|obj|node_modules)[\\/]/.test(String(name))
        );
    } catch {
      return false;
    }
  });
  if (dotnet) {
    notes.push(
      'Found a .NET project. To record it, build it and name its assemblies (README, ".NET"):\n' +
        '    "dotnet": { "weave": ["src/YourApp/bin/Debug/net8.0/YourApp*.dll"] }'
    );
  }
  return { config, notes };
}

export function init(cwd: string): { file: string; written: boolean; notes: string[] } {
  const file = path.join(cwd, 'veyr.config.json');
  if (fs.existsSync(file)) {
    return { file, written: false, notes: [`${file} already exists; it was left as it is.`] };
  }
  const { config, notes } = suggest(cwd);
  fs.writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`);
  const ignore = path.join(cwd, '.gitignore');
  if (fs.existsSync(ignore) && !/^\.veyr\/?$/m.test(fs.readFileSync(ignore, 'utf8'))) {
    notes.push('Add ".veyr/" to .gitignore: recordings and pages go there.');
  }
  return { file, written: true, notes };
}
