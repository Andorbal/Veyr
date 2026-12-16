/**
 * End-to-end check of the .NET recorder spike. Expects run.sh to have built and woven the fixture.
 *
 * Runs one scenario of six steps against the unwoven app and against the woven app (with a fake
 * collector and the startup hook), then asserts what the events say. Exits 1 if any check fails.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { startCollector } from './fake-collector.mjs';
import { fixtureSource, outDir, repoRoot, requireBuilt, startApp, unwovenDir, wovenDir } from './harness.mjs';

const sdkPath = path.join(repoRoot, 'packages/sdk/dist/index.js');
if (!fs.existsSync(sdkPath)) {
  console.error(`${sdkPath} is missing: build the SDK first (pnpm --filter ./packages/sdk build)`);
  process.exit(1);
}
const { validateEvent, linesOf } = await import(pathToFileURL(sdkPath).href);
requireBuilt();

// ------------------------------------------------------------------------------- checks
let failed = 0;
function check(label, ok, detail = '') {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `\n      ${detail}` : ''}`);
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ----------------------------------------------------------------------------- scenario
async function send(base, method, url, body, link) {
  const response = await fetch(base + url, {
    method,
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(link ? { 'x-veyr-link': link } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return {
    request: `${method} ${url}`,
    status: response.status,
    contentType: response.headers.get('content-type'),
    body: await response.text(),
  };
}

const crowd = 30;

/** The same six steps for every run. `endStep(n)` is where a collector would send `mark`. */
async function scenario(base, endStep = async () => undefined) {
  const responses = [];
  responses.push(await send(base, 'GET', '/products'));
  await endStep(1);
  responses.push(await send(base, 'POST', '/orders', { reference: 'A', productId: 1, quantity: 2 }));
  await endStep(2);
  responses.push(
    ...(await Promise.all([
      send(base, 'POST', '/orders', { reference: 'B', productId: 1, quantity: 1 }),
      send(base, 'POST', '/orders', { reference: 'C', productId: 2, quantity: 3 }),
    ]))
  );
  await endStep(3);
  responses.push(await send(base, 'POST', '/orders', { reference: 'D', productId: 3, quantity: 1 }));
  await endStep(4);
  responses.push(await send(base, 'GET', '/orders/A', undefined, 'link-7'));
  responses.push(await send(base, 'GET', '/products'));
  await endStep(5);
  // Thirty at once, all refused (product 3 has no stock), so the answers do not depend on who wins.
  responses.push(
    ...(await Promise.all(
      Array.from({ length: crowd }, (_, n) => send(base, 'POST', '/orders', { reference: `crowd-${n}`, productId: 3, quantity: 1 }))
    ))
  );
  await endStep(6);
  return responses;
}

// The warehouse latency makes the two concurrent orders overlap for certain.
const latencyMs = 40;

// ------------------------------------------------------------------ run 1: the app as built
const plain = await startApp({ dir: unwovenDir, name: 'unwoven', latencyMs });
const expected = await scenario(plain.base);
await plain.stop();

// ------------------------------------------------------- run 2: woven, collector, startup hook
const eventsFile = path.join(outDir, 'events.jsonl');
const collector = await startCollector({ out: eventsFile, root: repoRoot });
const woven = await startApp({ dir: wovenDir, name: 'woven', latencyMs, recording: { collector: collector.address, hook: true } });
await collector.waitForProvider();
const actual = await scenario(woven.base, (step) => collector.mark(step));
// A collector that dies must not take the app with it.
collector.dropProviders();
const afterDrop = await send(woven.base, 'POST', '/orders', { reference: 'E', productId: 2, quantity: 1 });
const afterDropList = await send(woven.base, 'GET', '/orders/E');
await woven.stop();
await collector.close();
const wovenOutput = woven.output();

// --------------------------------------- run 3: woven, nothing set: the recorder must do nothing
const idle = await startApp({ dir: wovenDir, name: 'woven-idle', latencyMs });
const idleResponses = await scenario(idle.base);
await idle.stop();

