// A browser driving the .NET shop: the click, the page's own JavaScript, the request, the C#
// methods and the SQL must come out as one linked chain. Uses `veyr explore` with a script
// standing in for the person.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const here = path.dirname(fileURLToPath(import.meta.url));
const { explore } = createRequire(import.meta.url)('../../../packages/veyr/dist/explore.js');

await explore({
  cwd: path.join(here, 'record'),
  url: 'http://127.0.0.1:4321/',
  out: '../../out/browser',
  headless: true,
  log: () => undefined,
  drive: async (page) => {
    await page.waitForTimeout(1500);
    await page.getByRole('button', { name: 'Buy Kettle' }).click();
    await page.waitForTimeout(1500);
    await page.getByRole('button', { name: 'Buy Samovar' }).click();
    await page.waitForTimeout(1500);
  },
});

const sandbox = { window: {} };
vm.runInNewContext(fs.readFileSync(path.join(here, '..', 'out', 'browser', 'site', 'data.js'), 'utf8'), sandbox);
const data = JSON.parse(JSON.stringify(sandbox.window.VEYR_DATA));
const meta = data.find((record) => record.kind === 'meta');
const files = data.filter((record) => record.kind === 'file');
const [scenario] = data.filter((record) => record.kind === 'scenario');

if (process.argv.includes('--print')) {
  console.log(meta.processes.map((p) => `${p.name}:${p.kind}`), meta.problems);
  for (const step of scenario.steps) {
    const T = step.trace;
    console.log(step.text);
    T?.n.forEach((n, i) => console.log(`  ${i} kind ${n[0]} proc ${n[1]} parent ${n[2]} ${T.s[n[7]]}`));
  }
}

assert.deepEqual(meta.problems, []);
assert.deepEqual(
  scenario.steps.map((step) => step.text),
  ['open /', 'click "Buy Kettle"', 'click "Buy Samovar"']
);
const KIND = { call: 0, out: 1, in: 2, response: 3, effect: 4 };
const buy = scenario.steps[1];
const nodes = buy.trace.n;
const label = (node) => buy.trace.s[node[7]];
const processOf = (node) => meta.processes[node[1]];
/** Every node on the way up from this one. */
const chain = (index) => {
  const up = [];
  for (let at = nodes[index][2]; at >= 0; at = nodes[at][2]) up.push(nodes[at]);
  return up;
};

const sql = nodes.findIndex((node) => node[0] === KIND.effect && /insert/i.test(buy.trace.s[node[6]]));
assert.ok(sql >= 0, 'buying a kettle inserts a row');
const above = chain(sql);
assert.ok(
  above.some((node) => node[0] === KIND.call && processOf(node).kind === 'server' && /Place/.test(label(node))),
  'the INSERT is beneath the C# method that placed the order'
);
assert.ok(
  above.some((node) => node[0] === KIND.call && processOf(node).kind === 'browser' && label(node) === 'buy'),
  "and that is beneath the page's own buy(), across the request"
);
assert.ok(files.some((file) => file.path.endsWith('wwwroot/shop.js')), 'the page’s script is a recorded file');
assert.ok(files.some((file) => file.path.endsWith('Services/OrderService.cs')));
assert.ok(buy.frames.length >= 1, 'with a screen');

const refused = scenario.steps[2];
assert.ok(
  refused.trace.n.some((node) => node[0] === KIND.response && refused.trace.s[node[7]] === '409'),
  'an order for something out of stock is refused with 409'
);
console.log('PASS  a click in the browser is linked through to C# and SQL');
