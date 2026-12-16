/**
 * Starting a command through a shell, and stopping everything it started.
 * A shell command is a tree (the shell, the tool, the application), and the
 * two families of operating system disagree on how to stop one.
 */
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';

const WINDOWS = process.platform === 'win32';

/** Start `command` so that `killTree` can later stop all of it. Its output goes to this terminal. */
export function startTree(command: string, cwd: string, env: NodeJS.ProcessEnv): ChildProcess {
  return spawn(command, {
    cwd,
    env,
    shell: true,
    // POSIX: its own process group, so the group can be signalled. Windows has no
    // groups to signal (and `detached` there means a console window of its own).
    detached: !WINDOWS,
    windowsHide: true,
    stdio: ['ignore', 'inherit', 'inherit'],
  });
}

/** Stop the command and everything beneath it. Synchronous, so it can run as the process exits. */
export function killTree(child: ChildProcess, signal: 'SIGTERM' | 'SIGKILL' = 'SIGTERM'): void {
  if (child.pid === undefined || child.exitCode !== null) return;
  try {
    if (WINDOWS) {
      execFileSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      process.kill(-child.pid, signal);
    }
  } catch {
    try {
      child.kill(signal);
    } catch {
      /* already gone */
    }
  }
}