// ------------------- run 4: woven, collector, NO startup hook: the module initializer alone boots it
const noHookFile = path.join(outDir, 'events-no-hook.jsonl');
const noHookCollector = await startCollector({ out: noHookFile, root: repoRoot });
const noHook = await startApp({ dir: wovenDir, name: 'woven-no-hook', latencyMs, recording: { collector: noHookCollector.address, hook: false } });
let noHookConnected = true;
await noHookCollector.waitForProvider(5000).catch(() => (noHookConnected = false));
await send(noHook.base, 'POST', '/orders', { reference: 'A', productId: 1, quantity: 2 });
if (noHookConnected) await noHookCollector.mark(1);
await noHook.stop();
await noHookCollector.close();

// ---------------- run 6: the app as built (not woven) with the startup hook: requests and SQL only
const hookOnlyCollector = await startCollector({ out: path.join(outDir, 'events-hook-only.jsonl'), root: repoRoot });
const hookOnly = await startApp({ dir: unwovenDir, name: 'hook-only', latencyMs, recording: { collector: hookOnlyCollector.address, hook: true } });
await hookOnlyCollector.waitForProvider();
await send(hookOnly.base, 'POST', '/orders', { reference: 'A', productId: 1, quantity: 2 });
await hookOnlyCollector.mark(1);
await hookOnly.stop();
await hookOnlyCollector.close();

// ------------------------------------------------- run 5: collector address that nobody listens on
const absent = await startApp({ dir: wovenDir, name: 'woven-absent', latencyMs, recording: { collector: 'tcp://127.0.0.1:9?token=x', hook: true } });
const absentResponse = await send(absent.base, 'POST', '/orders', { reference: 'A', productId: 1, quantity: 2 });
await absent.stop();

// ====================================================================================== asserts
const all = collector.events;
const events = all.map((entry) => entry.event);

console.log(`\n${events.length} events in ${path.relative(repoRoot, eventsFile)}\n`);

// (a) shape
{
  const unparsable = all.filter((entry) => entry.event === null);
  const problems = [];
  for (const entry of [...all, ...noHookCollector.events]) {
    if (entry.event) for (const problem of validateEvent(entry.event)) problems.push(`${problem}  <-  ${entry.raw}`);
  }
  check('(a) every line is JSON', unparsable.length === 0, unparsable[0]?.raw);
  check(`(a) every event passes validateEvent from packages/sdk (${events.length + noHookCollector.events.length} events)`, problems.length === 0, problems.slice(0, 3).join('\n      '));
  const hello = events[0];
  check(
    '(a) the first line is hello: v 0, provider dotnet, process api, kind server, with the token',
    hello?.type === 'hello' && hello.v === 0 && hello.provider === 'dotnet' && hello.process === 'api' && hello.kind === 'server' && hello.token === 'spike-token',
    JSON.stringify(hello)
  );
  const timed = events.filter((event) => typeof event.t === 'number');
  const now = Date.now();
  check('(a) every t is a Unix-epoch millisecond from this run', timed.every((event) => event.t > now - 120_000 && event.t <= now + 1000));
  const ids = events.filter((event) => event.type === 'call' || event.type === 'request.in').map((event) => event.id);
  check('(a) ids are unique across calls and requests', new Set(ids).size === ids.length);
}

// Split into steps: everything up to and including `marked n` belongs to step n.
const steps = new Map();
{
  let current = [];
  for (const event of events) {
    current.push(event);
    if (event.type === 'marked') {
      steps.set(event.step, current);
      current = [];
    }
  }
  check('marks 1 to 6 were each answered with marked', same([...steps.keys()], [1, 2, 3, 4, 5, 6]), `got ${[...steps.keys()]}`);
}

// The tree: calls and requests by id, children by parent.
const byId = new Map();
const children = new Map();
for (const event of events) {
  if (event.type !== 'call' && event.type !== 'request.in') continue;
  byId.set(event.id, event);
  if (event.type === 'call' && event.parent) {
    if (!children.has(event.parent)) children.set(event.parent, []);
    children.get(event.parent).push(event);
  }
}
const kids = (node, name) => (children.get(node?.id) ?? []).filter((call) => !name || call.name === name);
const rootOf = (node) => {
  let at = node;
  while (at?.parent) at = byId.get(at.parent);
  return at;
};
const sqlUnder = (node, step) => (steps.get(step) ?? []).filter((event) => event.type === 'effect' && event.kind === 'sql' && event.parent === node?.id);
const requestsIn = (step, method, url) =>
  (steps.get(step) ?? []).filter((event) => event.type === 'request.in' && event.method === method && event.url === url);
