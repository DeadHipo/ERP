/**
 * Positions and payouts, stage 2: the plan of `load-settlements.ts`, as pure functions (no database, no file).
 *
 * Five record kinds of the ERP become rows of five tables of the zero-erp branch:
 *
 *   settlements.operations      → royalty_operations       (active, area `master` only)
 *   settlements.holds           → royalty_holds
 *   settlements.payees          → royalty_payees           (status and channel code only: no reference, no requisite)
 *   settlements.payout_answers  → royalty_payout_answers
 *   ads.expenses                → royalty_ad_expenses      (active only)
 *
 * The rules, the same for all five:
 *  - a pseudonym of the ERP becomes the participant of zero-erp it is paired with in the parity kit (`pairs.ts`); a
 *    label of the ERP becomes its paired label. Nothing is guessed: without a pair the record is not loaded;
 *  - a participant must belong to the company of the label (the tables have no foreign key to say so);
 *  - NO publishing: an operation of the area `publishing` and an expense recouped from publishing are counted and
 *    listed, never loaded;
 *  - the ERP keeps payees, holds and answers per OWNER; zero-erp keeps them per pseudonym (the unit of money is the
 *    pseudonym). A record of an owner without a pseudonym gets one row per paired pseudonym of that owner; a record
 *    without a label gets one row per paired label. That is what the gate of the ERP does with them: it applies the
 *    rows of the owner to the payout of each of its pseudonyms;
 *  - every record that is not loaded gets one reason; money is integer cents as text, summed as BigInt.
 */
import { createHash } from 'node:crypto';
import { normalizeIsrc } from '../../../src/shared/identifiers';
import type { PostgresConfig } from '../../../src/shared/postgres';
import { assertCopy, type CopyKind } from './work-copy';

/** `source_system` of the rows this loader owns; `source_object_id` is the id of the record in the ERP. */
export const SOURCE_SYSTEM = 'erp';

// ───────────────────────────── the lists of the engine (packages/shared of the ERP, repeated as values) ─────────────────────────────

export const KINDS = ['payout', 'advance', 'deduction', 'credit', 'return', 'buyout', 'forgiveness', 'writeoff', 'adjustment'] as const;
export type Kind = (typeof KINDS)[number];
const DIRECTION: Record<Kind, 'in' | 'out'> = { payout: 'out', advance: 'out', buyout: 'out', deduction: 'in', credit: 'in', return: 'in', forgiveness: 'in', writeoff: 'in', adjustment: 'in' };
const SIGN: Record<Kind, '+' | '-' | '±'> = { payout: '+', advance: '+', buyout: '+', deduction: '+', forgiveness: '+', writeoff: '+', credit: '-', return: '-', adjustment: '±' };
const SCOPE_KINDS = new Set(['any', 'master', 'publishing', 'master_publishing', 'isrcs']);
const HOLD_KINDS = new Set(['decision', 'artist_request', 'question', 'dispute']);
const PAYEE_CHANNELS = new Set(['tipalti', 'easystaff', 'other']);
const PAYEE_STATUSES = new Set(['confirmed', 'proposed']);
const ANSWER_DECISIONS = new Set(['pay', 'pay_task']);
const AD_SCOPES = new Set(['any', 'publishing', 'isrc']);

// ───────────────────────────── what the plan reads ─────────────────────────────

