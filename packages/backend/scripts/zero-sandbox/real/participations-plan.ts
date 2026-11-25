/**
 * Option «Г», stage 4: the plan of `load-participations.ts`, as pure functions (no database, no file).
 *
 * A participation of the ERP (`splits.participations`) becomes a row of `royalty_participations` of the zero-erp
 * branch when:
 *  - its recipient pseudonym (and, for a share of an artist, the source pseudonym) has a pair in the parity kit
 *    (`pairs.ts`): the participant of zero-erp is that pair. This is the rule of the reference run
 *    (`three-way.ts`, the sidecar);
 *  - its ISRC is a track of a paired label of zero-erp. A participation of the ERP has no label: it counts wherever
 *    the ISRC is sold. A row of the table belongs to one label, so the participation gets one row per paired label
 *    that has the ISRC as a track. Under another label the engine does not know the ISRC at all (perimeter), so a
 *    row there would never be applied.
 * Every participation that is not loaded gets one reason. Nothing is guessed and nothing is rounded.
 */
import { createHash } from 'node:crypto';
import { normalizeIsrc } from '../../../src/shared/identifiers';
import type { PostgresConfig } from '../../../src/shared/postgres';
import { assertCopy, type CopyKind } from './work-copy';

/** `source_system` of the rows this loader owns; `source_object_id` is the id of the participation in the ERP. */
export const SOURCE_SYSTEM = 'erp';
const BASES = new Set(['net', 'bucket']);
const FUNDINGS = new Set(['top', 'artist_pool', 'artist_share', 'label_share']);

export interface ErpParticipation {
  id: string;
  isrc: string;
  artistId: string;
  /** numeric(9,6) as text. */
  percent: string;
  base: string;
  fundedFrom: string;
  fromArtistId: string | null;
  /** `YYYY-MM-DD` */
  validFrom: string;
  validTo: string | null;
}
/** What the plan needs of the working copy. */
export interface WorkCatalog {
  labels: { id: string; companyId: string }[];
  tracks: { labelId: string; isrc: string | null }[];
  participants: { id: string; companyId: string }[];
}
/** What the plan needs of the pair map of the parity kit (`pairMap` of `pairs.ts`). */
export interface PairsForLoad {
  /** zero-erp label id → ERP label id. */
  labelOfZero: ReadonlyMap<string, string>;
  /** Canonical ERP pseudonym → canonical zero-erp participant. */
  zeroOfNick: ReadonlyMap<string, string>;
  erpCanon: (artistId: string) => string;
}
/** A row of `royalty_participations` as the loader writes it. */
export interface TableRow {
  id: string;
  labelId: string;
  participantId: string;
  isrc: string;
  /** Six decimals, as the column holds it. */
  percent: string;
  base: string;
  fundedFrom: string;
  fromParticipantId: string | null;
  validFrom: string;
  validTo: string | null;
  sourceObjectId: string;
}
export const REASONS = ['loaded', 'unpaired_pseudonym', 'unpaired_source_pseudonym', 'isrc_not_track', 'other_participant_not_in_copy', 'other_value'] as const;
export type Reason = (typeof REASONS)[number];
export interface Outcome {
  erpId: string;
  reason: Reason;
  /** Rows written for it (one per label that has the ISRC as a track). */
  rows: number;
  /** For `other_value`: which value. Never a value of a person. */
  detail: string;
}