const responseTo = (request) => events.find((event) => event.type === 'response' && event.request === request?.id);

const source = (file) => fs.readFileSync(path.join(fixtureSource, file), 'utf8').split('\n');
const lineOf = (file, text) => {
  const at = source(file).findIndex((line) => line.includes(text));
  if (at < 0) throw new Error(`"${text}" is not in ${file}`);
  return at + 1;
};
const orderFile = 'recorders/dotnet/fixtures/Shop.Api/Services/OrderService.cs';
const inventoryFile = 'recorders/dotnet/fixtures/Shop.Api/Services/InventoryService.cs';

/**
 * request → handler → PlaceAsync → ReserveAsync, as far as it can be followed. The request has a second
 * child besides the handler: the `options => options.UseSqlite(...)` lambda in Program.cs, which the
 * container runs once per request to configure the DbContext.
 */
function orderTree(request) {
  const direct = kids(request);
  const handler = direct.find((call) => kids(call, 'OrderService.PlaceAsync').length > 0);
  const others = direct.filter((call) => call !== handler);
  const place = kids(handler, 'OrderService.PlaceAsync')[0];
  const reserve = kids(place, 'InventoryService.ReserveAsync')[0];
  return { request, handler, others, place, reserve };
}
const handlerLine = lineOf('Program.cs', 'app.MapPost("/orders"');
const optionsLine = lineOf('Program.cs', 'options.UseSqlite');
const chainOk = (tree) =>
  tree.handler?.indirect === true &&
  tree.handler.name === 'Program.Main.lambda' &&
  tree.handler.line === handlerLine &&
  tree.others.every((call) => call.indirect === true && call.name === 'Program.Main.lambda' && call.line === optionsLine) &&
  tree.others.length <= 1 &&
  kids(tree.handler, 'OrderService.PlaceAsync').length === 1 &&
  tree.place.indirect === undefined &&
  kids(tree.place, 'InventoryService.ReserveAsync').length === 1 &&
  tree.reserve.indirect === undefined;
const describe = (node, depth = 0) =>
  node ? `${'  '.repeat(depth)}${node.type === 'call' ? node.name : `${node.method} ${node.url}`} [${node.id}]\n${kids(node).map((kid) => describe(kid, depth + 1)).join('')}` : '(missing)\n';

// (b) the call tree of one order
{
  const request = requestsIn(2, 'POST', '/orders')[0];
  const tree = orderTree(request);
  console.log(describe(request, 3).trimEnd());
  check('(b) step 2 has one request.in POST /orders, answered 201', requestsIn(2, 'POST', '/orders').length === 1 && responseTo(request)?.status === 201);
  check(
    '(b) each step holds the response of every request it began (the answer to mark waits for requests in flight)',
    [1, 2, 3, 4, 5, 6].every((step) => steps.get(step).filter((event) => event.type === 'request.in').every((began) => steps.get(step).includes(responseTo(began))))
  );
  check('(b) request -> handler (indirect) -> OrderService.PlaceAsync -> InventoryService.ReserveAsync', Boolean(request) && chainOk(tree));
  check(
    '(b) a sync call made by ReserveAsync after `await Task.Yield()` has ReserveAsync as parent',
    kids(tree.reserve, 'StockPolicy.CanReserve').length === 1
  );
  check(
    '(b) calls made by PlaceAsync after its await resumed (PriceCalculator.Total, PlaceResult.Placed) have PlaceAsync as parent',
    kids(tree.place, 'PriceCalculator.Total').length === 1 && kids(tree.place, 'PlaceResult.Placed').length === 1
  );
  // PriceCalculator lives in a second woven assembly, Shop.Pricing.dll.
  const total = kids(tree.place, 'PriceCalculator.Total')[0];
  check(
    '(b) a call into a second woven assembly is in the same tree, with its own file: Shop.Pricing/PriceCalculator.cs lines 5-8',
    total?.file === 'recorders/dotnet/fixtures/Shop.Pricing/PriceCalculator.cs' && total.line === 5 && total.end === 8 && events.some((event) => event.type === 'source' && event.file === total.file),
    JSON.stringify(total)
  );
  const signature = lineOf('Services/OrderService.cs', 'public async Task<PlaceResult> PlaceAsync');
  const lastLine = lineOf('Services/OrderService.cs', 'return PlaceResult.Placed(order);');
  check(
    `(b) PlaceAsync's call names ${orderFile}, line ${signature} (its signature), end ${lastLine + 1} (its closing brace)`,
    tree.place?.file === orderFile && tree.place?.line === signature && tree.place?.end === lastLine + 1,
    `file ${tree.place?.file} line ${tree.place?.line} end ${tree.place?.end}`
  );
}

