/**
 * playwright-bdd turns feature files into generated test files, and tells
 * Playwright each step is at a line of the generated file. The generated file
 * also records where the step is in the feature file, so a step can point at
 * the Gherkin a person wrote.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { Location } from './location.js';

interface GeneratedStep {
  pwStepLine: number;
  gherkinStepLine: number;
  isBg?: boolean;
}

interface Generated {
  /** The feature file, absolute. */
  feature: string;
  steps: Map<number, { line: number; background: boolean }>;
}

const cache = new Map<string, Generated | null>();

function read(file: string, configDir: string): Generated | null {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  const start = text.indexOf('// bdd-data-start');
  const end = text.indexOf('// bdd-data-end');
  const uri = text.match(/\$uri:\s*\[\(\{\s*\},\s*use\)\s*=>\s*use\((['"])(.+?)\1\)/)?.[2];
  if (start < 0 || end < start || !uri) return null;
  const steps = new Map<number, { line: number; background: boolean }>();
  try {
    const body = text.slice(start + '// bdd-data-start'.length, text.lastIndexOf(']', end));
    // A JavaScript array literal: the last entry may end with a comma.
    const tests = JSON.parse(`[${body.trim().replace(/,$/, '')}]`) as { steps?: GeneratedStep[] }[];
    for (const test of tests) {
      for (const step of test.steps ?? []) {
        steps.set(step.pwStepLine, { line: step.gherkinStepLine, background: Boolean(step.isBg) });
      }
    }
  } catch {
    return null;
  }
  // The path is relative to the Playwright config, which is normally a folder
  // above the generated file. A features folder is often a link.
  const bases = [configDir];
  for (let dir = path.dirname(file); dir !== path.dirname(dir); dir = path.dirname(dir)) bases.push(dir);
  bases.push(process.cwd());
  for (const base of bases) {
    const candidate = path.resolve(base, uri);
    if (fs.existsSync(candidate)) return { feature: fs.realpathSync(candidate), steps };
  }
  return null;
}

/** Where a generated step really comes from, or null when the file is not playwright-bdd's. */
export function featureStep(
  location: Location | undefined,
  configDir: string
): { source: Location; group?: string } | null {
  if (!location || !/\.feature\.spec\.[cm]?[jt]s$/.test(location.file)) return null;
  if (!cache.has(location.file)) cache.set(location.file, read(location.file, configDir));
  const generated = cache.get(location.file);
  const step = generated?.steps.get(location.line);
  if (!generated || !step) return null;
  return {
    source: { file: generated.feature, line: step.line },
    ...(step.background ? { group: 'Background' } : {}),
  };
}

/** Steps playwright-bdd runs for a project's Before and After hooks: setup, not part of the scenario. */
export const isHookStep = (title: string): boolean =>
  /^(Before|After)(Each|All)? hook\b/i.test(title) || /^(Before|After)(Each|All)? Hooks$/i.test(title);
