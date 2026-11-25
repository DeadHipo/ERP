/**
 * Option «Г» (spec_вариант_Г §9): the guards of the WORKING copy of the zero-erp production database and of the local
 * ClickHouse database beside it. The pristine copy `parity_2026_11_25` is guarded by `assertParity` of
 * `adapter-main.ts` and is read only; the working copy `parity_work_*` may be written.
 *
 * A refusal is tested by a unit test only (`tests/zero-real-guard.test.ts`), never by running a script with another
 * address: any local port other than 5432 may be a tunnel to a server of zero-erp (I-196).
 */
import type { PostgresConfig } from '../../../src/shared/postgres';

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost']);
export const WORK_PORT = 5432;
export const WORK_DATABASE = /^parity_work_[a-z0-9_]+$/;
export const DEFAULT_WORK_DATABASE = 'parity_work_2026_11_25';
/**
 * The VIEWING copy of the royalty screens job (spec_экраны_royalty §5.1): built like the working copy, written by the
 * local stand of zero-erp. A script touches it only when it is asked for by name (`--view`).
 */
export const VIEW_DATABASE = /^parity_view_[a-z0-9_]+$/;
export const DEFAULT_VIEW_DATABASE = 'parity_view_2026_11_25';
/** The empty local database the stand points the DIST / DOCS / SCOUTS clients of zero-erp at. */
export const AUX_DATABASE = 'royalty_local_aux';
export type CopyKind = 'work' | 'view';
/** The HTTP port of the local ClickHouse container of the ERP stack. */
export const LOCAL_CLICKHOUSE_PORT = '8123';

/** The working copy in PostgreSQL: a local host, the port 5432, a database `parity_work_*`. */
export function assertWorkCopy(config: Pick<PostgresConfig, 'host' | 'port' | 'database'>): void {
  if (!LOCAL_HOSTS.has(config.host)) throw new Error(`zero-real: refused, the host "${config.host}" is not local`);
  if (config.port !== WORK_PORT) throw new Error(`zero-real: refused, the port ${config.port} is not ${WORK_PORT} (another local port may be a tunnel to another server)`);
  if (!WORK_DATABASE.test(config.database)) throw new Error(`zero-real: refused, the database "${config.database}" is not a parity_work_* copy`);
}

/** The viewing copy in PostgreSQL: a local host, the port 5432, a database `parity_view_*`. */
export function assertViewCopy(config: Pick<PostgresConfig, 'host' | 'port' | 'database'>): void {
  if (!LOCAL_HOSTS.has(config.host)) throw new Error(`zero-real: refused, the host "${config.host}" is not local`);
  if (config.port !== WORK_PORT) throw new Error(`zero-real: refused, the port ${config.port} is not ${WORK_PORT} (another local port may be a tunnel to another server)`);
  if (!VIEW_DATABASE.test(config.database)) throw new Error(`zero-real: refused, the database "${config.database}" is not a parity_view_* copy`);
}

/** The guard of a copy by its kind: the working copy by default, the viewing copy only when asked for. */
export const assertCopy = (kind: CopyKind, config: Pick<PostgresConfig, 'host' | 'port' | 'database'>): void => (kind === 'view' ? assertViewCopy(config) : assertWorkCopy(config));

/** The ClickHouse database a script of this folder may write: the local server, a database `parity_work_*`. */
export function assertWorkClickHouse(target: { url: string; database: string }): void {
  let url: URL;
  try {
    url = new URL(target.url);
  } catch {
    throw new Error('zero-real: refused, the ClickHouse address is not a URL');
  }
  if (url.protocol !== 'http:' || !LOCAL_HOSTS.has(url.hostname)) throw new Error(`zero-real: refused, the ClickHouse host "${url.hostname}" is not local`);
  if (url.port !== LOCAL_CLICKHOUSE_PORT) throw new Error(`zero-real: refused, the ClickHouse port "${url.port}" is not ${LOCAL_CLICKHOUSE_PORT}`);
  if (!WORK_DATABASE.test(target.database)) throw new Error(`zero-real: refused, the ClickHouse database "${target.database}" is not a parity_work_* copy`);
}

// ───────────────────────────── the rebuild of the working copy (stage 7) ─────────────────────────────

/** The production dump the working copy is built from (`g_freeze.md`): the build stops on any other file. */
export const DUMP_SHA256 = 'c8404e41d0f4438fda174629e30a3a94676ef89633b72c03dd48deefde573437';
/** Tables of the schema `public` in that dump. */
export const DUMP_TABLES = 242;
/**
 * The tables whose DATA are not loaded into the working copy (`g_freeze.md`): bulky and not read by the calculation.
 * Their schema is restored like every other table. The dump has 48 of them; the build stops on another number.
 */
export const EXCLUDED_TABLE_DATA_PREFIXES = ['abuse_', 'ai_', 'mlc_', 'soundon_', 'fake_link_', 'scout_demo_', 'user_grid_state'] as const;
export const EXCLUDED_TABLE_DATA_NAMES = ['sentric_ingest_entities', 'external_api_access_logs', 'believe_sync_runs', 'believe_sync_run_errors', 'google_sheets_sync_runs'] as const;
export const EXCLUDED_TABLE_DATA_COUNT = 48;

export const isExcludedTableData = (table: string): boolean =>
  EXCLUDED_TABLE_DATA_PREFIXES.some((p) => table.startsWith(p)) || (EXCLUDED_TABLE_DATA_NAMES as readonly string[]).includes(table);

/**
 * The list file of `pg_restore -L` from the table of contents of the dump (`pg_restore -l`): every entry but the
 * `TABLE DATA` of the excluded tables. Returns the tables of `public` and the excluded ones for the checks of the build.
 */
export function restoreList(toc: string): { list: string; tables: string[]; excluded: string[] } {
  const kept: string[] = [];
  const tables: string[] = [];
  const excluded: string[] = [];
  for (const line of toc.split('\n')) {
    if (line === '' || line.startsWith(';')) continue;
    // `<dump id>; <catalog oid> <object oid> <TYPE WORDS> <schema> <name> <owner>`
    const data = /^\d+; \d+ \d+ TABLE DATA public (\S+) \S+$/.exec(line);
    const table = /^\d+; \d+ \d+ TABLE public (\S+) \S+$/.exec(line);
    if (table?.[1]) tables.push(table[1]);
    if (data?.[1] && isExcludedTableData(data[1])) {
      excluded.push(data[1]);
      continue;
    }
    kept.push(line);
  }
  return { list: kept.join('\n') + '\n', tables: tables.sort(), excluded: excluded.sort() };
}

/**
 * The targets of the build: the working copy that is dropped and created, and the maintenance database of the same
 * local server the two statements are sent through. The pristine copy `parity_2026_11_25` is not a `parity_work_*`
 * name and is refused like every other database.
 */
export function buildTargets(env: Pick<PostgresConfig, 'host' | 'port' | 'user' | 'password'>, work: string, kind: CopyKind = 'work'): { work: PostgresConfig; maintenance: PostgresConfig } {
  const target = { host: env.host, port: env.port, user: env.user, password: env.password, database: work };
  assertCopy(kind, target);
  return { work: target, maintenance: { ...target, database: 'postgres' } };
}
