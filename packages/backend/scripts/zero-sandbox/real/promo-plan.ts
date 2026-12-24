/**
 * Advertising by ISRC (spec_реклама_по_isrc.md §5): THE PLAN. A pure function from the promo rows of the marketing
 * export, the advertising rows of the ERP as the loader plans them (`planAds` of `settlements-plan.ts`) and the split
 * history of the copy to:
 *  - the rows of `royalty_ad_expenses` with `source_system = 'promo'`: one per label × ISRC × month of the video
 *    (the sum of its videos), recovery 100 %, scope `any`, no participant — the engine allocates it by the split of
 *    the month, as every ISRC expense. A track of a sublabel (its Believe label string is not the tenant's own, owner
 *    2026-11-26, variant 3 of `a_analysis.md`) gets recovery 0 %: the track and the allocation are kept, the label
 *    bears the whole expense;
 *  - the rows of the ERP that these replace: every planned ERP row whose month of spending (`spendMonth` of the Main
 *    mapping) lies in the replaced window; the loader deactivates them, the reference leaves them out;
 *  - the remainder of a pseudonym: per participant × label × month of spending, what the ERP charged (the replaced
 *    rows) minus what the ISRC rows allocate to that participant by the split of the month (`allocateAd` of the ERP
 *    core, exactly). A positive remainder is a row on the participant without an ISRC, split by the recovery percents
 *    of the replaced rows (a nickname-month with the Main flag «обнулить ADS» keeps 0 %); a negative one is a list line.
 *
 * Every promo row gets exactly one outcome, and Σ of the rates over all outcomes = Σ of the rates of the export
 * (rows without a rate count 0). Nothing here reads a store or prints a value of a row.
 */
import { createHash } from 'node:crypto';
import { Decimal } from '../../../src/shared/money';
import { allocateAd, type AdContext } from '../../../src/facade/ads';
import type { History } from './adapter-main';
import type { PromoRow } from './promo-source';
import type { Row } from './settlements-plan';

export const PROMO_SOURCE_SYSTEM = 'promo';
export const PROMO_REASONS = ['isrc_track', 'isrc_not_track', 'isrc_sublabel', 'no_isrc', 'duplicate', 'no_rate', 'bad_rate', 'not_usd', 'no_date', 'outside_window', 'other_tenant'] as const;
export type PromoReason = (typeof PROMO_REASONS)[number];
/** The reasons whose money becomes a row with an ISRC. */
export const PROMO_LOADED: readonly PromoReason[] = ['isrc_track', 'isrc_not_track', 'isrc_sublabel'];
export const REPLACED_REASON = 'replaced by the promo rows of the marketing export (spec_реклама_по_isrc)';

export interface PromoOptions {
  /** The label of the copy the tenant `0to8` pays from. */
  tenantLabelId: string;
  /** The tenant of the export that is read; rows of another tenant are counted, not loaded. */
  tenant: string;
  /** `YYYY-MM`: the months of spending whose ERP rows are replaced, both included. */
  replaceFrom: string;
  replaceTo: string;
  /** `YYYY-MM`: the months of videos that are loaded, both included (the replaced window plus the partial months). */
  loadFrom: string;
  loadTo: string;
  /** The Believe label string that is the tenant's own; an ISRC whose string is another one is a sublabel's. */
  ownLabelString: string;
}
export const DEFAULT_PROMO_OPTIONS: Omit<PromoOptions, 'tenantLabelId'> = { tenant: '0to8', replaceFrom: '2025-12', replaceTo: '2026-10', loadFrom: '2025-12', loadTo: '2026-11', ownLabelString: '0to8' };

export interface PromoOutcome {
  id: string;
  reason: PromoReason;
  cents: bigint;
  month: string | null;
  isrc: string;
}
export interface Remainder {
  participantId: string;
  labelId: string;
  month: string;
  /** Σ of the replaced ERP rows, cents. */
  erpCents: bigint;
  /** … of them with recovery 0 % (the Main flag). */
  erpCentsNotRecovered: bigint;
  /** What the ISRC rows charge the participant that month (the recovered parts), dollars at 12 decimals. */
  fromIsrc: Decimal;
  /** erpCents − fromIsrc, whole cents half up; may be negative. */
  remainderCents: bigint;
}
export interface PromoPlan {
  rows: Row[];
  outcomes: PromoOutcome[];
  /** Ids of the planned ERP rows (the `id` of the row, not of the ERP record) that the promo rows replace. */
  replaced: string[];
  remainders: Remainder[];
  /** The ISRC rows allocated: status → number of rows (`allocated`, `no_split`, `no_artist`). */
  allocation: Record<string, number>;
}

