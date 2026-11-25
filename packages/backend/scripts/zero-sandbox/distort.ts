/**
 * Stage 4.5 of the zero-erp integration (docs/идеи/интеграция_в_zero): named distortions of `zero_sandbox`.
 *
 * A distortion changes a few rows of the sandbox the way real zero-erp data could differ from the ERP. The parity kit
 * (`результат/parity_kit`) has to find it and name it: `expect` lists the classes of `compare.ts` that must appear.
 * The row is chosen by the seed (the order of md5(id || seed)), so a run can be repeated; no id is written in the code.
 *
 *   npx tsx packages/backend/scripts/zero-sandbox/distort.ts --list
 *   npx tsx packages/backend/scripts/zero-sandbox/distort.ts <name> [--seed <text>]
 *
 * Writes `zero_sandbox` only (the guard of build.ts). Restore the sandbox with transfer.ts. stdout: the name, the rows
 * changed and the expected classes; no id.
 */
import pg from 'pg';
import { sandboxConfig } from './build';

export interface Distortion {
  name: string;
  /** What it does, in a few words. */
  what: string;
  /** Classes of the kit's compare that must all appear. */
  expect: readonly string[];
  /** Classes of which at least one must appear (the result depends on the row the seed picked). */
  expectAny?: readonly string[];
  /** Thresholds of the kit that must fail (the names of `failed` in summary.json): the branch becomes «данные далеки». */
  expectFailed?: readonly string[];
  /**
   * Switches of `export.sql` that are off by default and that the kit needs to see this distortion (I-132): `owners`
   * (salted hashes of the names of performers) and `entries` (sums of the ledger per participant). level3.ts runs the
   * distortion with them and marks the line; it also records what the default export shows of it.
   */
  optIn?: readonly OptIn[];
  /** Applies the change in the caller's transaction; returns the number of rows written. */
  run(q: Query, seed: string): Promise<number>;
}
export type OptIn = 'owners' | 'entries';
type Query = <R extends pg.QueryResultRow = pg.QueryResultRow>(sql: string, params?: unknown[]) => Promise<pg.QueryResult<R>>;

/** One id by the seed, or an error when the sandbox holds no row that fits. */
async function pick(q: Query, sql: string, seed: string, extra: unknown[] = []): Promise<string> {
  const r = await q<{ id: string }>(sql, [seed, ...extra]);
  const id = r.rows[0]?.id;
  if (!id) throw new Error('no row of the sandbox fits this distortion');
  return id;
}
const n = (r: pg.QueryResult) => r.rowCount ?? 0;

/** A current version of a track with a pseudonym row and a label row of at least ten percent each. */
const CURRENT_SPLIT = `
  SELECT s.id FROM splits s
   WHERE s.status = 'current' AND s.track_id IS NOT NULL
     AND EXISTS (SELECT 1 FROM split_participants p WHERE p.split_id = s.id AND NOT p.is_label_share AND p.share_percent >= 10)
     AND EXISTS (SELECT 1 FROM split_participants p WHERE p.split_id = s.id AND p.is_label_share AND p.share_percent >= 10)
   ORDER BY md5(s.id || $1) LIMIT 1`;
/** A pseudonym row of a version, by the seed. */
const ROW_OF = `SELECT p.id FROM split_participants p WHERE p.split_id = $2 AND NOT p.is_label_share ORDER BY md5(p.id || $1) LIMIT 1`;
/** A living participant that holds split rows. */
const PARTICIPANT = `
  SELECT p.id FROM participants p
   WHERE p.merged_into_id IS NULL AND EXISTS (SELECT 1 FROM split_participants sp WHERE sp.participant_id = p.id)
   ORDER BY md5(p.id || $1) LIMIT 1`;
/** Another living participant with split rows that is not in the given version. */
const OUTSIDER = `
  SELECT p.id FROM participants p
   WHERE p.merged_into_id IS NULL AND EXISTS (SELECT 1 FROM split_participants sp WHERE sp.participant_id = p.id)
     AND NOT EXISTS (SELECT 1 FROM split_participants sp WHERE sp.split_id = $2 AND sp.participant_id = p.id)
   ORDER BY md5(p.id || $1 || 'other') LIMIT 1`;

/** A copy of one row with some columns replaced: `to_jsonb(row) || patch` back into the row type. */
const copyRow = (table: string, patch: string) => `INSERT INTO ${table} SELECT (jsonb_populate_record(NULL::${table}, to_jsonb(t) || ${patch})).* FROM ${table} t WHERE t.id = $1`;
/** A participant with split rows and exactly one alias, whose name no other participant holds. */
const SINGLE_ALIAS = `
  SELECT a.id FROM participant_aliases a JOIN participants p ON p.id = a.participant_id
   WHERE p.merged_into_id IS NULL AND EXISTS (SELECT 1 FROM split_participants sp WHERE sp.participant_id = p.id)
     AND (SELECT count(*) FROM participant_aliases o WHERE o.participant_id = a.participant_id) = 1
     AND (SELECT count(*) FROM participant_aliases o WHERE o.normalized_name = a.normalized_name) = 1
   ORDER BY md5(a.id || $1) LIMIT 1`;
/**
 * Values the `free-text` distortion writes into the free TEXT columns the export reads. None of them may appear in
 * the export file: level3.ts searches the file for each.
 */
