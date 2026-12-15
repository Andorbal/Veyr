/**
 * .NET: rewrite the built assemblies before a recording and put them back
 * after. The rewriting is done by Veyr.Weaver (recorders/dotnet); this file
 * finds it, runs it, and makes sure the originals come back.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { globToRegExp } from './glob.js';

export interface DotnetConfig {
  /**
   * The assemblies of your own code, as built: globs relative to the config
   * file. Each needs its .pdb beside it. Example: "src/Shop.Api/bin/Debug/net8.0/Shop.*.dll"
   */
  weave: string[];
  /** Where the .NET recorder was built. Default: recorders/dotnet in the Veyr checkout. */
  tools?: string;
}

export interface DotnetTools {
  weaver: string;
  /** The assembly named in DOTNET_STARTUP_HOOKS: reports requests and SQL. */
  hook: string;
}

const BACKUP = '.veyr-orig';

function built(tools: string, project: string): string | null {
  const release = path.join(tools, 'src', project, 'bin', 'Release');
  try {
    for (const framework of fs.readdirSync(release).sort().reverse()) {
      const file = path.join(release, framework, `${project}.dll`);
      if (fs.existsSync(file)) return file;
    }
  } catch {
    /* not built */
  }
  return null;
}

export function findTools(configured: string | undefined, configDir: string): DotnetTools {
  const tools = configured
    ? path.resolve(configDir, configured)
    : (process.env.VEYR_DOTNET_TOOLS ?? path.resolve(__dirname, '..', '..', '..', 'recorders', 'dotnet'));
  const weaver = built(tools, 'Veyr.Weaver');
  const hook = built(tools, 'Veyr.StartupHook');
  if (!weaver || !hook) {
    throw new Error(
      `The .NET recorder is not built (looked in ${tools}). Build it once with:\n` +
        `  dotnet build -c Release ${path.join(tools, 'src', 'Veyr.Weaver')}\n` +
        `  dotnet build -c Release ${path.join(tools, 'src', 'Veyr.StartupHook')}`
    );
  }
  return { weaver, hook };
}

/** The files a glob names. `*`, `?` and `{a,b}` within a segment; `**` for any depth. */
export function expand(pattern: string, dir: string): string[] {
  const segments = path.resolve(dir, pattern).split(path.sep);
  let found = [segments[0] === '' ? path.sep : `${segments[0]}${path.sep}`];
  for (const [index, segment] of segments.slice(1).entries()) {
    const last = index === segments.length - 2;
    const next: string[] = [];
    for (const base of found) {
      if (segment === '**') {
        const walk = (folder: string): void => {
          next.push(folder);
          for (const entry of safeList(folder)) if (entry.isDirectory()) walk(path.join(folder, entry.name));
        };
        walk(base);
      } else if (/[*?{]/.test(segment)) {
        const matches = globToRegExp(segment);
        for (const entry of safeList(base)) {
          if (matches.test(entry.name) && (last ? entry.isFile() : entry.isDirectory())) {
            next.push(path.join(base, entry.name));
          }
        }
      } else {
        const file = path.join(base, segment);
        if (fs.existsSync(file)) next.push(file);
      }
    }
    found = next;
  }
  return found.filter((file) => fs.statSync(file).isFile()).sort();
}

function safeList(folder: string): fs.Dirent[] {
  try {
    return fs.readdirSync(folder, { withFileTypes: true });
  } catch {
    return [];
  }
}

function run(tools: DotnetTools, args: string[]): { ok: boolean; output: string } {
  try {
    const output = execFileSync('dotnet', [tools.weaver, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { ok: true, output: output.trim() };
  } catch (error) {
    const failed = error as { stderr?: string; stdout?: string; message: string };
    return { ok: false, output: (failed.stderr || failed.stdout || failed.message).trim() };
  }
}

/** Put the originals back. Safe to call for an assembly that was never woven. */
export function restore(tools: DotnetTools, assemblies: string[]): void {
  for (const assembly of assemblies) {
    if (fs.existsSync(assembly + BACKUP)) run(tools, [assembly, '--restore']);
  }
}

/**
 * Weave every assembly the patterns name. Returns the ones that were woven:
 * exactly the list to hand to `restore`.
 */
export function weave(
  tools: DotnetTools,
  patterns: string[],
  configDir: string,
  log: (line: string) => void
): string[] {
  const assemblies = new Set<string>();
  for (const pattern of patterns) {
    const files = expand(pattern, configDir).filter(
      (file) => file.endsWith('.dll') && path.basename(file) !== 'Veyr.Recorder.dll'
    );
    if (!files.length) {
      throw new Error(
        `dotnet.weave: "${pattern}" names no assembly. Build the project first (dotnet build), and give the path of the built .dll files.`
      );
    }
    for (const file of files) assemblies.add(file);
  }
  const all = [...assemblies];
  // A recording that was killed leaves woven assemblies behind: start from the originals.
  restore(tools, all);
  const woven: string[] = [];
  const tests: string[] = [];
  for (const assembly of all) {
    const result = run(tools, [assembly]);
    if (!result.ok) {
      log(`veyr: ${path.basename(assembly)} is not recorded: ${result.output.split('\n').pop() ?? ''}`);
      continue;
    }
    woven.push(assembly);
    // The weaver says so when an assembly holds tests that will report the steps.
    const said = testsSaid(result.output);
    if (said) tests.push(`veyr: ${path.basename(assembly)}: ${said}`);
  }
  if (!woven.length) {
    restore(tools, all);
    throw new Error('dotnet.weave: no assembly could be woven, so there would be nothing to show.');
  }
  log(
    `veyr: recording ${woven.length} .NET ${woven.length === 1 ? 'assembly' : 'assemblies'}: ${woven.map((file) => path.basename(file)).join(', ')}`
  );
  for (const line of tests) log(line);
  return woven;
}

/**
 * What the weaver printed about tests in an assembly, as one line, or null:
 * "NUnit 4.6.0 tests: each test is a step, each fixture a scenario; 1 [Parallelizable] … removed …".
 */
export function testsSaid(output: string): string | null {
  const lines = output
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => /^NUnit \S+ tests:/.test(line) || /\[Parallelizable\].* removed/.test(line));
  return lines.length ? lines.join('; ') : null;
}

/** The environment a .NET process needs to report requests and SQL. */
export function hookEnv(tools: DotnetTools, existing: string | undefined): Record<string, string> {
  return { DOTNET_STARTUP_HOOKS: [existing, tools.hook].filter(Boolean).join(path.delimiter) };
}
