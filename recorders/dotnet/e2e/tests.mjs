// dotnet.tests: a config that names test projects and filters, and nothing else. Veyr builds each test
// project, asks MSBuild where its output is and which of the solution's projects it references (all the way
// down: Shop.Money reaches the tests only through Shop.Basket), weaves exactly those, and runs `dotnet test`
// for each project and framework in turn.
//   Windows: Shop.Basket.Tests on each of its frameworks (net10.0 and net48), and Shop.Receipts.Tests (net8.0).
//   Elsewhere: Shop.Basket.Tests on net10.0 only (net48 tests run through `dotnet test` on Windows only).
// The config is written with a byte order mark, as Windows PowerShell 5 writes one.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const here = path.dirname(fileURLToPath(import.meta.url));
const dotnetRoot = path.resolve(here, '..');
const fixtures = path.join(dotnetRoot, 'fixtures');
const cli = path.resolve(dotnetRoot, '..', '..', 'packages', 'veyr', 'dist', 'cli.js');
const out = path.join(dotnetRoot, 'out', 'tests');
const windows = process.platform === 'win32';
const slash = (file) => file.split(path.sep).join('/');
if (!fs.existsSync(cli)) throw new Error(`${cli} is missing: run pnpm build first`);

const runtimes = spawnSync('dotnet', ['--list-runtimes'], { encoding: 'utf8' }).stdout ?? '';
const env = { ...process.env };
if (!/^Microsoft\.NETCore\.App 8\./m.test(runtimes)) env.DOTNET_ROLL_FORWARD = 'Major';

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
const config = {
  dotnet: {
    tests: [
      {
        // The project file, and a filter that leaves out StockTests (one of which fails on purpose).
        project: slash(path.relative(out, path.join(fixtures, 'Shop.Basket.Tests', 'Shop.Basket.Tests.csproj'))),
        filter: 'FullyQualifiedName~BasketTests',
        ...(windows ? {} : { framework: 'net10.0' }),
      },
      // The folder, and a filter on the test's name.
      { project: slash(path.relative(out, path.join(fixtures, 'Shop.Receipts.Tests'))), filter: 'Name~discount|Name~long' },
    ],
  },
  out: '.',
};
fs.writeFileSync(path.join(out, 'veyr.config.json'), `﻿${JSON.stringify(config, null, 2)}`);

const recorded = spawnSync(process.execPath, [cli, 'record'], { cwd: out, encoding: 'utf8', env });
const printed = `${recorded.stdout}\n${recorded.stderr}`;
fs.writeFileSync(path.join(out, 'record.log'), printed);
const fail = (message) => {
  throw new Error(`dotnet.tests: ${message}\n--- veyr record printed:\n${printed}`);
};
if (recorded.status !== 0) fail(`veyr record exited ${recorded.status}; every test it runs passes`);
if (!fs.existsSync(path.join(out, 'site', 'data.js'))) fail('no page was built');

