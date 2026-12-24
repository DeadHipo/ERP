import { Decimal, picoToDecimal, ZERO } from '../shared/money';
import { quarterEndMonth } from '../shared/dates';
import type { OwnersService } from '../modules/owners';
import type { LabelsService } from '../modules/labels';
import type { SplitsService } from '../modules/splits';
import type { ActiveFile, SourcesService } from '../modules/sources';
import type { PublishingSource } from './publishing-source';
import type { AdExpense, AdsService, RecoupTerm } from '../modules/ads';
import type { Db } from '../shared/pg-db';
import { timed, timedStep, timedSync } from '../shared/timing';
import {
  allocateLine,
  allocateUnit,
  buyoutIndex,
  MASTER_LAYERS,
  type BuyoutRegistryItem,
  type Allocation,
  type Category,
  type CReason,
  type LabelShareCategory,
  type LayerContext,
  type NamedLayer,
  type PublishingContext,
  type PublishingLine,
  type PublishingTerm,
  type PublishingWriter,
  type Shortfall,
  type UnitAllocation,
  type UnitState,
} from './layers';
import { cItems, type CItem } from './queue';
import { pubInPeriod, unitInPeriod, type PeriodFilter } from './period';
import { adPositionsByOwner, allocateAd, recoupTermIndex, type AdPosition, type AdResult } from './ads';

export type { CReason, Category };

/**
 * The allocation loop is synchronous (seconds on the real data); every this many units it lets the event loop run
 * (`setImmediate`) so a cheap request is not stuck behind a recalculation. 0 = never (D-142 measurement).
 */
export const YIELD_EVERY_UNITS = 50_000;

/** One allocation of a unit (10 §3): recipient pseudonym, layer, rule, document, amount, category. */
export type MasterAllocation = Allocation;

export interface UnitResult {
  account: string;
  isrc: string;
  upc: string;
  reportingMonth: string;
  salesMonth: string;
  labelName: string;
  net: Decimal;
  status: UnitState['status'];
  /** Our label of record (null for an unmapped label string): decides the sublabel rule and «ours / label_unmapped». */
  ourLabelId: string | null;
  ourLabelName: string | null;
  /** The book of the unit's money: the own label its file was loaded under (D-169); null = a file without a label ('?'). */
  bookLabelId: string | null;
  bookLabelName: string | null;
  /** The book of the unit's money (D-425): the book its file was loaded into; null = a file without a label ('?'). */
  bookId: string | null;
  bookName: string | null;
  /** The sublabel of the label string and the rule in force at the report month (signals only, no amount). */
  /** What remains of the net after every allocation (the layer state, D-127). */
  labelShare: Decimal;
  labelShareCategory: LabelShareCategory;
  /** labelShare when it is ours, else 0 (it is C for its category). */
  ours: Decimal;
  allocations: MasterAllocation[];
  shortfalls: Shortfall[];
  /** The state after every layer: only for the units of a traced ISRC (explainTrack). */
  layers?: UnitAllocation['states'];
}

export interface PublishingResult {
  period: string;
  reportMonth: string;
  writerName: string;
  ownerId: string | null;
  workTitle: string;
  payable: Decimal;
  percent: Decimal;
  authorAmount: Decimal;
  labelAmount: Decimal;
  category: Category;
  reason: CReason | null;
  /** The book of the line (D-169): the label of its statement; null = without a label ('?'). */
  labelId: string | null;
  /** The book of the line (D-425): the book of its statement; null = without a label ('?'). */
  bookId: string | null;
  /** D-280: the pseudonym of the owner the line lands on (from the publishing source); null = the owner's own position. */
  artistId: string | null;
}

export interface Calculation {
  units: UnitResult[];
  /** The Believe files these units were read from, exactly (stored with a payout). */
  believeFiles: ActiveFile[];
  publishing: PublishingResult[];
  artistIndex: Awaited<ReturnType<OwnersService['artistIndex']>>;
  confirmedOwners: Set<string>;
  /**
   * The owners confirmed under an own label: an approved contract whose document has that label or none (D-169). Read
   * in the same snapshot; the layers keep `confirmedOwners` (any label).
   */
  confirmedOwnersUnder: (labelId: string) => Set<string>;
  documentStatus: (id: string | null | undefined) => 'approved' | 'not_approved' | 'not_attached' | 'missing';
  documentKind: (id: string | null | undefined) => string | undefined;
  /** The name of a label by id (the books of the balance are named, D-168). */
  labelName: (id: string) => string | undefined;
  /** The name of a book, its label and the books of a label, the main one first (D-425). */
  bookName: (id: string) => string | undefined;
  labelOfBook: (id: string) => string | undefined;
  booksOf: (labelId: string) => { id: string; name: string; isMain: boolean }[];
  /** Every own label (id, name). */
  ownLabels: { id: string; name: string }[];
  /** Every active advertising expense with who bears it (D-155, D-156). */
  ads: AdResult[];
  /** The debt positions the expenses make, by owner (artists' parts and sublabels' unrecovered parts). */
  adPositions: Map<string, AdPosition[]>;
}

