import { ConflictError, ForbiddenError, NotFoundError, RuleViolationError, ValidationError } from '../shared/errors';
import { monthBefore, nextMonthStart, type AdExpense, type AdExpenseInput, type AdsService, type RecoupTerm, type RecoupTermAction, type RecoupTermClass, type RecoupTermPlanRow } from '../modules/ads';
import type { LinksService } from '../modules/links';
import { ZERO } from '../shared/money';
import { calculate, type Calculation, type Modules } from './calculation';
import { scoped } from './scope';
import type { AdResult } from './ads';
import type { FacadeContext } from './context';
import { timed } from '../shared/timing';
import { adBearerPieces, sublabelTermIndex, type AdBearer, type AdPiece, type AdPieceCause } from './ad-bearer';
import { Decimal } from '../shared/money';
import { assertIsrc } from '../shared/identifiers';
import { assertMonth, nowIso } from '../shared/dates';
import { ALL_VIEWER, assertViewerHolds, viewerHolds, type Viewer } from './viewer';
import { artistsByIsrc, type ArtistIndex } from './track-artists';
import { metaLookup } from './track-meta-lite';
import { catalogTitleOf, nameMaps } from './tracks';
import { baseTitleOf, displayTitleOf } from '@erp/shared/track-title';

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
  /** D-425: the expenses of one book. */
  bookId?: string;
  limit?: number;
  offset?: number;
}

type Named<T> = T & { pseudonym: string };

type NamedBearer = AdBearer & { name: string | null };
type Piece = Omit<AdPiece, 'bearer'> & { bearer: NamedBearer };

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
  termById: (id: string) => RecoupTerm | undefined;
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

// ---- the money of the advertising as rows (`POST /money/ads/query`, D-342) ----

export const ADS_MONEY_GRAINS = ['isrc', 'month', 'isrc,month', 'artist', 'artist,isrc', 'artist,isrc,month', 'bearer'] as const;
export type AdsMoneyGrain = (typeof ADS_MONEY_GRAINS)[number];

export interface AdsMoneyQuery {
  /** 1..1000 ISRCs; absent = every ISRC with an expense under the other filters. */
  isrcs?: string[];
  /** Months of the expenses, inclusive. */
  from?: string;
  to?: string;
  /** Only the parts of these pseudonyms (the rows without a pseudonym are left out). */
  artistIds?: string[];
  grain: AdsMoneyGrain;
}

/** A row of `POST /money/ads/query`: the keys of its grain and its money (the fields of its grain only). */
export interface AdsMoneyRow {
  isrc?: string;
  month?: string;
  artistId?: string | null;
  pseudonym?: string | null;
  spend?: Decimal;
  charged?: Decimal;
  unrecovered: Decimal;
  part?: Decimal;
  bought?: Decimal;
  noOwner?: boolean;
  share?: Decimal | null;
  percent?: Decimal | null;
  source?: AtomSource;
  termId?: string | null;
  termComment?: string | null;
  pieces?: { amount: Decimal; cause: AdPieceCause; bearer: NamedBearer }[];
  bearer?: NamedBearer;
  byCause?: Record<AdPieceCause, Decimal>;
}

export interface AdsMoneyRows {
  rows: AdsMoneyRow[];
  totals: { spend: Decimal; charged: Decimal; unrecovered: Decimal; noOwnerCharged: Decimal };
  calculatedAt: string;
}

type AtomSource = 'default' | 'term' | 'bought' | 'mc' | 'label_row' | 'zero_share' | 'no_split' | 'no_artist';

/** One part of one expense (or the whole of an expense without parts, or a row of the split that bears nothing). */
interface Atom {
  adId: string;
  isrc: string;
  month: string;
  artistId: string | null;
  part: Decimal;
  bought: Decimal;
  charged: Decimal;
  unrecovered: Decimal;
  noOwner: boolean;
  share: Decimal | null;
  percent: Decimal | null;
  source: AtomSource;
  termId: string | null;
  /** A row of the split in force that bears nothing (MC, label row, share 0): money 0, shown at the grain with month only. */
  outside: boolean;
}

/** The atoms of the results of a calculation: Σ part of an expense = its amount, Σ charged = Σ recovered. */
function atomsOf(results: readonly AdResult[]): Atom[] {
  const out: Atom[] = [];
  for (const r of results) {
    if (r.status !== 'allocated') {
      out.push({
        adId: r.adId,
        isrc: r.isrc,
        month: r.month,
        artistId: null,
        part: r.amount,
        bought: ZERO,
        charged: ZERO,
        unrecovered: r.unrecovered,
        noOwner: false,
        share: null,
        percent: null,
        source: r.status,
        termId: null,
        outside: false,
      });
    } else
      for (const p of r.parts)
        out.push({
          adId: r.adId,
          isrc: r.isrc,
          month: r.month,
          artistId: p.artistId,
          part: p.amount,
          bought: p.bought,
          charged: p.recovered,
          unrecovered: p.unrecovered,
          noOwner: p.noOwner,
          share: p.weight,
          percent: p.percent,
          source: p.termId ? 'term' : p.bought.isZero() ? 'default' : 'bought',
          termId: p.termId,
          outside: false,
        });
    for (const o of r.outside)
      out.push({
        adId: r.adId,
        isrc: r.isrc,
        month: r.month,
        artistId: o.artistId,
        part: ZERO,
        bought: ZERO,
        charged: ZERO,
        unrecovered: ZERO,
        noOwner: o.ownerId === null,
        share: o.share,
        percent: null,
        source: o.source,
        termId: null,
        outside: true,
      });
  }
  return out;
}