export const FREE_TEXT_MARKERS = ['zzkindmarker', 'zz type marker', 'zzcurrency', 'zz-hash-marker'] as const;
/** Text other distortions type into a name, an ISRC and an id. It may not appear in the export either. */
export const NAME_MARKERS = ['Zzgiven', 'Zzfamily'] as const;
export const ISRC_MARKER = 'zz isrc-marker';
export const ID_MARKER = 'zz id marker, typed';
/** A phone number typed into the UPC of a release: digits, spaces and hyphens, the length of a UPC, not its check digit. */
export const UPC_MARKER = '8 916 555-01-23';
export const TEXT_MARKERS: readonly string[] = [...FREE_TEXT_MARKERS, ...NAME_MARKERS, ISRC_MARKER, ID_MARKER, UPC_MARKER];

export const DISTORTIONS: readonly Distortion[] = [
  {
    name: 'percent', what: 'five percent move from the label row to a pseudonym row of a current version', expect: ['percent_differs', 'label_share_differs'],
    async run(q, seed) {
      const split = await pick(q, CURRENT_SPLIT, seed);
      const row = await pick(q, ROW_OF, seed, [split]);
      const a = await q(`UPDATE split_participants SET share_percent = share_percent + 5 WHERE id = $1`, [row]);
      const b = await q(`UPDATE split_participants SET share_percent = share_percent - 5 WHERE split_id = $1 AND is_label_share`, [split]);
      return n(a) + n(b);
    },
  },
  {
    name: 'date', what: 'a current version starts two months later', expect: ['split_date_differs'],
    async run(q, seed) {
      const split = await pick(q, CURRENT_SPLIT, seed);
      return n(await q(`UPDATE splits SET effective_from = effective_from + interval '2 months' WHERE id = $1`, [split]));
    },
  },
  {
    name: 'date-within-month', what: 'a current version starts nine days later, inside the month', expect: ['split_date_within_month'],
    async run(q, seed) {
      const split = await pick(q, CURRENT_SPLIT, seed);
      return n(await q(`UPDATE splits SET effective_from = effective_from + interval '9 days' WHERE id = $1`, [split]));
    },
  },
  {
    name: 'end-date', what: 'an open current version gets an end', expect: ['split_end_date_differs'],
    async run(q, seed) {
      const split = await pick(q, `SELECT s.id FROM splits s WHERE s.status = 'current' AND s.effective_to IS NULL AND s.track_id IS NOT NULL ORDER BY md5(s.id || $1) LIMIT 1`, seed);
      return n(await q(`UPDATE splits SET effective_to = effective_from + interval '3 months' WHERE id = $1`, [split]));
    },
  },
  {
    name: 'alias', what: 'every alias of a participant with split rows is deleted', expect: ['alias_missing', 'participant_without_alias'],
    async run(q, seed) {
      const participant = await pick(q, PARTICIPANT, seed);
      return n(await q(`DELETE FROM participant_aliases WHERE participant_id = $1`, [participant]));
    },
  },
  {
    name: 'alias-rename', what: 'the alias of a participant is spelled otherwise', expect: ['alias_missing'],
    async run(q, seed) {
      const participant = await pick(q, PARTICIPANT, seed);
      return n(await q(`UPDATE participant_aliases SET name = name || ' zz', normalized_name = normalized_name || ' zz' WHERE participant_id = $1`, [participant]));
    },
  },
  {
    name: 'extra-version', what: 'a copy of the current version becomes a new current version six months later', expect: ['split_version_extra'],
    async run(q, seed) {
      const split = await pick(q, CURRENT_SPLIT, seed);
      const made = await q<{ id: string }>(
        `INSERT INTO splits (id, track_id, version, status, authority, origin, effective_from, created_by_id, "createdAt", updated_at)
         SELECT gen_random_uuid()::text, track_id, version + 1, 'current', authority, origin, effective_from + interval '6 months', created_by_id, "createdAt", updated_at
           FROM splits WHERE id = $1 RETURNING id`,
        [split],
      );
      const id = made.rows[0]?.id;
      if (!id) throw new Error('the copy was not made');
      const rows = await q(
        `INSERT INTO split_participants (id, split_id, participant_id, role, share_percent, is_label_share, "createdAt")
         SELECT gen_random_uuid()::text, $2, participant_id, role, share_percent, is_label_share, "createdAt" FROM split_participants WHERE split_id = $1`,
        [split, id],
      );
      const closed = await q(`UPDATE splits SET status = 'superseded', effective_to = effective_from + interval '6 months' WHERE id = $1`, [split]);
      return 1 + n(rows) + n(closed);
    },
  },
  {
    name: 'drop-version', what: 'a superseded version is deleted with its rows', expect: ['split_version_missing'],
    async run(q, seed) {
      const split = await pick(q, `SELECT s.id FROM splits s WHERE s.status = 'superseded' AND s.track_id IS NOT NULL ORDER BY md5(s.id || $1) LIMIT 1`, seed);
      const rows = await q(`DELETE FROM split_participants WHERE split_id = $1`, [split]);
      return n(rows) + n(await q(`DELETE FROM splits WHERE id = $1`, [split]));
    },
  },
  {
    name: 'drop-row', what: 'a pseudonym row leaves a current version, its share goes to the label row', expect: ['row_missing', 'participant_count_differs', 'label_share_differs'],
    async run(q, seed) {
      const split = await pick(q, CURRENT_SPLIT, seed);
      const row = await pick(q, ROW_OF, seed, [split]);
      const moved = await q(`UPDATE split_participants SET share_percent = share_percent + (SELECT share_percent FROM split_participants WHERE id = $2) WHERE split_id = $1 AND is_label_share`, [split, row]);
      return n(moved) + n(await q(`DELETE FROM split_participants WHERE id = $1`, [row]));
    },
  },
  {
    name: 'add-row', what: 'another participant takes five percent of the label row of a current version', expect: ['row_extra', 'participant_count_differs', 'label_share_differs'],
    async run(q, seed) {
      const split = await pick(q, CURRENT_SPLIT, seed);
      const other = await pick(q, OUTSIDER, seed, [split]);
      const added = await q(
        `INSERT INTO split_participants (id, split_id, participant_id, role, share_percent, is_label_share) VALUES (gen_random_uuid()::text, $1, $2, 'artist', 5, false)`,
        [split, other],
      );
      return n(added) + n(await q(`UPDATE split_participants SET share_percent = share_percent - 5 WHERE split_id = $1 AND is_label_share`, [split]));
    },
  },
  {
    name: 'swap-participant', what: 'a row of a current version points at another participant', expect: ['row_missing', 'row_extra'],
    async run(q, seed) {
      const split = await pick(q, CURRENT_SPLIT, seed);
      const row = await pick(q, ROW_OF, seed, [split]);
      const other = await pick(q, OUTSIDER, seed, [split]);
      return n(await q(`UPDATE split_participants SET participant_id = $2 WHERE id = $1`, [row, other]));
    },
  },
  {
    name: 'role', what: 'the MC mark of a row flips', expect: ['role_mc_differs'],
    async run(q, seed) {
      const split = await pick(q, CURRENT_SPLIT, seed);
      const row = await pick(q, ROW_OF, seed, [split]);
      return n(await q(`UPDATE split_participants SET role = CASE WHEN role = 'mc' THEN 'artist' ELSE 'mc' END::"ParticipantRole" WHERE id = $1`, [row]));
    },
  },
  {
    name: 'status', what: 'a current version becomes a draft', expect: ['split_status_differs'],
    async run(q, seed) {
      const split = await pick(q, CURRENT_SPLIT, seed);
      return n(await q(`UPDATE splits SET status = 'draft' WHERE id = $1`, [split]));
    },
  },
  {
    name: 'payee', what: 'a row of a current version pays through another row of the same version', expect: ['payee_override_set'],
    async run(q, seed) {
      const split = await pick(q, CURRENT_SPLIT, seed);
      const row = await pick(q, ROW_OF, seed, [split]);
      // payee_participant_id of zero-erp points at a row of split_participants, not at a participant
      return n(await q(`UPDATE split_participants SET payee_participant_id = (SELECT o.id FROM split_participants o WHERE o.split_id = $2 AND o.id <> $1 ORDER BY o.id LIMIT 1) WHERE id = $1`, [row, split]));
    },
  },
  {
    name: 'drop-track', what: 'a track with a split history is deleted', expect: ['track_missing'],
    async run(q, seed) {
      const track = await pick(q, `SELECT t.id FROM tracks t WHERE EXISTS (SELECT 1 FROM splits s WHERE s.track_id = t.id) AND (SELECT count(*) FROM tracks o WHERE o.isrc = t.isrc) = 1 ORDER BY md5(t.id || $1) LIMIT 1`, seed);
      let rows = n(await q(`DELETE FROM split_participants WHERE split_id IN (SELECT id FROM splits WHERE track_id = $1)`, [track]));
      rows += n(await q(`DELETE FROM splits WHERE track_id = $1`, [track]));
      rows += n(await q(`DELETE FROM release_tracks WHERE track_id = $1`, [track]));
      return rows + n(await q(`DELETE FROM tracks WHERE id = $1`, [track]));
    },
  },
  {
    name: 'isrc', what: 'a track with a split history gets another ISRC', expect: ['track_isrc_differs'],
    async run(q, seed) {
      // a history no other track of the label repeats: the kit can only call it «the same track» when it is one of a kind
      const track = await pick(q, `SELECT t.id FROM tracks t WHERE (SELECT count(*) FROM splits s WHERE s.track_id = t.id) >= 3 AND (SELECT count(*) FROM tracks o WHERE o.isrc = t.isrc) = 1 ORDER BY md5(t.id || $1) LIMIT 1`, seed);
      return n(await q(`UPDATE tracks SET isrc = 'ZZ' || upper(substr(md5(id || $2), 1, 3)) || '9900001' WHERE id = $1`, [track, seed]));
    },
  },
  {
    name: 'track-label', what: 'a track moves to another label', expect: ['track_label_differs'],
    async run(q, seed) {
      const track = await pick(
        q,
        `SELECT t.id FROM tracks t WHERE (SELECT count(*) FROM tracks o WHERE o.isrc = t.isrc) = 1 AND EXISTS (SELECT 1 FROM import_jobs j WHERE j.label_id = t.label_id)
            AND EXISTS (SELECT 1 FROM splits s WHERE s.track_id = t.id) AND EXISTS (SELECT 1 FROM labels l WHERE l.id <> t.label_id)
          ORDER BY md5(t.id || $1) LIMIT 1`,
        seed,
      );
      const pairs = await q(`DELETE FROM release_tracks WHERE track_id = $1`, [track]);
      return n(pairs) + n(await q(`UPDATE tracks SET label_id = (SELECT l.id FROM labels l WHERE l.id <> tracks.label_id ORDER BY l.id LIMIT 1) WHERE id = $1`, [track]));
    },
  },
  {
    name: 'expectation', what: 'a track is marked bought out', expect: ['track_split_expectation_differs'],
    async run(q, seed) {
      const track = await pick(q, `SELECT t.id FROM tracks t WHERE EXISTS (SELECT 1 FROM splits s WHERE s.track_id = t.id) ORDER BY md5(t.id || $1) LIMIT 1`, seed);
      return n(await q(`UPDATE tracks SET split_expectation = 'bought_out' WHERE id = $1`, [track]));
    },
  },
  {
    name: 'pair', what: 'a track leaves its release', expect: ['pair_missing'],
    async run(q, seed) {
      const pair = await pick(q, `SELECT rt.id FROM release_tracks rt ORDER BY md5(rt.id || $1) LIMIT 1`, seed);
      return n(await q(`DELETE FROM release_tracks WHERE id = $1`, [pair]));
    },
  },
  {
    name: 'owner-link', what: 'a participant with split rows loses its performer', expect: ['owner_link_missing'],
    async run(q, seed) {
      const participant = await pick(q, `SELECT p.participant_id AS id FROM participant_performers p WHERE EXISTS (SELECT 1 FROM split_participants sp WHERE sp.participant_id = p.participant_id) ORDER BY md5(p.id || $1) LIMIT 1`, seed);
      return n(await q(`DELETE FROM participant_performers WHERE participant_id = $1`, [participant]));
    },
  },
  {
    name: 'owner-regroup', what: 'a participant is given to the performer of another participant', expect: ['owner_grouping_differs'],
    async run(q, seed) {
      const link = await pick(q, `SELECT p.id FROM participant_performers p ORDER BY md5(p.id || $1) LIMIT 1`, seed);
      return n(
        await q(
          `UPDATE participant_performers SET performer_id = (SELECT o.performer_id FROM participant_performers o WHERE o.performer_id <> participant_performers.performer_id ORDER BY md5(o.id || $2) LIMIT 1) WHERE id = $1`,
          [link, seed],
        ),
      );
    },
  },
  {
    name: 'owner-not-primary', what: 'the link of a participant to its performer stops being primary', expect: ['owner_link_not_primary'],
    async run(q, seed) {
      const link = await pick(q, `SELECT p.id FROM participant_performers p JOIN participants a ON a.id = p.participant_id WHERE a.merged_into_id IS NULL AND p.is_primary ORDER BY md5(p.id || $1) LIMIT 1`, seed);
      return n(await q(`UPDATE participant_performers SET is_primary = false WHERE id = $1`, [link]));
    },
  },
  {
    name: 'owner-second-primary', what: 'a participant gets a second primary performer', expect: ['owner_primary_ambiguous'],
    async run(q, seed) {
      const link = await pick(q, `SELECT p.id FROM participant_performers p JOIN participants a ON a.id = p.participant_id WHERE a.merged_into_id IS NULL AND p.is_primary ORDER BY md5(p.id || $1) LIMIT 1`, seed);
      return n(
        await q(
          copyRow('participant_performers', `jsonb_build_object('id', 'second-' || md5(t.id), 'performer_id', (SELECT o.id FROM performers o WHERE o.id <> t.performer_id ORDER BY md5(o.id || $2) LIMIT 1))`),
          [link, seed],
        ),
      );
    },
  },
  {
    // the grouping stays the same (one pseudonym per performer on both sides): only the key of the name can tell
    name: 'owner-swap', what: 'two participants, each the only one of its performer, exchange their performers', expect: ['owner_differs'], optIn: ['owners'],
    async run(q, seed) {
      const single = `SELECT p.id FROM participant_performers p JOIN participants a ON a.id = p.participant_id
                       WHERE a.merged_into_id IS NULL AND (SELECT count(*) FROM participant_performers o WHERE o.performer_id = p.performer_id) = 1
                         AND (SELECT count(*) FROM participant_performers o WHERE o.participant_id = p.participant_id) = 1`;
      const first = await pick(q, `${single} ORDER BY md5(p.id || $1) LIMIT 1`, seed);
      const second = await pick(q, `${single} AND p.id <> $2 ORDER BY md5(p.id || $1 || 'other') LIMIT 1`, seed, [first]);
      return n(
        await q(
          `UPDATE participant_performers SET performer_id = (SELECT o.performer_id FROM participant_performers o WHERE o.id = CASE participant_performers.id WHEN $1 THEN $2 ELSE $1 END) WHERE id IN ($1, $2)`,
          [first, second],
        ),
      );
    },
  },
  {
    name: 'owner-mass', what: 'two hundred participants with split rows, each the only one of its performer, pass their performers round', expect: ['owner_differs'], expectFailed: ['ownersMax'], optIn: ['owners'],
    async run(q, seed) {
      return n(
        await q(
          `WITH chosen AS (
             SELECT p.id, p.performer_id FROM participant_performers p JOIN participants a ON a.id = p.participant_id
              WHERE a.merged_into_id IS NULL AND (SELECT count(*) FROM participant_performers o WHERE o.performer_id = p.performer_id) = 1
                AND (SELECT count(*) FROM participant_performers o WHERE o.participant_id = p.participant_id) = 1
                AND EXISTS (SELECT 1 FROM split_participants sp JOIN splits s ON s.id = sp.split_id WHERE sp.participant_id = p.participant_id AND s.status = 'current' AND sp.share_percent > 0)
              ORDER BY md5(p.id || $1) LIMIT 200),
           shifted AS (SELECT id, coalesce(lead(performer_id) OVER w, first_value(performer_id) OVER w) AS next FROM chosen WINDOW w AS (ORDER BY id))
           UPDATE participant_performers SET performer_id = shifted.next FROM shifted WHERE participant_performers.id = shifted.id`,
          [seed],
        ),
      );
    },
  },
  {
    name: 'alias-mass', what: 'every alias of two hundred participants with split rows is deleted', expect: ['alias_missing'], expectFailed: ['nicksMax'],
    async run(q, seed) {
      return n(
        await q(
          `DELETE FROM participant_aliases WHERE participant_id IN (
             SELECT p.id FROM participants p
              WHERE p.merged_into_id IS NULL
                AND EXISTS (SELECT 1 FROM split_participants sp JOIN splits s ON s.id = sp.split_id WHERE sp.participant_id = p.id AND s.status = 'current' AND sp.share_percent > 0)
              ORDER BY md5(p.id || $1) LIMIT 200)`,
          [seed],
        ),
      );
    },
  },
  {
    name: 'performer-rename', what: 'the performer of a participant gets another name', expect: ['owner_name_unmatched'], optIn: ['owners'],
    async run(q, seed) {
      const performer = await pick(q, `SELECT p.performer_id AS id FROM participant_performers p JOIN participants a ON a.id = p.participant_id WHERE a.merged_into_id IS NULL ORDER BY md5(p.id || $1) LIMIT 1`, seed);
      return n(await q(`UPDATE performers SET first_name = $2, last_name = $3 WHERE id = $1`, [performer, ...NAME_MARKERS]));
    },
  },
  {
    name: 'isrc-text', what: 'free text is typed into the ISRC of a track with a split history', expect: ['track_isrc_not_code'], expectAny: ['track_missing', 'track_label_differs'],
    async run(q, seed) {
      // the same rows in the same order as a count per row, without a pass over the table per row (it took minutes after a restore)
      const track = await pick(q, `SELECT x.id FROM (SELECT t.id, count(*) OVER (PARTITION BY t.isrc) AS same FROM tracks t WHERE t.isrc IS NOT NULL) x WHERE x.same = 1 AND EXISTS (SELECT 1 FROM splits s WHERE s.track_id = x.id) ORDER BY md5(x.id || $1) LIMIT 1`, seed);
      return n(await q(`UPDATE tracks SET isrc = $2 WHERE id = $1`, [track, ISRC_MARKER]));
    },
  },
  {
    name: 'upc-text', what: 'a phone number is typed into the UPC of a release', expect: ['release_upc_not_code', 'release_missing'],
    async run(q, seed) {
      // the only release of its label with this UPC (a window count: no pass over the table per row)
      const release = await pick(q, `SELECT x.id FROM (SELECT r.id, count(*) OVER (PARTITION BY r.label_id, r.upc) AS same FROM releases r WHERE r.upc IS NOT NULL) x WHERE x.same = 1 ORDER BY md5(x.id || $1) LIMIT 1`, seed);
      return n(await q(`UPDATE releases SET upc = $2 WHERE id = $1`, [release, UPC_MARKER]));
    },
  },
  {
    // not a difference: an id is the key of zero-erp's own; typed text in it leaves only as a hash
    name: 'id-text', what: 'the id of a track with a split history becomes typed text', expect: [],
    async run(q, seed) {
      const track = await pick(q, `SELECT t.id FROM tracks t WHERE EXISTS (SELECT 1 FROM splits s WHERE s.track_id = t.id) ORDER BY md5(t.id || $1) LIMIT 1`, seed);
      return n(await q(`UPDATE tracks SET id = $2 WHERE id = $1`, [track, ID_MARKER]));
    },
  },
  {
    name: 'merge', what: 'a participant is merged into another: its aliases move, its rows stay', expect: ['merge_differs'],
    async run(q, seed) {
      const loser = await pick(q, PARTICIPANT, seed);
      const winner = await pick(q, `SELECT p.id FROM participants p WHERE p.merged_into_id IS NULL AND p.id <> $2 AND EXISTS (SELECT 1 FROM split_participants sp WHERE sp.participant_id = p.id) ORDER BY md5(p.id || $1 || 'winner') LIMIT 1`, seed, [loser]);
      const aliases = await q(`UPDATE participant_aliases SET participant_id = $2, is_primary = false WHERE participant_id = $1`, [loser, winner]);
      return n(aliases) + n(await q(`UPDATE participants SET merged_into_id = $2 WHERE id = $1`, [loser, winner]));
    },
  },
  {
    name: 'participant-type', what: 'the type of a participant changes', expect: ['participant_type_differs'],
    async run(q, seed) {
      const participant = await pick(q, PARTICIPANT, seed);
      return n(await q(`UPDATE participants SET type = 'producer' WHERE id = $1`, [participant]));
    },
  },
  {
    name: 'delegate', what: 'a participant gets a payment delegate', expect: ['payment_delegate_set'],
    async run(q, seed) {
      const participant = await pick(q, PARTICIPANT, seed);
      return n(await q(`UPDATE participants SET payment_delegate_id = (SELECT o.id FROM participants o WHERE o.id <> participants.id AND o.merged_into_id IS NULL ORDER BY md5(o.id || $2) LIMIT 1) WHERE id = $1`, [participant, seed]));
    },
  },
  {
    name: 'contract-status', what: 'a completed contract becomes a draft', expect: ['contract_status_differs'],
    async run(q, seed) {
      const contract = await pick(q, `SELECT c.id FROM participant_contracts c WHERE c.contract_status = 'completed' ORDER BY md5(c.id || $1) LIMIT 1`, seed);
      return n(await q(`UPDATE participant_contracts SET contract_status = 'draft', pandadoc_status = 'draft' WHERE id = $1`, [contract]));
    },
  },
  {
    name: 'drop-contract', what: 'a contract of a participant is deleted', expect: ['contract_missing'],
    async run(q, seed) {
      const contract = await pick(q, `SELECT c.id FROM participant_contracts c WHERE NOT EXISTS (SELECT 1 FROM splits s WHERE s.source_contract_id = c.id) ORDER BY md5(c.id || $1) LIMIT 1`, seed);
      return n(await q(`DELETE FROM participant_contracts WHERE id = $1`, [contract]));
    },
  },
  {
    name: 'entry-amount', what: 'the amount of a ledger entry grows by one', expect: [], expectAny: ['entry_amount_differs'], optIn: ['entries'],
    async run(q, seed) {
      const entry = await pick(q, `SELECT e.id FROM financial_entries e ORDER BY md5(e.id || $1) LIMIT 1`, seed);
      return n(await q(`UPDATE financial_entries SET amount = amount + 1 WHERE id = $1`, [entry]));
    },
  },
  {
    name: 'entry-date', what: 'a ledger entry happens a day later', expect: [], expectAny: ['entry_date_differs', 'entry_count_differs'], optIn: ['entries'],
    async run(q, seed) {
      const entry = await pick(q, `SELECT e.id FROM financial_entries e ORDER BY md5(e.id || $1) LIMIT 1`, seed);
      return n(await q(`UPDATE financial_entries SET occurred_on = occurred_on + 1 WHERE id = $1`, [entry]));
    },
  },
  {
    name: 'entry-drop', what: 'a ledger entry is deleted', expect: [], expectAny: ['entry_missing', 'entry_count_differs'], optIn: ['entries'],
    async run(q, seed) {
      const entry = await pick(q, `SELECT e.id FROM financial_entries e ORDER BY md5(e.id || $1) LIMIT 1`, seed);
      return n(await q(`DELETE FROM financial_entries WHERE id = $1`, [entry]));
    },
  },
  {
    name: 'entry-counted', what: 'a ledger entry stops being counted', expect: [], expectAny: ['entry_counted_differs', 'entry_count_differs'], optIn: ['entries'],
    async run(q, seed) {
      const entry = await pick(q, `SELECT e.id FROM financial_entries e WHERE e.counted ORDER BY md5(e.id || $1) LIMIT 1`, seed);
      return n(await q(`UPDATE financial_entries SET counted = false WHERE id = $1`, [entry]));
    },
  },
  {
    name: 'entry-move', what: 'a ledger entry moves to another participant', expect: [], expectAny: ['entry_participant_differs', 'entry_count_differs'], optIn: ['entries'],
    async run(q, seed) {
      const entry = await pick(q, `SELECT e.id FROM financial_entries e ORDER BY md5(e.id || $1) LIMIT 1`, seed);
      return n(
        await q(
          `UPDATE financial_entries SET participant_id = (SELECT p.id FROM participants p WHERE p.id <> financial_entries.participant_id AND p.merged_into_id IS NULL ORDER BY md5(p.id || $2) LIMIT 1) WHERE id = $1`,
          [entry, seed],
        ),
      );
    },
  },
  {
    name: 'method', what: 'a payment method is switched off', expect: ['payment_method_is_active_differs'],
    async run(q, seed) {
      const method = await pick(q, `SELECT m.id FROM participant_payment_methods m WHERE m.is_active ORDER BY md5(m.id || $1) LIMIT 1`, seed);
      return n(await q(`UPDATE participant_payment_methods SET is_active = false WHERE id = $1`, [method]));
    },
  },
  {
    name: 'drop-file', what: 'a loaded report file is deleted', expect: ['file_missing'],
    async run(q, seed) {
      const job = await pick(q, `SELECT j.id FROM import_jobs j ORDER BY md5(j.id || $1) LIMIT 1`, seed);
      return n(await q(`DELETE FROM import_jobs WHERE id = $1`, [job]));
    },
  },
  {
    name: 'alias-extra', what: 'a participant that keeps its alias gets one more alias', expect: ['alias_extra'],
    async run(q, seed) {
      const alias = await pick(q, SINGLE_ALIAS, seed);
      return n(await q(copyRow('participant_aliases', `jsonb_build_object('id', gen_random_uuid()::text, 'name', t.name || ' zz', 'normalized_name', t.normalized_name || ' zz', 'is_primary', false)`), [alias]));
    },
  },
  {
    name: 'alias-primary', what: 'the primary alias of a participant stops being primary', expect: ['alias_is_primary_differs'],
    async run(q, seed) {
      const alias = await pick(q, SINGLE_ALIAS, seed);
      return n(await q(`UPDATE participant_aliases SET is_primary = false WHERE id = $1`, [alias]));
    },
  },
  {
    name: 'alias-homonym', what: 'the alias of a participant gets a homonym key', expect: ['alias_homonym_differs'],
    async run(q, seed) {
      const alias = await pick(q, SINGLE_ALIAS, seed);
      return n(await q(`UPDATE participant_aliases SET homonym_key = 'zz' WHERE id = $1`, [alias]));
    },
  },
  {
    name: 'alias-copy', what: 'the name of a participant is given to a second participant too (a homonym the ERP does not have)', expect: ['alias_ambiguous'],
    async run(q, seed) {
      const alias = await pick(q, SINGLE_ALIAS, seed);
      return n(
        await q(
          copyRow(
            'participant_aliases',
            `jsonb_build_object('id', gen_random_uuid()::text, 'homonym_key', 'zz', 'is_primary', false, 'participant_id',
               (SELECT p.id FROM participants p WHERE p.merged_into_id IS NULL AND p.id <> t.participant_id
                   AND EXISTS (SELECT 1 FROM split_participants sp WHERE sp.participant_id = p.id) ORDER BY md5(p.id || $2) LIMIT 1))`,
          ),
          [alias, seed],
        ),
      );
    },
  },
  {
    name: 'alias-punctuation', what: 'the alias of a participant is spelled with other punctuation', expect: ['alias_loose_match'],
    async run(q, seed) {
      const alias = await pick(q, SINGLE_ALIAS, seed);
      return n(await q(`UPDATE participant_aliases SET name = name || '.', normalized_name = normalized_name || '.' WHERE id = $1`, [alias]));
    },
  },
  {
    name: 'merge-repoint', what: 'a merged participant points at another survivor', expect: ['merge_target_differs'],
    async run(q, seed) {
      const merged = await pick(q, `SELECT p.id FROM participants p WHERE p.merged_into_id IS NOT NULL ORDER BY md5(p.id || $1) LIMIT 1`, seed);
      return n(
        await q(
          `UPDATE participants SET merged_into_id = (SELECT o.id FROM participants o WHERE o.merged_into_id IS NULL AND o.id <> participants.merged_into_id
              AND EXISTS (SELECT 1 FROM participant_aliases a WHERE a.participant_id = o.id) ORDER BY md5(o.id || $2) LIMIT 1) WHERE id = $1`,
          [merged, seed],
        ),
      );
    },
  },
  {
    name: 'merged-in-use', what: 'a split row of a survivor is put on a participant merged into it', expect: ['merged_participant_in_use'],
    async run(q, seed) {
      const merged = await pick(
        q,
        `SELECT p.id FROM participants p WHERE p.merged_into_id IS NOT NULL AND EXISTS (SELECT 1 FROM split_participants sp WHERE sp.participant_id = p.merged_into_id)
          ORDER BY md5(p.id || $1) LIMIT 1`,
        seed,
      );
      return n(
        await q(
          `UPDATE split_participants SET participant_id = $1
            WHERE id = (SELECT sp.id FROM split_participants sp WHERE sp.participant_id = (SELECT merged_into_id FROM participants WHERE id = $1) ORDER BY md5(sp.id || $2) LIMIT 1)`,
          [merged, seed],
        ),
      );
    },
  },
  {
    name: 'contract-link-drop', what: 'a version loses the link to its contract', expect: ['split_contract_link_missing'],
    async run(q, seed) {
      const split = await pick(q, `SELECT s.id FROM splits s WHERE s.source_contract_id IS NOT NULL ORDER BY md5(s.id || $1) LIMIT 1`, seed);
      return n(await q(`UPDATE splits SET source_contract_id = NULL WHERE id = $1`, [split]));
    },
  },
  {
    name: 'contract-link-other', what: 'a version is linked to a contract of another participant', expect: ['split_contract_differs'],
    async run(q, seed) {
      const split = await pick(q, `SELECT s.id FROM splits s WHERE s.source_contract_id IS NOT NULL ORDER BY md5(s.id || $1) LIMIT 1`, seed);
      return n(
        await q(
          `UPDATE splits SET source_contract_id = (SELECT c.id FROM participant_contracts c
              WHERE c.participant_id <> (SELECT o.participant_id FROM participant_contracts o WHERE o.id = splits.source_contract_id) ORDER BY md5(c.id || $2) LIMIT 1) WHERE id = $1`,
          [split, seed],
        ),
      );
    },
  },
  {
    name: 'contract-link-extra', what: 'a version without a document gets a link to a contract', expect: [], expectAny: ['split_document_extra', 'split_contract_differs'],
    async run(q, seed) {
      const split = await pick(q, `SELECT s.id FROM splits s WHERE s.source_contract_id IS NULL AND s.track_id IS NOT NULL ORDER BY md5(s.id || $1) LIMIT 1`, seed);
      return n(await q(`UPDATE splits SET source_contract_id = (SELECT c.id FROM participant_contracts c ORDER BY md5(c.id || $2) LIMIT 1) WHERE id = $1`, [split, seed]));
    },
  },
  {
    name: 'split-to-release', what: 'a current version moves from the track to the release of the track', expect: ['split_moved_to_release'],
    async run(q, seed) {
      const split = await pick(q, `SELECT s.id FROM splits s WHERE s.status = 'current' AND s.track_id IS NOT NULL AND EXISTS (SELECT 1 FROM release_tracks rt WHERE rt.track_id = s.track_id) ORDER BY md5(s.id || $1) LIMIT 1`, seed);
      return n(await q(`UPDATE splits SET release_id = (SELECT rt.release_id FROM release_tracks rt WHERE rt.track_id = splits.track_id ORDER BY rt.release_id LIMIT 1), track_id = NULL WHERE id = $1`, [split]));
    },
  },
  {
    name: 'isrc-format', what: 'the ISRC of a track is written with hyphens and in lower case', expect: ['track_isrc_format_differs'],
    async run(q, seed) {
      const track = await pick(q, `SELECT t.id FROM tracks t WHERE t.isrc ~ '^[A-Z0-9]{12}$' AND EXISTS (SELECT 1 FROM splits s WHERE s.track_id = t.id) ORDER BY md5(t.id || $1) LIMIT 1`, seed);
      return n(await q(`UPDATE tracks SET isrc = lower(substr(isrc, 1, 2) || '-' || substr(isrc, 3, 3) || '-' || substr(isrc, 6, 2) || '-' || substr(isrc, 8)) WHERE id = $1`, [track]));
    },
  },
  {
    // the unique index of zero-erp is on the stored text: the same ISRC written otherwise is a second track of the label
    name: 'track-duplicate', what: 'a track with a split history gets a twin: the same label, the same ISRC in lower case', expect: ['track_duplicate', 'track_isrc_format_differs'],
    async run(q, seed) {
      const track = await pick(q, `SELECT t.id FROM tracks t WHERE EXISTS (SELECT 1 FROM splits s WHERE s.track_id = t.id) AND t.isrc <> lower(t.isrc) ORDER BY md5(t.id || $1) LIMIT 1`, seed);
      return n(await q(copyRow('tracks', `jsonb_build_object('id', 'twin-' || md5(t.id), 'isrc', lower(t.isrc))`), [track]));
    },
  },
  {
    name: 'label-company', what: 'a label moves to a second company', expect: ['label_company_differs'],
    async run(q, seed) {
      const label = await pick(q, `SELECT l.id FROM labels l ORDER BY md5(l.id || $1) LIMIT 1`, seed);
      const company = await q(`INSERT INTO companies SELECT (jsonb_populate_record(NULL::companies, to_jsonb(c) || jsonb_build_object('id', gen_random_uuid()::text, 'name', 'zz second company', 'slug', 'zz-second-company'))).* FROM companies c LIMIT 1 RETURNING id`);
      return n(company) + n(await q(`UPDATE labels SET "companyId" = $2 WHERE id = $1`, [label, company.rows[0]?.id]));
    },
  },
  {
    name: 'file-twice', what: 'a loaded report file is loaded once more under another label', expect: ['file_loaded_twice'],
    async run(q, seed) {
      const job = await pick(q, `SELECT j.id FROM import_jobs j WHERE j.status = 'loaded' AND EXISTS (SELECT 1 FROM labels l WHERE l.id <> j.label_id) ORDER BY md5(j.id || $1) LIMIT 1`, seed);
      return n(await q(copyRow('import_jobs', `jsonb_build_object('id', gen_random_uuid()::text, 'label_id', (SELECT l.id FROM labels l WHERE l.id <> t.label_id ORDER BY l.id LIMIT 1))`), [job]));
    },
  },
  {
    name: 'release-date', what: 'the date of a release changes', expect: [], expectAny: ['release_date_differs'],
    async run(q, seed) {
      // a release the ERP registry knows has a date; one known only by a pair has none on either side (README: a blind spot)
      const release = await pick(q, `SELECT r.id FROM releases r WHERE r.release_date IS NOT NULL ORDER BY md5(r.id || $1) LIMIT 1`, seed);
      return n(await q(`UPDATE releases SET release_date = release_date + interval '40 days' WHERE upc = (SELECT upc FROM releases WHERE id = $1) AND label_id = (SELECT label_id FROM releases WHERE id = $1)`, [release]));
    },
  },
  {
    // the values are free text: the classes below name the change, and level3.ts checks that no marker left the database
    name: 'free-text', what: 'free text is typed into kind, contract_type, currency and file_hash', expect: ['contract_kind_differs', 'contract_type_set', 'file_missing'], expectAny: ['entry_currency_differs', 'entry_count_differs'], optIn: ['entries'],
    async run(q, seed) {
      const [kind, type, currency, hash] = FREE_TEXT_MARKERS;
      const contract = await pick(q, `SELECT c.id FROM participant_contracts c ORDER BY md5(c.id || $1) LIMIT 1`, seed);
      const entry = await pick(q, `SELECT e.id FROM financial_entries e ORDER BY md5(e.id || $1) LIMIT 1`, seed);
      const job = await pick(q, `SELECT j.id FROM import_jobs j ORDER BY md5(j.id || $1) LIMIT 1`, seed);
      let rows = n(await q(`UPDATE participant_contracts SET kind = $2, contract_type = $3 WHERE id = $1`, [contract, kind, type]));
      rows += n(await q(`UPDATE financial_entries SET currency = $2 WHERE id = $1`, [entry, currency]));
      return rows + n(await q(`UPDATE import_jobs SET file_hash = $2 WHERE id = $1`, [job, hash]));
    },
  },
  {
    // not a difference: the kit joins by natural keys, the ids of zero-erp are its own
    name: 'reid', what: 'every id of labels, performers, participants, tracks, releases and splits is rewritten', expect: [],
    async run(q) {
      let rows = 0;
      for (const table of ['labels', 'performers', 'tracks', 'releases', 'splits', 'participants'])
        rows += n(await q(`UPDATE ${table} SET id = 'r-' || md5(id)`));
      return rows;
    },
  },
];

