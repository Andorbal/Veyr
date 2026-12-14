import { describe, expect, it } from 'vitest';
import { DEFAULT_SOURCES, globToRegExp, sourceMatcher } from './glob.js';

describe('globToRegExp', () => {
  it('keeps * inside one path segment', () => {
    expect(globToRegExp('src/*.ts').test('src/a.ts')).toBe(true);
    expect(globToRegExp('src/*.ts').test('src/x/a.ts')).toBe(false);
  });
  it('lets ** cross segments, including none', () => {
    expect(globToRegExp('**/src/**').test('packages/api/src/routes/a.ts')).toBe(true);
    expect(globToRegExp('src/**/a.ts').test('src/a.ts')).toBe(true);
  });
  it('expands braces', () => {
    expect(globToRegExp('**/*.{test,spec}.*').test('src/a.spec.ts')).toBe(true);
  });
});

describe('default sources', () => {
  const matches = sourceMatcher(DEFAULT_SOURCES);
  it('records application code', () => {
    expect(matches('packages/api/src/services/points.ts')).toBe(true);
    expect(matches('src/App.svelte')).toBe(true);
  });
  it('skips tests, build output and dependencies', () => {
    expect(matches('packages/api/src/services/points.test.ts')).toBe(false);
    expect(matches('e2e/steps/login.ts')).toBe(false);
    expect(matches('node_modules/pg/lib/client.js')).toBe(false);
    expect(matches('packages/shared/dist/index.js')).toBe(false);
    expect(matches('vite.config.ts')).toBe(false);
  });
});
