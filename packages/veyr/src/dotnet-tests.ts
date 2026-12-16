/**
 * `dotnet.tests`: a list of test projects is all a .NET project has to give.
 * For each, Veyr builds it, asks MSBuild where its output went and which of
 * the solution's own projects it references (all the way down), weaves those
 * assemblies in the test project's output folder, and runs its tests.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export interface DotnetTest {
  /** The test project: its .csproj, or the folder that holds it. Relative to the config file. */
  project: string;
  /** Passed to `dotnet test --filter`: "FullyQualifiedName~Shop.Tests.Basket". */
  filter?: string;
  /** The target frameworks to run, when not every one the project builds for: "net48". */
  framework?: string | string[];
}

/** A command, run without a shell: no quoting to get wrong, on any system. */
export interface Command {
  file: string;
  args: string[];
  cwd: string;
}

export interface PreparedTests {
  /** The assemblies to weave: each test assembly and the solution's own assemblies beside it. */
  assemblies: string[];
  /** One `dotnet test` per test project and framework, in the order of the config. */
  commands: Command[];
}

const PROJECT = /\.(cs|vb|fs)proj$/i;

/** The project file an entry names: the file itself, or the one project file in a folder. */
export function projectFile(entry: string, configDir: string): string {
  const full = path.resolve(configDir, entry);
  if (!fs.existsSync(full)) throw new Error(`dotnet.tests: "${entry}" does not exist (looked at ${full})`);
  if (fs.statSync(full).isFile()) {
    if (!PROJECT.test(full))
      throw new Error(`dotnet.tests: "${entry}" is not a project file (.csproj, .vbproj, .fsproj)`);
    return full;
  }
  const found = fs.readdirSync(full).filter((name) => PROJECT.test(name));
  if (found.length !== 1) {
    throw new Error(
      `dotnet.tests: "${entry}" is a folder with ${found.length === 0 ? 'no project file' : `${found.length} project files`}. Name the .csproj.`
    );
  }
  return path.join(full, found[0] as string);
}

interface MsbuildItem {
  Identity: string;
  [metadata: string]: string;
}

interface MsbuildAnswer {
  Properties?: Record<string, string>;
  Items?: Record<string, MsbuildItem[]>;
}

/**
 * Ask MSBuild about a project. More than one thing is always asked, so that
 * the answer is JSON (for one property, MSBuild prints the bare value).
 */
function msbuild(project: string, args: string[]): MsbuildAnswer {
  const result = spawnSync('dotnet', ['msbuild', project, '-nologo', ...args], {
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
  });
  if (result.error)
    throw new Error(
      `dotnet.tests: could not run dotnet (${result.error.message}). Is the .NET SDK installed?`
    );
  if (result.status !== 0) {
    const said = `${result.stdout}\n${result.stderr}`.trim().split(/\r?\n/).slice(-15).join('\n');
    throw new Error(`dotnet.tests: MSBuild could not read ${project}:\n${said}`);
  }
  try {
    return JSON.parse(result.stdout) as MsbuildAnswer;
  } catch {
    throw new Error(
      `dotnet.tests: MSBuild's answer about ${project} was not what Veyr expected:\n${result.stdout.slice(0, 2000)}`
    );
  }
}

/** The frameworks a project builds for: "net48;net8.0", or its single one. */
export function frameworksOf(answer: MsbuildAnswer): string[] {
  const many = answer.Properties?.TargetFrameworks ?? '';
  const one = answer.Properties?.TargetFramework ?? '';
  const list = (many || one)
    .split(';')
    .map((framework) => framework.trim())
    .filter(Boolean);
  return [...new Set(list)];
}

/**
 * The assembly names of every project a project references, all the way down,
 * read from the project files: what reaches the test project's output folder
 * through a reference of a reference even when MSBuild does not pass it on
 * (an old-style project, or DisableTransitiveProjectReferences). Paths built
 * from properties other than the project's own folder are skipped; MSBuild's
 * own answer covers the direct ones.
 */
export function referencedAssemblies(project: string, seen = new Set<string>()): Set<string> {
  const names = new Set<string>();
  const walk = (file: string): void => {
    const key = path.resolve(file).toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    let text: string;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      return;
    }
    const folder = path.dirname(file);
    for (const match of text.matchAll(/<ProjectReference\s+[^>]*Include\s*=\s*"([^"]+)"/g)) {
      const include = (match[1] ?? '')
        .replace(/\$\((MSBuildThisFileDirectory|MSBuildProjectDirectory)\)[\\/]?/g, folder + path.sep)
        .replace(/[\\/]/g, path.sep);
      if (include.includes('$(')) continue;
      const referenced = path.resolve(folder, include);
      if (!fs.existsSync(referenced)) continue;
      names.add(assemblyNameOf(referenced));
      walk(referenced);
    }
  };
  walk(project);
  return names;
}

