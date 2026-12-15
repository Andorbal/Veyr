/**
 * Works out which repository file a script the browser loaded came from, so
 * the script can be instrumented and its lines reported against that file.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SKIP_DIRS = new Set([
  'node_modules',
  'dist',
  'build',
  'coverage',
  'test-results',
  'playwright-report',
  'bin',
  'obj',
]);
/** Folders that are served as they are, whatever is in them: ASP.NET's wwwroot, and the usual others. */
const SERVED_DIRS = new Set(['wwwroot', 'public', 'static']);

/**
 * Directories a server might be serving from: any with an index.html or a
 * bundler config, and any with a name that says so.
 */
function findWebRoots(root: string): string[] {
  const roots = new Set<string>([process.cwd(), root]);
  const walk = (dir: string, depth: number): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    if (
      SERVED_DIRS.has(path.basename(dir)) ||
      entries.some((e) => e.isFile() && /^(index\.html|vite\.config\.\w+|webpack\.config\.\w+)$/.test(e.name))
    ) {
      roots.add(dir);
    }
    if (depth >= 6) return;
    for (const entry of entries) {
      if (entry.isDirectory() && !entry.name.startsWith('.') && !SKIP_DIRS.has(entry.name)) {
        walk(path.join(dir, entry.name), depth + 1);
      }
    }
  };
  walk(root, 0);
  return [...roots];
}

export class SourceLocator {
  private webRoots: string[] | null = null;
  private byOrigin = new Map<string, string>();

  constructor(
    private root: string,
    private wanted: (rel: string) => boolean
  ) {}

  private rel(file: string): string | null {
    const prefix = this.root.endsWith(path.sep) ? this.root : this.root + path.sep;
    if (!file.startsWith(prefix)) return null;
    const rel = file.slice(prefix.length).split(path.sep).join('/');
    return this.wanted(rel) ? rel : null;
  }

  /** The file on disk behind a path the server was asked for. */
  private fromServedPath(origin: string, pathname: string): string | null {
    if (pathname.startsWith('/@fs/')) {
      // Vite's name for a file by its absolute path: "/@fs/home/me/x.ts", "/@fs/C:/me/x.ts".
      const absolute = pathname.slice(4);
      return /^\/[A-Za-z]:\//.test(absolute) ? path.normalize(absolute.slice(1)) : absolute;
    }
    const known = this.byOrigin.get(origin);
    if (known) {
      const file = path.join(known, pathname);
      if (fs.existsSync(file)) return file;
    }
    this.webRoots ??= findWebRoots(this.root);
    for (const dir of this.webRoots) {
      const file = path.join(dir, pathname);
      if (fs.existsSync(file) && fs.statSync(file).isFile()) {
        this.byOrigin.set(origin, dir);
        return file;
      }
    }
    return null;
  }

  /**
   * The repository-relative path for one entry of a source map's `sources`
   * (or for the script itself when `source` is null), or null when it is not
   * a file being recorded.
   */
  locate(scriptUrl: string, source: string | null): string | null {
    try {
      const script = new URL(scriptUrl);
      if (source === null) {
        const file = this.fromServedPath(script.origin, decodeURIComponent(script.pathname));
        return file ? this.rel(file) : null;
      }
      const cleaned = source.replace(/^webpack:\/\/[^/]*\//, '').replace(/^\.\//, '');
      if (path.isAbsolute(source) && fs.existsSync(source)) return this.rel(source);
      const resolved = new URL(source, script);
      if (resolved.protocol === 'file:') return this.rel(fileURLToPath(resolved));
      if (resolved.origin === script.origin) {
        const file = this.fromServedPath(script.origin, decodeURIComponent(resolved.pathname));
        if (file) return this.rel(file);
      }
      const fromRoot = path.join(this.root, cleaned);
      return fs.existsSync(fromRoot) ? this.rel(fromRoot) : null;
    } catch {
      return null;
    }
  }
}
