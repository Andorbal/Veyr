// NUnit tests as the source of steps: `veyr record` around a test runner, with the test assembly and the
// library it tests woven where they stand. Each NUnit version the fixture is built with (3, 4 and 5), and:
//   net10.0  through `dotnet test`, everywhere;
//   net48    through `dotnet test` and nunit3-console on Windows (the console's own agent process), and
//            through nunit3-console under Mono elsewhere when Mono is installed. Without either, the net48
//            runs are skipped with a line that says so.
// What is checked, for each run: one scenario per fixture, one step per test, in order, each pointing at its
// test method; the failing test failed with NUnit's message; each step holds its own test's calls and lines;
// the build output is byte for byte as it was.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const here = path.dirname(fileURLToPath(import.meta.url));
const dotnetRoot = path.resolve(here, '..');
const project = path.join(dotnetRoot, 'fixtures', 'Shop.Basket.Tests');
const cli = path.resolve(dotnetRoot, '..', '..', 'packages', 'veyr', 'dist', 'cli.js');
const outRoot = path.join(dotnetRoot, 'out', 'nunit');
const versions = ['3.14.0', '4.6.1', '5.0.0'];
const windows = process.platform === 'win32';
const slash = (file) => file.split(path.sep).join('/');

const hasMono = !windows && spawnSync('mono', ['--version'], { stdio: 'ignore' }).status === 0;
// The fixture references NUnit.ConsoleRunner only to have this on disk.
const packages = process.env.NUGET_PACKAGES || path.join(os.homedir(), '.nuget', 'packages');
const consoleRunner = path.join(packages, 'nunit.consolerunner', '3.22.0', 'tools', 'nunit3-console.exe');

/** The test fixture's expectations: the order NUnit runs them in (by name), and where each test is written. */
const sourceOf = (file) => fs.readFileSync(path.join(project, file), 'utf8').split('\n');
const lineOf = (file, method) => sourceOf(file).findIndex((line) => line.includes(` ${method}(`)) + 1;
const expected = [
  {
    title: 'BasketTests',
    status: 'passed',
    file: 'BasketTests.cs',
    steps: [
      ['Rejects_a_quantity_of_zero', 'Rejects_a_quantity_of_zero'],
      ['Subtotal_adds_every_line', 'Subtotal_adds_every_line'],
      ['Total_takes_off_ten_percent_from_100(2,500)', 'Total_takes_off_ten_percent_from_100'],
      ['Total_takes_off_ten_percent_from_100(40,9000)', 'Total_takes_off_ten_percent_from_100'],
    ],
  },
  {
    title: 'StockTests',
    status: 'failed',
    file: 'StockTests.cs',
    steps: [
      ['A_kettle_is_in_stock', 'A_kettle_is_in_stock'],
      ['Fails_on_purpose', 'Fails_on_purpose'],
    ],
  },
];

function snapshot(dir) {
  return Object.fromEntries(
    fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name)
      .sort()
      .map((name) => [name, createHash('sha1').update(fs.readFileSync(path.join(dir, name))).digest('hex')])
  );
}

