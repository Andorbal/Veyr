/**
 * A stand-in for the Veyr collector, just enough to exercise a provider:
 * it accepts connections, answers `hello` with `welcome`, sends `mark` on demand
 * and appends every line it receives, untouched, to a .jsonl file.
 *
 * As a module:   const collector = await startCollector({ out, root });
 *                (keep: false counts lines instead of storing them, for the benchmark)
 * On its own:    node fake-collector.mjs --out events.jsonl [--root <dir>]
 *                (prints VEYR_COLLECTOR=...; type a step number and Enter to send a mark)
 */
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

export async function startCollector({ out, root, token = 'spike-token', keep = true }) {
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, '');
  /** Every parsed event, in arrival order, with the connection it came on. */
  const events = [];
  const connections = new Set();
  const received = { lines: 0 };
  const waiters = [];
  let nextConnection = 0;

  const notify = () => {
    for (const waiter of [...waiters]) {
      if (!waiter.test()) continue;
      waiters.splice(waiters.indexOf(waiter), 1);
      clearTimeout(waiter.timer);
      waiter.resolve();
    }
  };

  const waitFor = (test, what, timeoutMs = 10_000) =>
    new Promise((resolve, reject) => {
      if (test()) return resolve();
      const waiter = { test, resolve };
      waiter.timer = setTimeout(() => {
        waiters.splice(waiters.indexOf(waiter), 1);
        reject(new Error(`timed out waiting for ${what}`));
      }, timeoutMs);
      waiters.push(waiter);
    });

  const server = net.createServer((socket) => {
    const connection = { id: ++nextConnection, socket, hello: null, marked: new Set(), open: true };
    connections.add(connection);
    socket.setNoDelay(true);
    socket.setEncoding('utf8');
    socket.on('error', () => undefined);
    socket.on('close', () => {
      connection.open = false;
      notify();
    });
    let pending = '';
    socket.on('data', (chunk) => {
      pending += chunk;
      let at = pending.indexOf('\n');
      while (at >= 0) {
        const line = pending.slice(0, at);
        pending = pending.slice(at + 1);
        at = pending.indexOf('\n');
        if (!line.trim()) continue;
        received.lines++;
        // keep: false is for measuring. Only what the protocol needs is parsed; nothing is stored.
        if (!keep && connection.hello && !line.startsWith('{"type":"marked"')) continue;
        fs.appendFileSync(out, line + '\n');
        let event;
        try {
          event = JSON.parse(line);
        } catch {
          events.push({ connection: connection.id, raw: line, event: null });
          continue;
        }
        events.push({ connection: connection.id, raw: line, event });
        if (event.type === 'hello') {
          connection.hello = event;
          if (event.token !== token) {
            socket.destroy();
            continue;
          }
          socket.write(JSON.stringify({ type: 'welcome', v: 0, dir: path.dirname(out), root }) + '\n');
        } else if (event.type === 'marked') {
          connection.marked.add(event.step);
        }
      }
      notify();
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;

  const live = () => [...connections].filter((connection) => connection.open && connection.hello);

  return {
    address: `tcp://127.0.0.1:${port}?token=${token}`,
    events,
    received,
    providers: live,
    waitForProvider: (timeoutMs) => waitFor(() => live().length > 0, 'a provider to say hello', timeoutMs),
    /** End a step: send `mark` to every provider and wait until each has answered `marked`. */
    async mark(step) {
      const asked = live();
      for (const connection of asked) connection.socket.write(JSON.stringify({ type: 'mark', step }) + '\n');
      await waitFor(
        () => asked.every((connection) => connection.marked.has(step) || !connection.open),
        `marked ${step}`,
        60_000
      );
    },
    /** Drop every provider, as a collector that crashed would. */
    dropProviders() {
      for (const connection of connections) connection.socket.destroy();
    },
    async close() {
      for (const connection of connections) connection.socket.destroy();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const arg = (name, fallback) => {
    const at = process.argv.indexOf(name);
    return at > 0 ? process.argv[at + 1] : fallback;
  };
  const collector = await startCollector({
    out: path.resolve(arg('--out', 'events.jsonl')),
    root: path.resolve(arg('--root', process.cwd())),
  });
  console.log(`VEYR_COLLECTOR=${collector.address}`);
  readline.createInterface({ input: process.stdin }).on('line', async (line) => {
    const step = Number(line.trim());
    if (!Number.isInteger(step)) return;
    await collector.mark(step).catch((error) => console.error(error.message));
    console.log(`marked ${step}`);
  });
}
