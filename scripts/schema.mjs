// Writes schema/events.schema.json from the SDK's own table of event shapes.
// Run with `pnpm schema` after `pnpm build`.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { jsonSchema } from '@veyr/sdk';

const out = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'schema', 'events.schema.json');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify(jsonSchema(), null, 2) + '\n');
console.log(`wrote ${out}`);
