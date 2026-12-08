import { ForbiddenError, NotFoundError, ValidationError } from '../shared/errors';
import type { AdExpense, AdExpenseInput } from '../modules/ads';
import type { LinksService } from '../modules/links';
import { ZERO } from '../shared/money';
import { calculate, type Calculation } from './calculation';
import { scoped } from './scope';
import type { AdResult } from './ads';
import { sumOf } from './layers/exact';
import type { FacadeContext } from './context';
import { timed } from '../shared/timing';
import { adBearerPieces, sublabelTermIndex, type AdBearer, type AdPiece } from './ad-bearer';
import { Decimal } from '../shared/money';
import { ALL_VIEWER, assertViewerHolds, viewerHolds, type Viewer } from './viewer';

/** The distinct ISRCs of advertising records. */
const isrcsOf = (records: readonly { isrc: string }[]) => [...new Set(records.map((r) => r.isrc))].sort();

export interface AdsQuery {
  isrc?: string;
  /** YYYY-MM, inclusive. */
  from?: string;
  to?: string;
  /** Also the deactivated records (they take part in nothing). */
  includeInactive?: boolean;
  /** Records paid by this own label (D-169, R9: the record's label); filtered before the calculation. */
  labelId?: string;
  limit?: number;
  offset?: number;
}

type Named<T> = T & { pseudonym: string };

type Piece = Omit<AdPiece, 'bearer'> & { bearer: AdBearer & { name: string | null } };

/** A record with what the calculation decides for it (null for a deactivated record). */
export type AdView = AdExpense & {
  allocation:
    | (Omit<AdResult, 'parts' | 'outside' | 'adId'> & {
        parts: Named<AdResult['parts'][number]>[];
        outside: Named<AdResult['outside'][number]>[];
        pieces: Piece[];
      })
    | null;
};

/** What `viewOf` needs beside the calculation: the bearer pieces (D-341) and the names. */
interface Viewing {
  artistIndex: Calculation['artistIndex'];
  pieces: (r: AdResult) => AdPiece[];
  bearerName: (b: AdBearer) => string | null;
}

function viewOf(rec: AdExpense, r: AdResult | undefined, v: Viewing): AdView {
  if (!r) return { ...rec, allocation: null };
  const { parts, outside, ...all } = r;
  const rest: Omit<AdResult, 'parts' | 'outside' | 'adId'> & { adId?: string } = { ...all };
  delete rest.adId;
  const name = (id: string) => v.artistIndex.get(id)?.pseudonym ?? id;
  return {
    ...rec,
    allocation: {
      ...rest,
      parts: parts.map((p) => ({ ...p, pseudonym: name(p.artistId) })),
      outside: outside.map((p) => ({ ...p, pseudonym: name(p.artistId) })),
      pieces: v.pieces(r).map((x) => ({ ...x, bearer: { ...x.bearer, name: v.bearerName(x.bearer) } })),
    },
  };
}

interface SummaryRow {
  month: string;
  label: string;
  count: number;
  amount: Decimal;
  recoveredFromArtists: Decimal;
  borneBySublabels: Decimal;
  borneByUs: Decimal;
  noSplit: Decimal;
}