// (c) two concurrent requests
{
  const requests = requestsIn(3, 'POST', '/orders');
  const [first, second] = requests.map(orderTree);
  check('(c) step 3 has two request.in POST /orders, both answered within the step', requests.length === 2 && steps.get(3).filter((event) => event.type === 'response').length === 2);
  if (requests.length === 2) {
    const overlap = first.request.t < responseTo(second.request)?.t && second.request.t < responseTo(first.request)?.t;
    check('(c) the two requests overlapped in time (each began before the other was answered)', overlap);
    check('(c) each request has its own handler -> PlaceAsync -> ReserveAsync chain', chainOk(first) && chainOk(second));
    const calls = steps.get(3).filter((event) => event.type === 'call');
    const roots = calls.map((call) => rootOf(call)?.id);
    const perRoot = (id) => calls.filter((call, index) => roots[index] === id).map((call) => call.name).sort();
    check(
      `(c) all ${calls.length} calls of the step descend from one of the two requests, the same calls under each`,
      roots.every((id) => id === first.request.id || id === second.request.id) && same(perRoot(first.request.id), perRoot(second.request.id)),
      `${perRoot(first.request.id)} | ${perRoot(second.request.id)}`
    );
    const sqlShape = (tree) => [sqlUnder(tree.reserve, 3).length, sqlUnder(tree.place, 3).length];
    check('(c) each tree has its own SQL: 2 statements under ReserveAsync, 1 under PlaceAsync', same(sqlShape(first), [2, 1]) && same(sqlShape(second), [2, 1]), `${sqlShape(first)} | ${sqlShape(second)}`);
  }
}

// (c) thirty concurrent requests
{
  const trees = requestsIn(6, 'POST', '/orders').map(orderTree);
  const calls = steps.get(6).filter((event) => event.type === 'call');
  const shape = (tree) =>
    calls
      .filter((call) => rootOf(call)?.id === tree.request.id)
      .map((call) => `${byId.get(call.parent)?.name ?? 'request'}>${call.name}`)
      .sort()
      .join(' ');
  const shapes = new Set(trees.map(shape));
  const ownSql = trees.every((tree) => sqlUnder(tree.reserve, 6).length === 1 && sqlUnder(tree.place, 6).length === 0 && sqlUnder(tree.request, 6).length === 0);
  check(
    `(c) step 6: ${crowd} concurrent requests give ${crowd} trees of one identical shape, ${calls.length} calls in all, none outside a tree`,
    trees.length === crowd && shapes.size === 1 && trees.every(chainOk) && calls.every((call) => rootOf(call)?.type === 'request.in') && calls.length === crowd * 6,
    [...shapes].join('\n      ')
  );
  check(`(c) step 6: each of the ${crowd} trees has exactly one SQL statement, under its own ReserveAsync`, ownSql && steps.get(6).filter((event) => event.type === 'effect').length === crowd);
}