/** A pseudonym of the ERP with its owner (`owners.artists`). */
export interface ErpArtist {
  id: string;
  ownerId: string | null;
  mergedInto: string | null;
}
export interface ErpOperation {
  id: string;
  kind: string;
  direction: string;
  /** Integer cents as text. */
  amountCents: string;
  artistId: string | null;
  /** `YYYY-MM-DD` */
  date: string;
  /** JSON text of the recoup scope, or null. */
  scope: string | null;
  documentId: string | null;
  operationRef: string | null;
  migration: boolean;
  active: boolean;
  labelId: string | null;
  area: string;
  /** JSON text `{ "<artistId>": cents }`, or null. */
  allocation: string | null;
}
export interface ErpHold {
  id: string;
  ownerId: string;
  labelId: string | null;
  artistId: string | null;
  kind: string;
  blocks: boolean;
  reason: string;
  /** `YYYY-MM-DD` */
  since: string;
  status: string;
  /** UTC, `YYYY-MM-DDTHH:MM:SS.mmm`, or null. */
  releasedAt: string | null;
  releasedReason: string | null;
}
export interface ErpPayee {
  id: string;
  ownerId: string;
  channel: string;
  status: string;
  deactivatedAt: string | null;
  deactivatedReason: string | null;
}
export interface ErpAnswer {
  id: string;
  ownerId: string;
  labelId: string | null;
  dueCents: string;
  decision: string;
  deactivatedAt: string | null;
  deactivatedReason: string | null;
}
export interface ErpAd {
  id: string;
  isrc: string | null;
  /** `YYYY-MM-DD`, a first day. */
  month: string;
  amountCents: string;
  recoveryPercent: string;
  scope: string;
  artistId: string | null;
  labelId: string | null;
  active: boolean;
}
/** What the plan needs of the copy of zero-erp. */
export interface Catalog {
  labels: { id: string; companyId: string }[];
  tracks: { labelId: string; isrc: string | null }[];
  participants: { id: string; companyId: string }[];
}
/** What the plan needs of the pair map of the parity kit (`pairMap` of `pairs.ts`). */
export interface Pairs {
  /** zero-erp label id → ERP label id. */
  labelOfZero: ReadonlyMap<string, string>;
  /** Canonical ERP pseudonym → canonical zero-erp participant. */
  zeroOfNick: ReadonlyMap<string, string>;
  erpCanon: (artistId: string) => string;
}

// ───────────────────────────── the rows ─────────────────────────────

/** A row of a table as the loader writes it: column name → value as text (null = NULL). */
export type Row = { id: string } & Record<string, string | null>;
export interface Outcome {
  erpId: string;
  reason: string;
  /** For `other`: which rule. Never a value of a person. */
  detail: string;
  /** Rows written for the record. */
  rows: number;
}
export interface Plan {
  rows: Row[];
  outcomes: Outcome[];
}

export const OPERATION_REASONS = ['loaded', 'inactive', 'publishing_area', 'unpaired_pseudonym', 'other'] as const;
export const ADMISSION_REASONS = ['loaded', 'unpaired_pseudonym', 'other'] as const;
export const AD_REASONS = ['loaded', 'inactive', 'publishing_area', 'unpaired_pseudonym', 'isrc_not_track', 'other'] as const;