export interface CalculateOptions {
  /** The layer list (tests pass a broken one to prove that reconcile() shows a lost amount). */
  layers?: readonly NamedLayer[];
  /** Keep the state after every layer for the units of this ISRC (explainTrack). */
  traceIsrc?: string;
}

export interface Modules {
  /** The PostgreSQL database of the modules: the calculation reads them in one snapshot. */
  db: Db;
  owners: OwnersService;
  splits: SplitsService;
  labels: LabelsService;
  sources: SourcesService;
  publishing: PublishingSource;
  /** Advertising expenses (D-156). */
  ads: AdsService;
  /**
   * The registry of master buyouts (D-321): its live items, read in the one snapshot and handed to the layers as the
   * pure `buyoutsAt` (the layer `buyout` and the advertising, section C of the buyouts SPEC). The dry run of the
   * transfer passes items as data here (`modules.buyoutItems`, `facade/modules.ts`).
   */
  buyouts: { activeItems(): Promise<readonly BuyoutRegistryItem[]> };
  /**
   * The no-recoup rules of advertising (D-340): the live terms, read in the one snapshot with the expenses and handed
   * to `allocateAd` as the pure `termAt`. The previews pass draft terms here (as `modules.buyoutItems`).
   */
  adTerms: { activeTerms(): Promise<readonly RecoupTerm[]> };
}

/**
 * Full recalculation from scratch over all loaded data: no stored accruals, no caches.
 * The sources (PostgreSQL + ClickHouse) are read first, as one snapshot of the loaded files; then every other module is
 * read in one read-only REPEATABLE READ transaction (db.snapshot), so all totals come from one consistent version of
 * the data (D-012, D-121).
 */