/** `run` is given the folder the config is in, where the command runs, and returns the command. */
function check(label, version, framework, run) {
  const bin = path.join(project, 'bin', `nunit-${version}`, 'Debug', framework);
  const out = path.join(outRoot, label.replace(/[^a-z0-9.-]+/gi, '-'));
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });
  // The config sits in its own folder, as a project's would; paths in it are relative to it.
  fs.writeFileSync(
    path.join(out, 'veyr.config.json'),
    JSON.stringify(
      {
        dotnet: { weave: [slash(path.relative(out, path.join(bin, 'Shop.*.dll')))] },
        steps: { run: run(out) },
        sources: { include: ['recorders/dotnet/fixtures/**/*.cs'] },
        out: '.',
      },
      null,
      2
    )
  );

  const before = snapshot(bin);
  const recorded = spawnSync(process.execPath, [cli, 'record'], { cwd: out, encoding: 'utf8' });
  fs.writeFileSync(path.join(out, 'record.log'), `${recorded.stdout}\n${recorded.stderr}`);
  const fail = (message) => {
    throw new Error(`${label}: ${message}\n--- veyr record printed:\n${recorded.stdout}\n${recorded.stderr}`);
  };
  if (!fs.existsSync(path.join(out, 'site', 'data.js'))) fail('no page was built');
  // One test fails on purpose, and veyr record passes on the test runner's exit code.
  if (recorded.status === 0) fail('veyr record exited 0, but a test failed');
  assert.deepEqual(snapshot(bin), before, `${label}: the build output is exactly as it was before the recording`);

  const sandbox = { window: {} };
  vm.runInNewContext(fs.readFileSync(path.join(out, 'site', 'data.js'), 'utf8'), sandbox);
  const data = JSON.parse(JSON.stringify(sandbox.window.VEYR_DATA));
  const meta = JSON.parse(fs.readFileSync(path.join(out, 'recording', 'meta.json'), 'utf8'));
  const scenarios = data.filter((record) => record.kind === 'scenario');

  assert.deepEqual(meta.problems, [], `${label}: no problems`);
  assert.deepEqual(
    meta.providers.map((p) => `${p.process}:${p.kind}`).sort(),
    [`Shop.Basket.Tests/${framework}:runner`, `Shop.Basket.Tests/${framework}:server`],
    `${label}: the test process and the step source reported, and nothing else`
  );
  assert.deepEqual(
    meta.scenarios.map((s) => `${s.title} [${s.status}]: ${s.steps.map((step) => step.title).join(', ')}`),
    expected.map((s) => `${s.title} [${s.status}]: ${s.steps.map(([title]) => title).join(', ')}`),
    `${label}: one scenario per fixture, one step per test`
  );
  const fixtures = 'recorders/dotnet/fixtures/Shop.Basket.Tests';
  expected.forEach((scenario, s) => {
    assert.deepEqual(meta.scenarios[s].source, { file: `${fixtures}/${scenario.file}` }, `${label}: ${scenario.title} points at its file`);
    scenario.steps.forEach(([title, method], k) => {
      assert.deepEqual(
        meta.scenarios[s].steps[k].source,
        { file: `${fixtures}/${scenario.file}`, line: lineOf(scenario.file, method) },
        `${label}: step ${title} points at its test method`
      );
    });
  });
  const failed = meta.scenarios[1].steps[1];
  assert.equal(failed.status, 'failed', `${label}: the failing test is marked failed`);
  assert.match(failed.error ?? '', /there is no teapot/, `${label}: with NUnit's message`);
  assert.ok(meta.scenarios.flatMap((s) => s.steps).filter((step) => step.status).length === 1, `${label}: and only that one`);

  // Each step holds its own test, and the set-up that ran before it: no calls leak from one test to the next.
  const names = (step) => step.trace.n.filter((node) => node[0] === 0).map((node) => step.trace.s[node[6]]);
  const steps = scenarios.flatMap((scenario) => scenario.steps);
  const rejects = names(steps[0]);
  assert.ok(rejects.includes('BasketTests.StartWithTea'), `${label}: [SetUp] runs inside the test's step`);
  assert.ok(rejects.includes('BasketTests.Rejects_a_quantity_of_zero'), `${label}: the test method is a call`);
  assert.ok(!rejects.some((name) => name.startsWith('Discounts.')), `${label}: nothing from other tests`);
  assert.ok(names(steps[3]).includes('Discounts.Percent'), `${label}: the 10% discount runs in its own case`);
  assert.ok(!names(steps[2]).includes('Discounts.Percent'), `${label}: and not in the case below 100`);
  const kettle = names(steps[4]);
  assert.ok(
    ['StockTests.A_kettle_is_in_stock', 'Stock.InStockAsync', 'Stock.Count'].every((name) => kettle.includes(name)),
    `${label}: an async test and the async method it awaits are recorded`
  );
  const files = data.filter((record) => record.kind === 'file').map((file) => file.path);
  assert.ok(files.includes('recorders/dotnet/fixtures/Shop.Basket/Discounts.cs'), `${label}: the library's files are on the page`);
  console.log(`PASS  ${label}: 2 scenarios, 6 steps, each test its own step, build output restored`);
}

if (!fs.existsSync(cli)) throw new Error(`${cli} is missing: run pnpm build first`);
for (const version of versions) {
  const bin = path.join(project, 'bin', `nunit-${version}`, 'Debug');
  for (const framework of ['net10.0', 'net48']) {
    if (!fs.existsSync(path.join(bin, framework, 'Shop.Basket.Tests.dll'))) {
      throw new Error(`the fixture is not built for NUnit ${version}, ${framework}: run recorders/dotnet/e2e/run.sh, which builds it`);
    }
  }
}

// What a person would type: the project, its build named by framework and NUnit version, and --no-build.
const dotnetTest = (version, framework) => (from) =>
  `dotnet test --no-build -f ${framework} -p:NUnitVersion=${version} "${slash(path.relative(from, project))}"`;

for (const version of versions) {
  check(`NUnit ${version}, net10.0, dotnet test`, version, 'net10.0', dotnetTest(version, 'net10.0'));
}

for (const version of versions) {
  const dll = path.join(project, 'bin', `nunit-${version}`, 'Debug', 'net48', 'Shop.Basket.Tests.dll');
  if (windows) {
    check(`NUnit ${version}, net48, dotnet test`, version, 'net48', dotnetTest(version, 'net48'));
    // The console's default: the tests run in an agent process it starts, in an AppDomain of their own.
    check(`NUnit ${version}, net48, nunit3-console`, version, 'net48', () => `"${consoleRunner}" "${dll}" --noresult`);
  } else if (hasMono) {
    // Mono offers the console no net-4.8 agent, so the tests run in its own process (still in an AppDomain
    // of their own, which it unloads at the end).
    check(`NUnit ${version}, net48 on Mono, nunit3-console`, version, 'net48', () => `mono "${consoleRunner}" "${dll}" --noresult --inprocess`);
  }
}
if (!windows && !hasMono) {
  console.log('SKIP  NUnit on net48: needs Windows, or Mono to run nunit3-console (the Windows CI job runs it)');
}