/** The id of a row: the same participation under the same label always gets the same id (a rerun writes nothing new). */
export function rowId(labelId: string, erpId: string): string {
  const h = createHash('sha256').update(`royalty_participations|${SOURCE_SYSTEM}|${labelId}|${erpId}`).digest('hex');
  // the shape of a version 4 UUID, as the other ids of the table
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** A percent as the column numeric(9,6) prints it, or null when it does not fit or is not above 0 and up to 100. */
export function percent6(text: string): string | null {
  const m = /^(\d{1,3})(?:\.(\d{1,6}))?$/.exec(text.trim());
  if (!m) return null;
  const scaled = BigInt(m[1] as string) * 1_000_000n + BigInt((m[2] ?? '').padEnd(6, '0'));
  if (scaled <= 0n || scaled > 100_000_000n) return null;
  return `${scaled / 1_000_000n}.${(scaled % 1_000_000n).toString().padStart(6, '0')}`;
}

const MONTH_START = /^\d{4}-\d{2}-01$/;
function valueProblem(p: ErpParticipation): string {
  if (!BASES.has(p.base)) return 'base';
  if (!FUNDINGS.has(p.fundedFrom)) return 'funded_from';
  if (percent6(p.percent) === null) return 'percent';
  if (!MONTH_START.test(p.validFrom) || (p.validTo !== null && !MONTH_START.test(p.validTo))) return 'period_not_month_start';
  if (p.validTo !== null && p.validTo <= p.validFrom) return 'empty_period';
  if (normalizeIsrc(p.isrc) === '') return 'isrc';
  return '';
}

/** The rows to hold in the table for these participations, and one outcome per participation. */
export function planRows(erp: readonly ErpParticipation[], catalog: WorkCatalog, pairs: PairsForLoad): { rows: TableRow[]; outcomes: Outcome[] } {
  const pairedLabels = catalog.labels.filter((l) => pairs.labelOfZero.has(l.id));
  const tracksOfLabel = new Map<string, Set<string>>();
  for (const t of catalog.tracks) {
    const isrc = normalizeIsrc(t.isrc);
    if (isrc === '') continue;
    let set = tracksOfLabel.get(t.labelId);
    if (!set) tracksOfLabel.set(t.labelId, (set = new Set()));
    set.add(isrc);
  }
  const companyOfParticipant = new Map(catalog.participants.map((p) => [p.id, p.companyId]));
  const rows: TableRow[] = [];
  const outcomes: Outcome[] = [];
  for (const p of erp) {
    const done = (reason: Reason, n = 0, detail = '') => outcomes.push({ erpId: p.id, reason, rows: n, detail });
    const participantId = pairs.zeroOfNick.get(pairs.erpCanon(p.artistId));
    if (participantId === undefined) {
      done('unpaired_pseudonym');
      continue;
    }
    const fromParticipantId = p.fromArtistId === null ? null : pairs.zeroOfNick.get(pairs.erpCanon(p.fromArtistId));
    if (fromParticipantId === undefined) {
      done('unpaired_source_pseudonym');
      continue;
    }
    const problem = valueProblem(p);
    if (problem !== '') {
      done('other_value', 0, problem);
      continue;
    }
    const isrc = normalizeIsrc(p.isrc);
    const labels = pairedLabels.filter((l) => tracksOfLabel.get(l.id)?.has(isrc));
    if (labels.length === 0) {
      done('isrc_not_track');
      continue;
    }
    // the participant must be one of the company of the label: the table has no foreign key to say so
    const mine = labels.filter((l) => companyOfParticipant.get(participantId) === l.companyId && (fromParticipantId === null || companyOfParticipant.get(fromParticipantId) === l.companyId));
    if (mine.length === 0) {
      done('other_participant_not_in_copy');
      continue;
    }
    for (const l of mine)
      rows.push({
        id: rowId(l.id, p.id),
        labelId: l.id,
        participantId,
        isrc,
        percent: percent6(p.percent) as string,
        base: p.base,
        fundedFrom: p.fundedFrom,
        fromParticipantId,
        validFrom: p.validFrom,
        validTo: p.validTo,
        sourceObjectId: p.id,
      });
    done('loaded', mine.length);
  }
  return { rows, outcomes };
}

const FIELDS: (keyof TableRow)[] = ['labelId', 'participantId', 'isrc', 'percent', 'base', 'fundedFrom', 'fromParticipantId', 'validFrom', 'validTo', 'sourceObjectId'];

/** What a run changes: the rows of this loader in the table against the rows it wants there. */
export function diffRows(wanted: readonly TableRow[], existing: readonly TableRow[]): { insert: TableRow[]; update: TableRow[]; unchanged: number; remove: string[] } {
  const have = new Map(existing.map((r) => [r.id, r]));
  const want = new Set(wanted.map((r) => r.id));
  if (want.size !== wanted.length) throw new Error('load-participations: two rows of the plan have one id');
  const insert: TableRow[] = [];
  const update: TableRow[] = [];
  let unchanged = 0;
  for (const r of wanted) {
    const old = have.get(r.id);
    if (!old) insert.push(r);
    else if (FIELDS.some((f) => old[f] !== r[f])) update.push(r);
    else unchanged++;
  }
  return { insert, update, unchanged, remove: existing.filter((r) => !want.has(r.id)).map((r) => r.id) };
}

/**
 * The two databases of the loader, out of the settings of the ERP stack: the ERP itself (read) and the working copy
 * (written). Throws unless the working copy passes `assertWorkCopy` (a local host, the port 5432, `parity_work_*`)
 * and the ERP is on the same local server and is another database. The refusal is tested by a unit test only.
 */
export function loaderTargets(erp: PostgresConfig, work: string, kind: CopyKind = 'work'): { erp: PostgresConfig; work: PostgresConfig } {
  const target = { ...erp, database: work };
  assertCopy(kind, target);
  if (!['127.0.0.1', 'localhost'].includes(erp.host) || erp.port !== 5432) throw new Error('load-participations: refused, the ERP database is not on 127.0.0.1:5432');
  if (erp.database === work) throw new Error('load-participations: refused, the source database is the target itself');
  return { erp, work: target };
}
