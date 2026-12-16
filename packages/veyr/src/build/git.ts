/** What changed between a base and the checkout being recorded, from git. */
import { execFileSync } from 'node:child_process';

export interface ChangeMap {
  /** The commit the changes are measured from, or null for a recording with no base. */
  base: string | null;
  head: string;
  branch: string;
  /** Repository-relative path → how it changed. */
  status: Map<string, 'new' | 'edited'>;
  /** Repository-relative path → lines this change added or rewrote. */
  lines: Map<string, Set<number>>;
}

const git = (root: string, ...args: string[]): string => {
  try {
    return execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      maxBuffer: 1 << 28,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (error) {
    // What git itself said, not only that it failed.
    const failed = error as { stderr?: string; message: string };
    const said = (failed.stderr ?? '').trim() || failed.message;
    throw new Error(`git ${args.join(' ')} failed: ${said}`, { cause: error });
  }
};

const attempt = (root: string, ...args: string[]): string => {
  try {
    return git(root, ...args).trim();
  } catch {
    return '';
  }
};

/** Read added line numbers per file out of a unified diff made with --unified=0. */
export function parseDiff(diff: string): Pick<ChangeMap, 'status' | 'lines'> {
  const status = new Map<string, 'new' | 'edited'>();
  const lines = new Map<string, Set<number>>();
  let file: string | null = null;
  let isNew = false;
  for (const row of diff.split('\n')) {
    if (row.startsWith('diff --git ')) {
      file = null;
      isNew = false;
    } else if (row.startsWith('new file mode') || row === '--- /dev/null') isNew = true;
    else if (row.startsWith('+++ ')) {
      const target = row.slice(4).trim();
      if (target === '/dev/null') file = null;
      else {
        file = target.replace(/^b\//, '').replace(/^"(.*)"$/, '$1');
        status.set(file, isNew ? 'new' : 'edited');
        lines.set(file, new Set());
      }
    } else if (row.startsWith('@@') && file) {
      const match = row.match(/\+(\d+)(?:,(\d+))?/);
      if (!match) continue;
      const start = Number(match[1]);
      const count = match[2] === undefined ? 1 : Number(match[2]);
      const set = lines.get(file);
      for (let n = start; n < start + count; n++) set?.add(n);
    }
  }
  return { status, lines };
}

/**
 * The base as git can use it: the name as given when it resolves, else
 * `origin/<name>` (a branch that was fetched but never checked out has only
 * that). Throws, saying what was tried, when neither does: before a
 * recording, so a long test run is not wasted on a name git does not know.
 */
export function resolveBase(root: string, base: string): string {
  if (!attempt(root, 'rev-parse', '--git-dir')) {
    throw new Error(
      `--base ${base}: git cannot read a repository at ${root}, so there is nothing to compare with.` +
        ' Check that git status works there.'
    );
  }
  const known = (ref: string): boolean =>
    attempt(root, 'rev-parse', '--verify', '--quiet', `${ref}^{commit}`) !== '';
  if (known(base)) return base;
  const remote = `origin/${base.replace(/^refs\/heads\//, '')}`;
  if (!base.startsWith('origin/') && known(remote)) return remote;
  const like = attempt(
    root,
    'branch',
    '--all',
    '--format=%(refname:short)',
    '--list',
    `*${base.split('/').pop() ?? base}*`
  )
    .split('\n')
    .filter(Boolean)
    .slice(0, 8);
  throw new Error(
    `--base ${base}: git knows no branch, tag or commit by that name here` +
      (base.startsWith('origin/') ? '' : `, nor ${remote}`) +
      '. Fetch it first (git fetch origin), or give the name as git branch --all shows it.' +
      (like.length ? ` Names like it: ${like.join(', ')}` : '')
  );
}

/**
 * Compare the working tree with where it left `base`. Uncommitted edits and
 * new untracked files count as part of the change, because they are part of
 * what was recorded.
 */
export function changesSince(root: string, base: string | null): ChangeMap {
  const head = attempt(root, 'rev-parse', '--short', 'HEAD');
  const branch = attempt(root, 'rev-parse', '--abbrev-ref', 'HEAD');
  if (!base) return { base: null, head, branch, status: new Map(), lines: new Map() };
  base = resolveBase(root, base);
  const from = attempt(root, 'merge-base', base, 'HEAD') || base;
  const { status, lines } = parseDiff(
    git(root, 'diff', '--unified=0', '--no-color', '--no-ext-diff', from, '--')
  );
  for (const file of attempt(root, 'ls-files', '--others', '--exclude-standard')
    .split('\n')
    .filter(Boolean)) {
    status.set(file, 'new');
    lines.set(file, new Set([Infinity]));
  }
  return { base: attempt(root, 'rev-parse', '--short', from) || from, head, branch, status, lines };
}
