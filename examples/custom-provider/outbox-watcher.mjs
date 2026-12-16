// A custom provider written with the SDK.
//
// It watches a folder that an application drops "emails" into, and reports
// each new file as an effect. Veyr starts it (see "providers" in
// veyr.config.json), asks it at the end of every step what it saw, and stops
// it when the recording ends.
//
//   node outbox-watcher.mjs <folder>
import fs from 'node:fs';
import path from 'node:path';
import { connect } from '@veyr/sdk';

const folder = path.resolve(process.argv[2] ?? 'outbox');
fs.mkdirSync(folder, { recursive: true });
const seen = new Set(fs.readdirSync(folder));

const veyr = connect({ provider: 'outbox', process: 'outbox', kind: 'other' });

// Called at the end of every step. Whatever is sent here is filed under that
// step; the SDK answers the mark when this returns.
veyr.onMark(() => {
  for (const name of fs.readdirSync(folder).sort()) {
    if (seen.has(name)) continue;
    seen.add(name);
    const text = fs.readFileSync(path.join(folder, name), 'utf8');
    veyr.effect('email', { title: name, show: { as: 'text', value: text } });
  }
});

await veyr.ready;
// Stay alive until Veyr stops this process.
setInterval(() => {}, 60_000);