/** Applies one distortion in one transaction; throws when the name is unknown. */
export async function distort(name: string, seed: string): Promise<{ distortion: Distortion; rows: number }> {
  const distortion = DISTORTIONS.find((d) => d.name === name);
  if (!distortion) throw new Error(`unknown distortion "${name}"; --list prints the names`);
  const client = new pg.Client(sandboxConfig());
  await client.connect();
  try {
    await client.query('BEGIN');
    const rows = await distortion.run((sql, params) => client.query(sql, params), seed);
    await client.query('COMMIT');
    return { distortion, rows };
  } catch (e) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    await client.end();
  }
}

if (process.argv[1]?.endsWith('distort.ts')) {
  const argv = process.argv.slice(2);
  if (argv.includes('--list') || argv.length === 0) {
    for (const d of DISTORTIONS)
      console.log(
        `${d.name.padEnd(20)} ${d.what}\n${' '.repeat(21)}→ ${[...d.expect, ...(d.expectAny ? [`одно из: ${d.expectAny.join(', ')}`] : []), ...(d.expectFailed ? [`не выполнен порог: ${d.expectFailed.join(', ')}`] : [])].join(', ') || 'расхождений нет'}${d.optIn ? `\n${' '.repeat(21)}виден только с включателем выгрузки: ${d.optIn.map((o) => `${o}=on`).join(', ')}` : ''}`,
      );
  } else {
    const i = argv.indexOf('--seed');
    const seed = i >= 0 ? (argv[i + 1] ?? '') : '1';
    if (i >= 0) argv.splice(i, 2);
    const [name, ...rest] = argv;
    if (!name || rest.length > 0) throw new Error('usage: distort.ts <name> [--seed <text>] | --list');
    const done = await distort(name, seed);
    console.log(`${done.distortion.name}: ${done.rows} rows written; expected classes: ${[...done.distortion.expect, ...(done.distortion.expectAny ?? [])].join(', ') || 'none'}`);
  }
}
