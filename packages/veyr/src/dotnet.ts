/**
 * .NET: rewrite the built assemblies before a recording and put them back
 * after. The rewriting is done by Veyr.Weaver (recorders/dotnet); this file
 * finds it, runs it, and makes sure the originals come back.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DotnetTest } from './dotnet-tests.js';
import { globToRegExp } from './glob.js';

export interface DotnetConfig {
  /**
   * Test projects to build, record and run: Veyr finds what to weave from
   * each one's project references, and runs `dotnet test` on each in turn.
   */
  tests?: DotnetTest[];
  /** The build configuration for `tests`. Default: Debug. */
  configuration?: string;
  /**
   * More assemblies of your own code, as built: globs relative to the config
   * file. Each needs its .pdb beside it. Example: "src/Shop.Api/bin/Debug/net8.0/Shop.*.dll"
   */
  weave?: string[];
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

/** The newest source file of the .NET tools, in milliseconds; 0 when there are no sources here. */
function newestSource(tools: string): number {
  let newest = 0;
  const walk = (folder: string): void => {
    for (const entry of safeList(folder)) {
      const full = path.join(folder, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== 'bin' && entry.name !== 'obj') walk(full);
      } else if (/\.(cs|csproj|props|targets)$/.test(entry.name)) {
        newest = Math.max(newest, fs.statSync(full).mtimeMs);
      }
    }
  };
  for (const project of ['Veyr.Recorder', 'Veyr.Weaver', 'Veyr.StartupHook'])
    walk(path.join(tools, 'src', project));
  return newest;
}

/**
 * The weaver and the startup hook, built in Release. When they are not built,
 * or a source file is newer than either, they are built here first: a
 * recording never runs with a recorder older than its code.
 */
export function findTools(
  configured: string | undefined,
  configDir: string,
  log?: (line: string) => void
): DotnetTools {
  const tools = configured
    ? path.resolve(configDir, configured)
    : (process.env.VEYR_DOTNET_TOOLS ?? path.resolve(__dirname, '..', '..', '..', 'recorders', 'dotnet'));
  const found = (): DotnetTools | null => {
    const weaver = built(tools, 'Veyr.Weaver');
    const hook = built(tools, 'Veyr.StartupHook');
    return weaver && hook ? { weaver, hook } : null;
  };
  const current = found();
  const sources = newestSource(tools);
  // When Veyr last built them. Not the assemblies' own times: a build leaves an output it did not change
  // as it was (the startup hook, after a change to the weaver only), which would look stale for ever.
  const stamp = path.join(tools, 'src', 'Veyr.Weaver', 'bin', 'Release', '.veyr-built');
  const builtAt = (tools: DotnetTools): number =>
    fs.existsSync(stamp)
      ? fs.statSync(stamp).mtimeMs
      : Math.min(fs.statSync(tools.weaver).mtimeMs, fs.statSync(tools.hook).mtimeMs);
  const stale = current !== null && sources > builtAt(current);
  if (current && !stale) return current;
  if (!sources) {
    if (current) return current;
    throw new Error(`The .NET recorder is not built, and its sources are not in ${tools} to build it from.`);
  }
  (log ?? console.log)(
    `veyr: ${current ? 'the .NET recorder is older than its sources: building it again' : 'building the .NET recorder, once'} (dotnet build -c Release)`
  );
  for (const project of ['Veyr.Weaver', 'Veyr.StartupHook']) {
    const result = spawnSync(
      'dotnet',
      ['build', '-c', 'Release', '-nologo', path.join(tools, 'src', project)],
      {
        encoding: 'utf8',
      }
    );
    if (result.error)
      throw new Error(
        `Could not run dotnet to build the .NET recorder (${result.error.message}). Install the .NET 10 SDK.`
      );
    if (result.status !== 0) {
      throw new Error(
        `Building ${project} failed:\n${`${result.stdout}\n${result.stderr}`.trim().split(/\r?\n/).slice(-20).join('\n')}`
      );
    }
  }
  const now = found();
  if (!now) throw new Error(`The .NET recorder was built, and still not found in ${tools}.`);
  fs.writeFileSync(stamp, `${new Date().toISOString()}\n`);
  return now;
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

/** One assembly's part of a batch run: whether it was woven (or restored), and what the weaver said. */
export interface BatchResult {
  path: string;
  ok: boolean;
  output: string;
}

/**
 * The weaver's batch output, split by assembly. Each assembly's lines end with
 * "##veyr ok <path>" or "##veyr failed <path>".
 */
export function parseBatch(output: string): BatchResult[] {
  const results: BatchResult[] = [];
  let lines: string[] = [];
  for (const line of output.split(/\r?\n/)) {
    const end = /^##veyr (ok|failed) (.+)$/.exec(line);
    const [, status, file] = end ?? [];
    if (!status || !file) {
      lines.push(line);
      continue;
    }
    results.push({ path: file, ok: status === 'ok', output: lines.join('\n').trim() });
    lines = [];
  }
  return results;
}

/**
 * Run the weaver once over many assemblies: a solution with twenty test
 * projects has hundreds of DLLs to weave, and one .NET start each would cost
 * minutes. The list goes in a file, so no command line grows too long.
 */
function batch(tools: DotnetTools, assemblies: string[], restoring: boolean, root?: string): BatchResult[] {
  if (!assemblies.length) return [];
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'veyr-weave-'));
  const list = path.join(folder, 'assemblies.txt');
  fs.writeFileSync(list, assemblies.join('\n') + '\n');
  let output: string;
  try {
    output = execFileSync(
      'dotnet',
      [tools.weaver, '--batch', list, ...(restoring ? ['--restore'] : []), ...(root ? ['--root', root] : [])],
      {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        maxBuffer: 256 * 1024 * 1024,
      }
    );
  } catch (error) {
    const failed = error as { stderr?: string; stdout?: string; message: string };
    const said = (failed.stderr || failed.stdout || failed.message).trim();
    return assemblies.map((file) => ({ path: file, ok: false, output: said }));
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
  const results = parseBatch(output);
  const answered = new Set(results.map((result) => path.resolve(result.path)));
  for (const file of assemblies) {
    if (!answered.has(path.resolve(file))) {
      results.push({ path: file, ok: false, output: 'the weaver stopped before it reached this assembly' });
    }
  }
  return results;
}

