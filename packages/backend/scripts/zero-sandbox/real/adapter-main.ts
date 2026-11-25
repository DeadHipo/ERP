/**
 * The ERP core as a library on zero-erp's own data (the owner's option «Г», 2026-11-25): the adapter of the local
 * copy of the zero-erp production database → the input of the core (`../input.ts`).
 *
 * Reads `parity_*` ONLY (a restored dump, schema of the zero-erp branch `main`), by SQL written against that schema,
 * the tables the core needs and nothing else: labels, import jobs, participants, tracks, release pairs, the canonical
 * split versions and their rows. One REPEATABLE READ READ ONLY transaction, ended by ROLLBACK. No name, no alias, no
 * requisite and no free text is selected: a participant is its id.
 *
 * What the zero-erp schema does not carry is not guessed. Every simplification the owner accepted for this run is a
 * NAMED option below (`MainOptions`); an option with one value is still an option: the report lists it.
 *
 * The guard (`assertParity`): host 127.0.0.1 / localhost, port 5432, a database named `parity_*`. Other local ports
 * may be tunnels to the servers of zero-erp (I-131, I-196): they are refused. The refusal is tested by a unit test
 * only (`tests/zero-real-guard.test.ts`), never by running a script with another address.
 */
import { join, resolve } from 'node:path';
import type pg from 'pg';
import { normalizeIsrc, normalizeUpc } from '../../../src/shared/identifiers';
import { createPostgres, postgresConfigFromEnv, type PostgresConfig } from '../../../src/shared/postgres';
import { EMPTY_PUBLISHING, type ArtistRow, type ContractRow, type CoreInput, type DocumentRow, type FileRow, type OwnerRow, type ParticipationRow, type RuleCheck, type SplitRow, type SplitShareRow } from '../input';

const REPO_ROOT = resolve(import.meta.dirname, '..', '..', '..', '..', '..');

// ───────────────────────────── the guard ─────────────────────────────

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost']);
export const PARITY_PORT = 5432;
export const PARITY_DATABASE = /^parity_[a-z0-9_]+$/;
export const DEFAULT_PARITY_DATABASE = 'parity_2026_11_25';

/** The guard of every connection of this folder to the copy: a local host, the port 5432, a database `parity_*`. */
export function assertParity(config: Pick<PostgresConfig, 'host' | 'port' | 'database'>): void {
  if (!LOCAL_HOSTS.has(config.host)) throw new Error(`zero-real: refused, the host "${config.host}" is not local`);
  if (config.port !== PARITY_PORT) throw new Error(`zero-real: refused, the port ${config.port} is not ${PARITY_PORT} (another local port may be a tunnel to another server)`);
  if (!PARITY_DATABASE.test(config.database)) throw new Error(`zero-real: refused, the database "${config.database}" is not a parity_* copy`);
}

/** The settings of `.env` of the ERP stack pointed at the copy. Throws unless the guard accepts them. */
export function parityConfig(env: NodeJS.ProcessEnv = process.env, database: string = env.PARITY_DATABASE ?? DEFAULT_PARITY_DATABASE): PostgresConfig {
  try {
    process.loadEnvFile(join(REPO_ROOT, '.env')); // does not override variables already set
  } catch {
    // no .env: the variables may come from the environment
  }
  const config = { ...postgresConfigFromEnv(env), database, max: 2 };
  assertParity(config);
  return config;
}

export type Query = <R extends pg.QueryResultRow>(sql: string, params?: unknown[]) => Promise<R[]>;

/** One read-only snapshot of the copy: REPEATABLE READ READ ONLY, always rolled back. */
export async function withParity<T>(fn: (q: Query) => Promise<T>, config: PostgresConfig = parityConfig()): Promise<T> {
  assertParity(config);
  const db = createPostgres(config);
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    return await fn(async (sql, params = []) => (await client.query(sql, params)).rows as never);
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
    client.release();
    await db.close();
  }
}

