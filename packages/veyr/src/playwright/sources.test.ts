import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { SourceLocator } from './sources.js';

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'veyr-sources-')));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

for (const file of [
  'web/index.html',
  'web/src/app.js',
  // An ASP.NET application: deep in the repository, and no index.html (the pages are Razor views).
  'services/shop/src/Shop.Web/wwwroot/js/site.js',
  'services/shop/src/Shop.Web/bin/Debug/net8.0/wwwroot/js/site.js',
  'node_modules/lib/index.html',
  'node_modules/lib/lib.js',
]) {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), '');
}

describe('SourceLocator', () => {
  const locator = new SourceLocator(root, (rel) => !rel.includes('node_modules'));

  it('finds a script under a folder that has an index.html', () => {
    expect(locator.locate('http://localhost:5173/src/app.js', null)).toBe('web/src/app.js');
  });

  it('finds a script under wwwroot, however deep, and never the copy in bin', () => {
    expect(locator.locate('http://localhost:5080/js/site.js', null)).toBe(
      'services/shop/src/Shop.Web/wwwroot/js/site.js'
    );
  });

  it('answers null for a script that is not a file of this repository', () => {
    expect(locator.locate('http://localhost:5173/lib.js', null)).toBeNull();
    expect(locator.locate('https://cdn.example/vendor.js', null)).toBeNull();
  });
});