/** Put the originals back. Safe to call for an assembly that was never woven. */
export function restore(tools: DotnetTools, assemblies: string[]): void {
  batch(
    tools,
    assemblies.filter((assembly) => fs.existsSync(assembly + BACKUP)),
    true
  );
}

/**
 * Weave every assembly the patterns name. Returns the ones that were woven:
 * exactly the list to hand to `restore`.
 */
export function weave(
  tools: DotnetTools,
  patterns: string[],
  files: string[],
  configDir: string,
  log: (line: string) => void,
  root?: string
): string[] {
  const assemblies = new Set<string>(files.map((file) => path.resolve(file)));
  const empty: string[] = [];
  for (const pattern of patterns) {
    const matched = expand(pattern, configDir).filter(
      (file) => file.endsWith('.dll') && path.basename(file) !== 'Veyr.Recorder.dll'
    );
    if (!matched.length) empty.push(pattern);
    for (const file of matched) assemblies.add(path.resolve(file));
  }
  // A list of every assembly in a solution names some that a given test project does not have: fine,
  // as long as something is left to record.
  for (const pattern of empty) log(`veyr: dotnet.weave: "${pattern}" names no built assembly; skipped`);
  if (!assemblies.size) {
    throw new Error(
      'dotnet: there is no assembly to record. Name test projects in dotnet.tests, or build the project and give the built .dll files in dotnet.weave.'
    );
  }
  const all = [...assemblies];
  // A recording that was killed leaves woven assemblies behind: start from the originals.
  restore(tools, all);
  const woven: string[] = [];
  const tests: string[] = [];
  const failed = new Map<string, string[]>();
  for (const result of batch(tools, all, false, root)) {
    const name = path.basename(result.path);
    if (!result.ok) {
      const why = result.output.split('\n').pop() ?? '';
      // The same reason for many assemblies (no pdb, a Windows pdb) is said once.
      const reason = why.replace(/^veyr-weave: .*?: /, '');
      failed.set(reason, [...(failed.get(reason) ?? []), name]);
      continue;
    }
    woven.push(result.path);
    // The weaver says so when an assembly holds tests that will report the steps.
    const said = testsSaid(result.output);
    if (said) tests.push(`${path.basename(result.path)}: ${said}`);
    // Source files the pdb names outside the repository root: found under it, or lost.
    for (const line of pathsSaid(result.output)) tests.push(`${path.basename(result.path)}: ${line}`);
  }
  for (const [reason, names] of failed) {
    const unique = [...new Set(names)];
    log(
      names.length === 1
        ? `veyr: ${names[0]} is not recorded: ${reason}`
        : `veyr: ${names.length} assemblies are not recorded (${summary(unique)}): ${reason}`
    );
  }
  if (!woven.length) {
    restore(tools, all);
    throw new Error('dotnet.weave: no assembly could be woven, so there would be nothing to show.');
  }
  const names = [...new Set(woven.map((file) => path.basename(file)))];
  log(
    `veyr: recording ${woven.length} .NET ${woven.length === 1 ? 'assembly' : 'assemblies'}` +
      (names.length < woven.length ? ` (${names.length} different)` : '') +
      `: ${summary(names)}`
  );
  // A solution builds a test project into one bin folder per framework (and a library into every test
  // project's): the same thing said of several copies is said once.
  const counts = new Map<string, number>();
  for (const line of tests) counts.set(line, (counts.get(line) ?? 0) + 1);
  for (const [line, count] of counts) {
    const at = line.indexOf(': ');
    log(`veyr: ${line.slice(0, at)}${count > 1 ? ` (${count} copies)` : ''}${line.slice(at)}`);
  }
  return woven;
}

/** A list of names, cut short past twenty. */
function summary(names: string[]): string {
  const sorted = [...names].sort();
  return sorted.length <= 20
    ? sorted.join(', ')
    : `${sorted.slice(0, 20).join(', ')} and ${sorted.length - 20} more`;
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

/** The weaver's "source paths: …" lines. */
export function pathsSaid(output: string): string[] {
  return output
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith('source paths: '));
}

/** The environment a .NET process needs to report requests and SQL. */
export function hookEnv(tools: DotnetTools, existing: string | undefined): Record<string, string> {
  return { DOTNET_STARTUP_HOOKS: [existing, tools.hook].filter(Boolean).join(path.delimiter) };
}
