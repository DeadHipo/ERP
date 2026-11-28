/**
 * D-308: the stand's own dataware. The marketing screens of zero-erp read the table `promo_expenses` of the separate
 * database «dataware» (`DATAWARE_*`), which the stand keeps closed. This script builds a local stand-in from the
 * owner's download of the promo rows (`zero-sync/fetch-promo.ts`, the screen «Promo expenses», soft-deleted rows are
 * already left out by zero-erp): the database `royalty_stand_dataware` on 127.0.0.1:5432, one table `promo_expenses`
 * with the columns of the grid (`MARKETING_PROMO_EXPENSES_GRID_COLUMNS` of zero-erp) plus `deleted = false`.
 * `stand.ts start --dataware` then points the backend of the stand at it.
 *
 * Reads: the download (json). Writes: ONLY the database `royalty_stand_dataware` of the local PostgreSQL of the ERP
 * (created if missing; the table is replaced as a whole in one transaction). Nothing is sent to zero-erp. The rows
 * hold personal data (managers, bloggers' profiles): they stay in the local database, never in the repository.
 * `json_data` and `apify_info` came through the screen as the text «[object Object]» and are stored as such.
 *
 * `tenant_slug`: zero-erp reads the label of a row as `tenant_slug`, else `label` (empty or «-» = 0to8), and the
 * screen does not give `tenant_slug`. `--tenant-ids <slug>=<csv>` (the screen's own export under one label, column
 * `ID` first) gives the listed rows that tenant; `--tenant-rest <slug>` gives it to the rows not listed whose `label`
 * is empty or «-» (they would read as 0to8 otherwise). Without both the column stays empty and `label` decides.
 *
 * Dry run by default (checks the file, says what would be written).
 *   npx tsx packages/backend/scripts/zero-sandbox/real/load-dataware-promo.ts <promo-expenses-all.json>
 *     [--tenant-ids 0to8=<marketing-promo-expenses.csv> --tenant-rest Echo8] [--apply]
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createPostgres, postgresConfigFromEnv, type PostgresConfig } from '../../../src/shared/postgres';
import { logCommand } from './command-log';
import { STAND } from './stand-guard';

const REPO_ROOT = resolve(import.meta.dirname, '..', '..', '..', '..', '..');
const LOG = join(REPO_ROOT, 'data', 'mvp-load', 'integration-zero', '2026-11-25-s', 'commands.log');
const TAG = 'D-308 dataware';

type Kind = 'bigint' | 'numeric' | 'date' | 'timestamptz' | 'boolean' | 'text';
/** The columns of the promo grid of zero-erp, in its order, with the type the stand gives them. */
export const PROMO_COLUMNS: readonly (readonly [string, Kind])[] = [
  ['id', 'bigint'], ['coda_row_id', 'text'], ['telegram_manager_nickname', 'text'], ['telegram_manager_id', 'text'],
  ['rate', 'numeric'], ['currency', 'text'], ['promo_link', 'text'], ['promo_date', 'date'], ['parsing_date', 'date'],
  ['promo_platform', 'text'], ['permanent_video_link', 'text'], ['raw_track_title', 'text'], ['raw_artist_name', 'text'],
  ['video_id', 'text'], ['profile_id', 'text'], ['profile_name', 'text'], ['spotify_track_title', 'text'],
  ['spotify_artist_name', 'text'], ['spotify_isrc', 'text'], ['spotify_upc', 'text'], ['views', 'bigint'],
  ['likes', 'bigint'], ['comments', 'bigint'], ['shares', 'bigint'], ['last_snapshot_date', 'date'],
  ['created_in_coda', 'date'], ['duplicate', 'boolean'], ['original_sound', 'boolean'], ['created_at', 'timestamptz'],
  ['updated_at', 'timestamptz'], ['profile_link', 'text'], ['snapshots_count', 'bigint'], ['json_data', 'text'],
  ['sound_url', 'text'], ['label', 'text'], ['music_id', 'text'], ['force_edit', 'boolean'], ['unavailable', 'boolean'],
  ['audd_recognition', 'boolean'], ['shazam_recognition', 'boolean'], ['apify_info', 'text'],
  ['spotify_isrc_formatted', 'text'], ['track_title_canonical', 'text'], ['raw_title_source', 'text'], ['douyin_id', 'text'],
];

export const CREATE_PROMO_TABLE = `CREATE TABLE promo_expenses (\n  ${PROMO_COLUMNS.map(([c, k]) => `"${c}" ${k}${c === 'id' ? ' PRIMARY KEY' : ''}`).join(',\n  ')},\n  "tenant_slug" text,\n  "deleted" boolean NOT NULL DEFAULT false\n)`;