/** A column of a table of the loader: how a value is written (`$n` cast) and read back as text. */
export interface Column {
  name: string;
  /** Appended to the parameter: `::date`, `::"RoyaltyOperationKind"`, … */
  cast: string;
  /** The expression that reads the column as the text the plan holds; `%` is the column. Default `%::text`. */
  read?: string;
  /** A jsonb column: the text read back is made canonical before it is compared. */
  json?: boolean;
}
const TS_READ = `to_char(%, 'YYYY-MM-DD"T"HH24:MI:SS.MS')`;
const SOURCE: Column = { name: 'source_object_id', cast: '' };
export const TABLES = {
  operations: {
    table: 'royalty_operations',
    columns: [
      { name: 'label_id', cast: '' },
      { name: 'participant_id', cast: '' },
      { name: 'kind', cast: '::"RoyaltyOperationKind"' },
      { name: 'direction', cast: '::"RoyaltyOperationDirection"' },
      { name: 'amount_cents', cast: '::bigint' },
      { name: 'occurred_on', cast: '::date' },
      { name: 'area', cast: '::"RoyaltyOperationArea"' },
      { name: 'recoup_scope', cast: '::jsonb', json: true },
      { name: 'document_ref', cast: '' },
      { name: 'ref_operation_id', cast: '' },
      { name: 'allocation', cast: '::jsonb', json: true },
      SOURCE,
    ],
  },
  holds: {
    table: 'royalty_holds',
    columns: [
      { name: 'label_id', cast: '' },
      { name: 'participant_id', cast: '' },
      { name: 'kind', cast: '::"RoyaltyHoldKind"' },
      { name: 'blocks', cast: '::boolean' },
      { name: 'reason', cast: '' },
      { name: 'since', cast: '::date' },
      { name: 'released_at', cast: '::timestamp', read: TS_READ },
      { name: 'released_reason', cast: '' },
      SOURCE,
    ],
  },
  payees: {
    table: 'royalty_payees',
    columns: [
      { name: 'label_id', cast: '' },
      { name: 'participant_id', cast: '' },
      { name: 'channel', cast: '::"RoyaltyPayeeChannel"' },
      { name: 'status', cast: '::"RoyaltyPayeeStatus"' },
      { name: 'deactivated_at', cast: '::timestamp', read: TS_READ },
      { name: 'deactivated_reason', cast: '' },
      SOURCE,
    ],
  },
  answers: {
    table: 'royalty_payout_answers',
    columns: [
      { name: 'label_id', cast: '' },
      { name: 'participant_id', cast: '' },
      { name: 'due_cents', cast: '::bigint' },
      { name: 'decision', cast: '::"RoyaltyPayoutAnswerDecision"' },
      { name: 'deactivated_at', cast: '::timestamp', read: TS_READ },
      { name: 'deactivated_reason', cast: '' },
      SOURCE,
    ],
  },
  ads: {
    table: 'royalty_ad_expenses',
    columns: [
      { name: 'label_id', cast: '' },
      { name: 'isrc', cast: '' },
      { name: 'month', cast: '::date' },
      { name: 'amount_cents', cast: '::bigint' },
      { name: 'recovery_percent', cast: '::numeric' },
      { name: 'scope', cast: '::"RoyaltyAdScope"' },
      { name: 'participant_id', cast: '' },
      SOURCE,
    ],
  },
} as const satisfies Record<string, { table: string; columns: readonly Column[] }>;
export type Entity = keyof typeof TABLES;
export const ENTITIES = Object.keys(TABLES) as Entity[];

// ───────────────────────────── small pure helpers ─────────────────────────────

