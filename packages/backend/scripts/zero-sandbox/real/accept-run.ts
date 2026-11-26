/**
 * The acceptances on the local copy (`accept-g.ts`, `accept-p.ts`): how a step runs a command. One place, so that
 * both write the same line to `commands.log` (passwords masked), the same log file per step, and give a driver of the
 * zero-erp branch nothing but its two targets.
 */
import { spawn } from 'node:child_process';
import { createWriteStream, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { logCommand, masked } from './command-log';

export interface Ran { code: number; stdout: string; seconds: number }
export interface RunOptions { cwd: string; env: Record<string, string>; inherit: boolean; targets: string }

export interface RunnerConfig {
  /** `commands.log` of the job. */
  logPath: string;
  /** The tag of every line of this run in `commands.log`. */
  tag: string;
  /** Where `<name>.log` of every step goes. */
  logsDir: string;
  /** The root of the ERP repository, and the folder of the sandbox scripts relative to it. */
  erpRoot: string;
  scripts: string;
  /** The environment every ERP script gets on its command line. */
  erpEnv: Record<string, string>;
  /** The working tree of the zero-erp branch, and the environment of its drivers: nothing but their two targets. */
  zeroRoot: string;
  zeroEnv: Record<string, string>;
  /** The targets of a driver of the branch, as `commands.log` names them. */
  zeroTargets: string;
}

export interface Runner {
  run: (name: string, command: string, args: string[], o: RunOptions) => Promise<Ran>;
  /** A script of `scripts/zero-sandbox` of the ERP, by `npx tsx`. */
  erpScript: (name: string, script: string, args: string[], targets: string) => Promise<Ran>;
  /** A driver of `scripts/royalty-acceptance` of the zero-erp branch; `note` says what it does to its targets. */
  zeroScript: (name: string, script: string, args: string[], extraEnv?: Record<string, string>, note?: string) => Promise<Ran>;
}

export function runner(c: RunnerConfig): Runner {
  /** Runs a command, writes its output to `<logsDir>/<name>.log` and one line to `commands.log`. */
  const run: Runner['run'] = (name, command, args, o) => {
    const shown = `${Object.entries(o.env).map(([k, v]) => `${k}=${v}`).join(' ')} ${command} ${args.join(' ')}`;
    logCommand(c.logPath, c.tag, shown, o.targets);
    const base: Record<string, string> = {};
    for (const k of o.inherit ? Object.keys(process.env) : ['PATH', 'HOME', 'TMPDIR', 'LANG', 'USER', 'SHELL']) {
      const v = process.env[k];
      if (v !== undefined) base[k] = v;
    }
    const t0 = performance.now();
    return new Promise((done, fail) => {
      const file = createWriteStream(join(c.logsDir, `${name}.log`));
      file.write(`$ ${masked(shown)}\n`);
      const child = spawn(command, args, { cwd: o.cwd, env: { ...base, ...o.env }, stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '';
      child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
        stdout += chunk;
        file.write(chunk);
      });
      child.stderr.setEncoding('utf8').on('data', (chunk: string) => file.write(chunk));
      child.on('error', fail);
      child.on('close', (code) => {
        const seconds = Math.round((performance.now() - t0) / 1000);
        file.end(`exit=${code ?? 1} seconds=${seconds}\n`, () => done({ code: code ?? 1, stdout, seconds }));
      });
    });
  };
  const erpScript: Runner['erpScript'] = (name, script, args, targets) => run(name, 'npx', ['tsx', `${c.scripts}/${script}`, ...args], { cwd: c.erpRoot, env: c.erpEnv, inherit: true, targets });
  const zeroScript: Runner['zeroScript'] = (name, script, args, extraEnv = {}, note = 'read only') => {
    // Prisma Client reads a file named .env beside the schema or the package by itself: no .env* of zero-erp may be read
    for (const dir of ['apps/backend', 'apps/backend/prisma']) {
      if (readdirSync(join(c.zeroRoot, dir)).some((f) => f.startsWith('.env'))) throw new Error(`accept: refused, ${dir} of zero-erp holds a .env* file a Prisma client could read`);
    }
    return run(name, 'pnpm', ['--filter', '@zero-erp/backend', 'exec', 'tsx', `scripts/royalty-acceptance/${script}`, ...args], { cwd: c.zeroRoot, env: { ...extraEnv, ...c.zeroEnv }, inherit: false, targets: `${c.zeroTargets}  [${note}]` });
  };
  return { run, erpScript, zeroScript };
}
