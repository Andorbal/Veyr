/**
 * The Node recorder's entry point, loaded into a process with
 * `NODE_OPTIONS=--require …/register.js`. That option is inherited by every child
 * process, so this file must cost almost nothing in a process that turns out
 * not to run recorded code (a package manager, a test runner, a bundler). It
 * only installs a load hook; everything else waits for the first recorded file.
 */
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isInternalThread } from 'node:worker_threads';
import { DEFAULT_SOURCES, sourceMatcher, type SourceFilter } from '../glob.js';

type Runtime = typeof import('./runtime.js');

const root = process.env.VEYR_ROOT;
const collector = process.env.VEYR_COLLECTOR;

// --require also preloads into the thread Node keeps for another tool's asynchronous loader
// hooks (Playwright's, for one). Hooks registered there have nothing beneath them to pass an
// import on to, and no application code runs there.
if (root && collector && typeof registerHooks === 'function' && !isInternalThread) {
  let filter: SourceFilter = DEFAULT_SOURCES;
  try {
    if (process.env.VEYR_SOURCES) filter = JSON.parse(process.env.VEYR_SOURCES) as SourceFilter;
  } catch {
    /* fall back to the defaults */
  }
  const wanted = sourceMatcher(filter);
  const prefix = root.endsWith(path.sep) ? root : root + path.sep;
  let runtime: Runtime | null = null;
  let failed = 0;

  // ------------------------------------------------------------ Playwright
  // A project's tests import `test` from @playwright/test (or from a package
  // built on it). While recording, that import is answered with a wrapped copy
  // that reports scenarios and steps. No test file changes.
  const shim = process.env.VEYR_PLAYWRIGHT;
  const VIRTUAL = 'veyr-playwright:';
  const debug = (message: string): void => {
    if (process.env.VEYR_DEBUG) console.error(`[veyr ${process.pid}] ${message}`);
  };
  const ours = shim ? new URL('..', shim).href : '';
  /** The entry file of @playwright/test (or playwright/test), however it was asked for. */
  const PLAYWRIGHT_ENTRY = /\/node_modules\/(@playwright\/test\/index|playwright\/test)\.(js|mjs)$/;
  const isPlaywrightItself = (parent: string | undefined): boolean =>
    !parent ||
    parent.startsWith(VIRTUAL) ||
    parent.startsWith(ours) ||
    /\/node_modules\/(playwright|playwright-core|@playwright\/test)\//.test(parent);

  /** What Node would call a .js file: its nearest package.json decides. */
  const types = new Map<string, 'module' | 'commonjs'>();
  const formatOf = (file: string): 'module' | 'commonjs' => {
    if (file.endsWith('.mjs')) return 'module';
    if (file.endsWith('.cjs')) return 'commonjs';
    const start = path.dirname(file);
    let dir = start;
    let found: 'module' | 'commonjs' = 'commonjs';
    for (;;) {
      const known = types.get(dir);
      if (known) {
        found = known;
        break;
      }
      const manifest = path.join(dir, 'package.json');
      if (existsSync(manifest)) {
        try {
          const type = (JSON.parse(readFileSync(manifest, 'utf8')) as { type?: string }).type;
          found = type === 'module' ? 'module' : 'commonjs';
        } catch {
          /* unreadable: Node's default */
        }
        break;
      }
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
    types.set(start, found);
    return found;
  };

  registerHooks({
    resolve(specifier, context, nextResolve) {
      const real = nextResolve(specifier, context);
      // Decided on the file reached, not on the text of the import: a
      // CommonJS package loaded through `import` has its `require` calls
      // resolved to file URLs before a hook sees them.
      if (!shim || !PLAYWRIGHT_ENTRY.test(real.url) || isPlaywrightItself(context.parentURL)) return real;
      debug(`${specifier} from ${context.parentURL} -> wrapped ${real.url}`);
      if (real.url.endsWith('.mjs')) {
        return { url: `${VIRTUAL}${encodeURIComponent(real.url)}`, format: 'module', shortCircuit: true };
      }
      (globalThis as { __veyrRealPlaywright?: string }).__veyrRealPlaywright = fileURLToPath(real.url);
      return { url: new URL('./entry.cjs', shim).href, format: 'commonjs', shortCircuit: true };
    },
    load(url, context, nextLoad) {
      if (shim && url.startsWith(VIRTUAL)) {
        const real = decodeURIComponent(url.slice(VIRTUAL.length));
        // Named exports have to be spelled out, so ask the CommonJS twin what they are.
        let names = [
          'test',
          'expect',
          'defineConfig',
          'devices',
          'mergeTests',
          'mergeExpects',
          'chromium',
          'firefox',
          'webkit',
          'request',
          'selectors',
          'errors',
        ];
        try {
          // eslint-disable-next-line @typescript-eslint/no-require-imports
          const twin = require(fileURLToPath(real).replace(/\.mjs$/, '.js')) as Record<string, unknown>;
          names = Object.keys(twin);
        } catch {
          /* keep the usual names */
        }
        const exported = names.filter((name) => name !== 'default' && /^[A-Za-z_$][\w$]*$/.test(name));
        return {
          format: 'module',
          shortCircuit: true,
          source:
            `import * as real from ${JSON.stringify(real)};\n` +
            `import shim from ${JSON.stringify(shim)};\n` +
            'const wrapped = shim.wrap(real.default ?? real);\n' +
            'export default wrapped;\n' +
            `export const { ${exported.join(', ')} } = wrapped;\n`,
        };
      }
      let result: ReturnType<typeof nextLoad>;
      try {
        result = nextLoad(url, context);
      } catch (error) {
        // Node (seen in 24.10): when another tool has registered asynchronous
        // loader hooks, a JavaScript file can come back from them with no
        // source, and the synchronous chain refuses that. Read it ourselves.
        const code = (error as { code?: string }).code;
        const plain = url.split('?')[0] as string;
        if (code !== 'ERR_INVALID_RETURN_PROPERTY_VALUE' || !/^file:.*\.[cm]?js$/.test(plain)) throw error;
        const file = fileURLToPath(plain);
        debug(`read ${file} directly as ${formatOf(file)}`);
        return { format: formatOf(file), shortCircuit: true, source: readFileSync(file) };
      }
      if (!url.startsWith('file://') || result.source == null) return result;
      const format = result.format ?? '';
      // "typescript" alone is a .ts file in a package that names no module type: Node, or a
      // test runner's compiler, has yet to decide between the two from the file's syntax.
      if (!/^((module|commonjs)(-typescript)?|typescript)$/.test(format)) return result;
      let file: string;
      try {
        file = fileURLToPath(url.split('?')[0] as string);
      } catch {
        return result;
      }
      if (!file.startsWith(prefix)) return result;
      const rel = file.slice(prefix.length).split(path.sep).join('/');
      if (!wanted(rel)) return result;
      try {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        runtime ??= require('./runtime.js') as Runtime;
        runtime.activate(root);
        const source =
          typeof result.source === 'string'
            ? result.source
            : new TextDecoder().decode(result.source as ArrayBuffer | Uint8Array);
        const instrumented = runtime.instrumentModule(url, rel, source, format);
        // The types are gone now. An undecided file stays undecided: what comes back is
        // JavaScript, which is also valid TypeScript, and the decision is not ours to make.
        return { ...result, format: format.replace('-typescript', ''), source: instrumented };
      } catch (error) {
        if (failed++ < 5) {
          console.error(
            `[veyr] left untouched: ${rel}: ${error instanceof Error ? error.message : String(error)}`
          );
        }
        return result;
      }
    },
  });
}
