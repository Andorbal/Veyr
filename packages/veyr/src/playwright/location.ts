/** Finds the line of a project's own code that asked for something. */
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface Location {
  file: string;
  line: number;
}

// Playwright maps stack frames through source maps, so a frame of ours may name src/ or dist/.
const PACKAGE_ROOT = path.resolve(__dirname, '../..') + path.sep;

/** The first stack frame that is the project's own code. */
export function callerLocation(): Location | undefined {
  const stack = new Error().stack?.split('\n') ?? [];
  for (const frame of stack.slice(1)) {
    const match = frame.match(/\(?((?:file:\/\/)?\/[^():]+|[A-Za-z]:\\[^():]+):(\d+):\d+\)?$/);
    if (!match?.[1]) continue;
    const file = match[1].startsWith('file://') ? fileURLToPath(match[1]) : match[1];
    if (file.startsWith(PACKAGE_ROOT) || /[\\/]node_modules[\\/]/.test(file) || file.startsWith('node:'))
      continue;
    return { file, line: Number(match[2]) };
  }
  return undefined;
}
