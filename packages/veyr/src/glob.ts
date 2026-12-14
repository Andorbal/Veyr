/**
 * A small glob matcher for repository-relative paths: `*` (within a path
 * segment), `**` (across segments), `?` and `{a,b}`. Kept dependency-free
 * because it is loaded into every recorded process.
 */
export function globToRegExp(glob: string): RegExp {
  let out = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i] as string;
    if (c === '*') {
      if (glob[i + 1] === '*') {
        i++;
        if (glob[i + 1] === '/') {
          i++;
          out += '(?:.*/)?';
        } else out += '.*';
      } else out += '[^/]*';
    } else if (c === '?') out += '[^/]';
    else if (c === '{') {
      const close = glob.indexOf('}', i);
      if (close < 0) out += '\\{';
      else {
        out += `(?:${glob
          .slice(i + 1, close)
          .split(',')
          .map((part) => part.replace(/[.+^$()|[\]\\]/g, '\\$&'))
          .join('|')})`;
        i = close;
      }
    } else out += c.replace(/[.+^$()|[\]\\}]/g, '\\$&');
  }
  return new RegExp(`^${out}$`);
}

export interface SourceFilter {
  include: string[];
  exclude: string[];
}

export const DEFAULT_SOURCES: SourceFilter = {
  include: ['src/**', '**/src/**', 'app/**', '**/app/**', 'lib/**', '**/lib/**'],
  exclude: [
    '**/node_modules/**',
    '**/*.{test,spec,stories,d}.*',
    '**/*.test-*.*',
    '**/{test,tests,__tests__,e2e,dist,build,coverage}/**',
    // What a .NET build writes, generated source included.
    '**/{bin,obj}/**',
  ],
};

/** A predicate for "is this repository-relative path one we record?" */
export function sourceMatcher(filter: SourceFilter): (rel: string) => boolean {
  const include = filter.include.map(globToRegExp);
  const exclude = filter.exclude.map(globToRegExp);
  const cache = new Map<string, boolean>();
  return (rel) => {
    let known = cache.get(rel);
    if (known === undefined) {
      known = include.some((re) => re.test(rel)) && !exclude.some((re) => re.test(rel));
      cache.set(rel, known);
    }
    return known;
  };
}