export async function calculate(
  m: Modules,
  extraDocumentIds: string[] = [],
  opts: CalculateOptions = {},
): Promise<Calculation> {
  const snapshot = await timed('sources.snapshot', () => m.sources.snapshot());
  const {
    artistIndex,
    confirmedOwners,
    confirmedContracts,
    labelOwners,
    knownPairs,
    splitIndex,
    labelIndex,
    docs,
    pubData,
    resolveOwner,
    adExpenses,
    adTerms,
    buyoutsAt,
  } = await timed('pg snapshot: reference data', () =>
    m.db.snapshot(async () => {
      const artistIndex = await timed('owners.artistIndex', () => m.owners.artistIndex());
      const confirmedOwners = await timed('owners.confirmedOwnerIds', () => m.owners.confirmedOwnerIds());
      const confirmedContracts = await timed('owners.confirmedContracts', () => m.owners.confirmedContracts());
      // Publishing is never accrued to a label (08, decision 7): a writer resolved to a label owner counts as unmapped.
      const labelOwners = new Set(
        (await timed('owners.listOwners', () => m.owners.listOwners()))
          .filter((o) => o.kind === 'label')
          .map((o) => o.id),
      );
      const knownPairs = await timed('owners.knownPairs', () => m.owners.knownPairs());
      const splitIndex = await timed('splits.index', () => m.splits.index());
      const labelIndex = await timed('labels.index', () => m.labels.index());
      const pubData = await timed(
        'publishing.snapshotForCalculation',
        () => m.publishing.snapshotForCalculation(),
        (r) => `${r.lines.length} lines`,
      );
      const terms = pubData.terms;
      const docIds = [
        ...splitIndex.documentIds(),
        ...terms.map((t) => t.documentId).filter((x): x is string => !!x),
        ...extraDocumentIds,
      ];
      const docs = await timed('owners.documentInfo', () => m.owners.documentInfo(docIds));
      const resolveOwner = await m.owners.ownerResolver();
      const adExpenses: AdExpense[] = await timed('ads.list', () => m.ads.list({ active: true }));
      // the no-recoup rules (D-340) only matter when there is an expense
      const adTerms = adExpenses.length > 0 ? await timed('adTerms.activeTerms', () => m.adTerms.activeTerms()) : [];
      // the buyout registry (section C): which items act is decided by their deal's document, read here
      const buyoutItems = await timed('buyouts.activeItems', () => m.buyouts.activeItems());
      const buyoutDocIds = [...new Set(buyoutItems.flatMap((i) => (i.documentId ? [i.documentId] : [])))];
      const buyoutDocs = buyoutDocIds.length > 0 ? await m.owners.documentInfo(buyoutDocIds) : new Map<string, { status: string; kind: string }>();
      const buyoutsAt = buyoutIndex(buyoutItems, (id) => buyoutDocs.get(id));
      return {
        buyoutsAt,
        adExpenses,
        adTerms,
        artistIndex,
        confirmedOwners,
        confirmedContracts,
        labelOwners,
        knownPairs,
        splitIndex,
        labelIndex,
        docs,
        pubData,
        resolveOwner,
      };
    }),
  );
  const documentStatus = (id: string | null | undefined) =>
    id ? (docs.get(id)?.status ?? 'missing') : 'missing';
  const documentKind = (id: string | null | undefined) => (id ? docs.get(id)?.kind : undefined);

  // The pure context of the layers: plain functions over this one snapshot (10 §3).
  const ctx: LayerContext = {
    labelOf: (s) => labelIndex.labelOf(s),
    labelName: (id) => labelIndex.labelName(id),
    knownPairs,
    splitAt: (isrc, date) => splitIndex.at(isrc, date),
    participationsAt: (isrc, date) => splitIndex.participationsAt(isrc, date),
    artistIndex,
    documentStatus,
    documentKind,
    confirmedOwners,
    buyoutsAt,
  };
  const layers = opts.layers ?? MASTER_LAYERS;

  const units: UnitResult[] = [];
  const endUnits = timedStep('allocate units (layers, JS)');
  let done = 0;
  for (const u of snapshot.units) {
    if (YIELD_EVERY_UNITS > 0 && ++done % YIELD_EVERY_UNITS === 0)
      await new Promise<void>((resolve) => setImmediate(resolve));
    const { state, states } = allocateUnit(
      {
        account: u.account,
        isrc: u.isrc,
        upc: u.upc,
        reportingMonth: u.reportingMonth,
        salesMonth: u.salesMonth,
        labelName: u.labelName,
        net: picoToDecimal(u.netPico),
      },
      ctx,
      layers,
    );
    units.push({
      ...state.unit,
      status: state.status,
      ourLabelId: state.ourLabelId,
      ourLabelName: state.ourLabelName,
      bookLabelId: u.labelId,
      bookLabelName: u.labelId === null ? null : (labelIndex.labelName(u.labelId) ?? null),
      bookId: u.bookId,
      bookName: u.bookId === null ? null : (labelIndex.bookName(u.bookId) ?? null),
      labelShare: state.labelShare,
      labelShareCategory: state.labelShareCategory,
      ours: state.labelShareCategory === 'ours' ? state.labelShare : ZERO,
      allocations: state.rows,
      shortfalls: state.shortfalls,
      ...(opts.traceIsrc !== undefined && u.isrc === opts.traceIsrc ? { layers: states } : {}),
    });
  }
  endUnits(`${units.length} units`);

  // The publishing layers (10 §4) over the B17 lines of the same snapshot. Owner resolution is memoised.
  const memo = new Map<string, string>();
  const pubCtx: PublishingContext = {
    writers: new Map<string, PublishingWriter>(pubData.writers.map((w) => [w.writerNorm, w])),
    terms: pubData.terms as PublishingTerm[],
    resolveOwner: (id) => {
      let r = memo.get(id);
      if (r === undefined) memo.set(id, (r = resolveOwner(id)));
      return r;
    },
    labelOwners,
    confirmedOwners,
    documentStatus,
  };
  const publishing: PublishingResult[] = timedSync('publishing results (layers, JS)', () =>
    pubData.lines.flatMap((l) => {
      const line: PublishingLine = {
        period: l.period,
        reportMonth: quarterEndMonth(l.period),
        writerNorm: l.writerNorm,
        writerName: l.writerName,
        workTitle: l.workTitle,
        operationType: l.operationType,
        payable: picoToDecimal(l.payablePico),
      };
      return allocateLine(line, pubCtx).parts.map((p): PublishingResult => ({
        period: line.period,
        reportMonth: line.reportMonth,
        writerName: p.writerName,
        ownerId: p.ownerId,
        workTitle: line.workTitle,
        payable: p.payable,
        percent: p.percent,
        authorAmount: p.authorAmount,
        labelAmount: p.labelAmount,
        category: p.category,
        reason: p.reason,
        labelId: l.labelId,
        bookId: l.bookId ?? null,
        artistId: l.artistId ?? null,
      }));
    }),
  );

  // Advertising (D-155, D-156): the label string of an ISRC at a month is the one of its line that month (the largest
  // net if several), else of the nearest earlier month, else of the earliest later one. It decides the sublabel rule
  // only; the payer is the record's label (D-169, R9). The book of the ISRC's income at the month (information, the
  // signal `adOutsideBook`) takes the same nearest month; of several books that month the larger net, a tie: by name.
  const ads = timedSync('ads (JS)', () => {
    if (adExpenses.length === 0) return [];
    const byIsrc = new Map<string, Map<string, { label: string; net: Decimal; books: Map<string | null, Decimal> }>>();
    for (const u of units) {
      let months = byIsrc.get(u.isrc);
      if (!months) byIsrc.set(u.isrc, (months = new Map()));
      const cur = months.get(u.reportingMonth);
      if (!cur) months.set(u.reportingMonth, { label: u.labelName, net: u.net, books: new Map([[u.bookLabelId, u.net]]) });
      else {
        if (u.net.abs().gt(cur.net.abs())) Object.assign(cur, { label: u.labelName, net: u.net });
        cur.books.set(u.bookLabelId, (cur.books.get(u.bookLabelId) ?? ZERO).add(u.net));
      }
    }
    const atMonth = (isrc: string, month: string) => {
      const months = byIsrc.get(isrc);
      if (!months) return undefined;
      const exact = months.get(month);
      if (exact) return exact;
      const keys = [...months.keys()].sort();
      const earlier = keys.filter((k) => k < month).pop();
      return months.get(earlier ?? (keys[0] as string));
    };
    const labelStringOf = (isrc: string, month: string) => atMonth(isrc, month)?.label;
    const bookName = (id: string | null) => (id === null ? '?' : (labelIndex.labelName(id) ?? id));
    const bookOf = (isrc: string, month: string) => {
      const m = atMonth(isrc, month);
      if (!m) return undefined;
      let best: { id: string | null; net: Decimal } | undefined;
      for (const [id, net] of m.books) {
        const c = best ? net.cmp(best.net) : 1;
        if (!best || c > 0 || (c === 0 && bookName(id).localeCompare(bookName(best.id)) < 0)) best = { id, net };
      }
      return best?.id;
    };
    const termAt = recoupTermIndex(adTerms);
    return adExpenses.map((ad) =>
      allocateAd(ad, {
        termAt,
        splitAt: ctx.splitAt,
        labelOf: ctx.labelOf,
        labelName: ctx.labelName,
        artistIndex,
        labelOwners,
        labelStringOf,
        bookOf,
        buyoutsAt,
      }),
    );
  });

  return {
    units,
    believeFiles: snapshot.files,
    publishing,
    artistIndex,
    confirmedOwners,
    confirmedOwnersUnder: confirmedUnder(confirmedContracts),
    documentStatus,
    documentKind,
    labelName: (id) => labelIndex.labelName(id),
    bookName: (id) => labelIndex.bookName(id),
    labelOfBook: (id) => labelIndex.labelOfBook(id),
    booksOf: (id) => labelIndex.booksOf(id),
    ownLabels: labelIndex.ownLabels(),
    ads,
    adPositions: adPositionsByOwner(ads),
  };
}