// ───────────────────────────── the options ─────────────────────────────

/**
 * How the copy is read. Simplifications 1–6 are the owner's for this run (2026-11-25); the rest are the rules for
 * what the real data break. Nothing here is a silent special case: `three-way.ts` prints the options of every run.
 */
export interface MainOptions {
  /** 1. zero-erp has no documents: a split version in force is confirmed, every participant has a confirmed owner. */
  documents: 'in_force_is_confirmed';
  /** 2. zero-erp has no MC mark on a split row: no row is an MC row. */
  mc: 'not_applied';
  /** 3. zero-erp has no participations: none, or the ERP's own brought beside the input through the pseudonym pairs. */
  participations: 'none' | 'erp_sidecar';
  /** 4. The ledger entries `ad_expense` are ready charges: not read at this step (accruals only). */
  advertising: 'not_read';
  /** 5. No publishing. */
  publishing: 'none';
  /** 6. No operations and no areas of operations: positions and payable are not part of this step. */
  operations: 'not_read';
  /** The label of the import job is the book; with no alias table every label string of a label's file is that label. */
  labelOfRecord: 'file_label_is_ours';
  /** A date inside a month: floored to the first day (the ERP rule M52, both ends) or read as written. */
  midMonth: 'floor' | 'as_written';
  /** A split counts for the files of the label of its track (as the engine of zero-erp reads it), or for the ISRC anywhere (as the ERP does). */
  trackScope: 'label' | 'isrc';
  /** The perimeter (D-023): a unit is known when its ISRC is a track in scope, or only when its ISRC + UPC is a release pair. */
  perimeter: 'track_isrc' | 'release_pair';
  /** Two rows of one participant in a version: summed (the engine of zero-erp refuses such a version). */
  duplicateRows: 'summed';
}

export const DEFAULT_OPTIONS: MainOptions = {
  documents: 'in_force_is_confirmed',
  mc: 'not_applied',
  participations: 'none',
  advertising: 'not_read',
  publishing: 'none',
  operations: 'not_read',
  labelOfRecord: 'file_label_is_ours',
  midMonth: 'floor',
  trackScope: 'label',
  perimeter: 'track_isrc',
  duplicateRows: 'summed',
};

// ───────────────────────────── the rows of the copy ─────────────────────────────

export interface MainVersion {
  id: string;
  trackId: string;
  version: number;
  status: 'current' | 'superseded';
  /** The calendar day (UTC) of `effective_from` / `effective_to`, as written. */
  from: string;
  to: string | null;
}
export interface MainSplitRow {
  id: string;
  splitId: string;
  participantId: string | null;
  /** numeric(5,2) as text. */
  percent: string;
  isLabelShare: boolean;
}
export interface MainRows {
  labels: { id: string; name: string }[];
  /** Loaded Believe import jobs: label, reporting month `YYYY-MM`, rows. */
  jobs: { id: string; labelId: string; reportingMonth: string; rows: string }[];
  participants: { id: string; mergedInto: string | null }[];
  /** ISRC normalized as the ERP normalizes it; a track without one is not read. */
  tracks: { id: string; labelId: string; isrc: string }[];
  /** Release pairs: the label of the track, ISRC, UPC. */
  pairs: { labelId: string; isrc: string; upc: string }[];
  /** The canonical versions (`current`, `superseded`): the money timeline of zero-erp (`split-as-of.ts`). */
  versions: MainVersion[];
  rows: MainSplitRow[];
  /** What the copy holds beyond the canonical history, as counters. */
  counts: Record<string, number>;
}

const n = (rows: { n: string }[]) => Number(rows[0]?.n ?? 0);

