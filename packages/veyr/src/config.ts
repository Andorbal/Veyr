/** veyr.config.json: what to start, what runs the scenarios, what to record. */
import fs from 'node:fs';
import path from 'node:path';
import type { DotnetConfig } from './dotnet.js';
import { DEFAULT_SOURCES, type SourceFilter } from './glob.js';

export interface ProcessConfig {
  /** The command that starts the process. */
  run: string;
  /** Working directory, relative to the config file. */
  cwd?: string;
  /** A URL that answers once the process is up. */
  ready?: string;
  /** How many seconds to wait for it. Default 60. */
  readyTimeout?: number;
  env?: Record<string, string>;
}

export interface ObserverConfig {
  /** A built-in observer: "postgres-rows". */
  use: string;
  /** A connection string, or "env:NAME" to read it from the environment. */
  connection?: string;
  schema?: string;
}

export interface VeyrConfig {
  /** Processes Veyr starts before the scenarios and stops after. Optional when the test runner starts the app. */
  processes?: Record<string, ProcessConfig>;
  /**
   * A project's own providers: processes that connect to the collector and
   * report what only this project knows how to see. Started before the
   * scenarios, stopped after. See docs/providers.md.
   */
  providers?: Record<string, Omit<ProcessConfig, 'ready'>>;
  /** .NET code to record: the built assemblies are rewritten for the run and put back after. */
  dotnet?: DotnetConfig;
  /**
   * What runs the scenarios: a command, or a list of commands run one after
   * the other (each runs, even after one fails). With dotnet.tests, it
   * replaces the `dotnet test` commands Veyr would run.
   */
  steps?: { run?: string | string[]; cwd?: string; env?: Record<string, string> };
  /** Which files are application code. Globs, relative to the repository root. */
  sources?: Partial<SourceFilter>;
  observers?: ObserverConfig[];
  /** Field names whose values are replaced with dots in the page, on top of the built-in list. */
  mask?: string[];
  /** Where the recording and the page go. Default: .veyr */
  out?: string;
}

export interface LoadedConfig {
  config: VeyrConfig;
  /** The directory relative paths in the config are resolved from. */
  dir: string;
  file: string | null;
}

export function loadConfig(cwd: string, explicit?: string): LoadedConfig {
  const file = explicit ? path.resolve(cwd, explicit) : path.join(cwd, 'veyr.config.json');
  if (!fs.existsSync(file)) {
    if (explicit) throw new Error(`No config file at ${file}`);
    return { config: {}, dir: cwd, file: null };
  }
  let config: VeyrConfig;
  try {
    // Windows editors and PowerShell 5's `Set-Content -Encoding utf8` start the file with a byte order mark.
    config = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) as VeyrConfig;
  } catch (error) {
    throw new Error(`${file} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`, {
      cause: error,
    });
  }
  return { config, dir: explicit ? cwd : path.dirname(file), file };
}

export function sourceFilter(config: VeyrConfig): SourceFilter {
  return {
    // A .NET solution's projects sit in folders of any name, not only src/.
    include:
      config.sources?.include ?? (config.dotnet?.tests?.length ? ['**/*.cs'] : DEFAULT_SOURCES.include),
    exclude: [...DEFAULT_SOURCES.exclude, ...(config.sources?.exclude ?? [])],
  };
}