// (d) lines per step
{
  const ran = (step, file) => {
    const lines = new Set();
    for (const event of steps.get(step) ?? []) if (event.type === 'lines' && event.file === file) for (const line of linesOf(event.ran)) lines.add(line);
    return lines;
  };
  const happy = lineOf('Services/OrderService.cs', 'db.Orders.Add(order);');
  const outOfStock = [
    lineOf('Services/OrderService.cs', 'var message = $"Only'),
    lineOf('Services/OrderService.cs', 'return PlaceResult.Failed(PlaceStatus.OutOfStock'),
  ];
  const unknown = lineOf('Services/OrderService.cs', 'return PlaceResult.Failed(PlaceStatus.UnknownProduct');
  const step2 = ran(2, orderFile);
  const step4 = ran(4, orderFile);
  check(`(d) step 2 (order placed): OrderService.cs line ${happy} ran, out-of-stock lines ${outOfStock} did not`, step2.has(happy) && outOfStock.every((line) => !step2.has(line)), `ran: ${[...step2]}`);
  check(`(d) step 4 (out of stock): lines ${outOfStock} ran, line ${happy} did not`, outOfStock.every((line) => step4.has(line)) && !step4.has(happy), `ran: ${[...step4]}`);
  check(`(d) the unknown-product line ${unknown} ran in no step`, [1, 2, 3, 4, 5, 6].every((step) => !ran(step, orderFile).has(unknown)));
  check('(d) step 1 (GET /products) ran no line of OrderService.PlaceAsync', !ran(1, orderFile).has(happy) && !ran(1, orderFile).has(lineOf('Services/OrderService.cs', 'var reservation = await')));
  const inventoryRefusal = lineOf('Services/InventoryService.cs', 'ReserveOutcome.OutOfStock, product.PriceCents');
  check(`(d) InventoryService.cs line ${inventoryRefusal} (refusal) ran in step 4 only`, ran(4, inventoryFile).has(inventoryRefusal) && !ran(2, inventoryFile).has(inventoryRefusal) && !ran(3, inventoryFile).has(inventoryRefusal));

  const sources = events.filter((event) => event.type === 'source');
  const orderSource = sources.filter((event) => event.file === orderFile);
  const executable = linesOf(orderSource[0]?.executable ?? []);
  check('(d) one `source` event per file, sent once', new Set(sources.map((event) => event.file)).size === sources.length && orderSource.length === 1, `${sources.length} source events`);
  check('(d) `source` for OrderService.cs lists all three branches as executable', [happy, unknown, ...outOfStock].every((line) => executable.has(line)));
  const everRan = new Set([1, 2, 3, 4, 5, 6].flatMap((step) => [...ran(step, orderFile)]));
  check('(d) every line reported as ran is in the file\'s executable lines', [...everRan].every((line) => executable.has(line)));
}

// (e) SQL
{
  const tree = orderTree(requestsIn(2, 'POST', '/orders')[0]);
  const underReserve = sqlUnder(tree.reserve, 2).map((effect) => effect.text);
  const underPlace = sqlUnder(tree.place, 2).map((effect) => effect.text);
  check(
    '(e) under ReserveAsync: SELECT ... FROM "Products", then UPDATE "Products"',
    underReserve.length === 2 && /^SELECT[\s\S]*FROM "Products"/.test(underReserve[0]) && /^UPDATE "Products"/.test(underReserve[1]),
    underReserve.map((text) => text.split('\n')[0]).join(' | ')
  );
  check('(e) under PlaceAsync: INSERT INTO "Orders"', underPlace.length === 1 && /^INSERT INTO "Orders"/.test(underPlace[0]), underPlace.map((text) => text.split('\n')[0]).join(' | '));
  const refused = orderTree(requestsIn(4, 'POST', '/orders')[0]);
  const refusedSql = (steps.get(4) ?? []).filter((event) => event.type === 'effect');
  check(
    '(e) the out-of-stock request (409) ran exactly one statement, the SELECT under ReserveAsync',
    responseTo(refused.request)?.status === 409 && refusedSql.length === 1 && refusedSql[0].parent === refused.reserve?.id && /^SELECT/.test(refusedSql[0].text)
  );
  const orphans = events.filter((event) => event.type === 'effect' && event.parent && !byId.has(event.parent));
  check('(e) every effect with a parent names a call or request that was sent', orphans.length === 0);
}

