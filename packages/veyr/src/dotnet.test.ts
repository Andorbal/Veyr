import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { expand, findTools, hookEnv, parseBatch, testsSaid } from './dotnet.js';

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'veyr-dotnet-')));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

for (const file of [
  'src/Shop.Api/bin/Debug/net8.0/Shop.Api.dll',
  'src/Shop.Api/bin/Debug/net8.0/Shop.Pricing.dll',
  'src/Shop.Api/bin/Debug/net8.0/Shop.Api.pdb',
  'src/Shop.Api/bin/Debug/net8.0/Newtonsoft.Json.dll',
  'src/Shop.Worker/bin/Debug/net8.0/Shop.Worker.dll',
]) {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), '');
}
const names = (files: string[]): string[] =>
  files.map((file) => path.relative(root, file).split(path.sep).join('/'));

describe('expand', () => {
  it('matches within one folder', () => {
    expect(names(expand('src/Shop.Api/bin/Debug/net8.0/Shop.*.dll', root))).toEqual([
      'src/Shop.Api/bin/Debug/net8.0/Shop.Api.dll',
      'src/Shop.Api/bin/Debug/net8.0/Shop.Pricing.dll',
    ]);
  });

  it('matches folders too, and any depth with **', () => {
    expect(names(expand('src/*/bin/Debug/*/Shop.Worker.dll', root))).toEqual([
      'src/Shop.Worker/bin/Debug/net8.0/Shop.Worker.dll',
    ]);
    expect(names(expand('src/**/Shop.{Api,Worker}.dll', root))).toEqual([
      'src/Shop.Api/bin/Debug/net8.0/Shop.Api.dll',
      'src/Shop.Worker/bin/Debug/net8.0/Shop.Worker.dll',
    ]);
  });

  it('names nothing when nothing is there', () => {
    expect(expand('src/Nowhere/bin/**/*.dll', root)).toEqual([]);
  });
});

describe('findTools', () => {
  it('says so when the recorder is neither built nor buildable', () => {
    expect(() => findTools('no-such-folder', root)).toThrow(/not built, and its sources are not in/);
  });
});

describe('hookEnv', () => {
  it('keeps a startup hook the project already uses', () => {
    const tools = { weaver: '/t/Veyr.Weaver.dll', hook: '/t/Veyr.StartupHook.dll' };
    expect(hookEnv(tools, undefined).DOTNET_STARTUP_HOOKS).toBe('/t/Veyr.StartupHook.dll');
    expect(hookEnv(tools, '/own/Hook.dll').DOTNET_STARTUP_HOOKS).toBe(
      ['/own/Hook.dll', '/t/Veyr.StartupHook.dll'].join(path.delimiter)
    );
  });
});

describe('testsSaid', () => {
  it('passes on what the weaver says about a test assembly, as one line', () => {
    const output = [
      'veyr-weave: Shop.Tests.dll -> /x/Shop.Tests.dll',
      '  2 source files, 22 executable lines',
      '  NUnit 3.14.0 tests: each test is a step, each fixture a scenario',
      '  1 [Parallelizable] or [LevelOfParallelism] removed for the recording: the tests run one at a time',
    ].join('\n');
    expect(testsSaid(output)).toBe(
      'NUnit 3.14.0 tests: each test is a step, each fixture a scenario; 1 [Parallelizable] or [LevelOfParallelism] removed for the recording: the tests run one at a time'
    );
  });

  it('is null for an assembly with no tests', () => {
    expect(testsSaid('veyr-weave: Shop.Api.dll -> /x/Shop.Api.dll\n  3 source files')).toBeNull();
  });
});

describe('parseBatch', () => {
  it("splits the weaver's output by assembly, on Windows line ends too", () => {
    const output = [
      'veyr-weave: A.dll -> C:\\x\\A.dll',
      '  3 source files',
      '##veyr ok C:\\x\\A.dll',
      "veyr-weave: C:\\x\\B.dll: Could not find file 'C:\\x\\B.pdb'",
      '##veyr failed C:\\x\\B.dll',
      '',
    ].join('\r\n');
    expect(parseBatch(output)).toEqual([
      { path: 'C:\\x\\A.dll', ok: true, output: 'veyr-weave: A.dll -> C:\\x\\A.dll\n  3 source files' },
      {
        path: 'C:\\x\\B.dll',
        ok: false,
        output: "veyr-weave: C:\\x\\B.dll: Could not find file 'C:\\x\\B.pdb'",
      },
    ]);
  });
});
