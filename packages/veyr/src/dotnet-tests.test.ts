import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';
import { assemblyNameOf, frameworksOf, projectFile, referencedAssemblies } from './dotnet-tests.js';

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'veyr-dotnet-tests-')));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

function write(file: string, text: string): string {
  const full = path.join(root, file);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, text);
  return full;
}

const sdk = (body: string): string => `<Project Sdk="Microsoft.NET.Sdk">\n${body}\n</Project>\n`;
const refs = (...paths: string[]): string =>
  `  <ItemGroup>\n${paths.map((p) => `    <ProjectReference Include="${p}" />`).join('\n')}\n  </ItemGroup>`;

// A tree: the tests reference Core; Core references Money and (through a property) Data; Data references
// Core again. Leaf is in the solution and referenced by nothing here.
const tests = write(
  'tests/Shop.Tests/Shop.Tests.csproj',
  sdk(refs('..\\..\\src\\Shop.Core\\Shop.Core.csproj'))
);
write(
  'src/Shop.Core/Shop.Core.csproj',
  sdk(
    refs(
      '..\\Shop.Money\\Shop.Money.csproj',
      '$(MSBuildThisFileDirectory)../Shop.Data/Shop.Data.csproj',
      '$(SolutionDir)Other\\Other.csproj'
    )
  )
);
write(
  'src/Shop.Money/Shop.Money.csproj',
  sdk('  <PropertyGroup>\n    <AssemblyName>Shop.Currency</AssemblyName>\n  </PropertyGroup>')
);
write('src/Shop.Data/Shop.Data.csproj', sdk(refs('../Shop.Core/Shop.Core.csproj')));
write('src/Shop.Leaf/Shop.Leaf.csproj', sdk(''));

describe('projectFile', () => {
  it('takes a project file, or the one in a folder', () => {
    expect(projectFile('tests/Shop.Tests/Shop.Tests.csproj', root)).toBe(tests);
    expect(projectFile('tests/Shop.Tests', root)).toBe(tests);
  });

  it('says what is wrong with anything else', () => {
    expect(() => projectFile('tests/Nothing', root)).toThrow(/does not exist/);
    expect(() => projectFile('tests', root)).toThrow(/no project file/);
  });
});

describe('frameworksOf', () => {
  it('reads one framework or several', () => {
    expect(frameworksOf({ Properties: { TargetFrameworks: 'net48; net8.0', TargetFramework: '' } })).toEqual([
      'net48',
      'net8.0',
    ]);
    expect(frameworksOf({ Properties: { TargetFrameworks: '', TargetFramework: 'net48' } })).toEqual([
      'net48',
    ]);
  });
});

describe('referencedAssemblies', () => {
  it('follows references all the way down, once each, by assembly name', () => {
    expect([...referencedAssemblies(tests)].sort()).toEqual(['Shop.Core', 'Shop.Currency', 'Shop.Data']);
  });

  it('names a project by its file when it sets no AssemblyName', () => {
    expect(assemblyNameOf(path.join(root, 'src/Shop.Leaf/Shop.Leaf.csproj'))).toBe('Shop.Leaf');
  });
});

describe('loadConfig', () => {
  it('reads a file that starts with a byte order mark', () => {
    write('bom/veyr.config.json', '﻿{ "dotnet": { "tests": [{ "project": "x" }] } }');
    expect(loadConfig(path.join(root, 'bom')).config.dotnet?.tests).toEqual([{ project: 'x' }]);
  });
});
