/**
 * Option «Г», stage 4: the participations of the ERP → the table `royalty_participations` of the zero-erp branch, in
 * the LOCAL working copy of the zero-erp production database.
 *
 * Reads: `splits.participations` of the ERP (a read-only session, only SELECT, `org_id = $1`), the two export files
 * of the parity kit (the pair map of `pairs.ts`: pseudonym ↔ participant, label ↔ label), and the working copy
 * (labels, tracks, participants, the rows of this loader). Writes: ONLY `royalty_participations` of the working copy
 * `parity_work_*` on 127.0.0.1:5432 (`loaderTargets` of `participations-plan.ts`; the refusal is covered by
 * `tests/zero-real-guard.test.ts` — never run this script with another address to see it refuse), and only the rows
 * whose `source_system` is `erp`.
 *
 * Dry run by default: prints what a run would insert, update and delete. `--apply` writes it in one transaction and
 * reads the table again: a second run must change nothing. The plan and its reasons are in `participations-plan.ts`.
 *
 * stdout holds counters only. `--out` (outside the repository) gets `load_summary.json` (counters) and
 * `participations_load.csv`: one line per participation of the ERP with ids of both sides and the reason.
 *
 *   npx tsx packages/backend/scripts/zero-sandbox/real/load-participations.ts [--work parity_work_2026_11_25] [--apply]
 *     [--out <dir>] [--org <id>] [--erp-export <file>] [--zero-export <file>] [--view]
 *
 * `--view` (royalty screens, stage 4): the target is the viewing copy `parity_view_*` instead (`build-view.ts`).
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createPostgres, postgresConfigFromEnv } from '../../../src/shared/postgres';
import { pairMap } from './pairs';
import { REASONS, SOURCE_SYSTEM, diffRows, loaderTargets, planRows, type ErpParticipation, type TableRow, type WorkCatalog } from './participations-plan';
import { DEFAULT_WORK_DATABASE } from './work-copy';

const REPO_ROOT = resolve(import.meta.dirname, '..', '..', '..', '..', '..');
const ZERO_DIR = join(REPO_ROOT, 'data', 'mvp-load', 'integration-zero');
const REAL_DIR = join(ZERO_DIR, '2026-11-25-real');
const TABLE = 'royalty_participations';

function takeValue(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(name);
  if (i < 0) return undefined;
  const v = argv.splice(i, 2)[1];
  if (!v) throw new Error(`${name} needs a value`);
  return v;
}
function takeFlag(argv: string[], name: string): boolean {
  const i = argv.indexOf(name);
  if (i < 0) return false;
  argv.splice(i, 1);
  return true;
}
const csv = (rows: (string | number)[][]) => rows.map((r) => r.map((c) => (/[;"\n]/.test(String(c)) ? `"${String(c).replaceAll('"', '""')}"` : String(c))).join(';')).join('\n') + '\n';

try {
  process.loadEnvFile(join(REPO_ROOT, '.env')); // does not override variables already set
} catch {
  // no .env: the variables may come from the environment
}
const argv = process.argv.slice(2);
const work = takeValue(argv, '--work') ?? DEFAULT_WORK_DATABASE;
const apply = takeFlag(argv, '--apply');
/** `--view`: the target is the viewing copy `parity_view_*` of the royalty screens job, not the working copy. */
const kind = takeFlag(argv, '--view') ? 'view' : 'work';
const outDir = resolve(takeValue(argv, '--out') ?? join(ZERO_DIR, '2026-11-25-g', 'stage4', 'load'));
const org = takeValue(argv, '--org') ?? process.env.ERP_ORG ?? process.env.ERP_DEFAULT_ORG;
const erpExport = resolve(takeValue(argv, '--erp-export') ?? join(REAL_DIR, 'erp_export.csv'));
const zeroExport = resolve(takeValue(argv, '--zero-export') ?? join(REAL_DIR, 'zero_export.csv'));
if (argv.length > 0) throw new Error(`Unknown arguments: ${argv.join(' ')}`);
if (!org) throw new Error('load-participations: no organization (--org, ERP_ORG or ERP_DEFAULT_ORG)');

const targets = loaderTargets(postgresConfigFromEnv(), work, kind);
const READ_ONLY = { options: '-c default_transaction_read_only=on', max: 2 };

// ───────── the ERP: its participations, read only ─────────
const erpDb = createPostgres({ ...targets.erp, ...READ_ONLY });
let erp: ErpParticipation[];
try {
  const session = await erpDb.pool.query<{ ro: string }>("SELECT current_setting('default_transaction_read_only') AS ro");
  if (session.rows[0]?.ro !== 'on') throw new Error('load-participations: refused, the ERP session is not read only');
  erp = (
    await erpDb.pool.query<{ id: string; isrc: string; artist_id: string; percent: string; base: string; funded_from: string; from_artist_id: string | null; valid_from: string; valid_to: string | null }>(
      `SELECT id, isrc, artist_id, percent::text AS percent, base, funded_from, from_artist_id, valid_from::text AS valid_from, valid_to::text AS valid_to
         FROM splits.participations WHERE org_id = $1 ORDER BY isrc, valid_from, id`,
      [org],
    )
  ).rows.map((r) => ({ id: r.id, isrc: r.isrc, artistId: r.artist_id, percent: r.percent, base: r.base, fundedFrom: r.funded_from, fromArtistId: r.from_artist_id, validFrom: r.valid_from, validTo: r.valid_to }));
} finally {
  await erpDb.close();
}

