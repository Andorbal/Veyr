/**
 * The Node recorder's entry point, loaded into a process with
 * `NODE_OPTIONS=--import veyr/node`. That option is inherited by every child
 * process, so this file must cost almost nothing in a process that turns out
 * not to run recorded code (a package manager, a test runner, a bundler). It
 * only installs a load hook; everything else waits for the first recorded file.
 */
import { readFileSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_SOURCES, sourceMatcher, type SourceFilter } from '../glob.js';

type Runtime = typeof import('./runtime.js');

const root = process.env.VEYR_ROOT;
const collector = process.env.VEYR_COLLECTOR;

if (root && collector && typeof registerHooks === 'function') {
  let filter: SourceFilter = DEFAULT_SOURCES;
  try {
    if (process.env.VEYR_SOURCES) filter = JSON.parse(process.env.VEYR_SOURCES) as SourceFilter;
  } catch {
    /* fall back to the defaults */
  }
  const wanted = sourceMatcher(filter);
  const prefix = root.endsWith(path.sep) ? root : root + path.sep;
  const require = createRequire(import.meta.url);
  let runtime: Runtime | null = null;
  let failed = 0;

  // ------------------------------------------------------------ Playwright
  // A project's tests import `test` from @playwright/test (or from a package
  // built on it). While recording, that import is answered with a wrapped copy
  // that reports scenarios and steps. No test file changes.
  const shim = process.env.VEYR_PLAYWRIGHT;
  const VIRTUAL = 'veyr-playwright:';
  const isPlaywrightItself = (parent: string | undefined): boolean =>
    !parent ||
    /\/node_modules\/(playwright|playwright-core|@playwright\/test)\//.test(parent) ||
    (shim !== undefined && parent.startsWith(shim.slice(0, shim.lastIndexOf('/'))));

  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (!shim || (specifier !== '@playwright/test' && specifier !== 'playwright/test')) {
        return nextResolve(specifier, context);
      }
      if (isPlaywrightItself(context.parentURL)) return nextResolve(specifier, context);
      const real = nextResolve(specifier, context);
      if (!real.url.startsWith('file://')) return real;
      if (context.conditions.includes('import')) {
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
            `import { wrap } from ${JSON.stringify(shim)};\n` +
            'const wrapped = wrap(real.default ?? real);\n' +
            'export default wrapped;\n' +
            `export const { ${exported.join(', ')} } = wrapped;\n`,
        };
      }
      let result: ReturnType<typeof nextLoad>;
      try {
        result = nextLoad(url, context);
      } catch (error) {
        // Node (seen in 24.10): when another tool has registered asynchronous
        // loader hooks, a CommonJS file reached by `import` comes back with no
        // source, and the synchronous chain refuses that. Read it ourselves.
        const code = (error as { code?: string }).code;
        if (
          code !== 'ERR_INVALID_RETURN_PROPERTY_VALUE' ||
          !/^file:.*\.c?js$/.test(url.split('?')[0] as string)
        ) {
          throw error;
        }
        return {
          format: 'commonjs',
          shortCircuit: true,
          source: readFileSync(fileURLToPath(url.split('?')[0] as string)),
        };
      }
      if (!url.startsWith('file://') || result.source == null) return result;
      const format = result.format ?? '';
      if (!/^(module|commonjs)(-typescript)?$/.test(format)) return result;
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
        runtime ??= require('./runtime.js') as Runtime;
        runtime.activate(root);
        const source =
          typeof result.source === 'string'
            ? result.source
            : new TextDecoder().decode(result.source as ArrayBuffer | Uint8Array);
        const instrumented = runtime.instrumentModule(url, rel, source, format);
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