/** A project's assembly name, as its file says it, or else its file name. */
export function assemblyNameOf(project: string): string {
  try {
    const set = /<AssemblyName>\s*([^<$]+?)\s*<\/AssemblyName>/.exec(fs.readFileSync(project, 'utf8'));
    if (set?.[1]) return set[1];
  } catch {
    /* the file name, then */
  }
  return path.basename(project).replace(PROJECT, '');
}

/** A path from the config folder, with forward slashes, for a line a person reads. */
function shown(file: string, configDir: string): string {
  return path.relative(configDir, file).split(path.sep).join('/');
}

/**
 * Build each test project, find what to weave and how to run it. Nothing is
 * woven here: the caller weaves `assemblies`, so that it can put them back.
 */
export function prepareTests(
  tests: DotnetTest[],
  configDir: string,
  configuration: string,
  log: (line: string) => void
): PreparedTests {
  const assemblies = new Set<string>();
  const commands: Command[] = [];
  const projects = tests.map((test) => projectFile(test.project, configDir));
  const properties = [`-p:Configuration=${configuration}`, '-p:DebugType=portable'];

  for (const [index, test] of tests.entries()) {
    const project = projects[index] as string;
    const name = shown(project, configDir);
    // Portable pdbs: the weaver reads file names and lines from them. Debug: what a test run builds.
    log(`veyr: building ${name} (dotnet build -c ${configuration} -p:DebugType=portable)`);
    const built = spawnSync('dotnet', ['build', project, ...properties, '-nologo'], { stdio: 'inherit' });
    if (built.error)
      throw new Error(
        `dotnet.tests: could not run dotnet (${built.error.message}). Is the .NET SDK installed?`
      );
    if (built.status !== 0) throw new Error(`dotnet.tests: ${name} did not build; the errors are above.`);

    const all = frameworksOf(
      msbuild(project, [...properties, '-getProperty:TargetFrameworks', '-getProperty:TargetFramework'])
    );
    const asked = test.framework === undefined ? null : [test.framework].flat();
    const frameworks = asked ?? all;
    const unknown = frameworks.filter((framework) => all.length && !all.includes(framework));
    if (unknown.length) {
      throw new Error(
        `dotnet.tests: ${name} is not built for ${unknown.join(', ')}; it builds for ${all.join(', ')}`
      );
    }
    const fromFiles = referencedAssemblies(project);

    for (const framework of frameworks.length ? frameworks : ['']) {
      // ResolveReferences without building the references again: where the output is, and which of the
      // solution's projects were copied into it (for an SDK-style project, every one, all the way down).
      const answer = msbuild(project, [
        ...properties,
        ...(framework ? [`-p:TargetFramework=${framework}`] : []),
        '-p:BuildProjectReferences=false',
        '-t:ResolveReferences',
        '-getProperty:TargetPath',
        '-getItem:ReferencePath',
      ]);
      const target = answer.Properties?.TargetPath;
      if (!target || !fs.existsSync(target)) {
        throw new Error(
          `dotnet.tests: MSBuild says ${name} builds to ${target || 'nowhere'}, and nothing is there.`
        );
      }
      const output = path.dirname(target);
      const names = new Set<string>([path.basename(target)]);
      for (const item of answer.Items?.ReferencePath ?? []) {
        if (item.ReferenceSourceTarget === 'ProjectReference') names.add(path.basename(item.Identity));
      }
      for (const assembly of fromFiles) names.add(`${assembly}.dll`);
      const here = [...names].map((file) => path.join(output, file)).filter((file) => fs.existsSync(file));
      for (const file of here) assemblies.add(file);
      log(
        `veyr: ${name}${framework ? ` (${framework})` : ''}: ${here.length} of the solution's assemblies in ${shown(output, configDir)}`
      );

      commands.push({
        file: 'dotnet',
        args: [
          'test',
          project,
          '--no-build',
          '-c',
          configuration,
          ...(framework ? ['-f', framework] : []),
          ...(test.filter ? ['--filter', test.filter] : []),
        ],
        cwd: configDir,
      });
    }
  }
  return { assemblies: [...assemblies], commands };
}