const sum = (xs: readonly Decimal[]) => xs.reduce((a, b) => a.add(b), ZERO);
const cmpText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

// ---- the catalog of the ISRCs with expenses (`GET /ads/catalog`, D-342) ----

const CATALOG_PAGE = 50;
const TITLE_ORDER = new Intl.Collator('ru', { sensitivity: 'base', numeric: true });

export interface AdsCatalogQuery {
  label?: string;
  q?: string;
  artistId?: string;
  from?: string;
  to?: string;
  hasTerm?: boolean;
  sort?: 'isrc' | 'title' | 'spend';
  dir?: 'asc' | 'desc';
  limit?: number;
  offset?: number;
}

// ---- the previews (D-342) ----

type RowError = { code: string; message: string };
const rowError = (e: unknown): RowError | null => {
  if (e instanceof ValidationError || e instanceof NotFoundError) return { code: e.code, message: e.message };
  return null;
};

type TermWarningCode = 'not_in_split' | 'mc_row' | 'label_row' | 'zero_share' | 'bought_whole';
/** The longest run of months a probe is laid over for the warnings of a rule (50 years). */
const MAX_PROBE_MONTHS = 600;

/** Advertising expenses (D-155, D-156, D-340, D-342): records in the ads module, allocation recalculated from scratch. */
export function adsApi(ctx: FacadeContext, m: { links: LinksService }) {
  const { ads, modules, assertOwnLabel, bookOfWrite, db, labels, owners, splits } = ctx;
  const { links } = m;

  /** The bearer pieces and names of the expenses of a calculation over `isrcs` (D-341): one read. */
  async function viewing(calc: Calculation, isrcs: readonly string[], draftTerms: readonly RecoupTerm[] = []): Promise<Viewing> {
    const [sublabelTerms, rules, sublabels, own] = await db.snapshot(() =>
      Promise.all([links.sublabelTerms({ isrcs }), ads.listTerms({ isrcs: [...isrcs] }), labels.listSublabels(), labels.listLabels()]),
    );
    const at = sublabelTermIndex(sublabelTerms, (x) => new Decimal(x));
    const rule = new Map([...rules, ...draftTerms].map((t) => [t.id, t]));
    const names = new Map([...sublabels, ...own].map((x) => [x.id, x.name]));
    return {
      artistIndex: calc.artistIndex,
      pieces: (r) => adBearerPieces(r, r.ourLabelId, (id) => rule.get(id), at),
      bearerName: (b) => names.get(b.id) ?? null,
      termById: (id) => rule.get(id),
    };
  }

  /** The modules of a calculation over `isrcs` whose expenses and no-recoup rules are given as data (the previews). */
  function draftModules(isrcs: readonly string[], expenses: readonly AdExpense[], terms?: readonly RecoupTerm[]): Modules {
    const m = scoped(modules, { isrcs: [...isrcs], publishingLines: false });
    const draftAds = Object.assign(Object.create(m.ads) as AdsService, { list: () => Promise.resolve([...expenses]) });
    return {
      ...m,
      ads: draftAds,
      ...(terms ? { adTerms: { activeTerms: () => Promise.resolve(terms) } } : {}),
    };
  }

  /**
   * The book of every expense (D-425): the named one, else the only book of the payer; a payer with several books
   * needs it named (`book_required`, kept as the row's error so a preview shows it on its row).
   */
  async function withBooks(items: readonly AdExpenseInput[]): Promise<(AdExpenseInput & { bookError?: ValidationError })[]> {
    const known = new Map<string, { labelId: string; bookId: string } | ValidationError>();
    const out: (AdExpenseInput & { bookError?: ValidationError })[] = [];
    for (const i of items) {
      const labelId = i.labelId?.trim() || undefined;
      const bookId = i.bookId?.trim() || undefined;
      if (!labelId && !bookId) {
        out.push(i);
        continue;
      }
      const key = `${labelId ?? ''}|${bookId ?? ''}`;
      if (!known.has(key)) {
        try {
          known.set(key, (await bookOfWrite({ labelId, bookId })) as { labelId: string; bookId: string });
        } catch (e) {
          if (!(e instanceof ValidationError) || !['book_required', 'book_not_of_label'].includes(e.code ?? '')) throw e;
          known.set(key, e);
        }
      }
      const b = known.get(key) as { labelId: string; bookId: string } | ValidationError;
      out.push(b instanceof ValidationError ? { ...i, bookError: b } : { ...i, ...b });
    }
    return out;
  }

  /** Every check of a batch of expenses, without writing: the normalized row or its error. */
  async function checkExpenses(itemsIn: readonly AdExpenseInput[]) {
    const items = await withBooks(itemsIn);
    return items.map((input, index) => {
      try {
        if (input.bookError) throw input.bookError;
        return { index, input, row: ads.check(input), error: null };
      } catch (e) {
        const err = rowError(e);
        if (!err) throw e;
        return { index, input, row: null, error: err };
      }
    });
  }

  /** The live rules (not cancelled) of some ISRCs; never `activeTerms()`: the money reads that one (boundaries). */
  const liveTerms = (isrcs: readonly string[]) => (isrcs.length === 0 ? Promise.resolve([] as RecoupTerm[]) : ads.listTerms({ isrcs: [...isrcs] }));

  /** A pseudonym of a `set` action must exist, its bearer must be a sublabel of the register (404 otherwise). */
  async function checkTermReferences(items: readonly RecoupTermAction[]) {
    for (const id of new Set(items.flatMap((a) => (a.action === 'set' ? [a.artistId] : [])))) await owners.getArtist(id);
    for (const id of new Set(items.flatMap((a) => (a.action === 'set' && a.bearerSublabelId ? [a.bearerSublabelId] : [])))) await labels.getSublabel(id);
  }

  /** The rules after a plan: closed bounds moved, cancelled ones gone, new ones added (ids `draft:<index>`). */
  function termsAfter(live: readonly RecoupTerm[], plan: readonly RecoupTermPlanRow[], now: string): RecoupTerm[] {
    const byId = new Map(live.map((t) => [t.id, { ...t }]));
    for (const r of plan) {
      if ((r.class === 'replaces' || r.class === 'closes') && r.termId) {
        const t = byId.get(r.termId);
        if (t) byId.set(t.id, { ...t, validTo: r.newValidTo, to: r.newValidTo ? monthBefore(r.newValidTo) : null, closedAt: now });
      }
      if (r.class === 'cancels' && r.termId) byId.delete(r.termId);
      if (r.class === 'new' || r.class === 'replaces') {
        const id = `draft:${r.index}`;
        byId.set(id, {
          id,
          artistId: r.artistId as string,
          isrc: r.isrc as string,
          recoveryPercent: r.recoveryPercent as string,
          from: (r.validFrom as string).slice(0, 7),
          to: r.validTo ? monthBefore(r.validTo) : null,
          validFrom: r.validFrom as string,
          validTo: r.validTo,
          bearerSublabelId: r.bearerSublabelId,
          comment: r.comment,
          createdAt: now,
          createdBy: '',
          closedAt: null,
          closedBy: null,
          cancelledAt: null,
          cancelledBy: null,
          cancelReason: null,
        });
      }
    }
    return [...byId.values()];
  }

  /** Σ charged per pseudonym × ISRC × month of the real expenses of a calculation (probes left out). */
  function chargedByKey(calc: Calculation): Map<string, Decimal> {
    const out = new Map<string, Decimal>();
    for (const r of calc.ads) {
      if (r.adId.startsWith('probe:')) continue;
      for (const p of r.parts) {
        const k = `${p.artistId}|${r.isrc}|${r.month}`;
        out.set(k, (out.get(k) ?? ZERO).add(p.recovered));
      }
    }
    return out;
  }

  return {
    /**
     * A batch of expenses written as is (all or nothing; a bad item = its 400). The API writes through
     * `previewAds` / `applyAds` (D-342); this stays for the scripts and the tests.
     */
    async createAds(itemsIn: AdExpenseInput[]) {
      const items = await withBooks(itemsIn);
      for (const i of items) if (i.bookError) throw i.bookError;
      return { created: await ads.create(items) };
    },

    /**
     * `POST /ads/preview` (D-342): every item checked (`new` or its error), the hints `no_split`, `outside_book`,
     * `same_as` (an active record of the same ISRC, month and amount), and what each would charge and leave
     * unrecovered, from one calculation over the ISRCs of the items with the draft expenses alone (an expense never
     * changes another's allocation). Nothing is written.
     */
    async previewAds(items: AdExpenseInput[]) {
      const checked = await checkExpenses(items);
      const good = checked.filter((c) => c.row !== null);
      const isrcs = isrcsOf(good.map((c) => c.row as { isrc: string }));
      const now = nowIso();
      const drafts: AdExpense[] = good.map((c) => {
        const r = c.row as NonNullable<(typeof checked)[number]['row']>;
        return { id: `draft:${c.index}`, ...r, createdAt: now, active: true, deactivatedReason: null };
      });
      const existing = isrcs.length > 0 ? await ads.list({ isrcs, active: true }) : [];
      const calc = drafts.length > 0 ? await timed('calculate', () => calculate(draftModules(isrcs, drafts))) : undefined;
      const byId = new Map((calc?.ads ?? []).map((r) => [r.adId, r]));
      const rows = checked.map((c) => {
        const r = c.row ? byId.get(`draft:${c.index}`) : undefined;
        const warnings: { code: 'no_split' | 'outside_book' | 'same_as'; adId: string | null; bookLabelName: string | null }[] = [];
        if (r && r.status === 'no_split') warnings.push({ code: 'no_split', adId: null, bookLabelName: null });
        if (r && r.incomeBookLabelId !== null && r.incomeBookLabelId !== r.ourLabelId)
          warnings.push({ code: 'outside_book', adId: null, bookLabelName: r.incomeBookLabelName });
        if (c.row) {
          const row = c.row;
          const same = existing.find((x) => x.isrc === row.isrc && x.month === row.month && x.amount === row.amount && x.labelId === row.labelId);
          if (same) warnings.push({ code: 'same_as', adId: same.id, bookLabelName: null });
        }
        const charged = r ? sum(r.parts.map((p) => p.recovered)) : ZERO;
        return {
          index: c.index,
          class: c.row ? ('new' as const) : ('error' as const),
          isrc: c.row?.isrc ?? String(c.input.isrc ?? ''),
          month: c.row?.month ?? String(c.input.month ?? ''),
          amount: c.row?.amount ?? String(c.input.amount ?? ''),
          labelId: c.row?.labelId ?? (c.input.labelId || null),
          comment: c.row?.comment ?? (c.input.comment ?? '').trim(),
          error: c.error,
          warnings,
          status: r?.status ?? null,
          charged,
          unrecovered: r ? r.unrecovered : ZERO,
        };
      });
      const fresh = rows.filter((x) => x.class === 'new');
      return {
        rows,
        totals: {
          rows: rows.length,
          new: fresh.length,
          errors: rows.length - fresh.length,
          warnings: rows.filter((x) => x.warnings.length > 0).length,
          spend: sum(fresh.map((x) => new Decimal(x.amount))),
          charged: sum(fresh.map((x) => x.charged)),
          unrecovered: sum(fresh.map((x) => x.unrecovered)),
        },
        calculatedAt: nowIso(),
      };
    },

    /**
     * `POST /ads/apply` (D-342): the checks of the preview repeated in one transaction, all or nothing; a row with an
     * error refuses the batch (422 `ads_invalid`, `details.rows`). The hints refuse nothing.
     */
    async applyAds(items: AdExpenseInput[]) {
      return db.transaction(async () => {
        const checked = await checkExpenses(items);
        const bad = checked.filter((c) => c.error !== null).map((c) => ({ index: c.index, error: c.error }));
        if (bad.length > 0) throw new RuleViolationError(`${bad.length} of ${items.length} expenses are invalid: preview them again`, 'ads_invalid', { rows: bad });
        return { created: await ads.create(checked.map((c) => c.input)) };
      });
    },

    /**
     * The payer (D-169: an own label) and the comment: the only changes of a fact. A viewer of some labels (D-171): a
     * record its labels pay (else 403 `label_forbidden`); moving it to another payer is the administrator's (403 `forbidden`).
     */
    async updateAd(id: string, patch: { labelId?: string; bookId?: string; comment?: string }, viewer: Viewer = ALL_VIEWER) {
      if (viewer.kind !== 'all') {
        assertViewerHolds(viewer, (await ads.get(id)).labelId);
        if (patch.labelId !== undefined || patch.bookId !== undefined)
          throw new ForbiddenError('Moving an expense to another payer is for the organization administrator', 'forbidden');
      }
      // D-425: an expense moves to a book; a payer alone is its only book (`400 book_required` with several)
      if (patch.labelId !== undefined || patch.bookId !== undefined) {
        const book = (await bookOfWrite(patch)) as { labelId: string; bookId: string };
        patch = { ...patch, ...book };
      }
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
      }).then((xs) => (q.bookId ? xs.filter((x) => x.bookId === q.bookId) : xs)); // D-425: the expenses of one book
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

    /**
     * `GET /ads/catalog` (D-342): the ISRCs with active expenses (under a label those it pays), found by `q` as
     * `GET /tracks/catalog` (the ISRC, the title of the track meta, a pseudonym of a split row or participation),
     * filtered by `artistId` (a split row of the pseudonym in any version), the months and `hasTerm` (a rule in force
     * or closed, not cancelled), sorted by ISRC, shown title or spend, one page. `spend` is a sum of facts: no calculation.
     */
    async adsCatalogPage(f: AdsCatalogQuery) {
      if (f.label) await assertOwnLabel(f.label);
      for (const x of [f.from, f.to]) if (x) assertMonth(x);
      const records = await ads.list({ active: true, ...(f.from ? { from: f.from } : {}), ...(f.to ? { to: f.to } : {}), ...(f.label ? { labelId: f.label } : {}) });
      const byIsrc = new Map<string, { isrc: string; spend: Decimal; expenses: number; terms: number; firstMonth: string; lastMonth: string }>();
      for (const r of records) {
        const row = byIsrc.get(r.isrc);
        if (!row) byIsrc.set(r.isrc, { isrc: r.isrc, spend: new Decimal(r.amount), expenses: 1, terms: 0, firstMonth: r.month, lastMonth: r.month });
        else {
          row.spend = row.spend.add(new Decimal(r.amount));
          row.expenses += 1;
          if (r.month < row.firstMonth) row.firstMonth = r.month;
          if (r.month > row.lastMonth) row.lastMonth = r.month;
        }
      }
      const isrcs = [...byIsrc.keys()].sort();
      const limit = f.limit ?? CATALOG_PAGE;
      const offset = f.offset ?? 0;
      if (isrcs.length === 0) return { items: [], total: 0, limit, offset };
      const { terms, splitList, partList, index, tracks } = await db.snapshot(async () => ({
        terms: await ads.listTerms({ isrcs }),
        splitList: await splits.listSplits({ isrcs }),
        partList: await splits.listParticipations({ isrcs }),
        index: (await owners.artistIndex()) as ArtistIndex,
        tracks: await owners.listTracks({ isrcs }),
      }));
      for (const t of terms) {
        const row = byIsrc.get(t.isrc);
        if (row) row.terms += 1;
      }
      let kept = isrcs;
      if (f.artistId) {
        const id = f.artistId;
        const of = new Set(splitList.filter((s) => s.shares.some((sh) => sh.artistId === id)).map((s) => s.isrc));
        kept = kept.filter((i) => of.has(i));
      }
      if (f.hasTerm !== undefined) kept = kept.filter((i) => ((byIsrc.get(i)?.terms ?? 0) > 0) === f.hasTerm);
      const metaOf = await metaLookup(owners, kept);
      const needle = (f.q ?? '').trim().toLocaleLowerCase('ru');
      if (needle !== '') {
        const isrcNeedle = needle.replace(/[-\s]/g, '');
        const artistsOf = artistsByIsrc({ splits: splitList, participations: partList, index });
        kept = kept.filter(
          (i) =>
            (isrcNeedle !== '' && i.toLocaleLowerCase('ru').replace(/[-\s]/g, '').includes(isrcNeedle)) ||
            (metaOf(i)?.title ?? '').toLocaleLowerCase('ru').includes(needle) ||
            (artistsOf.get(i) ?? []).some((a) => a.pseudonym.toLocaleLowerCase('ru').includes(needle)),
        );
      }
      const sign = f.dir === 'desc' ? -1 : 1;
      const sorted = [...kept];
      if (f.sort === 'title') {
        // the shown title (D-262): the rule of the screen over the meta, the catalog rows and the report title
        const { byIsrc: reportTitles } = await nameMaps(ctx, { isrcs: sorted });
        const tracksOf = new Map<string, typeof tracks>();
        for (const t of tracks) if (t.isrc) tracksOf.set(t.isrc, [...(tracksOf.get(t.isrc) ?? []), t]);
        const titleOf = new Map(
          sorted.map((isrc) => {
            const meta = metaOf(isrc);
            return [
              isrc,
              displayTitleOf({
                isrc,
                meta: meta ? { baseTitle: baseTitleOf(meta.title, meta.version) } : null,
                catalogTitle: catalogTitleOf(tracksOf.get(isrc) ?? []),
                reportTitle: reportTitles.get(isrc)?.trackTitle || null,
              }),
            ];
          }),
        );
        sorted.sort((a, b) => {
          const ta = titleOf.get(a) ?? null;
          const tb = titleOf.get(b) ?? null;
          if (ta === null || tb === null) return ta === tb ? cmpText(a, b) : ta === null ? 1 : -1;
          return sign * TITLE_ORDER.compare(ta, tb) || cmpText(a, b);
        });
      } else if (f.sort === 'spend') {
        sorted.sort((a, b) => sign * (byIsrc.get(a) as { spend: Decimal }).spend.cmp((byIsrc.get(b) as { spend: Decimal }).spend) || cmpText(a, b));
      } else sorted.sort((a, b) => sign * cmpText(a, b));
      return {
        items: sorted.slice(offset, offset + limit).map((i) => byIsrc.get(i) as NonNullable<ReturnType<typeof byIsrc.get>>),
        total: sorted.length,
        limit,
        offset,
      };
    },

    /**
     * `POST /money/ads/query` (D-342): the allocation of the active expenses (under a label those it pays; of the ISRCs
     * asked, else of every ISRC with an expense; of the months) as rows of a grain. One calculation over the ISRCs of
     * the records (`scoped`, the expenses filtered after it): the very allocation the balance reads, so Σ charged of a
     * pseudonym = its `adsCharged`. Nothing is multiplied here: the rows are sums of the parts of `allocateAd`.
     */
    async adsMoney(q: AdsMoneyQuery, label?: string): Promise<AdsMoneyRows> {
      if (!ADS_MONEY_GRAINS.includes(q.grain)) throw new ValidationError(`Unknown grain "${String(q.grain)}"`);
      for (const x of [q.from, q.to]) if (x) assertMonth(x);
      const asked = q.isrcs ? [...new Set(q.isrcs.map((i) => assertIsrc(i)))].sort() : undefined;
      if (asked && asked.length > 1000) throw new ValidationError('isrcs: at most 1000 ISRCs');
      if (label) await assertOwnLabel(label);
      const records = await ads.list({
        active: true,
        ...(asked ? { isrcs: asked } : {}),
        ...(q.from ? { from: q.from } : {}),
        ...(q.to ? { to: q.to } : {}),
        ...(label ? { labelId: label } : {}),
      });
      const calculatedAt = nowIso();
      const empty: AdsMoneyRows = { rows: [], totals: { spend: ZERO, charged: ZERO, unrecovered: ZERO, noOwnerCharged: ZERO }, calculatedAt };
      if (asked?.length === 0 || records.length === 0) return empty;
      const isrcs = isrcsOf(records);
      const calc = await timed('calculate', () => calculate(scoped(modules, { isrcs, publishingLines: false })));
      const ids = new Set(records.map((r) => r.id));
      const results = calc.ads.filter((r) => ids.has(r.adId));
      const canon = (id: string) => calc.artistIndex.get(id)?.id ?? id;
      const only = q.artistIds ? new Set(q.artistIds.map(canon)) : undefined;
      const keep = (artistId: string | null) => only === undefined || (artistId !== null && only.has(artistId));
      const atoms = atomsOf(results).filter((a) => keep(a.artistId));
      const money = atoms.filter((a) => !a.outside);
      const totals = {
        spend: sum(money.map((a) => a.part)),
        charged: sum(money.map((a) => a.charged)),
        unrecovered: sum(money.map((a) => a.unrecovered)),
        noOwnerCharged: sum(money.filter((a) => a.noOwner).map((a) => a.charged)),
      };
      const withPieces = q.grain === 'bearer' || q.grain === 'artist,isrc,month';
      const v = withPieces ? await viewing(calc, isrcs) : undefined;
      const pieces = new Map<string, Piece[]>();
      if (v)
        for (const r of results)
          pieces.set(
            r.adId,
            v.pieces(r).map((x) => ({ ...x, bearer: { ...x.bearer, name: v.bearerName(x.bearer) } })),
          );
      const name = (id: string | null) => (id === null ? null : (calc.artistIndex.get(id)?.pseudonym ?? id));

      if (q.grain === 'bearer') {
        const acc = new Map<string, { bearer: NamedBearer; unrecovered: Decimal; byCause: Record<AdPieceCause, Decimal> }>();
        for (const r of results)
          for (const p of pieces.get(r.adId) ?? []) {
            if (!keep(p.artistId)) continue;
            const k = `${p.bearer.kind}|${p.bearer.id}`;
            let row = acc.get(k);
            if (!row) acc.set(k, (row = { bearer: p.bearer, unrecovered: ZERO, byCause: { term: ZERO, bought: ZERO, no_split: ZERO, no_artist: ZERO } }));
            row.unrecovered = row.unrecovered.add(p.amount);
            row.byCause[p.cause] = row.byCause[p.cause].add(p.amount);
          }
        const rows = [...acc.values()].sort(
          (a, b) => cmpText(a.bearer.kind, b.bearer.kind) || (a.bearer.name ?? '').localeCompare(b.bearer.name ?? '') || cmpText(a.bearer.id, b.bearer.id),
        );
        return { rows, totals, calculatedAt };
      }

      const byArtist = q.grain.startsWith('artist');
      const withIsrc = q.grain.includes('isrc');
      const withMonth = q.grain.includes('month');
      const used = atoms.filter((a) => !a.outside || q.grain === 'artist,isrc,month');
      type Acc = { key: string; first: Atom; atoms: Atom[] };
      const groups = new Map<string, Acc>();
      for (const a of used) {
        const key = [byArtist ? (a.artistId ?? '') : '', withIsrc ? a.isrc : '', withMonth ? a.month : ''].join('|');
        const g = groups.get(key);
        if (g) g.atoms.push(a);
        else groups.set(key, { key, first: a, atoms: [a] });
      }
      const rows = [...groups.values()].map(({ first, atoms: xs }): AdsMoneyRow => {
        const base = {
          ...(withIsrc ? { isrc: first.isrc } : {}),
          ...(withMonth ? { month: first.month } : {}),
          spend: sum(xs.map((a) => a.part)),
          charged: sum(xs.map((a) => a.charged)),
          unrecovered: sum(xs.map((a) => a.unrecovered)),
        };
        if (!byArtist) return base;
        const artist = {
          artistId: first.artistId,
          pseudonym: name(first.artistId),
          ...base,
          part: base.spend,
          bought: sum(xs.map((a) => a.bought)),
          noOwner: first.noOwner,
        };
        if (q.grain !== 'artist,isrc,month') return artist;
        const term = first.termId ? v?.termById(first.termId) : undefined;
        // the pieces of this pseudonym (null: the expenses without parts) of the expenses of the row, by cause and bearer
        const own = new Map<string, Piece>();
        for (const adId of new Set(xs.map((a) => a.adId)))
          for (const p of pieces.get(adId) ?? []) {
            if (p.artistId !== first.artistId) continue;
            const k = `${p.cause}|${p.bearer.kind}|${p.bearer.id}`;
            const cur = own.get(k);
            own.set(k, cur ? { ...cur, amount: cur.amount.add(p.amount) } : p);
          }
        return {
          ...artist,
          share: first.share,
          percent: first.percent,
          source: first.source,
          termId: first.termId,
          termComment: term ? term.comment : null,
          pieces: [...own.values()].map((p) => ({ amount: p.amount, cause: p.cause, bearer: p.bearer })),
        };
      });
      rows.sort((a, b) => {
        if (byArtist) {
          const na = a.pseudonym ?? null;
          const nb = b.pseudonym ?? null;
          if (na === null || nb === null) {
            if (na !== nb) return na === null ? 1 : -1;
          } else {
            const c = na.localeCompare(nb) || cmpText(a.artistId ?? '', b.artistId ?? '');
            if (c !== 0) return c;
          }
        }
        return cmpText(a.isrc ?? '', b.isrc ?? '') || cmpText(a.month ?? '', b.month ?? '');
      });
      return { rows, totals, calculatedAt };
    },

    // ---- the no-recoup rules (D-340, D-342): read by the money only through `calculate()` ----

    /** `GET /ads/recoup-terms`: the rules by ISRC, pseudonym and start, one page. */
    async listRecoupTerms(f: { artistId?: string; isrc?: string; at?: string; bearerSublabelId?: string; includeCancelled?: boolean; limit?: number; offset?: number } = {}) {
      const all = (
        await ads.listTerms({
          ...(f.artistId ? { artistId: f.artistId } : {}),
          ...(f.isrc ? { isrc: f.isrc } : {}),
          ...(f.at ? { at: f.at } : {}),
          ...(f.bearerSublabelId ? { bearerSublabelId: f.bearerSublabelId } : {}),
          ...(f.includeCancelled ? { includeCancelled: true } : {}),
        })
      ).sort((a, b) => cmpText(a.isrc, b.isrc) || cmpText(a.artistId, b.artistId) || cmpText(a.validFrom, b.validFrom) || cmpText(a.id, b.id));
      const limit = f.limit ?? CATALOG_PAGE;
      const offset = f.offset ?? 0;
      return { items: all.slice(offset, offset + limit), total: all.length, limit, offset };
    },

    /**
     * `POST /ads/recoup-terms/preview` (D-342): the class of every action (`classifyTerms`, each seeing the earlier
     * ones), the hints of a `set` (in which months its pseudonym is not a bearing row of the split: not in it, MC,
     * label row, share 0, seller of the whole share — from probes of 1 laid on every month of its period, the very rule
     * of `allocateAd`), and per pseudonym × ISRC × month of an expense the charge before and after, from two
     * calculations over the ISRCs of the actions with the live and the draft rules. Nothing is written.
     */
    async previewRecoupTerms(items: RecoupTermAction[]) {
      await checkTermReferences(items);
      const plan = await db.snapshot(() => ads.classifyTerms(items));
      const isrcs = [...new Set(plan.flatMap((r) => (r.isrc ? [r.isrc] : [])))].sort();
      const now = nowIso();
      const live = await liveTerms(isrcs);
      const draft = termsAfter(live, plan, now);
      const expenses = isrcs.length > 0 ? await ads.list({ isrcs, active: true }) : [];
      // the probes: an expense of 1 on every month of the period of a set action (open: up to now)
      const thisMonth = now.slice(0, 7);
      const probes: AdExpense[] = [];
      const probeOf = new Map<string, { index: number; month: string }>();
      for (const r of plan) {
        if (r.action !== 'set' || r.class === 'error' || !r.isrc || !r.validFrom) continue;
        let m = r.validFrom.slice(0, 7);
        const last = r.validTo ? monthBefore(r.validTo) : m > thisMonth ? m : thisMonth;
        for (let n = 0; m <= last && n < MAX_PROBE_MONTHS; n += 1, m = nextMonthStart(m).slice(0, 7)) {
          const id = `probe:${r.index}:${m}`;
          probeOf.set(id, { index: r.index, month: m });
          probes.push({ id, isrc: r.isrc, month: m, amount: '1', labelId: '', bookId: '', comment: '', createdAt: now, active: true, deactivatedReason: null });
        }
      }
      const before = isrcs.length > 0 ? await timed('calculate before', () => calculate(draftModules(isrcs, expenses, live))) : undefined;
      const after = isrcs.length > 0 ? await timed('calculate after', () => calculate(draftModules(isrcs, [...expenses, ...probes], draft))) : undefined;
      // the hints: per action the months of each code
      const hints = new Map<number, Map<TermWarningCode, string[]>>();
      for (const r of after?.ads ?? []) {
        const probe = probeOf.get(r.adId);
        if (!probe) continue;
        const row = plan[probe.index] as RecoupTermPlanRow;
        const canon = (id: string) => after?.artistIndex.get(id)?.id ?? id;
        const artistId = canon(row.artistId as string);
        let code: TermWarningCode | undefined;
        const part = r.parts.find((p) => p.artistId === artistId);
        const out = r.outside.find((o) => o.artistId === artistId);
        if (part) code = part.bought.gte(part.amount) && part.amount.gt(0) ? 'bought_whole' : undefined;
        else if (out) code = out.source === 'mc' ? 'mc_row' : out.source;
        else code = 'not_in_split';
        if (!code) continue;
        let byCode = hints.get(probe.index);
        if (!byCode) hints.set(probe.index, (byCode = new Map()));
        byCode.set(code, [...(byCode.get(code) ?? []), probe.month]);
      }
      const names = after?.artistIndex ?? before?.artistIndex;
      const pseudonym = (id: string | null) => (id === null ? null : (names?.get(id)?.pseudonym ?? id));
      const rows = plan.map((r) => ({
        ...r,
        pseudonym: pseudonym(r.artistId),
        warnings: [...(hints.get(r.index) ?? new Map<TermWarningCode, string[]>()).entries()].map(([code, months]) => {
          const sorted = [...months].sort();
          return { code, firstMonth: sorted[0] as string, lastMonth: sorted.at(-1) as string, months: sorted.length };
        }),
      }));
      const was = before ? chargedByKey(before) : new Map<string, Decimal>();
      const will = after ? chargedByKey(after) : new Map<string, Decimal>();
      const changes = [...new Set([...was.keys(), ...will.keys()])]
        .map((k) => {
          const [artistId, isrc, month] = k.split('|') as [string, string, string];
          const b = was.get(k) ?? ZERO;
          const a = will.get(k) ?? ZERO;
          return { artistId, pseudonym: pseudonym(artistId) as string, isrc, month, before: b, after: a, positionChange: b.sub(a) };
        })
        .filter((c) => !c.positionChange.isZero())
        .sort((x, y) => x.pseudonym.localeCompare(y.pseudonym) || cmpText(x.artistId, y.artistId) || cmpText(x.isrc, y.isrc) || cmpText(x.month, y.month));
      const count = (c: RecoupTermClass) => plan.filter((r) => r.class === c).length;
      return {
        rows,
        changes,
        totals: {
          new: count('new'),
          replaces: count('replaces'),
          unchanged: count('unchanged'),
          overlap: count('overlap'),
          closes: count('closes'),
          cancels: count('cancels'),
          error: count('error'),
          before: sum(changes.map((c) => c.before)),
          after: sum(changes.map((c) => c.after)),
          positionChange: sum(changes.map((c) => c.positionChange)),
        },
        calculatedAt: now,
      };
    },

    /**
     * `POST /ads/recoup-terms/apply` (D-342): the classification repeated in one transaction; a class other than the one
     * the operator saw (`expected`) is 409 `recoup_terms_changed` (`details.rows`: preview again); an overlap is 409
     * `recoup_term_overlap`, an error row 400 `terms_invalid` (`writeTerms`). All or nothing.
     */
    async applyRecoupTerms(items: RecoupTermAction[], expected: readonly RecoupTermClass[], operator: string) {
      return db.transaction(async () => {
        await checkTermReferences(items);
        const plan = await ads.classifyTerms(items);
        const changed = plan.length !== expected.length || plan.some((r, i) => r.class !== expected[i]);
        if (changed)
          throw new ConflictError('The rules changed since the preview: preview again', 'recoup_terms_changed', {
            rows: plan.map((r, i) => ({ index: r.index, expected: expected[i] ?? null, class: r.class, termId: r.termId })),
          });
        return ads.writeTerms(plan, operator);
      });
    },

    /** `PATCH /ads/recoup-terms/:id`: the comment, the only change of a rule that does not touch money. */
    async updateRecoupTermComment(id: string, comment: string) {
      return ads.updateTermComment(id, comment);
    },
  };
}