/** The id of a promo row: the same key under the same label always gets the same id (the shape of a v4 UUID). */
export function promoRowId(labelId: string, key: string): string {
  const h = createHash('sha256').update(`royalty_ad_expenses|${PROMO_SOURCE_SYSTEM}|${labelId}|${key}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

const centsDec = (c: bigint) => new Decimal(c.toString()).div(100);
/** Dollars → whole cents, half away from zero. */
const toCents = (d: Decimal) => BigInt(d.mul(100).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toFixed(0));
const pct6 = (p: string) => new Decimal(p).toFixed(6);

/** The split of a label × ISRC at a month as the core reads it: the first version of the history that covers the day. */
export function splitLookup(history: History): (labelId: string, isrc: string, month: string) => { participantId: string; hundredths: bigint }[] | undefined {
  const by = new Map<string, History['versions']>();
  for (const v of history.versions) {
    const k = `${v.labelId}|${v.isrc}`;
    by.set(k, [...(by.get(k) ?? []), v]);
  }
  return (labelId, isrc, month) => {
    const day = `${month}-01`;
    const v = (by.get(`${labelId}|${isrc}`) ?? []).find((x) => x.validFrom <= day && (x.validTo === null || day < x.validTo));
    return v?.rows;
  };
}

/**
 * The plan. `erpRows` are the rows `planAds` gives (ids of zero-erp, `source_object_id` = the ERP record);
 * `spendMonthOf` names the month of spending of an ERP record (undefined = unknown: the row is kept).
 */
export function planPromo(
  promo: readonly PromoRow[],
  erpRows: readonly Row[],
  spendMonthOf: (erpRecordId: string) => string | undefined,
  isTrack: (labelId: string, isrc: string) => boolean,
  labelStringOf: (isrc: string) => string | undefined,
  history: History,
  opts: PromoOptions,
): PromoPlan {
  const outcomes: PromoOutcome[] = [];
  const groups = new Map<string, { isrc: string; month: string; cents: bigint; sublabel: boolean }>();
  const own = opts.ownLabelString.trim().toLowerCase();
  const isSublabel = (isrc: string) => {
    const s = labelStringOf(isrc);
    return s !== undefined && s.trim().toLowerCase() !== own;
  };
  for (const p of promo) {
    const cents = p.rateCents ?? 0n;
    const done = (reason: PromoReason) => outcomes.push({ id: p.id, reason, cents, month: p.month, isrc: p.isrc });
    if (p.tenant !== opts.tenant) done('other_tenant');
    else if (p.duplicate) done('duplicate');
    else if (p.rateUnreadable) done('bad_rate');
    else if (p.rateCents === null || p.rateCents <= 0n) done('no_rate');
    else if (p.currency !== 'USD') done('not_usd');
    else if (p.month === null) done('no_date');
    else if (p.month < opts.loadFrom || p.month > opts.loadTo) done('outside_window');
    else if (p.isrc === '') done('no_isrc');
    else {
      const sublabel = isSublabel(p.isrc);
      done(sublabel ? 'isrc_sublabel' : isTrack(opts.tenantLabelId, p.isrc) ? 'isrc_track' : 'isrc_not_track');
      const key = `${p.isrc}|${p.month}`;
      const g = groups.get(key) ?? { isrc: p.isrc, month: p.month, cents: 0n, sublabel };
      g.cents += cents;
      groups.set(key, g);
    }
  }

  // the ISRC rows: one per ISRC × month, sorted by key
  const rows: Row[] = [];
  const isrcRows = [...groups.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  for (const [key, g] of isrcRows) {
    rows.push({ id: promoRowId(opts.tenantLabelId, `isrc|${key}`), label_id: opts.tenantLabelId, isrc: g.isrc, month: `${g.month}-01`, amount_cents: g.cents.toString(), recovery_percent: pct6(g.sublabel ? '0' : '100'), scope: 'any', participant_id: null, source_object_id: `isrc:${key}` });
  }

  // what the ISRC rows allocate per participant × month, by the core's own function
  const lookup = splitLookup(history);
  const adCtx = {
    splitAt: (isrc: string, date: string) => {
      const shares = lookup(opts.tenantLabelId, isrc, date.slice(0, 7));
      return shares ? { splitId: '', documentId: null, ourShare: new Decimal(0), shares: shares.map((s) => ({ artistId: s.participantId, percent: new Decimal(s.hundredths.toString()).div(100), documentId: null, isMc: false })) } : undefined;
    },
    labelOf: () => undefined,
    labelName: () => undefined,
    artistIndex: new Map(),
    labelOwners: new Set<string>(),
    labelStringOf: () => undefined,
    bookOf: () => undefined,
    buyoutsAt: () => [],
  } as unknown as AdContext;
  const allocation: Record<string, number> = {};
  const fromIsrc = new Map<string, Decimal>();
  for (const [, g] of isrcRows) {
    // D-340: the percent is a rule, not a field: a sublabel's row recovers 0 % from every artist (a term per artist)
    const zero = (artistId: string) => ({ id: `promo-0:${artistId}`, artistId, isrc: g.isrc, recoveryPercent: '0', from: g.month, to: null, validFrom: `${g.month}-01`, validTo: null, bearerSublabelId: null, comment: '', createdAt: '', createdBy: '', closedAt: null, closedBy: null, cancelledAt: null, cancelledBy: null, cancelReason: null });
    const r = allocateAd(
      { id: '', isrc: g.isrc, month: g.month, amount: new Decimal(g.cents.toString()).div(100).toFixed(), comment: '', createdAt: '', active: true, deactivatedReason: null, labelId: opts.tenantLabelId , bookId: opts.tenantLabelId},
      { ...adCtx, ...(g.sublabel ? { termAt: (artistId: string) => zero(artistId) } : {}) },
    );
    allocation[r.status] = (allocation[r.status] ?? 0) + 1;
    for (const part of r.parts) {
      const k = `${part.artistId}|${opts.tenantLabelId}|${g.month}`;
      fromIsrc.set(k, (fromIsrc.get(k) ?? new Decimal(0)).add(part.recovered));
    }
  }

  // the ERP rows replaced, per participant × label × month of spending
  const replaced: string[] = [];
  const charged = new Map<string, { all: bigint; notRecovered: bigint }>();
  for (const r of erpRows) {
    // only the tenant's book is replaced: the export holds the videos of that tenant alone
    if (r.label_id !== opts.tenantLabelId) continue;
    const month = spendMonthOf(r.source_object_id as string);
    if (month === undefined || month < opts.replaceFrom || month > opts.replaceTo) continue;
    replaced.push(r.id);
    const participant = r.participant_id ?? '';
    const k = `${participant}|${r.label_id}|${month}`;
    const c = charged.get(k) ?? { all: 0n, notRecovered: 0n };
    const cents = BigInt(r.amount_cents as string);
    c.all += cents;
    if (new Decimal(r.recovery_percent as string).isZero()) c.notRecovered += cents;
    charged.set(k, c);
  }
  replaced.sort();

  // the remainder of a pseudonym: what Main charged minus what the ISRC rows put on it
  const remainders: Remainder[] = [];
  const keys = new Set([...charged.keys(), ...[...fromIsrc.keys()].filter((k) => {
    const month = k.slice(k.lastIndexOf('|') + 1);
    return month >= opts.replaceFrom && month <= opts.replaceTo;
  })]);
  for (const k of [...keys].sort()) {
    const [participantId, labelId, month] = k.split('|') as [string, string, string];
    const c = charged.get(k) ?? { all: 0n, notRecovered: 0n };
    const from = fromIsrc.get(k) ?? new Decimal(0);
    const remainderCents = toCents(centsDec(c.all).sub(from));
    remainders.push({ participantId, labelId, month, erpCents: c.all, erpCentsNotRecovered: c.notRecovered, fromIsrc: from, remainderCents });
    // an ERP row without a participant has no remainder to place: it stays a list line
    if (remainderCents <= 0n || participantId === '' || c.all === 0n) continue;
    const zero = (remainderCents * c.notRecovered) / c.all;
    const full = remainderCents - zero;
    const base = { label_id: labelId, isrc: null, month: `${month}-01`, scope: 'any', participant_id: participantId };
    if (full > 0n) rows.push({ id: promoRowId(labelId, `rest|${participantId}|${month}|100`), ...base, amount_cents: full.toString(), recovery_percent: pct6('100'), source_object_id: `rest:${participantId}:${month}:100` });
    if (zero > 0n) rows.push({ id: promoRowId(labelId, `rest|${participantId}|${month}|0`), ...base, amount_cents: zero.toString(), recovery_percent: pct6('0'), source_object_id: `rest:${participantId}:${month}:0` });
  }
  return { rows, outcomes, replaced, remainders, allocation };
}

/** Σ cents of the outcomes per reason. */
export function centsByReason(outcomes: readonly PromoOutcome[]): Record<PromoReason, bigint> {
  const out = Object.fromEntries(PROMO_REASONS.map((r) => [r, 0n])) as Record<PromoReason, bigint>;
  for (const o of outcomes) out[o.reason] += o.cents;
  return out;
}

/** `mvp:main:ads:<source>:<row>` of the ERP → the month of spending of the Main mapping (`main_ads_mapping.json`). */
export function spendMonths(mapping: { records: { source: string; row: number | string; spendMonth: string | null }[] }, externalRefOf: ReadonlyMap<string, string | null>): Map<string, string> {
  const byRef = new Map(mapping.records.map((r) => [`mvp:main:ads:${r.source}:${r.row}`, r.spendMonth]));
  const out = new Map<string, string>();
  for (const [id, ref] of externalRefOf) {
    const m = ref === null ? undefined : byRef.get(ref);
    if (m) out.set(id, m.slice(0, 7));
  }
  return out;
}