export async function readMainRows(q: Query): Promise<MainRows> {
  const labels = await q<{ id: string; name: string }>(`SELECT id, name FROM labels ORDER BY id`);
  const jobs = await q<{ id: string; label_id: string; month: string; rows: string }>(
    `SELECT id, label_id, to_char(reporting_month, 'YYYY-MM') AS month, rows_loaded::text AS rows
       FROM import_jobs WHERE platform = 'believe' AND status = 'loaded' AND reporting_month IS NOT NULL ORDER BY label_id, reporting_month, id`,
  );
  const participants = await q<{ id: string; merged_into_id: string | null }>(`SELECT id, merged_into_id FROM participants ORDER BY id`);
  const tracks = await q<{ id: string; label_id: string; isrc: string }>(`SELECT id, label_id, isrc FROM tracks WHERE isrc IS NOT NULL AND isrc <> '' ORDER BY id`);
  const pairs = await q<{ label_id: string; isrc: string; upc: string }>(
    `SELECT t.label_id, t.isrc, r.upc FROM release_tracks rt JOIN tracks t ON t.id = rt.track_id JOIN releases r ON r.id = rt.release_id
      WHERE t.isrc IS NOT NULL AND t.isrc <> '' AND r.upc IS NOT NULL AND r.upc <> ''`,
  );
  const versions = await q<{ id: string; track_id: string; version: number; status: 'current' | 'superseded'; from: string; to: string | null }>(
    `SELECT id, track_id, version, status::text AS status, to_char(effective_from, 'YYYY-MM-DD') AS "from", to_char(effective_to, 'YYYY-MM-DD') AS "to"
       FROM splits WHERE status IN ('current', 'superseded') AND track_id IS NOT NULL ORDER BY track_id, version, id`,
  );
  const rows = await q<{ id: string; split_id: string; participant_id: string | null; percent: string; is_label_share: boolean }>(
    `SELECT sp.id, sp.split_id, sp.participant_id, sp.share_percent::text AS percent, sp.is_label_share
       FROM split_participants sp JOIN splits s ON s.id = sp.split_id
      WHERE s.status IN ('current', 'superseded') AND s.track_id IS NOT NULL ORDER BY sp.split_id, sp.id`,
  );
  const counts = {
    'splits not canonical (proposed, dismissed, draft): not read': n(await q(`SELECT count(*)::text AS n FROM splits WHERE status NOT IN ('current', 'superseded')`)),
    'splits on a release, not on a track: not read': n(await q(`SELECT count(*)::text AS n FROM splits WHERE track_id IS NULL`)),
    'split rows with a payee other than the participant: payee not read': n(await q(`SELECT count(*)::text AS n FROM split_participants WHERE payee_participant_id IS NOT NULL`)),
    'split_payee_credit_overrides: not read': n(await q(`SELECT count(*)::text AS n FROM split_payee_credit_overrides`)),
    'tracks without ISRC: not read': n(await q(`SELECT count(*)::text AS n FROM tracks WHERE isrc IS NULL OR isrc = ''`)),
    'tracks marked house or bought_out (split_expectation): the mark is not read': n(await q(`SELECT count(*)::text AS n FROM tracks WHERE split_expectation::text <> 'required'`)),
    'imprint_aliases: not read (the label of the file is the book)': n(await q(`SELECT count(*)::text AS n FROM imprint_aliases`)),
    'canonical versions with a time of day in a date: the calendar day is read': n(
      await q(`SELECT count(*)::text AS n FROM splits WHERE status IN ('current', 'superseded') AND (effective_from::time <> '00:00' OR effective_to::time <> '00:00')`),
    ),
    'earning_rule_versions (overlays of the zero-erp engine): not read by the core': n(await q(`SELECT count(*)::text AS n FROM earning_rule_versions`)),
  };
  return {
    labels,
    jobs: jobs.map((j) => ({ id: j.id, labelId: j.label_id, reportingMonth: j.month, rows: j.rows })),
    participants: participants.map((p) => ({ id: p.id, mergedInto: p.merged_into_id })),
    tracks: tracks.map((t) => ({ id: t.id, labelId: t.label_id, isrc: normalizeIsrc(t.isrc) })),
    pairs: pairs.map((p) => ({ labelId: p.label_id, isrc: normalizeIsrc(p.isrc), upc: normalizeUpc(p.upc) })),
    versions: versions.map((v) => ({ id: v.id, trackId: v.track_id, version: v.version, status: v.status, from: v.from, to: v.to })),
    rows: rows.map((r) => ({ id: r.id, splitId: r.split_id, participantId: r.participant_id, percent: r.percent, isLabelShare: r.is_label_share })),
    counts,
  };
}

