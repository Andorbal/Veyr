import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { parseDiff, resolveBase } from './git.js';

const DIFF = `diff --git a/src/a.ts b/src/a.ts
index 1111111..2222222 100644
--- a/src/a.ts
+++ b/src/a.ts
@@ -3 +3,2 @@ function a() {
+  one();
+  two();
@@ -10,2 +11,0 @@ gone
-old
-older
@@ -20 +19 @@ swap
-x
+y
diff --git a/src/new.ts b/src/new.ts
new file mode 100644
index 0000000..3333333
--- /dev/null
+++ b/src/new.ts
@@ -0,0 +1,3 @@
+a
+b
+c
diff --git a/src/old.ts b/src/old.ts
deleted file mode 100644
--- a/src/old.ts
+++ /dev/null
@@ -1,2 +0,0 @@
-a
-b
`;

describe('parseDiff', () => {
  const { status, lines } = parseDiff(DIFF);
  it('collects the lines a change added or rewrote', () => {
    expect([...(lines.get('src/a.ts') ?? [])]).toEqual([3, 4, 19]);
    expect([...(lines.get('src/new.ts') ?? [])]).toEqual([1, 2, 3]);
  });
  it('keeps the lines a change removed, after the new line they followed', () => {
    // "+11,0": a hunk with no new lines names the line its removed lines followed.
    expect(parseDiff(DIFF).removed.get('src/a.ts')).toEqual([
      { after: 11, lines: ['old', 'older'] },
      { after: 18, lines: ['x'] },
    ]);
    expect(parseDiff(DIFF).removed.has('src/new.ts')).toBe(false);
  });
  it('counts a hunk, so a removed "-- " line or an added "++ " line is not a file header', () => {
    const tricky = [
      'diff --git a/q.sql b/q.sql',
      '--- a/q.sql',
      '+++ b/q.sql',
      '@@ -1,2 +1,2 @@',
      '--- a comment',
      '-select 1',
      '+++ counter',
      '+select 2',
      '\\ No newline at end of file',
    ].join('\n');
    const read = parseDiff(tricky);
    expect([...read.status.keys()]).toEqual(['q.sql']);
    expect([...(read.lines.get('q.sql') ?? [])]).toEqual([1, 2]);
    expect(read.removed.get('q.sql')).toEqual([{ after: 0, lines: ['-- a comment', 'select 1'] }]);
  });
  it('tells new files from edited ones and ignores deleted ones', () => {
    expect(status.get('src/a.ts')).toBe('edited');
    expect(status.get('src/new.ts')).toBe('new');
    expect(status.has('src/old.ts')).toBe(false);
  });
});

describe('resolveBase', () => {
  const repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'veyr-git-')));
  const run = (...args: string[]): string =>
    execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  run('init', '-q', '-b', 'main');
  run('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'first');
  // A branch that was fetched and never checked out: only origin/release-2 exists.
  run('update-ref', 'refs/remotes/origin/release-2', 'HEAD');
  afterAll(() => fs.rmSync(repo, { recursive: true, force: true }));

  it('takes a name git knows as it is', () => {
    expect(resolveBase(repo, 'main')).toBe('main');
    expect(resolveBase(repo, 'origin/release-2')).toBe('origin/release-2');
  });

  it('falls back to the remote branch of that name', () => {
    expect(resolveBase(repo, 'release-2')).toBe('origin/release-2');
  });

  it('says what it tried, and names like it, when neither is there', () => {
    expect(() => resolveBase(repo, 'release')).toThrow(
      /no branch, tag or commit by that name here, nor origin\/release\. .*Names like it: origin\/release-2/
    );
  });

  it('says so where git cannot read a repository', () => {
    expect(() => resolveBase(os.tmpdir(), 'main')).toThrow(/git cannot read a repository at/);
  });
});
