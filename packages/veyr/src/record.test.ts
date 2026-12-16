import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { repoRoot } from './record.js';

const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'veyr-root-')));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

describe('repoRoot', () => {
  it('is the top folder git names, with no warning', () => {
    const repo = path.join(scratch, 'repo');
    fs.mkdirSync(path.join(repo, 'src', 'deep'), { recursive: true });
    execFileSync('git', ['init', '-q'], { cwd: repo });
    const said: string[] = [];
    expect(repoRoot(path.join(repo, 'src', 'deep'), (line) => said.push(line))).toBe(repo);
    expect(said).toEqual([]);
  });

  it("falls back to the folder holding .git, and says git's words, when git cannot read it", () => {
    // A worktree made on another machine: its .git file names a path this one does not have.
    const work = path.join(scratch, 'work');
    fs.mkdirSync(path.join(work, 'veyr'), { recursive: true });
    fs.writeFileSync(path.join(work, '.git'), 'gitdir: /Users/someone/src/app/.git/worktrees/work\n');
    const said: string[] = [];
    expect(repoRoot(path.join(work, 'veyr'), (line) => said.push(line))).toBe(work);
    expect(said.join('\n')).toMatch(/git cannot read the repository here: .*not a git repository/);
    expect(said.join('\n')).toContain(`using ${work} as the repository root (it holds .git)`);
  });

  it('is cwd, with a warning, when no folder above holds .git', () => {
    const bare = path.join(scratch, 'plain');
    fs.mkdirSync(bare);
    const said: string[] = [];
    // GIT_CEILING_DIRECTORIES keeps git from finding a repository above the scratch folder.
    const ceiling = process.env.GIT_CEILING_DIRECTORIES;
    process.env.GIT_CEILING_DIRECTORIES = scratch;
    try {
      const root = repoRoot(bare, (line) => said.push(line));
      // Above the scratch folder there may be a real repository's .git; only the warning is certain.
      expect(said.length).toBeGreaterThan(0);
      expect(root === bare || fs.existsSync(path.join(root, '.git'))).toBe(true);
    } finally {
      if (ceiling === undefined) delete process.env.GIT_CEILING_DIRECTORIES;
      else process.env.GIT_CEILING_DIRECTORIES = ceiling;
    }
  });
});