/** The ids of a screen export (csv whose first column is `ID`). */
export function idsOfCsv(text: string): Set<string> {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  if (!/^"?ID"?(,|$)/.test(lines[0] ?? '')) throw new Error('the first column of the csv is not ID');
  const ids = new Set<string>();
  for (const line of lines.slice(1)) {
    const id = /^"?(\d+)"?(,|$)/.exec(line)?.[1];
    if (id) ids.add(id);
  }
  return ids;
}

/** The tenant of a row: listed → its slug; not listed with an empty / «-» label → the rest slug; else null. */
export function tenantOf(id: string, label: unknown, listed: ReadonlyMap<string, string>, rest: string | undefined): string | null {
  const hit = listed.get(id);
  if (hit) return hit;
  const l = typeof label === 'string' ? label.trim() : '';
  return rest && (l === '' || l === '-') ? rest : null;
}

/** One value of the download (the screen gives every value as text or null) in the type of its column. */
export function cell(kind: Kind, value: unknown): string | boolean | null {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  if (text === '' || text === 'None') return null;
  if (kind === 'boolean') {
    if (text === 'true') return true;
    if (text === 'false') return false;
    throw new Error(`not a boolean: ${text}`);
  }
  if (kind === 'bigint' && !/^-?\d+$/.test(text)) throw new Error(`not an integer: ${text}`);
  if (kind === 'numeric' && !/^-?\d+(\.\d+)?$/.test(text)) throw new Error(`not a number: ${text}`);
  if (kind === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(text)) throw new Error(`not a date: ${text}`);
  return text;
}