/** "Confirmed under L" from the approved contracts with their document's label; memoised per label. */
function confirmedUnder(contracts: { ownerId: string; labelId: string | null }[]) {
  const memo = new Map<string, Set<string>>();
  return (labelId: string): Set<string> => {
    let set = memo.get(labelId);
    if (!set) {
      set = new Set(contracts.filter((c) => c.labelId === null || c.labelId === labelId).map((c) => c.ownerId));
      memo.set(labelId, set);
    }
    return set;
  };
}

export { unitInPeriod, pubInPeriod, type DateBasis, type PeriodFilter } from './period';

export interface Reconciliation {
  source: 'believe' | 'b17';
  /** Believe account of the files (B17: 'b17'). */
  account: string;
  month: string;
  A_received: Decimal;
  B_notOurs: Decimal;
  C_waiting: Decimal;
  C_breakdown: Partial<Record<CReason, Decimal>>;
  /** Σ of the units' label share where it is ours (the layer state, not A − B − C). */
  ourShare: Decimal;
  /** ourShare per our label of record (by name). */
  ourShareByLabel: Record<string, Decimal>;
  /** The part of ourShare that comes from units without a split. */
  ourShareNoSplit: Decimal;
  /** A − B − C − ourShare: must be 0; anything else means a layer lost or created money. */
  discrepancy: Decimal;
  /**
   * The row per book (by name, '?' = without a label), D-168, D-169: a Believe row is the book of its files' label (one
   * key), a B17 row the label of its statements. Σ over the books = the row.
   */
  byLabel: Record<string, { A_received: Decimal; B_notOurs: Decimal; C_waiting: Decimal; ourShare: Decimal; ourShareNoSplit: Decimal }>;
}

