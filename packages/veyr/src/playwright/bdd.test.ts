import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { featureStep, isHookStep } from './bdd.js';

const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'veyr-bdd-')));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('featureStep', () => {
  fs.mkdirSync(path.join(dir, 'features'));
  fs.mkdirSync(path.join(dir, '.features-gen'));
  fs.writeFileSync(path.join(dir, 'features', 'tea.feature'), 'Feature: Tea\n');
  const generated = path.join(dir, '.features-gen', 'tea.feature.spec.js');
  fs.writeFileSync(
    generated,
    [
      '// Generated from: features/tea.feature',
      'test.use({',
      "  $uri: [({}, use) => use('features/tea.feature'), { scope: 'test', box: true }],",
      '});',
      'const bddFileData = [ // bdd-data-start',
      '  {"pwTestLine":14,"pickleLine":9,"steps":[{"pwStepLine":7,"gherkinStepLine":4,"isBg":true},{"pwStepLine":15,"gherkinStepLine":10}]},',
      '  {"pwTestLine":20,"pickleLine":13,"steps":[{"pwStepLine":21,"gherkinStepLine":14}]},',
      ']; // bdd-data-end',
    ].join('\n')
  );

  it('points a generated step at its line in the feature file', () => {
    expect(featureStep({ file: generated, line: 15 }, dir)).toEqual({
      source: { file: path.join(dir, 'features', 'tea.feature'), line: 10 },
    });
    expect(featureStep({ file: generated, line: 21 }, dir)?.source.line).toBe(14);
  });

  it('puts a background step under a Background heading', () => {
    expect(featureStep({ file: generated, line: 7 }, dir)?.group).toBe('Background');
  });

  it('leaves other files and unknown lines alone', () => {
    expect(featureStep({ file: path.join(dir, 'shop.spec.ts'), line: 3 }, dir)).toBeNull();
    expect(featureStep({ file: generated, line: 99 }, dir)).toBeNull();
    expect(featureStep(undefined, dir)).toBeNull();
  });
});

describe('isHookStep', () => {
  it('recognises the steps playwright-bdd runs for hooks', () => {
    expect(isHookStep('BeforeEach hook')).toBe(true);
    expect(isHookStep('After hook: clean up')).toBe(true);
    expect(isHookStep('Given a hook exists')).toBe(false);
  });
});
