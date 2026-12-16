// Records the fixture shop twice (HTTP scenarios, then browser tests) with the
// built command, and checks that the page's data says what really happened.
// Run with `pnpm test:fixtures` after `pnpm build`.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const here = path.dirname(fileURLToPath(import.meta.url));
const cli = path.join(here, '..', 'packages', 'veyr', 'dist', 'cli.js');
const shop = path.join(here, 'shop');

function record(args, out, cwd = shop) {
  execFileSync(process.execPath, [cli, 'record', '--out', out, ...args], { cwd, stdio: 'pipe' });
  return read(out, cwd);
}
function read(out, cwd = shop) {
  const sandbox = { window: {} };
  vm.runInNewContext(fs.readFileSync(path.join(cwd, out, 'site', 'data.js'), 'utf8'), sandbox);
  // Through JSON, so the values belong to this realm and compare with deepEqual.
  const data = JSON.parse(JSON.stringify(sandbox.window.VEYR_DATA));
  const meta = data.find((r) => r.kind === 'meta');
  const files = data.filter((r) => r.kind === 'file');
  return { meta, files, scenarios: data.filter((r) => r.kind === 'scenario') };
}
const names = (step, files) =>
  step.ranFiles.flatMap((r) => r.fns.map((fn) => `${path.basename(files[r.file].path)}:${fn.name}`));
const callsOf = (step) => step.trace.n.filter((n) => n[0] === 0).map((n) => step.trace.s[n[6]]);

// 1. Scenarios that a script reports through the SDK.
{
  const { meta, files, scenarios } = record([], '.veyr-check');
  assert.deepEqual(meta.problems, []);
  assert.equal(scenarios.length, 2);
  const order = scenarios[0].steps[1];
  assert.match(order.text, /POST \/api\/orders/);
  for (const fn of [
    'orders.ts:placeOrder',
    'inventory.ts:reserve',
    'store.ts:saveStock',
    'store.ts:insertOrder',
  ]) {
    assert.ok(names(order, files).includes(fn), `${fn} should have run when an order was placed`);
  }
  // Call order survives an await: saveStock is called by reserve, not by the request.
  const { n, s } = order.trace;
  const save = n.findIndex((node) => node[0] === 0 && s[node[6]] === 'saveStock');
  assert.equal(s[n[n[save][2]][6]], 'reserve');
  // Two effects the app reports itself, and one only the project's own provider can see.
  assert.deepEqual(
    order.effects.map((e) => e.kind),
    ['store-write', 'store-write', 'email']
  );
  assert.match(order.effects[2].show.value, /Order 1 confirmed/);
  assert.equal(order.calls[0].status, 201);
  const refused = scenarios[1].steps.find((step) => step.calls.some((c) => c.status === 409));
  assert.ok(refused, 'the refused order is recorded with its 409');
  assert.ok(!callsOf(refused).includes('insertOrder'), 'a refused order inserts nothing');

  // The same recording as text, for a reader with no browser.
  const report = (...args) =>
    execFileSync(process.execPath, [cli, 'report', '--out', '.veyr-check', ...args], {
      cwd: shop,
      encoding: 'utf8',
    });
  const summary = report();
  assert.match(summary, /shop \(server\): \d+ calls, \d+ requests received/);
  assert.match(summary, /Problems: none/);
  assert.match(summary, /1\.2 POST \/api\/orders \(2 tea\)\n\s+requests: POST \/api\/orders 201/);
  const step = report('--step', '1.2');
  assert.match(step, /\[shop\] receives POST \/api\/orders/);
  // Indented under what called it: placeOrder, then reserve one level deeper.
  assert.match(
    step,
    /\n( +)\[shop\] placeOrder {2}fixtures\/shop\/src\/services\/orders\.ts:\d+\n\1 {2}\[shop\] reserve /
  );
  assert.equal(JSON.parse(report('--json')).scenarios.length, 2);
}

