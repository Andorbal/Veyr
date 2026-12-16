import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { expand, findTools, hookEnv, parseBatch, pathsSaid, testsSaid } from './dotnet.js';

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

  it('is not built again when Veyr built it after the newest source, though an output is older', () => {
    // A change to the weaver alone leaves the startup hook's assembly as it was: that is not stale.
    const tools = path.join(root, 'tools');
    const file = (rel: string, seconds: number): void => {
      const full = path.join(tools, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, '');
      fs.utimesSync(full, seconds, seconds);
    };
    file('src/Veyr.StartupHook/bin/Release/net8.0/Veyr.StartupHook.dll', 1_000);
    file('src/Veyr.Weaver/bin/Release/net10.0/Veyr.Weaver.dll', 3_000);
    file('src/Veyr.Weaver/Program.cs', 2_000);
    file('src/Veyr.Weaver/bin/Release/.veyr-built', 3_000);
    const said: string[] = [];
    // Were it built, `dotnet build` of these empty folders would fail and throw.
    expect(findTools(tools, root, (line) => said.push(line)).hook).toBe(
      path.join(tools, 'src/Veyr.StartupHook/bin/Release/net8.0/Veyr.StartupHook.dll')
    );
    expect(said).toEqual([]);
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

describe('pathsSaid', () => {
  it('passes on what the weaver says about source paths outside the repository root', () => {
    const output = [
      'veyr-weave: Shop.Money.dll -> /x/Shop.Money.dll',
      '  3 source files, 40 executable lines',
      '  source paths: 2 of 3 found under the repository root in place of Z:/app/',
      '  source paths: 1 of 3 are not under the repository root /repo, so their calls and lines are not shown; the .pdb names /y/A.cs',
    ].join('\n');
    expect(pathsSaid(output)).toEqual([
      'source paths: 2 of 3 found under the repository root in place of Z:/app/',
      'source paths: 1 of 3 are not under the repository root /repo, so their calls and lines are not shown; the .pdb names /y/A.cs',
    ]);
    expect(pathsSaid('  NUnit 3.14.0 tests: each test is a step')).toEqual([]);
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