export const readMain = (config?: PostgresConfig): Promise<MainRows> => withParity(readMainRows, config);

// ───────────────────────────── the split history under the options ─────────────────────────────

const monthStart = (day: string) => `${day.slice(0, 7)}-01`;
/** Hundredths of a percent of a numeric(5,2) text. */
export function hundredths(text: string): bigint {
  const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(text);
  if (!m) throw new Error(`zero-real: "${text}" is not a percent of two decimals`);
  return BigInt(m[1] as string) * 100n + BigInt((m[2] ?? '').padEnd(2, '0'));
}
const percentText = (h: bigint) => {
  const frac = (h % 100n).toString().padStart(2, '0').replace(/0+$/, '');
  return `${h / 100n}${frac ? `.${frac}` : ''}`;
};

export interface History {
  /** The versions the core reads, per ISRC and label of the track: period by the option, rows per participant. */
  versions: { id: string; trackId: string; labelId: string; isrc: string; version: number; validFrom: string; validTo: string | null; rows: { participantId: string; hundredths: bigint }[] }[];
  checks: RuleCheck[];
}

/**
 * The canonical versions as the core reads them. The data rules the copy breaks are counted, each with its treatment:
 * nothing stops the run but a row the core cannot express (an artist row without a participant, rows above 100 %).
 */
