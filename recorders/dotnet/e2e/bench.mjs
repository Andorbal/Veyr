/**
 * What recording costs. The Release build of the fixture, four ways:
 *
 *   unwoven          the app as built
 *   hook only        unwoven, with the startup hook: request.in / response / sql, no calls, no lines
 *   woven, idle      woven, VEYR_COLLECTOR unset: what the rewrite costs when nothing is recording
 *   woven, recording woven, startup hook, collector connected and reading
 *
 * against three requests, sent one after another on one connection:
 *
 *   GET /products    1 SQL statement, 2 recorded calls
 *   POST /orders     the out-of-stock path: 1 SQL statement, 6 recorded calls, one real thread hop
 *   GET /bench/fib   CPU only: 57,313 recorded calls per request (Fibonacci.Of(22))
 *
 * A rough number from one machine, not a benchmark suite: the median of ROUNDS rounds.
 */
import path from 'node:path';
import { startCollector } from './fake-collector.mjs';
import { hookPath, outDir, repoRoot, requireBuilt, startApp } from './harness.mjs';

requireBuilt();
const ROUNDS = 5;
const FIB = 22;
const fibCalls = 57_313;

const workloads = [
  { name: 'GET /products', warm: 300, count: 1500, send: (base) => fetch(`${base}/products`) },
  {
    name: 'POST /orders (409)',
    warm: 300,
    count: 1500,
    send: (base) =>
      fetch(`${base}/orders`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ reference: 'bench', productId: 3, quantity: 1 }),
      }),
  },
  // 20 requests are 1.1 million calls: under the recorder's buffer limit of 2 million, so none are dropped.
  { name: `GET /bench/fib/${FIB}`, warm: 20, count: 20, send: (base) => fetch(`${base}/bench/fib/${FIB}`) },
];

const unwoven = path.join(outDir, 'unwoven-release');
const woven = path.join(outDir, 'woven-release');
const configurations = [
  { name: 'unwoven', dir: unwoven, collector: false, hook: false },
  { name: 'hook only', dir: unwoven, collector: true, hook: true },
  { name: 'woven, idle', dir: woven, collector: false, hook: false },
  { name: 'woven, recording', dir: woven, collector: true, hook: true },
];

async function time(base, workload, count) {
  const started = performance.now();
  for (let n = 0; n < count; n++) {
    const response = await workload.send(base);
    await response.arrayBuffer();
  }
  return (performance.now() - started) / count;
}
const median = (values) => values.slice().sort((a, b) => a - b)[Math.floor(values.length / 2)];

const results = {};
for (const configuration of configurations) {
  const collector = configuration.collector
    ? await startCollector({ out: path.join(outDir, 'bench-events.jsonl'), root: repoRoot, keep: false })
    : null;
  const app = await startApp({
    dir: configuration.dir,
    name: `bench-${configuration.name.replace(/\W+/g, '-')}`,
    recording: collector ? { collector: collector.address, hook: configuration.hook } : null,
  });
  if (collector) await collector.waitForProvider();
  results[configuration.name] = {};
  let step = 0;
  for (const workload of workloads) {
    await time(app.base, workload, workload.warm);
    if (collector) await collector.mark(++step);
    const linesBefore = collector?.received.lines ?? 0;
    const startedAt = performance.now();
    const rounds = [];
    for (let round = 0; round < ROUNDS; round++) {
      rounds.push(await time(app.base, workload, workload.count));
      // End a step between rounds, as a real run would: buffers flush, line counters reset.
      if (collector) await collector.mark(++step);
    }
    results[configuration.name][workload.name] = median(rounds);
    // How fast events reached the collector while this workload ran, the waits for `marked` included.
    results[configuration.name][`${workload.name} events/s`] = ((collector?.received.lines ?? 0) - linesBefore) / ((performance.now() - startedAt) / 1000);
  }
  results[configuration.name].lines = collector?.received.lines ?? 0;
  const stillRecording = collector ? collector.providers().length > 0 : null;
  await app.stop();
  const dropped = [...app.output().matchAll(/(\d+) events were dropped/g)].reduce((sum, match) => sum + Number(match[1]), 0);
  results[configuration.name].dropped = dropped;
  await collector?.close();
  if (stillRecording === false) {
    console.error(`${configuration.name}: the provider had stopped recording before the end; its numbers are not valid`);
    process.exitCode = 1;
  }
}

const base = results.unwoven;
console.log(`hook: ${path.relative(repoRoot, hookPath)}\nmedian of ${ROUNDS} rounds, mean latency per request in ms (and change against unwoven)\n`);
const pad = (text, width) => String(text).padEnd(width);
console.log(pad('', 20) + workloads.map((workload) => pad(workload.name, 26)).join(''));
for (const configuration of configurations) {
  const row = workloads.map((workload) => {
    const ms = results[configuration.name][workload.name];
    const change = ((ms / base[workload.name] - 1) * 100).toFixed(0);
    return pad(`${ms.toFixed(3)} ms${configuration.name === 'unwoven' ? '' : ` (${change >= 0 ? '+' : ''}${change}%)`}`, 26);
  });
  console.log(pad(configuration.name, 20) + row.join(''));
}
const fib = `GET /bench/fib/${FIB}`;
const perCall = (name) => (((results[name][fib] - base[fib]) * 1e6) / fibCalls).toFixed(0);
console.log(`\nper recorded call (fib, ${fibCalls} calls per request): idle +${perCall('woven, idle')} ns, recording +${perCall('woven, recording')} ns`);
console.log(
  `events per second reaching the collector while recording: ${workloads.map((workload) => `${workload.name}: ${Math.round(results['woven, recording'][`${workload.name} events/s`]).toLocaleString('en')}`).join(', ')}`
);
console.log(`events received while recording: ${results['woven, recording'].lines} lines (hook only: ${results['hook only'].lines}); dropped because the buffer was full: ${results['woven, recording'].dropped}`);
