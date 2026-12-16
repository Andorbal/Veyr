// A whole solution's tests in one recording: one config whose one glob names the assemblies in every test
// project's bin folder, and one command that runs every test project, the way a solution with many test
// projects on several frameworks is run. The test runner starts one process per test project (and per
// framework), at once:
//   Windows: `dotnet test Shop.Tests.sln`: Shop.Basket.Tests on net10.0 and net48, Shop.Receipts.Tests on
//            net8.0, three test processes at the same time;
//   elsewhere: the same three at once, net48 through nunit3-console under Mono (or two, without Mono).
// What is checked: every fixture is one scenario whose steps are its own tests, in order, with nothing from
// another process's tests in them (the collector runs one scenario at a time); each process is named after
// its test project and framework; a library copied into several bin folders is woven once; the build
// output is byte for byte as it was.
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
const fixtures = path.join(dotnetRoot, 'fixtures');
const cli = path.resolve(dotnetRoot, '..', '..', 'packages', 'veyr', 'dist', 'cli.js');
const out = path.join(dotnetRoot, 'out', 'solution');
const windows = process.platform === 'win32';
const slash = (file) => file.split(path.sep).join('/');
const hasMono = !windows && spawnSync('mono', ['--version'], { stdio: 'ignore' }).status === 0;
const packages = process.env.NUGET_PACKAGES || path.join(os.homedir(), '.nuget', 'packages');
const consoleRunner = path.join(packages, 'nunit.consolerunner', '3.22.0', 'tools', 'nunit3-console.exe');

// The solution's own build: Shop.Basket.Tests with its default NUnit version.
const basketBin = (framework) => path.join(fixtures, 'Shop.Basket.Tests', 'bin', 'nunit-4.6.1', 'Debug', framework);
const receiptsBin = path.join(fixtures, 'Shop.Receipts.Tests', 'bin', 'Debug', 'net8.0');
const bins = [basketBin('net10.0'), basketBin('net48'), receiptsBin];
for (const bin of bins) {
  if (!fs.readdirSync(bin).some((name) => name.endsWith('Tests.dll'))) {
    throw new Error(`${bin} holds no test assembly: run recorders/dotnet/e2e/run.sh, which builds the solution`);
  }
}
if (!fs.existsSync(cli)) throw new Error(`${cli} is missing: run pnpm build first`);

// The tests on .NET 8 run on .NET 8 where it is installed; on a machine with only a later runtime, on that.
const runtimes = spawnSync('dotnet', ['--list-runtimes'], { encoding: 'utf8' }).stdout ?? '';
const env = { ...process.env };
if (!/^Microsoft\.NETCore\.App 8\./m.test(runtimes)) env.DOTNET_ROLL_FORWARD = 'Major';

let command;
const processes = ['Shop.Basket.Tests/net10.0', 'Shop.Receipts.Tests/net8.0'];
if (windows) {
  command = `dotnet test --no-build "${slash(path.relative(out, path.join(fixtures, 'Shop.Tests.sln')))}"`;
  processes.push('Shop.Basket.Tests/net48');
} else {
  // Off Windows, `dotnet test` cannot run net48 tests, so the solution is run as the three processes it
  // would start, at once.
  const runs = [
    ['dotnet', 'test', '--no-build', '-f', 'net10.0', path.join(fixtures, 'Shop.Basket.Tests')],
    ['dotnet', 'test', '--no-build', path.join(fixtures, 'Shop.Receipts.Tests')],
  ];
  if (hasMono) {
    runs.push(['mono', consoleRunner, path.join(basketBin('net48'), 'Shop.Basket.Tests.dll'), '--noresult', '--inprocess']);
    processes.push('Shop.Basket.Tests/net48');
  }
  fs.mkdirSync(out, { recursive: true });
  const script = path.join(out, 'all-tests.cjs');
  fs.writeFileSync(
    script,
    [
      "const { spawn } = require('node:child_process');",
      `const runs = ${JSON.stringify(runs)};`,
      'let failed = 0, left = runs.length;',
      "for (const [file, ...args] of runs) spawn(file, args, { stdio: 'inherit' }).on('exit', (code) => {",
      '  if (code !== 0) failed = 1;',
      '  if (--left === 0) process.exit(failed);',
      '});',
      '',
    ].join('\n')
  );
  command = `node all-tests.cjs`;
}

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