export function historyOf(main: MainRows, opts: Pick<MainOptions, 'midMonth' | 'duplicateRows'>): History {
  const checks: RuleCheck[] = [];
  const check = (rule: string, what: string, outcome: RuleCheck['outcome'], violations: number) => checks.push({ rule, what, outcome, violations });
  const trackOf = new Map(main.tracks.map((t) => [t.id, t]));
  const into = new Map(main.participants.map((p) => [p.id, p.mergedInto]));
  const canon = (id: string) => {
    let at = id;
    for (let i = 0; i < 50 && into.get(at); i++) at = into.get(at) as string;
    return at;
  };
  const rowsOf = new Map<string, MainSplitRow[]>();
  for (const r of main.rows) rowsOf.set(r.splitId, [...(rowsOf.get(r.splitId) ?? []), r]);

  let midFrom = 0, midTo = 0, emptyAsWritten = 0, emptyAfterFloor = 0, noTrackIsrc = 0, duplicates = 0, merged = 0, noParticipant = 0, above100 = 0, not100 = 0;
  const versions: History['versions'] = [];
  for (const v of main.versions) {
    const track = trackOf.get(v.trackId);
    if (!track) {
      noTrackIsrc++;
      continue;
    }
    if (v.from.slice(8) !== '01') midFrom++;
    if (v.to !== null && v.to.slice(8) !== '01') midTo++;
    if (v.to !== null && v.to <= v.from) {
      emptyAsWritten++;
      continue; // an empty period is in force on no day, on either side
    }
    const validFrom = opts.midMonth === 'floor' ? monthStart(v.from) : v.from;
    const validTo = v.to === null ? null : opts.midMonth === 'floor' ? monthStart(v.to) : v.to;
    if (validTo !== null && validTo <= validFrom) {
      emptyAfterFloor++;
      continue; // M52: a period that becomes empty is `empty_period`
    }
    const sum = new Map<string, bigint>();
    let artists = 0n, label = 0n;
    for (const r of rowsOf.get(v.id) ?? []) {
      const h = hundredths(r.percent);
      if (r.isLabelShare) {
        label += h;
        continue;
      }
      artists += h;
      if (r.participantId === null) {
        noParticipant++;
        continue;
      }
      const id = canon(r.participantId);
      if (id !== r.participantId) merged++;
      if (sum.has(id)) duplicates++;
      sum.set(id, (sum.get(id) ?? 0n) + h);
    }
    if (artists > 10000n) above100++;
    if (artists + label !== 10000n) not100++;
    versions.push({ id: v.id, trackId: v.trackId, labelId: track.labelId, isrc: track.isrc, version: v.version, validFrom, validTo, rows: [...sum].map(([participantId, h]) => ({ participantId, hundredths: h })) });
  }
  // overlaps of the periods the core will read, per track: the core takes the first version that covers a day
  let overlaps = 0;
  const byTrack = new Map<string, History['versions']>();
  for (const v of versions) byTrack.set(v.trackId, [...(byTrack.get(v.trackId) ?? []), v]);
  for (const list of byTrack.values()) {
    list.sort((a, b) => (a.validFrom < b.validFrom ? -1 : a.validFrom > b.validFrom ? 1 : b.version - a.version));
    for (let i = 1; i < list.length; i++) {
      const prev = list[i - 1] as History['versions'][number];
      if (prev.validTo === null || prev.validTo > (list[i] as History['versions'][number]).validFrom) overlaps++;
    }
  }
  // the core takes the first version that covers a day: the highest version first, as zero-erp picks among overlaps
  versions.sort((a, b) => (a.isrc < b.isrc ? -1 : a.isrc > b.isrc ? 1 : b.version - a.version));

  check('M52', `versions that start inside a month: ${opts.midMonth === 'floor' ? 'floored to the first day' : 'read as written'}`, 'count', midFrom);
  check('M52', `versions that end inside a month: ${opts.midMonth === 'floor' ? 'floored to the first day' : 'read as written'}`, 'count', midTo);
  check('D-025', 'versions with an empty period as written (end not after start): not read', 'count', emptyAsWritten);
  check('M52', 'versions whose period becomes empty when floored: not read (`empty_period`)', 'count', emptyAfterFloor);
  check('D-025', 'versions of one track whose periods overlap after the treatment: the highest version wins', 'count', overlaps);
  check('split', 'versions of a track without ISRC: not read', 'count', noTrackIsrc);
  check('split', `rows of a participant named twice in a version: ${opts.duplicateRows}`, 'count', duplicates);
  check('merge', 'rows of a merged participant: read as the surviving one', 'count', merged);
  check('split', 'versions whose rows (artists + label) do not sum to 100: the label share is the remainder', 'count', not100);
  check('split', 'artist rows without a participant: the input cannot express them', 'refuse', noParticipant);
  check('split', 'versions whose artist rows sum above 100', 'refuse', above100);
  return { versions, checks };
}

// ───────────────────────────── the input of the core ─────────────────────────────

/** Simplification 1, documents: the two documents every confirmation of the input points at. */
export const CONFIRMING_CONTRACT = 'zero-real:document:contract';
export const CONFIRMING_SPLIT = 'zero-real:document:split';
const APPROVED_AT = '2000-01-01T00:00:00.000Z';
export const CONFIRMING_DOCUMENTS: DocumentRow[] = [
  { id: CONFIRMING_CONTRACT, kind: 'contract', fileRef: 'file', requiresApproval: true, approvedAt: APPROVED_AT, labelId: null },
  { id: CONFIRMING_SPLIT, kind: 'appendix', fileRef: 'file', requiresApproval: true, approvedAt: APPROVED_AT, labelId: null },
];

/** Simplification 1, owners: every pseudonym has its own owner with a confirming contract. */
export function confirmEveryone(artists: readonly Pick<ArtistRow, 'id' | 'pseudonym' | 'mergedInto'>[]): { artists: ArtistRow[]; owners: OwnerRow[]; contracts: ContractRow[] } {
  return {
    artists: artists.map((a) => ({ id: a.id, pseudonym: a.pseudonym, ownerId: `owner:${a.id}`, mergedInto: a.mergedInto })),
    owners: artists.map((a) => ({ id: `owner:${a.id}`, kind: 'person' as const, mergedInto: null })),
    contracts: artists.map((a) => ({ id: `contract:${a.id}`, ownerId: `owner:${a.id}`, documentId: CONFIRMING_CONTRACT, payoutThresholdCents: null })),
  };
}