// requests and responses
{
  const requests = events.filter((event) => event.type === 'request.in' && event.url !== '/__ready');
  const statuses = requests.map((request) => responseTo(request)?.status);
  check('requests: one request.in per HTTP request of the scenario, each with its response status', same(statuses.slice().sort(), actual.map((response) => response.status).sort()), `${statuses} vs ${actual.map((response) => response.status)}`);
  const linked = requests.filter((request) => request.link !== undefined);
  check('requests: the one request sent with an x-veyr-link header carries it as `link`; no other request has a link', linked.length === 1 && linked[0].url === '/orders/A' && linked[0].link === 'link-7');
  const dangling = events.filter((event) => event.type === 'call' && event.parent && !byId.has(event.parent));
  check('every call with a parent names a call or request that was sent', dangling.length === 0);
}

// (f) the app behaves the same
{
  check(`(f) ${expected.length} HTTP responses (status, content-type, body) identical: unwoven vs woven and recorded`, same(expected, actual), firstDifference(expected, actual));
  check('(f) identical again for the woven app run with no VEYR_COLLECTOR and no hook', same(expected, idleResponses), firstDifference(expected, idleResponses));
  check(`(f) statuses were 200, 201, 201, 201, 409, 200, 200, then ${crowd} times 409`, same(expected.map((response) => response.status), [200, 201, 201, 201, 409, 200, 200, ...Array(crowd).fill(409)]));
}
function firstDifference(a, b) {
  const at = a.findIndex((response, index) => !same(response, b[index]));
  return at < 0 ? '' : `${JSON.stringify(a[at])}\n      ${JSON.stringify(b[at])}`;
}

// robustness
{
  check('robust: after the collector dropped the connection the app still answers (201, then 200)', afterDrop.status === 201 && afterDropList.status === 200, `${afterDrop.status} ${afterDropList.status}`);
  check('robust: with VEYR_COLLECTOR pointing at a closed port the app starts and answers 201', absentResponse.status === 201);
  check('robust: the woven app logged no unhandled exception', !/Unhandled exception|fail:|crit:/.test(wovenOutput), wovenOutput.slice(0, 400));
}

// module initializer alone (the .NET Framework route)
{
  const got = noHookCollector.events.map((entry) => entry.event);
  const calls = got.filter((event) => event?.type === 'call');
  check('no hook: the woven assembly connects by itself (module initializer -> Rt.Boot) and says hello', noHookConnected && got[0]?.type === 'hello');
  check(
    'no hook: calls and lines still arrive; no request.in and no sql (those need the hook)',
    calls.some((call) => call.name === 'OrderService.PlaceAsync') && got.some((event) => event?.type === 'lines') && !got.some((event) => event?.type === 'request.in' || event?.type === 'effect')
  );
  const place = calls.find((call) => call.name === 'OrderService.PlaceAsync');
  const reserve = calls.find((call) => call.name === 'InventoryService.ReserveAsync');
  check('no hook: PlaceAsync -> ReserveAsync parent link holds without a request above it', Boolean(place) && reserve?.parent === place?.id);
}

// startup hook alone, on an assembly that was never woven
{
  const got = hookOnlyCollector.events.map((entry) => entry.event);
  const request = got.find((event) => event.type === 'request.in' && event.url === '/orders');
  const sql = got.filter((event) => event.type === 'effect' && event.parent === request?.id);
  const problems = got.flatMap((event) => validateEvent(event));
  check(
    'hook only (unwoven app): request.in, response 201 and 3 SQL statements whose parent is the request; no calls; all valid',
    Boolean(request) && got.some((event) => event.type === 'response' && event.request === request.id && event.status === 201) && sql.length === 3 && !got.some((event) => event.type === 'call' || event.type === 'lines') && problems.length === 0,
    `${sql.length} sql, problems: ${problems.slice(0, 2)}`
  );
}

console.log(failed === 0 ? '\nALL CHECKS PASSED' : `\n${failed} CHECK(S) FAILED`);
process.exit(failed === 0 ? 0 : 1);