// 2. The same shop driven by Playwright tests that know nothing about Veyr.
{
  const { meta, files, scenarios } = record(['--config', 'veyr.playwright.json'], '.veyr-check');
  assert.deepEqual(meta.problems, []);
  assert.deepEqual([...new Set(meta.processes.map((p) => p.kind))].sort(), ['browser', 'runner', 'server']);
  assert.deepEqual(
    scenarios.map((sc) => [sc.title, sc.status, sc.steps.length]),
    [
      ['a customer buys tea', 'passed', 3],
      ['the last mug cannot be bought twice', 'passed', 3],
      ['the API refuses a quantity of zero', 'passed', 1],
      ['the price list is readable without a browser', 'passed', 1],
    ]
  );
  const click = scenarios[0].steps[2];
  assert.match(click.text, /^click /);
  assert.equal(click.source.file, 'fixtures/shop/tests/shop.spec.ts');
  assert.equal(click.source.line, 7);
  assert.ok(click.frames.length >= 1, 'a screen was captured');
  const ran = names(click, files);
  for (const fn of ['app.js:buy', 'api.js:postJson', 'orders.ts:placeOrder']) {
    assert.ok(ran.includes(fn), `${fn} should have run on the click`);
  }
  // The browser's request and the server's handling of it are one chain.
  const { n } = click.trace;
  const received = n.find((node) => node[0] === 2 && node[2] >= 0);
  assert.ok(
    received && n[received[2]][0] === 1,
    'the request the server received hangs off the one the browser sent'
  );
  const when = scenarios[1].steps[1];
  assert.deepEqual([when.keyword, when.text], ['When', 'the customer asks for 3 mugs']);
  assert.equal(scenarios[2].steps[0].calls[0].status, 400);
}

// 3. A session clicked through by hand. Here a script stands in for the hand:
//    it performs real clicks and typing, and waits as a person would.
{
  const { explore } = createRequire(import.meta.url)('../packages/veyr/dist/explore.js');
  await explore({
    cwd: shop,
    url: 'http://127.0.0.1:4310/',
    out: '.veyr-check',
    headless: true,
    log: () => undefined,
    drive: async (page) => {
      // The page has a clock that ticks four times a second, so it never goes
      // quiet: each step ends a while after the last thing the person did.
      await page.waitForTimeout(2600);
      await page.getByLabel('Quantity of Green tea').fill('2');
      await page.waitForTimeout(600);
      await page.getByRole('button', { name: 'Buy Green tea' }).click();
      await page.waitForTimeout(2600);
      await page.getByRole('button', { name: 'Buy Stoneware mug' }).click();
      await page.waitForTimeout(600);
    },
  });
  const { meta, files, scenarios } = read('.veyr-check');
  assert.deepEqual(meta.problems, []);
  assert.equal(scenarios.length, 1);
  assert.ok(!scenarios[0].status, 'a session that was explored neither passed nor failed');
  // A field reports its change when the person leaves it, so typing and the
  // click that follows are one burst, and one step.
  assert.deepEqual(
    scenarios[0].steps.map((step) => step.text),
    [
      'open /',
      'fill "Quantity of Green tea" with "2", then click "Buy Green tea"',
      'click "Buy Stoneware mug"',
    ]
  );
  const [open, buy] = scenarios[0].steps;
  for (const fn of ['app.js:buy', 'orders.ts:placeOrder']) {
    assert.ok(names(buy, files).includes(fn), `${fn} should have run on the click`);
  }
  assert.ok(buy.frames.length >= 1, 'the click has a screen');
  assert.ok(!names(open, files).includes('orders.ts:placeOrder'), 'opening the page places no order');
}

// 4. A CommonJS project whose tests are TypeScript. Playwright compiles those as they are
//    required, and a recorder that gets in the way of that breaks every test before it starts.
{
  const cjs = path.join(here, 'cjs');
  const { meta, files, scenarios } = record(['--', 'pnpm', 'exec', 'playwright', 'test'], '.veyr-check', cjs);
  assert.deepEqual(meta.problems, []);
  assert.deepEqual(
    scenarios.map((sc) => [sc.title, sc.status, sc.steps.map((step) => step.text)]),
    [['a basket adds up its lines', 'passed', ['two teas and a mug']]]
  );
  const ran = names(scenarios[0].steps[0], files);
  for (const fn of ['basket.ts:basketTotal', 'basket.ts:lineTotal']) {
    assert.ok(ran.includes(fn), `${fn} should have run in the CommonJS project's test`);
  }
  assert.equal(scenarios[0].steps[0].source.file, 'fixtures/cjs/tests/basket.spec.ts');
  assert.equal(scenarios[0].steps[0].source.line, 5);
  fs.rmSync(path.join(cjs, '.veyr-check'), { recursive: true, force: true });
}

fs.rmSync(path.join(shop, '.veyr-check'), { recursive: true, force: true });
console.log('fixtures: ok');