/** The id of a row: the same record under the same label and participant always gets the same id. */
export function rowId(table: string, labelId: string, participantId: string, erpId: string): string {
  const h = createHash('sha256').update(`${table}|${SOURCE_SYSTEM}|${labelId}|${participantId}|${erpId}`).digest('hex');
  // the shape of a version 4 UUID, as the other ids of the tables
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** JSON text with the keys of every object sorted: equal values give equal text. */
export function canonJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const o = value as Record<string, unknown>;
    return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${canonJson(o[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/** Integer cents as canonical text, or null when the text is not an integer. */
export function centsText(text: string): string | null {
  return /^-?\d+$/.test(text.trim()) ? BigInt(text.trim()).toString() : null;
}

/** A percent 0…100 as numeric(9,6) prints it, or null when it does not fit. Zero is a percent (nothing is recovered). */
export function recoveryPercent6(text: string): string | null {
  const m = /^(\d{1,3})(?:\.(\d{1,6})0*)?$/.exec(text.trim());
  if (!m) return null;
  const scaled = BigInt(m[1] as string) * 1_000_000n + BigInt((m[2] ?? '').padEnd(6, '0'));
  if (scaled > 100_000_000n) return null;
  return `${scaled / 1_000_000n}.${(scaled % 1_000_000n).toString().padStart(6, '0')}`;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MONTH_START = /^\d{4}-\d{2}-01$/;

/** The recoup scope of the ERP as the engine reads it, canonical JSON text; '' = no scope; null = not a scope. */
export function scopeText(text: string | null): string | null {
  if (text === null || text.trim() === '') return '';
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return null;
  }
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  if (typeof o.kind !== 'string' || !SCOPE_KINDS.has(o.kind)) return null;
  const list = (x: unknown): string[] | null | undefined => {
    if (x === undefined || x === null) return undefined;
    if (!Array.isArray(x) || x.some((i) => typeof i !== 'string' || normalizeIsrc(i) === '')) return null;
    return (x as string[]).map((i) => normalizeIsrc(i));
  };
  const isrcs = list(o.isrcs);
  const excludeIsrcs = list(o.excludeIsrcs);
  if (isrcs === null || excludeIsrcs === null) return null;
  if (Object.keys(o).some((k) => !['kind', 'isrcs', 'excludeIsrcs'].includes(k))) return null;
  return canonJson({ kind: o.kind, ...(isrcs ? { isrcs } : {}), ...(excludeIsrcs ? { excludeIsrcs } : {}) });
}

// ───────────────────────────── the context: pairs and the copy together ─────────────────────────────

export interface Context {
  /** The paired labels of the copy, in the order of their ids. */
  labels: { id: string; companyId: string }[];
  /** ERP label id → the paired label of the copy. */
  labelOf: (erpLabelId: string) => { id: string; companyId: string } | undefined;
  /** ERP pseudonym → the paired participant. */
  participantOf: (erpArtistId: string) => string | undefined;
  /** ERP owner → the paired participants of its pseudonyms, sorted. */
  participantsOfOwner: (ownerId: string) => string[];
  companyOf: (participantId: string) => string | undefined;
  isTrack: (labelId: string, isrc: string) => boolean;
}

export function contextOf(catalog: Catalog, pairs: Pairs, artists: readonly ErpArtist[]): Context {
  const labels = catalog.labels.filter((l) => pairs.labelOfZero.has(l.id)).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const byErp = new Map(labels.map((l) => [pairs.labelOfZero.get(l.id) as string, l]));
  const company = new Map(catalog.participants.map((p) => [p.id, p.companyId]));
  const tracks = new Map<string, Set<string>>();
  for (const t of catalog.tracks) {
    const isrc = normalizeIsrc(t.isrc);
    if (isrc === '') continue;
    let set = tracks.get(t.labelId);
    if (!set) tracks.set(t.labelId, (set = new Set()));
    set.add(isrc);
  }
  const participantOf = (erpArtistId: string) => pairs.zeroOfNick.get(pairs.erpCanon(erpArtistId));
  const ofOwner = new Map<string, Set<string>>();
  for (const a of artists) {
    // a merged pseudonym is its survivor: the survivor's own row names the owner
    if (a.ownerId === null || a.mergedInto !== null) continue;
    const p = participantOf(a.id);
    if (p === undefined) continue;
    let set = ofOwner.get(a.ownerId);
    if (!set) ofOwner.set(a.ownerId, (set = new Set()));
    set.add(p);
  }
  return {
    labels,
    labelOf: (erpLabelId) => byErp.get(erpLabelId),
    participantOf,
    participantsOfOwner: (ownerId) => [...(ofOwner.get(ownerId) ?? [])].sort(),
    companyOf: (participantId) => company.get(participantId),
    isTrack: (labelId, isrc) => tracks.get(labelId)?.has(isrc) === true,
  };
}

// ───────────────────────────── operations ─────────────────────────────

export function planOperations(erp: readonly ErpOperation[], ctx: Context): Plan {
  const table = TABLES.operations.table;
  const rows: Row[] = [];
  const outcomes: Outcome[] = [];
  /** ERP operation id → the row written for it (an operation has one label and one pseudonym: one row). */
  const rowOf = new Map<string, Row>();
  const refs: { row: Row; erpId: string; ref: string }[] = [];
  for (const o of erp) {
    const done = (reason: (typeof OPERATION_REASONS)[number], detail = '', n = 0) => outcomes.push({ erpId: o.id, reason, detail, rows: n });
    if (!o.active) {
      done('inactive');
      continue;
    }
    if (o.area !== 'master') {
      done(o.area === 'publishing' ? 'publishing_area' : 'other', o.area === 'publishing' ? '' : 'area');
      continue;
    }
    if (o.artistId === null) {
      done('other', 'no_pseudonym');
      continue;
    }
    const participantId = ctx.participantOf(o.artistId);
    if (participantId === undefined) {
      done('unpaired_pseudonym');
      continue;
    }
    const label = o.labelId === null ? undefined : ctx.labelOf(o.labelId);
    if (label === undefined) {
      done('other', o.labelId === null ? 'no_label' : 'unpaired_label');
      continue;
    }
    if (ctx.companyOf(participantId) !== label.companyId) {
      done('other', 'participant_not_in_company');
      continue;
    }
    const kind = (KINDS as readonly string[]).includes(o.kind) ? (o.kind as Kind) : null;
    const amount = centsText(o.amountCents);
    const scope = scopeText(o.scope);
    let allocation: string | null = null;
    let problem = '';
    if (kind === null) problem = 'kind';
    else if (o.direction !== DIRECTION[kind]) problem = 'direction';
    else if (amount === null || amount === '0' || (SIGN[kind] === '+' && amount.startsWith('-')) || (SIGN[kind] === '-' && !amount.startsWith('-'))) problem = 'amount_sign';
    else if (!DAY.test(o.date)) problem = 'date';
    else if (scope === null) problem = 'scope';
    // an operation that is not a migration counts in the ERP only with approved documents; zero-erp holds no document
    else if (!o.migration) problem = 'not_migration';
    else if (o.allocation !== null) {
      // a payout of the button: the keys are pseudonyms ('' = the owner's own position, which zero-erp does not have)
      try {
        const parsed = JSON.parse(o.allocation) as Record<string, unknown>;
        const mapped: Record<string, number> = {};
        for (const [artistId, cents] of Object.entries(parsed)) {
          const p = artistId === '' ? undefined : ctx.participantOf(artistId);
          if (p === undefined || typeof cents !== 'number' || !Number.isInteger(cents)) throw new Error('allocation');
          mapped[p] = (mapped[p] ?? 0) + cents;
        }
        allocation = canonJson(mapped);
      } catch {
        problem = 'allocation';
      }
    }
    if (problem !== '') {
      done('other', problem);
      continue;
    }
    const row: Row = {
      id: rowId(table, label.id, participantId, o.id),
      label_id: label.id,
      participant_id: participantId,
      kind: kind as string,
      direction: o.direction,
      amount_cents: amount,
      occurred_on: o.date,
      area: 'master',
      recoup_scope: scope === '' ? null : scope,
      document_ref: o.documentId,
      ref_operation_id: null,
      allocation,
      source_object_id: o.id,
    };
    rowOf.set(o.id, row);
    if (o.operationRef !== null) refs.push({ row, erpId: o.id, ref: o.operationRef });
    else {
      rows.push(row);
      done('loaded', '', 1);
    }
  }
  // an operation that refers to another one (a return to its payout, a forgiveness to its advance) is loaded only
  // with it, in the same label; a chain of references is followed until nothing changes
  let pending = refs;
  const loadedIds = new Set(rows.map((r) => r.id));
  for (;;) {
    const next: typeof pending = [];
    for (const p of pending) {
      const target = rowOf.get(p.ref);
      if (target && loadedIds.has(target.id) && target.label_id === p.row.label_id) {
        p.row.ref_operation_id = target.id;
        rows.push(p.row);
        loadedIds.add(p.row.id);
        outcomes.push({ erpId: p.erpId, reason: 'loaded', detail: '', rows: 1 });
      } else next.push(p);
    }
    if (next.length === pending.length) break;
    pending = next;
  }
  for (const p of pending) outcomes.push({ erpId: p.erpId, reason: 'other', detail: 'ref_not_loaded', rows: 0 });
  return { rows, outcomes };
}

// ───────────────────────────── holds, payees, answers: the records of an owner ─────────────────────────────

interface Target {
  label: { id: string; companyId: string };
  participantId: string;
}
/** The (label, participant) pairs a record of an owner lands on, or why it lands nowhere. */
function targetsOf(ctx: Context, r: { ownerId: string; labelId: string | null; artistId: string | null }): { targets: Target[] } | { reason: 'unpaired_pseudonym' | 'other'; detail: string } {
  const participants = r.artistId !== null ? [ctx.participantOf(r.artistId)].filter((p): p is string => p !== undefined) : ctx.participantsOfOwner(r.ownerId);
  if (participants.length === 0) return { reason: 'unpaired_pseudonym', detail: '' };
  const one = r.labelId === null ? undefined : ctx.labelOf(r.labelId);
  if (r.labelId !== null && one === undefined) return { reason: 'other', detail: 'unpaired_label' };
  const labels = one ? [one] : ctx.labels;
  const targets = labels.flatMap((label) => participants.filter((p) => ctx.companyOf(p) === label.companyId).map((participantId) => ({ label, participantId })));
  if (targets.length === 0) return { reason: 'other', detail: 'participant_not_in_company' };
  return { targets };
}

function planOfOwner<T extends { id: string; ownerId: string; labelId: string | null; artistId: string | null }>(
  table: string,
  erp: readonly T[],
  ctx: Context,
  valueProblem: (r: T) => string,
  values: (r: T) => Record<string, string | null>,
): Plan {
  const rows: Row[] = [];
  const outcomes: Outcome[] = [];
  for (const r of erp) {
    const problem = valueProblem(r);
    if (problem !== '') {
      outcomes.push({ erpId: r.id, reason: 'other', detail: problem, rows: 0 });
      continue;
    }
    const t = targetsOf(ctx, r);
    if ('reason' in t) {
      outcomes.push({ erpId: r.id, reason: t.reason, detail: t.detail, rows: 0 });
      continue;
    }
    for (const { label, participantId } of t.targets) rows.push({ id: rowId(table, label.id, participantId, r.id), label_id: label.id, participant_id: participantId, ...values(r), source_object_id: r.id });
    outcomes.push({ erpId: r.id, reason: 'loaded', detail: '', rows: t.targets.length });
  }
  return { rows, outcomes };
}

const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}$/;
const stampOk = (t: string | null) => t === null || TIMESTAMP.test(t);

export function planHolds(erp: readonly ErpHold[], ctx: Context): Plan {
  return planOfOwner(
    TABLES.holds.table,
    erp,
    ctx,
    (h) => {
      if (!HOLD_KINDS.has(h.kind)) return 'kind';
      if (h.status !== 'active' && h.status !== 'released') return 'status';
      if (!DAY.test(h.since)) return 'since';
      if (!stampOk(h.releasedAt)) return 'released_at';
      // the status and the moment of the release say the same thing in the table: one of them is the truth
      if ((h.status === 'released') !== (h.releasedAt !== null)) return 'status_without_release_moment';
      return '';
    },
    (h) => ({ kind: h.kind, blocks: h.blocks ? 'true' : 'false', reason: h.reason, since: h.since, released_at: h.releasedAt, released_reason: h.releasedReason }),
  );
}

export function planPayees(erp: readonly ErpPayee[], ctx: Context): Plan {
  return planOfOwner(
    TABLES.payees.table,
    erp.map((p) => ({ ...p, labelId: null, artistId: null })),
    ctx,
    (p) => (!PAYEE_CHANNELS.has(p.channel) ? 'channel' : !PAYEE_STATUSES.has(p.status) ? 'status' : !stampOk(p.deactivatedAt) ? 'deactivated_at' : ''),
    (p) => ({ channel: p.channel, status: p.status, deactivated_at: p.deactivatedAt, deactivated_reason: p.deactivatedReason }),
  );
}

export function planAnswers(erp: readonly ErpAnswer[], ctx: Context): Plan {
  return planOfOwner(
    TABLES.answers.table,
    erp.map((a) => ({ ...a, artistId: null })),
    ctx,
    (a) => (!ANSWER_DECISIONS.has(a.decision) ? 'decision' : centsText(a.dueCents) === null ? 'due_cents' : !stampOk(a.deactivatedAt) ? 'deactivated_at' : ''),
    (a) => ({ due_cents: centsText(a.dueCents), decision: a.decision, deactivated_at: a.deactivatedAt, deactivated_reason: a.deactivatedReason }),
  );
}

// ───────────────────────────── advertising expenses ─────────────────────────────

export function planAds(erp: readonly ErpAd[], ctx: Context): Plan {
  const table = TABLES.ads.table;
  const rows: Row[] = [];
  const outcomes: Outcome[] = [];
  for (const a of erp) {
    const done = (reason: (typeof AD_REASONS)[number], detail = '', n = 0) => outcomes.push({ erpId: a.id, reason, detail, rows: n });
    if (!a.active) {
      done('inactive');
      continue;
    }
    if (a.scope === 'publishing') {
      done('publishing_area');
      continue;
    }
    const participantId = a.artistId === null ? null : ctx.participantOf(a.artistId);
    if (participantId === undefined) {
      done('unpaired_pseudonym');
      continue;
    }
    const label = a.labelId === null ? undefined : ctx.labelOf(a.labelId);
    if (label === undefined) {
      done('other', a.labelId === null ? 'no_label' : 'unpaired_label');
      continue;
    }
    const isrc = a.isrc === null ? null : normalizeIsrc(a.isrc);
    const amount = centsText(a.amountCents);
    const percent = recoveryPercent6(a.recoveryPercent);
    let problem = '';
    if (!AD_SCOPES.has(a.scope)) problem = 'scope';
    else if (isrc === '') problem = 'isrc';
    else if (isrc === null && (participantId === null || a.scope === 'isrc')) problem = 'no_isrc_and_no_pseudonym';
    else if (amount === null || amount.startsWith('-') || amount === '0') problem = 'amount';
    else if (percent === null) problem = 'recovery_percent';
    else if (!MONTH_START.test(a.month)) problem = 'month';
    if (problem !== '') {
      done('other', problem);
      continue;
    }
    // an ISRC the label does not have as a track is loaded all the same (spec_реклама_по_isrc §2.1, §10.5: an
    // expense waits for its track, nothing is lost): a record with a pseudonym charges it as before, one without
    // finds no split and stays the label's (`no_split`). `isrc_not_track` stays a reason of the list for old runs.
    if (participantId !== null && ctx.companyOf(participantId) !== label.companyId) {
      done('other', 'participant_not_in_company');
      continue;
    }
    rows.push({ id: rowId(table, label.id, participantId ?? '', a.id), label_id: label.id, isrc, month: a.month, amount_cents: amount, recovery_percent: percent, scope: a.scope, participant_id: participantId, source_object_id: a.id });
    done('loaded', '', 1);
  }
  return { rows, outcomes };
}

// ───────────────────────────── what a run changes ─────────────────────────────

/** The rows of this loader in a table against the rows it wants there. */
export function diffRows(columns: readonly Column[], wanted: readonly Row[], existing: readonly Row[]): { insert: Row[]; update: Row[]; unchanged: number; remove: string[] } {
  const have = new Map(existing.map((r) => [r.id, r]));
  const want = new Set(wanted.map((r) => r.id));
  if (want.size !== wanted.length) throw new Error('load-settlements: two rows of the plan have one id');
  const insert: Row[] = [];
  const update: Row[] = [];
  let unchanged = 0;
  for (const r of wanted) {
    const old = have.get(r.id);
    if (!old) insert.push(r);
    else if (columns.some((c) => (old[c.name] ?? null) !== (r[c.name] ?? null))) update.push(r);
    else unchanged++;
  }
  return { insert, update, unchanged, remove: existing.filter((r) => !want.has(r.id)).map((r) => r.id) };
}

/** A row read back from a table, as the plan holds it: jsonb text made canonical. */
export function storedRow(columns: readonly Column[], raw: Record<string, string | null>): Row {
  const row: Row = { id: raw.id as string };
  for (const c of columns) {
    const v = raw[c.name] ?? null;
    row[c.name] = v !== null && c.json ? canonJson(JSON.parse(v)) : v;
  }
  return row;
}

/** The SELECT that reads the rows of this loader in a table. `$1` = the source system. */
export function readSql(entity: Entity): string {
  const t = TABLES[entity];
  const columns: readonly Column[] = t.columns;
  return `SELECT id, ${columns.map((c) => `${(c.read ?? '%::text').replaceAll('%', `"${c.name}"`)} AS "${c.name}"`).join(', ')} FROM ${t.table} WHERE source_system = $1 ORDER BY id`;
}
/** INSERT of one row: `$1` id, `$2…` the columns in order, the last parameter the source system. */
export function insertSql(entity: Entity): string {
  const t = TABLES[entity];
  const columns: readonly Column[] = t.columns;
  return `INSERT INTO ${t.table} (id, ${columns.map((c) => `"${c.name}"`).join(', ')}, source_system, updated_at) VALUES ($1, ${columns.map((c, i) => `$${i + 2}${c.cast}`).join(', ')}, $${columns.length + 2}, now())`;
}
/** UPDATE of one row of this loader, the same parameters as `insertSql`. */
export function updateSql(entity: Entity): string {
  const t = TABLES[entity];
  const columns: readonly Column[] = t.columns;
  return `UPDATE ${t.table} SET ${columns.map((c, i) => `"${c.name}" = $${i + 2}${c.cast}`).join(', ')}, updated_at = now() WHERE id = $1 AND source_system = $${columns.length + 2}`;
}
export const paramsOf = (entity: Entity, r: Row): (string | null)[] => {
  const columns: readonly Column[] = TABLES[entity].columns;
  return [r.id, ...columns.map((c) => r[c.name] ?? null), SOURCE_SYSTEM];
};

// ───────────────────────────── counters and totals ─────────────────────────────

/** Σ of integer cents (text) per key. */
export function sumCents<T>(items: readonly T[], keyOf: (x: T) => string, centsOf: (x: T) => string): Record<string, string> {
  const sums = new Map<string, bigint>();
  for (const x of items) sums.set(keyOf(x), (sums.get(keyOf(x)) ?? 0n) + BigInt(centsOf(x)));
  return Object.fromEntries([...sums].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => [k, v.toString()]));
}

/** Cents as dollars with two decimals, exact. */
export function usd(cents: string): string {
  const v = BigInt(cents);
  const abs = v < 0n ? -v : v;
  return `${v < 0n ? '-' : ''}${abs / 100n}.${(abs % 100n).toString().padStart(2, '0')}`;
}

// ───────────────────────────── the targets ─────────────────────────────

/**
 * The two databases of the loader, out of the settings of the ERP stack: the ERP itself (read) and the copy of
 * zero-erp (written). Throws unless the copy passes its guard (a local host, the port 5432, `parity_work_*`, or
 * `parity_view_*` when asked for by kind) and the ERP is on the same local server and is another database. The refusal
 * is tested by a unit test only (`tests/zero-settlements-plan.test.ts`), never by a run with another address.
 */
export function settlementTargets(erp: PostgresConfig, copy: string, kind: CopyKind = 'work'): { erp: PostgresConfig; copy: PostgresConfig } {
  const target = { ...erp, database: copy };
  assertCopy(kind, target);
  if (!['127.0.0.1', 'localhost'].includes(erp.host) || erp.port !== 5432) throw new Error('load-settlements: refused, the ERP database is not on 127.0.0.1:5432');
  if (erp.database === copy) throw new Error('load-settlements: refused, the source database is the target itself');
  return { erp, copy: target };
}
