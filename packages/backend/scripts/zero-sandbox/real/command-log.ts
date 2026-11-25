/**
 * Option «Г» (spec_вариант_Г §9): one line per command that can reach a database, in `commands.log` of the job folder
 * (outside the repository): time, the command with every password masked, the targets.
 */
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const stamp = (d: Date): string => {
  const pad = (n: number) => String(n).padStart(2, '0');
  const offset = -d.getTimezoneOffset();
  const zone = `${offset < 0 ? '-' : '+'}${pad(Math.floor(Math.abs(offset) / 60))}${pad(Math.abs(offset) % 60)}`;
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}${zone}`;
};

/** Masks the password of a URL and of `NAME_PASSWORD=value` words. */
export const masked = (command: string): string => command.replace(/(:\/\/[^:/@\s]+):[^@\s]+@/g, '$1:***@').replace(/(PASSWORD=)\S+/g, '$1***');

/** Appends the line; `logPath` undefined = no log was asked for (a caller that logs for the script). */
export function logCommand(logPath: string | undefined, tag: string, command: string, targets: string): void {
  if (logPath === undefined) return;
  mkdirSync(dirname(logPath), { recursive: true });
  appendFileSync(logPath, `${stamp(new Date())}\t[${tag}] ${masked(command)}\t${targets}\n`);
}
