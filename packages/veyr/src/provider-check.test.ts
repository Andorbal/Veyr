import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { checkProvider } from './provider-check.js';

const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'veyr-provider-')));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
fs.mkdirSync(path.join(dir, 'src'));
fs.writeFileSync(path.join(dir, 'src', 'app.js'), 'export const one = 1;\n');

/** A provider with no SDK: `onMark` returns the events to send before answering. */
function provider(name: string, onMark: string, answer = true): string {
  const file = path.join(dir, `${name}.cjs`);
  fs.writeFileSync(
    file,
    `const net = require('node:net');
const address = new URL(process.env.VEYR_COLLECTOR);
const socket = net.connect(Number(address.port), address.hostname);
const send = (event) => socket.write(JSON.stringify(event) + '\\n');
send({ type: 'hello', v: 0, provider: '${name}', token: address.searchParams.get('token') });
let text = '';
socket.setEncoding('utf8').on('data', (chunk) => {
  text += chunk;
  for (let at = text.indexOf('\\n'); at >= 0; at = text.indexOf('\\n')) {
    const message = JSON.parse(text.slice(0, at));
    text = text.slice(at + 1);
    if (message.type !== 'mark') continue;
    for (const event of (${onMark})()) send(event);
    if (${answer}) send({ type: 'marked', step: message.step });
  }
});
`
  );
  return `node ${file}`;
}

const check = (command: string): ReturnType<typeof checkProvider> =>
  checkProvider({ cwd: dir, root: dir, command, steps: 1, log: () => undefined });

describe('veyr provider check', () => {
  it('passes a provider that follows the format', async () => {
    const result = await check(
      provider(
        'good',
        `() => [
          { type: 'source', file: 'src/app.js', executable: [1] },
          { type: 'lines', file: 'src/app.js', ran: [1] },
          { type: 'call', id: 'a', file: 'src/app.js', line: 1, name: 'one', t: Date.now() },
          { type: 'effect', kind: 'queue', parent: 'a', title: 'sent', t: Date.now() },
        ]`
      )
    );
    expect(result.lines.join('\n')).toContain('The provider follows the format.');
    expect(result.ok).toBe(true);
  });

  it('explains events that do not fit and files that do not exist', async () => {
    const result = await check(
      provider(
        'sloppy',
        `() => [
          { type: 'effect', kind: 'queue', title: 'no time' },
          { type: 'call', id: 'a', file: 'lib/missing.js', line: 1, name: 'gone', t: Date.now() },
          { type: 'effect', kind: 'queue', parent: 'nobody', t: Date.now() },
        ]`
      )
    );
    const text = result.lines.join('\n');
    expect(result.ok).toBe(false);
    expect(text).toContain('effect: "t" is missing');
    // The provider is asked to mark several times, so the count is not fixed.
    expect(text).toMatch(/"lib\/missing\.js" is named by \d+ events? but is not a file under/);
    expect(text).toContain('a "parent" this provider never sent');
  });

  it('says so when marks go unanswered', async () => {
    const result = await check(provider('silent', '() => []', false));
    expect(result.ok).toBe(false);
    expect(result.lines.join('\n')).toMatch(/answered 0 of \d+ marks/);
  }, 30_000);

  it('says so when nothing connects', async () => {
    const result = await check('node -e "0"');
    expect(result.ok).toBe(false);
    expect(result.lines.join('\n')).toContain('exited without connecting');
  });
});
