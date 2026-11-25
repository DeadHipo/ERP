/**
 * Option «Г», stage 7: client tools of PostgreSQL inside the local container of the ERP stack. The host has no
 * `psql` and no `pg_restore`; the container's server is the server of 127.0.0.1:5432 (`sameServer` proves it before a
 * caller writes anything through it).
 */
import { spawn } from 'node:child_process';
import { createReadStream } from 'node:fs';
import type pg from 'pg';

/** The container of the local PostgreSQL of the ERP stack. */
export const POSTGRES_CONTAINER = 'royalty-erp-postgres-1';

export interface Finished {
  code: number;
  stdout: string;
  stderr: string;
}

/** A command inside the container; `input` is a file streamed to its stdin, or text. */
export function inContainer(args: string[], input?: { file: string } | { text: string }): Promise<Finished> {
  return new Promise((done, fail) => {
    const child = spawn('docker', ['exec', '-i', POSTGRES_CONTAINER, ...args], { stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (c: string) => (stdout += c));
    child.stderr.setEncoding('utf8').on('data', (c: string) => (stderr += c));
    // a reader that stops early (pg_restore -l reads the table of contents only) closes the pipe: not an error
    child.stdin.on('error', () => undefined);
    const source = input && 'file' in input ? createReadStream(input.file) : null;
    if (source) {
      source.on('error', fail);
      source.pipe(child.stdin);
    } else child.stdin.end(input && 'text' in input ? input.text : '');
    child.on('error', fail);
    child.on('close', (code) => {
      source?.destroy();
      done({ code: code ?? 1, stdout, stderr });
    });
  });
}

const IDENTITY = "SELECT (SELECT system_identifier::text FROM pg_control_system()) || ' ' || current_setting('server_version') AS id";

/**
 * The server a pool is connected to and the server inside the container: the same system identifier and version, or
 * an error. Returns the version. Reads only.
 */
export async function sameServer(pool: pg.Pool, user: string): Promise<string> {
  const direct = (await pool.query<{ id: string }>(IDENTITY)).rows[0]?.id;
  const inside = await inContainer(['psql', '-U', user, '-d', 'postgres', '-XAt', '-v', 'ON_ERROR_STOP=1', '-c', IDENTITY]);
  if (inside.code !== 0 || !direct || inside.stdout.trim() !== direct) throw new Error(`zero-real: refused, the container ${POSTGRES_CONTAINER} is not the server the script is connected to`);
  return direct.split(' ')[1] ?? '';
}
