// Copies the files tsc does not: the viewer page and the script injected into browsers.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const src = path.join(here, '..', 'src');
const dist = path.join(here, '..', 'dist');
for (const rel of [
  'viewer',
  'playwright/browser-tracer.js',
  'playwright/action-reporter.js',
  'playwright/entry.cjs',
]) {
  const from = path.join(src, rel);
  if (fs.existsSync(from)) fs.cpSync(from, path.join(dist, rel), { recursive: true });
}