/** Advertising expenses (D-155, D-156, D-340): records in the ads module, allocation recalculated from scratch. */
export function adsApi(ctx: FacadeContext, m: { links: LinksService }) {
  const { ads, modules, assertOwnLabel, db, labels } = ctx;
  const { links } = m;

  /** The bearer pieces and names of the expenses of a calculation over `isrcs` (D-341): one read. */
  async function viewing(calc: Calculation, isrcs: readonly string[]): Promise<Viewing> {
    const [sublabelTerms, rules, sublabels, own] = await db.snapshot(() =>
      Promise.all([links.sublabelTerms({ isrcs }), ads.listTerms({ isrcs: [...isrcs] }), labels.listSublabels(), labels.listLabels()]),
    );
    const at = sublabelTermIndex(sublabelTerms, (x) => new Decimal(x));
    const rule = new Map(rules.map((t) => [t.id, t]));
    const names = new Map([...sublabels, ...own].map((x) => [x.id, x.name]));
    return {
      artistIndex: calc.artistIndex,
      pieces: (r) => adBearerPieces(r, r.ourLabelId, (id) => rule.get(id), at),
      bearerName: (b) => names.get(b.id) ?? null,
    };
  }

  return {
    /** A batch of expenses (facts): every arrival of data is a new record. All or nothing. */
    async createAds(items: AdExpenseInput[]) {
      for (const id of new Set(items.map((i) => i.labelId).filter((x): x is string => !!x))) await assertOwnLabel(id);
      return { created: await ads.create(items) };
    },

    /**
     * The payer (D-169: an own label) and the comment: the only changes of a fact. A viewer of some labels (D-171): a
     * record its labels pay (else 403 `label_forbidden`); moving it to another payer is the administrator's (403 `forbidden`).
     */
    async updateAd(id: string, patch: { labelId?: string; comment?: string }, viewer: Viewer = ALL_VIEWER) {
      if (viewer.kind !== 'all') {
        assertViewerHolds(viewer, (await ads.get(id)).labelId);
        if (patch.labelId !== undefined)
          throw new ForbiddenError('Moving an expense to another payer is for the organization administrator', 'forbidden');
      }
      if (patch.labelId !== undefined) await assertOwnLabel(patch.labelId);
      return ads.update(id, patch);
    },

    /** Deactivates a record; a viewer of some labels (D-171): one its labels pay, else 403 `label_forbidden`. */
    async deactivateAd(id: string, reason: string, viewer: Viewer = ALL_VIEWER) {
      if (viewer.kind !== 'all') assertViewerHolds(viewer, (await ads.get(id)).labelId);
      return ads.deactivate(id, reason);
    },

    /** Records with their allocation, newest month first. */
    async listAds(q: AdsQuery = {}) {
      if (q.labelId) await assertOwnLabel(q.labelId);
      const all = await ads.list({
        ...(q.isrc ? { isrc: q.isrc } : {}),
        ...(q.from ? { from: q.from } : {}),
        ...(q.to ? { to: q.to } : {}),
        ...(q.includeInactive ? {} : { active: true }),
        ...(q.labelId ? { labelId: q.labelId } : {}),
      });
      const offset = Math.max(q.offset ?? 0, 0);
      const limit = Math.min(Math.max(q.limit ?? 200, 1), 5000);
      const records = all.slice(offset, offset + limit);
      // only the allocations of the listed records are read: the units of their ISRCs suffice (D-161)
      const calc = await timed('calculate', () => calculate(scoped(modules, { isrcs: isrcsOf(records), publishingLines: false })));
      const byId = new Map(calc.ads.map((r) => [r.adId, r]));
      const v = await viewing(calc, isrcsOf(records));
      return { count: all.length, items: records.map((rec) => viewOf(rec, byId.get(rec.id), v)) };
    },

    /** One record with its allocation (null when it is deactivated); a viewer of some labels (D-171): one its labels pay, else 404. */
    async getAd(id: string, viewer: Viewer = ALL_VIEWER): Promise<AdView> {
      const rec = await ads.get(id);
      if (!viewerHolds(viewer, rec.labelId)) throw new NotFoundError('Ad expense', id);
      const calc = await timed('calculate', () => calculate(scoped(modules, { isrcs: isrcsOf([rec]), publishingLines: false })));
      return viewOf(rec, calc.ads.find((r) => r.adId === id), await viewing(calc, [rec.isrc]));
    },

    /** Per month and payer: the expense, what artists return, what we bear (YYYY-MM). */
    async adsSummary(f: { from?: string; to?: string; labelId?: string } = {}) {
      for (const m of [f.from, f.to])
        if (m && !/^\d{4}-(0[1-9]|1[0-2])$/.test(m)) throw new ValidationError(`Invalid month "${m}"`);
      if (f.labelId) await assertOwnLabel(f.labelId);
      const records = await ads.list({ active: true, ...(f.labelId ? { labelId: f.labelId } : {}) });
      const calc = await calculate(scoped(modules, { isrcs: isrcsOf(records), publishingLines: false }));
      const ids = new Set(records.map((r) => r.id));
      const byKey = new Map<string, SummaryRow>();
      for (const r of calc.ads) {
        if (!ids.has(r.adId) || (f.from && r.month < f.from) || (f.to && r.month > f.to)) continue;
        const label = r.ourLabelName ?? '?';
        const k = `${r.month}|${label}`;
        let row = byKey.get(k);
        if (!row)
          byKey.set(
            k,
            (row = { month: r.month, label, count: 0, amount: ZERO, recoveredFromArtists: ZERO, borneBySublabels: ZERO, borneByUs: ZERO, noSplit: ZERO }),
          );
        row.count += 1;
        row.amount = row.amount.add(r.amount);
        row.recoveredFromArtists = row.recoveredFromArtists.add(sumOf(r.parts.map((p) => p.recovered)));
        row.borneByUs = row.borneByUs.add(r.unrecovered);
        if (r.status === 'no_split') row.noSplit = row.noSplit.add(r.amount);
      }
      const rows = [...byKey.values()].sort((a, b) => (a.month !== b.month ? (a.month < b.month ? 1 : -1) : a.label.localeCompare(b.label)));
      const total = (k: 'amount' | 'recoveredFromArtists' | 'borneBySublabels' | 'borneByUs' | 'noSplit') => rows.reduce((s, r) => s.add(r[k]), ZERO);
      return {
        rows,
        totals: {
          count: rows.reduce((n, r) => n + r.count, 0),
          amount: total('amount'),
          recoveredFromArtists: total('recoveredFromArtists'),
          borneBySublabels: total('borneBySublabels'),
          borneByUs: total('borneByUs'),
          noSplit: total('noSplit'),
        },
      };
    },
  };
}