/** Completeness check per source, account and month: A received = B not ours + C waiting + our share. */
export function reconcile(calc: Calculation, f: PeriodFilter = {}): Reconciliation[] {
  const rows = new Map<string, Reconciliation>();
  const row = (source: 'believe' | 'b17', account: string, month: string) => {
    const k = `${source}|${account}|${month}`;
    let r = rows.get(k);
    if (!r) {
      r = {
        source,
        account,
        month,
        A_received: ZERO,
        B_notOurs: ZERO,
        C_waiting: ZERO,
        C_breakdown: {},
        ourShare: ZERO,
        ourShareByLabel: {},
        ourShareNoSplit: ZERO,
        discrepancy: ZERO,
        byLabel: {},
      };
      rows.set(k, r);
    }
    return r;
  };
  const book = (r: Reconciliation, label: string) =>
    (r.byLabel[label] ??= { A_received: ZERO, B_notOurs: ZERO, C_waiting: ZERO, ourShare: ZERO, ourShareNoSplit: ZERO });
  const addC = (r: Reconciliation, label: string, reason: CReason, v: Decimal) => {
    r.C_waiting = r.C_waiting.add(v);
    r.C_breakdown[reason] = (r.C_breakdown[reason] ?? ZERO).add(v);
    const b = book(r, label);
    b.C_waiting = b.C_waiting.add(v);
  };
  const bookOf = (it: CItem): string =>
    (it.unit
      ? it.unit.bookName
      : it.pub && it.pub.bookId !== null
        ? calc.bookName(it.pub.bookId)
        : undefined) ?? '?';
  for (const u of calc.units) {
    if (!unitInPeriod(u, f)) continue;
    const r = row('believe', u.account, (f.basis ?? 'report') === 'sales' ? u.salesMonth : u.reportingMonth);
    const b = book(r, u.bookName ?? '?');
    r.A_received = r.A_received.add(u.net);
    b.A_received = b.A_received.add(u.net);
    for (const a of u.allocations) {
      if (a.category === 'B') {
        r.B_notOurs = r.B_notOurs.add(a.amount);
        b.B_notOurs = b.B_notOurs.add(a.amount);
      }
    }
    if (u.labelShareCategory === 'ours') {
      r.ourShare = r.ourShare.add(u.labelShare);
      b.ourShare = b.ourShare.add(u.labelShare);
      const label = u.ourLabelName ?? '?';
      r.ourShareByLabel[label] = (r.ourShareByLabel[label] ?? ZERO).add(u.labelShare);
    }
    // the label share of a unit without a split: C `no_split` since D-175 (the column stays as the no-split part)
    if (u.labelShareCategory === 'no_split') {
      r.ourShareNoSplit = r.ourShareNoSplit.add(u.labelShare);
      b.ourShareNoSplit = b.ourShareNoSplit.add(u.labelShare);
    }
  }
  for (const p of calc.publishing) {
    if (!pubInPeriod(p, f)) continue;
    const r = row('b17', 'b17', p.reportMonth);
    const b = book(r, (p.bookId === null ? undefined : calc.bookName(p.bookId)) ?? '?');
    r.A_received = r.A_received.add(p.payable);
    b.A_received = b.A_received.add(p.payable);
    if (p.ownerId && p.category === 'B') {
      r.B_notOurs = r.B_notOurs.add(p.authorAmount);
      b.B_notOurs = b.B_notOurs.add(p.authorAmount);
    }
    r.ourShare = r.ourShare.add(p.labelAmount);
    b.ourShare = b.ourShare.add(p.labelAmount);
  }
  // the C side: the very items the queue groups (queue.ts), so the two cannot drift
  for (const it of cItems(calc, f)) addC(row(it.source, it.account, it.month), bookOf(it), it.reason, it.amount);
  for (const r of rows.values())
    r.discrepancy = r.A_received.sub(r.B_notOurs).sub(r.C_waiting).sub(r.ourShare);
  return [...rows.values()].sort((a, b) =>
    a.month !== b.month
      ? a.month < b.month
        ? -1
        : 1
      : a.source !== b.source
        ? a.source < b.source
          ? -1
          : 1
        : a.account < b.account
          ? -1
          : a.account > b.account
            ? 1
            : 0,
  );
}

export { Decimal };
