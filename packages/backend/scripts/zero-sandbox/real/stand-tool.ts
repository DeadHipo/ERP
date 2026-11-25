/**
 * Royalty screens, stage 4: one step of `stand.ts prepare` with a time limit.
 *
 * The step runs in its own process group with stdin closed. When the limit passes, the whole group is stopped
 * (SIGTERM, then SIGKILL): a build tool leaves children behind, and a child that waits for ever was the hang of
 * I-328. No file but the log of the step is touched; nothing is retried and nothing is downloaded.
 */
import { spawn } from 'node:child_process';
import { closeSync, openSync } from 'node:fs';

export interface StepResult {
  /** The exit code; null when the step was stopped by a signal. */
  code: number | null;
  seconds: number;
  /** True when the step was stopped because its time limit passed. */
  timedOut: boolean;
}

export interface StepOptions {
  cwd: string;
  env: Record<string, string>;
  /** stdout and stderr of the step, overwritten. */
  logFile: string;
  limitMs: number;
  /** How long the group gets between SIGTERM and SIGKILL. */
  graceMs?: number;
}

const groupAlive = (pid: number): boolean => {
  try {
    process.kill(-pid, 0);
    return true;
  } catch {
    return false;
  }
};

function signalGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch {
    // the group is already gone
  }
}

export function runStep(command: string, args: readonly string[], options: StepOptions): Promise<StepResult> {
  const started = performance.now();
  const out = openSync(options.logFile, 'w');
  return new Promise((done, fail) => {
    const child = spawn(command, [...args], { cwd: options.cwd, env: options.env, detached: true, stdio: ['ignore', out, out] });
    closeSync(out);
    let timedOut = false;
    let kill: NodeJS.Timeout | undefined;
    const limit = setTimeout(() => {
      timedOut = true;
      if (child.pid === undefined) return;
      const pid = child.pid;
      signalGroup(pid, 'SIGTERM');
      kill = setTimeout(() => signalGroup(pid, 'SIGKILL'), options.graceMs ?? 5000);
    }, options.limitMs);
    child.once('error', (error) => {
      clearTimeout(limit);
      clearTimeout(kill);
      fail(error);
    });
    child.once('exit', (code) => {
      clearTimeout(limit);
      const finish = () => done({ code, seconds: Math.round((performance.now() - started) / 1000), timedOut });
      if (!timedOut || child.pid === undefined) {
        clearTimeout(kill);
        finish();
        return;
      }
      // The leader is gone; wait until the rest of its group is, so nothing of the step outlives it.
      const pid = child.pid;
      const wait = setInterval(() => {
        if (groupAlive(pid)) return;
        clearInterval(wait);
        clearTimeout(kill);
        finish();
      }, 100);
    });
  });
}
