/** Finds the line of a project's own code that asked for something. */
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface Location {
  file: string;
  line: number;
}

// Playwright maps stack frames through source maps, so a frame of ours may name src/ or dist/.
const PACKAGE_ROOT = path.resolve(__dirname, '../..') + path.sep;
const WINDOWS = process.platform === 'win32';

/**
 * The file and line one stack frame names, in the system's own path form. Undefined for a frame
 * with no file on disk (Node's own code, native code, eval).
 *
 * The forms a frame takes: "at fn (/a/b.js:1:2)", "at /a/b.js:1:2", "at async fn (file:///a/b.js:1:2)",
 * and on Windows "C:\a\b.js", "C:/a/b.js" (a source map wrote it) and "file:///C:/a/b.js".
 */
export function frameLocation(frame: string, windows = WINDOWS): Location | undefined {
  const text = frame.trim().replace(/^at (async )?/, '');
  // "fn (where)". The first " (" and not the last: a Windows path may hold "Program Files (x86)".
  const open = text.endsWith(')') ? text.indexOf(' (') : -1;
  const where = open >= 0 ? text.slice(open + 2, -1) : text.replace(/^\(|\)$/g, '');
  const match = where.match(/^(.+):(\d+):\d+$/);
  if (!match?.[1]) return undefined;
  let file = match[1];
  try {
    if (file.startsWith('file://')) file = fileURLToPath(file, { windows });
  } catch {
    return undefined;
  }
  if (!(windows ? /^[A-Za-z]:[\\/]/ : /^\//).test(file)) return undefined;
  return { file: (windows ? path.win32 : path.posix).normalize(file), line: Number(match[2]) };
}

/** The first of these frames that is neither ours nor a dependency's. */
export function projectFrame(
  frames: string[],
  packageRoot = PACKAGE_ROOT,
  windows = WINDOWS
): Location | undefined {
  // Windows names the same folder with either case of the drive letter.
  const fold = (file: string): string => (windows ? file.toLowerCase() : file);
  const ours = fold(packageRoot);
  for (const frame of frames) {
    const location = frameLocation(frame, windows);
    if (!location) continue;
    if (fold(location.file).startsWith(ours) || /[\\/]node_modules[\\/]/.test(location.file)) continue;
    return location;
  }
  return undefined;
}

/** The first stack frame that is the project's own code. */
export function callerLocation(): Location | undefined {
  return projectFrame((new Error().stack?.split('\n') ?? []).slice(1));
}