for (const name of ['recording', 'site']) fs.rmSync(path.join(out, name), { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(
  path.join(out, 'veyr.config.json'),
  JSON.stringify(
    {
      // One glob for every test project: the project's own assemblies (Shop.*) in any bin folder below.
      dotnet: { weave: [`${slash(path.relative(out, fixtures))}/*.Tests/bin/**/Shop.*.dll`] },
      steps: { run: command },
      sources: { include: ['recorders/dotnet/fixtures/**/*.cs'] },
      out: '.',
    },
    null,
    2
  )
);

const before = bins.map(snapshot);
const recorded = spawnSync(process.execPath, [cli, 'record'], { cwd: out, encoding: 'utf8', env });
const printed = `${recorded.stdout}\n${recorded.stderr}`;
fs.writeFileSync(path.join(out, 'record.log'), printed);
const fail = (message) => {
  throw new Error(`solution: ${message}\n--- veyr record printed:\n${printed}`);
};
if (!fs.existsSync(path.join(out, 'site', 'data.js'))) fail('no page was built');
if (recorded.status === 0) fail('veyr record exited 0, but a test failed');
bins.forEach((bin, i) => assert.deepEqual(snapshot(bin), before[i], `solution: ${bin} is exactly as it was before the recording`));

// Shop.Basket.dll is the same build in each NUnit version's folder of a framework: woven once, copied after.
if (!/\(the same as .*Shop\.Basket\.dll: its result copied\)/.test(printed) && !/assemblies \(\d+ different\)/.test(printed)) {
  fail('a library in several bin folders was woven each time');
}

const sandbox = { window: {} };
vm.runInNewContext(fs.readFileSync(path.join(out, 'site', 'data.js'), 'utf8'), sandbox);
const data = JSON.parse(JSON.stringify(sandbox.window.VEYR_DATA));
const meta = JSON.parse(fs.readFileSync(path.join(out, 'recording', 'meta.json'), 'utf8'));
assert.deepEqual(meta.problems, [], 'solution: no problems');
assert.deepEqual(
  meta.providers.map((p) => `${p.process}:${p.kind}`).sort(),
  processes.flatMap((name) => [`${name}:runner`, `${name}:server`]).sort(),
  'solution: each test process reported, named after its test project and framework'
);

const expected = {
  BasketTests: ['Rejects_a_quantity_of_zero', 'Subtotal_adds_every_line', 'Total_takes_off_ten_percent_from_100(2,500)', 'Total_takes_off_ten_percent_from_100(40,9000)'],
  StockTests: ['A_kettle_is_in_stock', 'Fails_on_purpose'],
  ReceiptTests: ['Prints_a_long_receipt', 'Prints_each_line_and_the_total', 'Prints_the_discount_on_a_large_order'],
};
const perProcess = processes.length - 1; // Shop.Basket.Tests runs on each of its frameworks
const titles = meta.scenarios.map((scenario) => scenario.title).sort();
assert.deepEqual(
  titles,
  [...Array(perProcess).fill('BasketTests'), 'ReceiptTests', ...Array(perProcess).fill('StockTests')],
  'solution: every fixture of every test process is a scenario'
);
const names = (step) => step.trace.n.filter((node) => node[0] === 0).map((node) => step.trace.s[node[6]]);
const scenarios = data.filter((record) => record.kind === 'scenario');
scenarios.forEach((scenario, s) => {
  assert.deepEqual(
    meta.scenarios[s].steps.map((step) => step.title),
    expected[scenario.title],
    `solution: ${scenario.title} has its own tests as steps, in order, and nothing else`
  );
  scenario.steps.forEach((step, k) => {
    const calls = names(step);
    const own = calls.filter((name) => name.startsWith(`${scenario.title}.`));
    const others = calls.filter((name) => /Tests\./.test(name) && !name.startsWith(`${scenario.title}.`));
    assert.ok(own.length > 0, `solution: ${scenario.title} step ${k + 1} holds its test`);
    assert.deepEqual(others, [], `solution: ${scenario.title} step ${k + 1} holds no other fixture's calls`);
  });
});
const receipt = scenarios.find((scenario) => scenario.title === 'ReceiptTests');
assert.ok(names(receipt.steps[2]).includes('Receipt.Print'), 'solution: the net8.0 tests reach the library');
console.log(
  `PASS  a solution's tests at once (${processes.join(', ')}): ${meta.scenarios.length} scenarios, one at a time, none mixed, build output restored`
);