const lines = printed.split(/\r?\n/);
const has = (pattern, what) => {
  if (!lines.some((line) => pattern.test(line))) fail(`no line says ${what}`);
};
has(/^veyr: building .*Shop\.Basket\.Tests\.csproj/, 'Shop.Basket.Tests is built');
has(/^veyr: building .*Shop\.Receipts\.Tests\.csproj/, 'Shop.Receipts.Tests is built');
has(/^veyr: .*Shop\.Basket\.Tests\.csproj \(net10\.0\): 3 of the solution's assemblies in .*nunit-4\.6\.1\/Debug\/net10\.0$/, 'what Shop.Basket.Tests has on net10.0');
has(/^veyr: .*Shop\.Receipts\.Tests\.csproj \(net8\.0\): 3 of the solution's assemblies/, 'what Shop.Receipts.Tests has');
const recording = lines.find((line) => /^veyr: recording \d+ \.NET assemblies/.test(line)) ?? fail('no assemblies were woven');
const names = recording.replace(/^.*: /, '').split(', ').sort();
assert.deepEqual(
  names,
  ['Shop.Basket.Tests.dll', 'Shop.Basket.dll', 'Shop.Money.dll', 'Shop.Receipts.Tests.dll'],
  'dotnet.tests: the test assemblies and the projects they reference, all the way down; no package'
);
const runs = lines.filter((line) => line.startsWith('veyr: recording: dotnet test'));
assert.equal(runs.length, windows ? 3 : 2, 'dotnet.tests: one dotnet test per project and framework');
assert.ok(runs.every((line) => line.includes('--no-build') && line.includes('--filter')), 'dotnet.tests: without a build, with the filter');

// Everything woven is back as it was.
const bins = [
  path.join(fixtures, 'Shop.Basket.Tests', 'bin', 'nunit-4.6.1', 'Debug', 'net10.0'),
  path.join(fixtures, 'Shop.Receipts.Tests', 'bin', 'Debug', 'net8.0'),
  ...(windows ? [path.join(fixtures, 'Shop.Basket.Tests', 'bin', 'nunit-4.6.1', 'Debug', 'net48')] : []),
];
for (const bin of bins) {
  const left = fs.readdirSync(bin).filter((name) => name.endsWith('.veyr-orig') || name === 'Veyr.Recorder.dll');
  assert.deepEqual(left, [], `dotnet.tests: nothing of Veyr's left in ${bin}`);
  for (const name of ['Shop.Basket.dll', 'Shop.Money.dll']) {
    assert.ok(!fs.readFileSync(path.join(bin, name)).includes('<VeyrMap>'), `dotnet.tests: ${name} in ${bin} is the original`);
  }
}

const sandbox = { window: {} };
vm.runInNewContext(fs.readFileSync(path.join(out, 'site', 'data.js'), 'utf8'), sandbox);
const data = JSON.parse(JSON.stringify(sandbox.window.VEYR_DATA));
const meta = JSON.parse(fs.readFileSync(path.join(out, 'recording', 'meta.json'), 'utf8'));
assert.deepEqual(meta.problems, [], 'dotnet.tests: no problems');
assert.deepEqual(
  meta.scenarios.map((s) => `${s.title}: ${s.steps.map((step) => step.title).join(', ')}`),
  [
    ...Array(windows ? 2 : 1).fill(
      'BasketTests: Rejects_a_quantity_of_zero, Subtotal_adds_every_line, Total_takes_off_ten_percent_from_100(2,500), Total_takes_off_ten_percent_from_100(40,9000)'
    ),
    'ReceiptTests: Prints_a_long_receipt, Prints_the_discount_on_a_large_order',
  ],
  'dotnet.tests: each project in turn, each with its filter'
);
const receipt = data.filter((record) => record.kind === 'scenario').find((scenario) => scenario.title === 'ReceiptTests');
const calls = receipt.steps[1].trace.n.filter((node) => node[0] === 0).map((node) => receipt.steps[1].trace.s[node[6]]);
assert.ok(calls.includes('Money.Format'), 'dotnet.tests: a library two references down is recorded');

// 200,000 lines on one receipt, in one step: Basket.Add 200,000 times; Receipt.Row and Money.Format once a
// line, and for the discount and the total. Recorded as one call each, with its count.
const long = receipt.steps[0].trace;
const timesOf = (name) =>
  long.n.filter((node) => node[0] === 0 && long.s[node[6]] === name).reduce((sum, node) => sum + node[9], 0);
const nodesOf = (name) => long.n.filter((node) => node[0] === 0 && long.s[node[6]] === name).length;
for (const [name, times] of [['Basket.Add', 200000], ['Receipt.Row', 200002], ['Money.Format', 200002]]) {
  assert.equal(timesOf(name), times, `dotnet.tests: ${name} ran ${times} times, and the page says so`);
  assert.equal(nodesOf(name), 1, `dotnet.tests: ${name} is one folded call`);
}
assert.ok(long.n.length < 50, `dotnet.tests: the long receipt's step has ${long.n.length} nodes, not hundreds of thousands`);
const size = fs.statSync(path.join(out, 'recording', 'recording.jsonl')).size;
assert.ok(size < 2_000_000, `dotnet.tests: the recording is ${size} bytes`);
const files = data.filter((record) => record.kind === 'file').map((file) => file.path);
assert.ok(files.includes('recorders/dotnet/fixtures/Shop.Money/Money.cs'), 'dotnet.tests: its file is on the page, with no sources set');
console.log(
  `PASS  dotnet.tests: ${runs.length} test runs from a config of two projects and filters; built, the referenced assemblies found and woven, run, restored`
);

// steps.run as a list: the commands run in turn, in place of the ones dotnet.tests would run (it still
// builds and weaves). Here, the two test runs above, written out, and the second one fails: the exit code
// says so, and the first one's scenario is on the page all the same.
const listed = path.join(dotnetRoot, 'out', 'tests-steps');
fs.rmSync(listed, { recursive: true, force: true });
fs.mkdirSync(listed, { recursive: true });
const basket = slash(path.relative(listed, path.join(fixtures, 'Shop.Basket.Tests', 'Shop.Basket.Tests.csproj')));
fs.writeFileSync(
  path.join(listed, 'veyr.config.json'),
  JSON.stringify({
    dotnet: { tests: [{ project: basket, framework: 'net10.0' }] },
    steps: {
      run: [
        `dotnet test "${basket}" --no-build -f net10.0 --filter "FullyQualifiedName~BasketTests"`,
        `dotnet test "${basket}" --no-build -f net10.0 --filter "Name=Fails_on_purpose"`,
      ],
    },
    out: '.',
  })
);
const second = spawnSync(process.execPath, [cli, 'record'], { cwd: listed, encoding: 'utf8', env });
fs.writeFileSync(path.join(listed, 'record.log'), `${second.stdout}\n${second.stderr}`);
const listedMeta = JSON.parse(fs.readFileSync(path.join(listed, 'recording', 'meta.json'), 'utf8'));
assert.notEqual(second.status, 0, 'steps.run list: a failing command makes the exit code non-zero');
assert.deepEqual(
  listedMeta.scenarios.map((s) => `${s.title}: ${s.steps.length}`),
  ['BasketTests: 4', 'StockTests: 1'],
  `steps.run list: both commands ran, in order\n${second.stdout}`
);
console.log('PASS  steps.run as a list: each command runs in turn, after a failure too, and replaces the dotnet.tests runs');