// ───────── the pairs of the parity kit ─────────
const pairs = pairMap(erpExport, zeroExport);

// ───────── the working copy: what the plan needs, and the rows of this loader ─────────
const READ_ROWS = `SELECT id, label_id, participant_id, isrc, percent::text AS percent, base::text AS base, funded_from::text AS funded_from, from_participant_id,
                          valid_from::text AS valid_from, valid_to::text AS valid_to, source_object_id
                     FROM ${TABLE} WHERE source_system = $1 ORDER BY id`;
interface StoredRow { id: string; label_id: string; participant_id: string; isrc: string; percent: string; base: string; funded_from: string; from_participant_id: string | null; valid_from: string; valid_to: string | null; source_object_id: string }
const stored = (r: StoredRow): TableRow => ({ id: r.id, labelId: r.label_id, participantId: r.participant_id, isrc: r.isrc, percent: r.percent, base: r.base, fundedFrom: r.funded_from, fromParticipantId: r.from_participant_id, validFrom: r.valid_from, validTo: r.valid_to, sourceObjectId: r.source_object_id });

const copy = createPostgres({ ...targets.work, ...READ_ONLY });
let catalog: WorkCatalog;
let existing: TableRow[];
let othersInTable: number;
try {
  const where = await copy.pool.query<{ db: string; ro: string }>("SELECT current_database() AS db, current_setting('default_transaction_read_only') AS ro");
  if (where.rows[0]?.db !== work || where.rows[0]?.ro !== 'on') throw new Error('load-participations: refused, the session of the working copy is not the read-only one asked for');
  const client = await copy.pool.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    catalog = {
      labels: (await client.query<{ id: string; company_id: string }>('SELECT id, "companyId" AS company_id FROM labels ORDER BY id')).rows.map((l) => ({ id: l.id, companyId: l.company_id })),
      tracks: (await client.query<{ label_id: string; isrc: string | null }>('SELECT label_id, isrc FROM tracks')).rows.map((t) => ({ labelId: t.label_id, isrc: t.isrc })),
      participants: (await client.query<{ id: string; company_id: string }>('SELECT id, company_id FROM participants')).rows.map((p) => ({ id: p.id, companyId: p.company_id })),
    };
    existing = (await client.query<StoredRow>(READ_ROWS, [SOURCE_SYSTEM])).rows.map(stored);
    othersInTable = Number((await client.query<{ n: string }>(`SELECT count(*)::text AS n FROM ${TABLE} WHERE source_system <> $1`, [SOURCE_SYSTEM])).rows[0]?.n ?? 0);
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
    client.release();
  }
} finally {
  await copy.close();
}

// ───────── the plan ─────────
const plan = planRows(erp, catalog, pairs);
const change = diffRows(plan.rows, existing);
const byReason = Object.fromEntries(REASONS.map((reason) => [reason, plan.outcomes.filter((o) => o.reason === reason).length]));
const otherDetails: Record<string, number> = {};
for (const o of plan.outcomes) if (o.reason === 'other_value') otherDetails[o.detail] = (otherDetails[o.detail] ?? 0) + 1;
/** The rule of the reference run (`three-way.ts`, the sidecar): the recipient and the source have a pair. */
const sidecar = plan.outcomes.filter((o) => o.reason !== 'unpaired_pseudonym' && o.reason !== 'unpaired_source_pseudonym').length;
const rowsPerLabel = Object.fromEntries(catalog.labels.map((l, i) => [`label ${i + 1}${pairs.labelOfZero.has(l.id) ? '' : ' (no pair)'}`, plan.rows.filter((r) => r.labelId === l.id).length]));

console.log(`load-participations: ${work}, ${apply ? 'APPLY' : 'dry run'}`);
console.log(`participations of the ERP: ${erp.length}; pairs of the parity kit: pseudonyms ${pairs.counts.pairs} of ${pairs.counts.erpNicks}, labels ${pairs.labelOfZero.size} of ${catalog.labels.length}`);
console.log('one outcome per participation:');
for (const reason of REASONS) console.log(`  ${String(byReason[reason]).padStart(5)}  ${reason}`);
if (Object.keys(otherDetails).length > 0) console.log(`  other_value by value: ${JSON.stringify(otherDetails)}`);
console.log(`participations the reference run takes (recipient and source paired): ${sidecar}; of them loaded ${byReason.loaded}, not loaded ${sidecar - (byReason.loaded ?? 0)}`);
console.log(`rows of the plan: ${plan.rows.length} (${JSON.stringify(rowsPerLabel)}); participations loaded under more than one label: ${plan.outcomes.filter((o) => o.rows > 1).length}`);
console.log(`the table now: ${existing.length} rows of this loader, ${othersInTable} rows of other sources (never touched)`);
console.log(`a run would: insert ${change.insert.length}, update ${change.update.length}, leave ${change.unchanged}, delete ${change.remove.length}`);

