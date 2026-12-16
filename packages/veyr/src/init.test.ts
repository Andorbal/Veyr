import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { init, suggest } from './init.js';

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'veyr-init-')));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

function project(name: string, files: Record<string, string>): string {
  const dir = path.join(root, name);
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  }
  return dir;
}

describe('suggest', () => {
  it('runs Playwright tests with one worker', () => {
    const dir = project('plain', { 'playwright.config.ts': '', 'package.json': '{}', 'src/a.ts': '' });
    expect(suggest(dir).config.steps?.run).toBe('npx playwright test --workers 1');
  });

  it('generates playwright-bdd tests first, and names a config kept in a folder', () => {
    const dir = project('bdd', {
      'e2e/playwright.config.ts': '',
      'pnpm-lock.yaml': '',
      'package.json': JSON.stringify({ devDependencies: { 'playwright-bdd': '^8.0.0' } }),
      'packages/api/src/index.ts': '',
      'packages/api/package.json': JSON.stringify({ dependencies: { pg: '^8.0.0' } }),
    });
    const { config, notes } = suggest(dir);
    expect(config.steps?.run).toBe(
      'pnpm exec bddgen --config e2e/playwright.config.ts && pnpm exec playwright test --config e2e/playwright.config.ts --workers 1'
    );
    expect(notes.join('\n')).toContain('postgres-rows');
  });

  it('points a .NET project at the dotnet section', () => {
    const dir = project('dotnet', {
      'src/Shop.Api/Shop.Api.csproj': '<Project />',
      'src/Shop.Api/obj/Debug/generated.csproj': '',
    });
    expect(suggest(dir).notes.join('\n')).toContain('"dotnet": { "weave"');
    expect(suggest(project('no-dotnet', { 'src/a.ts': '' })).notes.join('\n')).not.toContain('dotnet');
  });

  it('says what to do when there are no Playwright tests', () => {
    const dir = project('none', { 'package.json': '{}' });
    const { config, notes } = suggest(dir);
    expect(config.steps).toBeUndefined();
    expect(notes.join('\n')).toContain('veyr explore');
    expect(notes.join('\n')).toContain('sources.include');
  });
});

describe('init', () => {
  it('writes the config once and never overwrites it', () => {
    const dir = project('once', {
      'playwright.config.js': '',
      'package.json': '{}',
      '.gitignore': 'dist/\n',
    });
    const first = init(dir);
    expect(first.written).toBe(true);
    expect(first.notes.join('\n')).toContain('.gitignore');
    fs.writeFileSync(first.file, '{"out":"mine"}\n');
    expect(init(dir).written).toBe(false);
    expect(fs.readFileSync(first.file, 'utf8')).toBe('{"out":"mine"}\n');
  });
});