/** The target: only the stand's dataware on the local PostgreSQL of port 5432. Throws otherwise. */
export function datawareTarget(pg: PostgresConfig): PostgresConfig {
  if (!['127.0.0.1', 'localhost'].includes(pg.host)) throw new Error(`load-dataware-promo: refused, the PostgreSQL host "${pg.host}" is not local`);
  if (pg.port !== STAND.postgresPort) throw new Error(`load-dataware-promo: refused, the port ${pg.port} is not ${STAND.postgresPort} (another local port may be a tunnel)`);
  return { ...pg, database: STAND.datawareDatabase };
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const apply = args.includes('--apply');
  const opt = (name: string): string | undefined => {
    const i = args.indexOf(name);
    return i >= 0 ? args.splice(i, 2)[1] : undefined;
  };
  const tenantIds = opt('--tenant-ids');
  const tenantRest = opt('--tenant-rest');
  const file = args.find((a) => !a.startsWith('--'));
  if (!file) throw new Error('usage: load-dataware-promo.ts <promo-expenses-all.json> [--apply]');
  try {
    process.loadEnvFile(join(REPO_ROOT, '.env'));
  } catch {
    // the variables may come from the environment
  }
  const text = readFileSync(file, 'utf8');
  const sha = createHash('sha256').update(text).digest('hex');
  const doc = JSON.parse(text) as { fetchedAt?: string; label?: string; rowCount?: number | null; rows: Record<string, unknown>[] };
  const ids = new Set(doc.rows.map((r) => String(r.id)));
  if (ids.size !== doc.rows.length) throw new Error(`the file repeats ids: ${doc.rows.length} rows, ${ids.size} ids`);
  if (typeof doc.rowCount === 'number' && doc.rowCount !== doc.rows.length) throw new Error(`rowCount ${doc.rowCount} ≠ rows ${doc.rows.length}`);
  const values = doc.rows.map((r, i) =>
    PROMO_COLUMNS.map(([c, k]) => {
      try {
        return cell(k, r[c]);
      } catch (e) {
        throw new Error(`row ${i} (id ${String(r.id)}), ${c}: ${(e as Error).message}`, { cause: e });
      }
    }),
  );
  const listed = new Map<string, string>();
  if (tenantIds) {
    const eq = tenantIds.indexOf('=');
    const slug = tenantIds.slice(0, Math.max(eq, 0));
    const csv = tenantIds.slice(eq + 1);
    if (eq <= 0 || !csv) throw new Error('--tenant-ids <slug>=<csv>');
    for (const id of idsOfCsv(readFileSync(csv, 'utf8'))) listed.set(id, slug);
    const missing = [...listed.keys()].filter((id) => !ids.has(id)).length;
    console.log(`tenant ${slug}: ${listed.size} ids in ${csv}, ${missing} of them not in the download`);
  }
  const tenants = doc.rows.map((r) => tenantOf(String(r.id), r.label, listed, tenantRest));
  const byTenant = new Map<string, number>();
  for (const t of tenants) byTenant.set(t ?? '(label decides)', (byTenant.get(t ?? '(label decides)') ?? 0) + 1);
  console.log(`  tenant_slug: ${[...byTenant].map(([t, n]) => `${t} ${n}`).join(', ')}`);
  const byLabel = new Map<string, number>();
  for (const r of doc.rows) byLabel.set(String(r.label ?? ''), (byLabel.get(String(r.label ?? '')) ?? 0) + 1);
  console.log(`file ${file}\n  fetched ${doc.fetchedAt ?? '?'}, label ${doc.label ?? '?'}, ${doc.rows.length} rows, sha256 ${sha}`);
  console.log(`  rows by label: ${[...byLabel].sort((a, b) => b[1] - a[1]).map(([l, n]) => `${l || '(empty)'} ${n}`).join(', ')}`);

  const target = datawareTarget(postgresConfigFromEnv());
  const at = `${target.host}:${target.port}`;
  const maintenance = createPostgres({ ...target, database: 'postgres', max: 1 });
  let exists: boolean;
  try {
    logCommand(LOG, TAG, `pg ${target.user}@${at}/postgres: does ${STAND.datawareDatabase} exist  [read only]`, `${at}/postgres`);
    exists = (await maintenance.pool.query('SELECT 1 FROM pg_database WHERE datname = $1', [STAND.datawareDatabase])).rowCount === 1;
    if (!apply) {
      console.log(`dry run: would ${exists ? 'replace the table promo_expenses of' : 'create'} ${at}/${STAND.datawareDatabase} with ${doc.rows.length} rows. Run with --apply.`);
      return;
    }
    if (!exists) {
      logCommand(LOG, TAG, `pg ${target.user}@${at}/postgres: CREATE DATABASE ${STAND.datawareDatabase}  [WRITE]`, `${at}/postgres`);
      await maintenance.pool.query(`CREATE DATABASE ${STAND.datawareDatabase}`);
    }
  } finally {
    await maintenance.close();
  }

  const db = createPostgres({ ...target, max: 1 });
  try {
    logCommand(LOG, TAG, `pg ${target.user}@${at}/${STAND.datawareDatabase}: DROP/CREATE promo_expenses, INSERT ${doc.rows.length} rows of ${file} (sha256 ${sha})  [WRITE]`, `${at}/${STAND.datawareDatabase}`);
    const client = await db.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('DROP TABLE IF EXISTS promo_expenses');
      await client.query(CREATE_PROMO_TABLE);
      await client.query('CREATE INDEX promo_expenses_promo_date ON promo_expenses (promo_date)');
      await client.query('CREATE INDEX promo_expenses_label ON promo_expenses (label)');
      const cols = [...PROMO_COLUMNS.map(([c]) => `"${c}"`), '"tenant_slug"'].join(', ');
      const per = 1000;
      for (let start = 0; start < values.length; start += per) {
        const chunk = values.slice(start, start + per);
        const params: (string | boolean | null)[] = [];
        const tuples = chunk.map((row, k) => `(${[...row, tenants[start + k] ?? null].map((v, j) => {
          params.push(v);
          return `$${params.length}::${PROMO_COLUMNS[j]?.[1] ?? 'text'}`;
        }).join(', ')})`);
        await client.query(`INSERT INTO promo_expenses (${cols}) VALUES ${tuples.join(', ')}`, params);
      }
      await client.query('CREATE TABLE IF NOT EXISTS stand_loads (loaded_at timestamptz NOT NULL DEFAULT now(), source_file text NOT NULL, sha256 text NOT NULL, fetched_at text, rows integer NOT NULL)');
      await client.query('INSERT INTO stand_loads (source_file, sha256, fetched_at, rows) VALUES ($1, $2, $3, $4)', [resolve(file), sha, doc.fetchedAt ?? null, doc.rows.length]);
      const n = Number((await client.query<{ n: string }>('SELECT count(*)::text AS n FROM promo_expenses')).rows[0]?.n ?? 0);
      if (n !== doc.rows.length) throw new Error(`inserted ${n} ≠ ${doc.rows.length}`);
      await client.query('COMMIT');
      console.log(`applied: ${at}/${STAND.datawareDatabase}.promo_expenses holds ${n} rows`);
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  } finally {
    await db.close();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) await main();