// ───────── the write ─────────
let after: { rows: number; secondRun: { insert: number; update: number; remove: number } } | null = null;
if (apply) {
  const target = createPostgres({ ...targets.work, max: 1 });
  try {
    const client = await target.pool.connect();
    try {
      const where = await client.query<{ db: string }>('SELECT current_database() AS db');
      if (where.rows[0]?.db !== work) throw new Error('load-participations: refused, connected to another database');
      await client.query('BEGIN');
      try {
        if (change.remove.length > 0) await client.query(`DELETE FROM ${TABLE} WHERE source_system = $1 AND id = ANY($2::text[])`, [SOURCE_SYSTEM, change.remove]);
        for (const r of change.update)
          await client.query(
            `UPDATE ${TABLE} SET label_id = $2, participant_id = $3, isrc = $4, percent = $5::numeric, base = $6::"RoyaltyParticipationBase", funded_from = $7::"RoyaltyParticipationFunding",
                    from_participant_id = $8, valid_from = $9::date, valid_to = $10::date, source_object_id = $11, updated_at = now()
              WHERE id = $1 AND source_system = $12`,
            [r.id, r.labelId, r.participantId, r.isrc, r.percent, r.base, r.fundedFrom, r.fromParticipantId, r.validFrom, r.validTo, r.sourceObjectId, SOURCE_SYSTEM],
          );
        for (const r of change.insert)
          await client.query(
            `INSERT INTO ${TABLE} (id, label_id, participant_id, isrc, percent, base, funded_from, from_participant_id, valid_from, valid_to, source_system, source_object_id, updated_at)
             VALUES ($1, $2, $3, $4, $5::numeric, $6::"RoyaltyParticipationBase", $7::"RoyaltyParticipationFunding", $8, $9::date, $10::date, $11, $12, now())`,
            [r.id, r.labelId, r.participantId, r.isrc, r.percent, r.base, r.fundedFrom, r.fromParticipantId, r.validFrom, r.validTo, SOURCE_SYSTEM, r.sourceObjectId],
          );
        const now = (await client.query<StoredRow>(READ_ROWS, [SOURCE_SYSTEM])).rows.map(stored);
        const again = diffRows(plan.rows, now);
        if (again.insert.length + again.update.length + again.remove.length > 0) throw new Error('load-participations: the table differs from the plan after the write');
        await client.query('COMMIT');
        after = { rows: now.length, secondRun: { insert: again.insert.length, update: again.update.length, remove: again.remove.length } };
      } catch (e) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw e;
      }
    } finally {
      client.release();
    }
  } finally {
    await target.close();
  }
  console.log(`written: inserted ${change.insert.length}, updated ${change.update.length}, deleted ${change.remove.length}; the table holds ${after?.rows} rows of this loader and equals the plan`);
} else {
  console.log('dry run: nothing was written (--apply writes)');
}

await mkdir(outDir, { recursive: true });
await writeFile(
  join(outDir, 'load_summary.json'),
  JSON.stringify(
    {
      work,
      applied: apply,
      erpParticipations: erp.length,
      pairs: { pseudonyms: pairs.counts.pairs, erpNicks: pairs.counts.erpNicks, labels: pairs.labelOfZero.size },
      outcomes: byReason,
      otherValueBy: otherDetails,
      referenceSidecar: sidecar,
      rowsOfThePlan: plan.rows.length,
      rowsPerLabel,
      tableBefore: { ofThisLoader: existing.length, ofOtherSources: othersInTable },
      change: { insert: change.insert.length, update: change.update.length, unchanged: change.unchanged, remove: change.remove.length },
      after,
    },
    null,
    2,
  ) + '\n',
);
const rowsOf = new Map<string, TableRow[]>();
for (const r of plan.rows) rowsOf.set(r.sourceObjectId, [...(rowsOf.get(r.sourceObjectId) ?? []), r]);
const erpById = new Map(erp.map((p) => [p.id, p]));
await writeFile(
  join(outDir, 'participations_load.csv'),
  csv([
    ['participation of the ERP', 'ISRC', 'pseudonym of the ERP', 'source pseudonym of the ERP', 'funded from', 'base', 'percent', 'valid from', 'valid to', 'reason', 'value', 'participant of zero-erp', 'labels of zero-erp', 'rows'],
    ...plan.outcomes.map((o) => {
      const p = erpById.get(o.erpId) as ErpParticipation;
      const rows = rowsOf.get(o.erpId) ?? [];
      return [o.erpId, p.isrc, p.artistId, p.fromArtistId ?? '', p.fundedFrom, p.base, p.percent, p.validFrom, p.validTo ?? '', o.reason, o.detail, pairs.zeroOfNick.get(pairs.erpCanon(p.artistId)) ?? '', rows.map((r) => r.labelId).join('|'), o.rows];
    }),
  ]),
);
console.log(`files in ${outDir}`);
