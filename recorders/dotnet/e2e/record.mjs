// `veyr record` with a "dotnet" section: weave the built fixture where it stands, record it through
// `dotnet run --no-build`, and put the build output back exactly as it was.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const here = path.dirname(fileURLToPath(import.meta.url));
const bin = path.join(here, '..', 'fixtures', 'Shop.Api', 'bin', 'Debug', 'net10.0');
const cli = path.join(here, '..', '..', '..', 'packages', 'veyr', 'dist', 'cli.js');

const snapshot = () =>
  Object.fromEntries(
    fs
      .readdirSync(bin, { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name)
      .sort()
      .map((name) => [name, createHash('sha1').update(fs.readFileSync(path.join(bin, name))).digest('hex')])
  );

const before = snapshot();
execFileSync(process.execPath, [cli, 'record'], { cwd: path.join(here, 'record'), stdio: 'pipe' });
assert.deepEqual(snapshot(), before, 'the build output is exactly as it was before the recording');

const sandbox = { window: {} };
vm.runInNewContext(fs.readFileSync(path.join(here, '..', 'out', 'record', 'site', 'data.js'), 'utf8'), sandbox);
const data = JSON.parse(JSON.stringify(sandbox.window.VEYR_DATA));
const meta = data.find((record) => record.kind === 'meta');
const files = data.filter((record) => record.kind === 'file');
const scenarios = data.filter((record) => record.kind === 'scenario');

assert.deepEqual(meta.problems, []);
// The SDK's own processes (`dotnet run`, the build) are tools, not the application.
assert.deepEqual(meta.processes.map((p) => `${p.name}:${p.kind}`).sort(), ['api:server', 'http-scenarios:runner']);
assert.equal(scenarios.length, 2);
assert.ok(files.some((file) => file.path.endsWith('Shop.Pricing/PriceCalculator.cs')), 'a library is recorded too');
assert.ok(files.every((file) => file.path.endsWith('.cs') && !/\/(bin|obj)\//.test(file.path)));

const order = scenarios[0].steps[1];
const kinds = order.trace.n.map((node) => node[0]);
assert.ok(kinds.filter((kind) => kind === 0).length >= 5, 'placing an order runs several recorded methods');
assert.ok(kinds.filter((kind) => kind === 4).length >= 2, 'and sends SQL');
console.log('PASS  veyr record weaves, records and restores the .NET fixture');
