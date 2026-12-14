/**
 * The Node recorder's entry point, loaded into a process with
 * `NODE_OPTIONS=--import veyr/node`. That option is inherited by every child
 * process, so this file must cost almost nothing in a process that turns out
 * not to run recorded code (a package manager, a test runner, a bundler). It
 * only installs a load hook; everything else waits for the first recorded file.
 */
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

  registerHooks({
    load(url, context, nextLoad) {
      const result = nextLoad(url, context);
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
          console.error(`[veyr] left untouched: ${rel}: ${error instanceof Error ? error.message : String(error)}`);
        }
        return result;
      }
    },
  });
}