export interface InputContext {
  /** The label the run is for: its files, its tracks (or every track by ISRC, `trackScope`). */
  labelId: string;
  /** The files of the ERP ClickHouse that are this label's import jobs (the same reports), under the id of the label in the id space of the run. */
  files: FileRow[];
  /** Every label string and every ISRC + UPC of the units of these files (read from the report lines, not from the copy). */
  labelStrings: readonly string[];
  unitPairs: readonly { isrc: string; upc: string }[];
  /** Option `participations = erp_sidecar`: the rows brought beside the copy, already in the id space of the run. */
  sidecarParticipations: readonly ParticipationRow[];
  /** The id space of the run: a participant and a label of the copy as the run names them (identity when omitted). */
  artistId?: (participantId: string) => string;
  labelIdOf?: (labelId: string) => string;
  normalizeLabel: (labelString: string) => string;
}

/** The input of the core for one label of the copy, under the options. */
export function coreInputOf(main: MainRows, history: History, opts: MainOptions, ctx: InputContext): CoreInput {
  const artistId = ctx.artistId ?? ((id: string) => id);
  const labelIdOf = ctx.labelIdOf ?? ((id: string) => id);
  const mine = (labelId: string) => opts.trackScope === 'isrc' || labelId === ctx.labelId;
  const splits: SplitRow[] = [];
  const splitShares: SplitShareRow[] = [];
  for (const v of history.versions) {
    if (!mine(v.labelId)) continue;
    splits.push({ id: v.id, isrc: v.isrc, validFrom: v.validFrom, validTo: v.validTo, documentId: CONFIRMING_SPLIT });
    for (const r of v.rows) splitShares.push({ splitId: v.id, artistId: artistId(r.participantId), percent: percentText(r.hundredths), documentId: null, isMc: false });
  }
  const trackIsrcs = new Set(main.tracks.filter((t) => mine(t.labelId)).map((t) => t.isrc));
  const knownPairs =
    opts.perimeter === 'track_isrc'
      ? ctx.unitPairs.filter((p) => trackIsrcs.has(p.isrc))
      : main.pairs.filter((p) => mine(p.labelId)).map((p) => ({ isrc: p.isrc, upc: p.upc }));
  // an id space that already follows the merges names a merged participant as its survivor: one row per id, the living one
  const rows = new Map<string, { id: string; pseudonym: string; mergedInto: string | null }>();
  for (const p of main.participants) {
    const id = artistId(p.id);
    const into = p.mergedInto === null ? null : artistId(p.mergedInto);
    const row = { id, pseudonym: `participant:${id}`, mergedInto: into === id ? null : into };
    if (!rows.has(id) || row.mergedInto === null) rows.set(id, row);
  }
  const everyone = confirmEveryone([...rows.values()]);
  return {
    files: ctx.files,
    labels: main.labels.map((l) => ({ id: labelIdOf(l.id), name: l.name })),
    labelAliases: [...new Set(ctx.labelStrings.map(ctx.normalizeLabel))].map((aliasNorm) => ({ aliasNorm, labelId: labelIdOf(ctx.labelId) })),
    ...everyone,
    documents: CONFIRMING_DOCUMENTS,
    knownPairs: [...new Map(knownPairs.map((p) => [`${p.isrc}|${p.upc}`, p])).values()],
    splits,
    splitShares,
    participations: opts.participations === 'erp_sidecar' ? [...ctx.sidecarParticipations] : [],
    publishing: EMPTY_PUBLISHING,
    ads: [],
    operations: [],
    payees: [],
    holds: [],
    answers: [],
  };
}
