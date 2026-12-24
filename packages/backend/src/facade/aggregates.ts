import { Decimal, ZERO } from '../shared/money';
import { NotFoundError, ValidationError } from '../shared/errors';
import { assertIsrc } from '../shared/identifiers';
import { assertMonth } from '../shared/dates';
import type { CReason } from '@erp/shared/api-responses';
import { calculate, type Calculation, type UnitResult } from './calculation';
import { scoped } from './scope';
import { nameMaps as namesOfPairs, registryByUpc as registryRowsByUpc } from './tracks';
import { ownersReach } from './owner-scope';
import { artistsByIsrc, unionArtists, type ArtistIndex } from './track-artists';
import { metaLookup } from './track-meta-lite';
import { catalogTitleOf } from './tracks';
import { baseTitleOf, displayTitleOf } from '@erp/shared/track-title';

/**
 * The owner id list of `GET /owners/payables?ids=` (comma-separated). At most 200: UUIDs are long and the request line
 * must stay under the 16 KiB header limit of Node (a grid page of 500 asks in chunks).
 */
export const MAX_IDS_PER_REQUEST = 200;
export function parseIdList(raw: string): Set<string> {
  const list = raw.split(',').map((x) => x.trim()).filter((x) => x !== '');
  if (list.length > MAX_IDS_PER_REQUEST) throw new ValidationError(`ids: at most ${MAX_IDS_PER_REQUEST} ids per request`);
  return new Set(list);
}

/** The ISRC list of `GET /tracks/summary?isrcs=` (comma-separated, at most 500: the largest grid page). */
export function parseIsrcList(raw: string): string[] {
  const list = raw.split(',').map((x) => x.trim()).filter((x) => x !== '');
  if (list.length > 500) throw new ValidationError('isrcs: at most 500 ISRCs per request');
  return [...new Set(list.map(assertIsrc))].sort();
}
import { ownerBalance, ownerIndex } from './balance';
import { admissionIndex, admissionOf, contractThresholds } from './admission';
import { cItems } from './queue';
import type { FacadeContext, PayoutArea } from './context';
import { cutCalculation, cutFilter, cutOperations } from './as-of';
import type { splitsApi } from './splits';
import { ALL_VIEWER, labelsViewer, viewerHolds, viewerSees, type Viewer } from './viewer';

/** The page of `GET /tracks/catalog` without `limit` (D-262). */
const CATALOG_PAGE = 50;
/** The order of the shown titles (D-262): Russian collation, any case and accent alike, numbers by value. */
const TITLE_ORDER = new Intl.Collator('ru', { sensitivity: 'base', numeric: true });

// Money aggregates for the screens (D-142, 17 N4..N13): every one is a view of ONE calculation, grouped in JS.
// Nothing here decides who gets what: the numbers are sums of the layers' own allocations, and the C side is the same
// `cItems` that `reconcile()` and the queue use, so the pages cannot drift from the reconciliation.

export interface Sums {
  net: Decimal;
  B: Decimal;
  C: Decimal;
  ours: Decimal;
  cByReason: Partial<Record<CReason, Decimal>>;
}

/** B, C (by reason), ours and net of a set of units of one calculation (publishing is not part of a track). */
export function sumUnits(calc: Calculation, units: UnitResult[]): Sums {
  const s: Sums = { net: ZERO, B: ZERO, C: ZERO, ours: ZERO, cByReason: {} };
  for (const u of units) {
    s.net = s.net.add(u.net);
    s.ours = s.ours.add(u.ours);
    for (const a of u.allocations) if (a.category === 'B') s.B = s.B.add(a.amount);
  }
  for (const it of cItems({ ...calc, units, publishing: [] })) {
    s.C = s.C.add(it.amount);
    s.cByReason[it.reason] = (s.cByReason[it.reason] ?? ZERO).add(it.amount);
  }
  return s;
}

export function groupBy<T>(xs: T[], key: (x: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const x of xs) {
    const k = key(x);
    const a = m.get(k);
    if (a) a.push(x);
    else m.set(k, [x]);
  }
  return m;
}

export const sortedMonths = (units: UnitResult[]) => [...new Set(units.map((u) => u.reportingMonth))].sort();

export function aggregatesApi(ctx: FacadeContext, lists: ReturnType<typeof splitsApi>) {
  const { owners, splits, sources, settlements, modules, db, opDocIds, gateOf, labelContext, calcScoped } = ctx;
  const calcWithOps = async () => calculate(modules, await opDocIds());
  // the report names and the registry rows are the helpers of the track directory (D-245, `tracks.ts`)
  const nameMaps = (filter: { isrcs?: string[]; upcs?: string[] } = {}) => namesOfPairs(ctx, filter);
  const registryByUpc = (labelId: string | undefined, upcs?: string[]) => registryRowsByUpc(ctx, labelId, upcs);

  /**
   * The tracks without money (D-162, the first phase of P5): every ISRC that earns in the loaded files, is registered,
   * or has an interval in the label history (D-172), with its UPCs, names and whether it has a split or participations.
   * No calculation. Under a label (D-264): the ISRCs of the label's files (D-169) and those that are or ever were in its
   * catalog (any interval of the label history of the label, open or closed): a track moved to another label stays in
   * the list of the label it left. Under «Все» every ISRC. So it may hold ISRCs that `trackSummary()` does not (no units).
   */
  const catalogRows = async (f: { label?: string } = {}) => {
    // under a label (D-168): the ISRCs of the label's files (D-169) and those of any history interval of the label
    // (D-264: is or was in its catalog). A registered track without units and without an interval is «Все» only
    const lc = await labelContext(f.label);
    const { tracks, splitList, partList, artistsOf, history, labelNames } = await db.snapshot(async () => {
      const tracks = await owners.listTracks();
      const splitList = await splits.listSplits();
      const partList = await splits.listParticipations();
      const index = (await owners.artistIndex()) as ArtistIndex;
      // the catalog label now (D-172): navigation, the money of P5 stays by the files
      const history = await owners.trackLabels.list();
      const labelNames = new Map((await ctx.labels.listLabels()).map((l) => [l.id, l.name]));
      return { tracks, splitList, partList, artistsOf: artistsByIsrc({ splits: splitList, participations: partList, index }), history, labelNames };
    });
    const open = new Map(history.filter((h) => h.validTo === null).map((h) => [h.isrc, h]));
    const { attrs, byIsrc } = await nameMaps();
    const upcsOf = new Map<string, Set<string>>();
    for (const k of attrs.keys()) {
      const [isrc, upc] = k.split('|') as [string, string];
      if (isrc === '') continue;
      (upcsOf.get(isrc) ?? upcsOf.set(isrc, new Set()).get(isrc))?.add(upc);
    }
    const tracksOf = groupBy(
      tracks.filter((t) => t.isrc),
      (t) => t.isrc as string,
    );
    const withSplit = new Set(splitList.map((s) => s.isrc));
    const withParts = new Set(partList.map((p) => p.isrc));
    // every ISRC that ever had an interval of the label (D-264), and every ISRC of the history under «Все»
    const inHistory = new Set(history.filter((h) => !lc || h.labelId === lc.book.id).map((h) => h.isrc));
    const isrcs = new Set(
      [...upcsOf.keys(), ...tracksOf.keys(), ...history.map((h) => h.isrc)].filter((i) => !lc || lc.visible.isrcs.has(i) || inHistory.has(i)),
    );
    const metaOf = await metaLookup(owners, isrcs); // D-242: the track meta of each row, no money
    const titleOf = new Map<string, string | null>();
    const items = [...isrcs].sort().map((isrc) => {
      const ts = tracksOf.get(isrc) ?? [];
      const upcs = [...new Set([...(upcsOf.get(isrc) ?? []), ...ts.map((t) => t.upc).filter((x): x is string => !!x)])].sort();
      const names = upcs.map((u) => attrs.get(`${isrc}|${u}`)).find((x) => x) ?? byIsrc.get(isrc);
      // the shown title (D-262): the rule of the screen (`displayTitleOf`) over the meta, the catalog rows and the
      // title of the report pair of the directory (`nameMaps().byIsrc`), so the order is the order of what is seen
      const m = metaOf(isrc);
      titleOf.set(
        isrc,
        displayTitleOf({
          isrc,
          meta: m ? { baseTitle: baseTitleOf(m.title, m.version) } : null,
          catalogTitle: catalogTitleOf(ts),
          reportTitle: byIsrc.get(isrc)?.trackTitle || null,
        }),
      );
      return {
        isrc,
        upcs,
        title: ts[0]?.title ?? names?.trackTitle ?? '',
        artistName: names?.artistName ?? '',
        artists: artistsOf.get(isrc) ?? [],
        hasSplit: withSplit.has(isrc),
        hasParticipations: withParts.has(isrc),
        registered: ts.length > 0,
        catalogLabelId: open.get(isrc)?.labelId ?? null,
        catalogLabelName: open.has(isrc) ? (labelNames.get(open.get(isrc)?.labelId ?? '') ?? '?') : null,
        catalogFrom: open.get(isrc)?.validFrom ?? null,
        meta: metaOf(isrc),
      };
    });
    return { items, titleOf, splitList, partList, artistsOf, underLabel: lc !== null && lc !== undefined };
  };

  type CatalogItem = { isrc: string; meta: { title?: string | null } | null; artists: { pseudonym: string }[] };
  /**
   * One page of a catalog list of ISRCs (D-262, D-283): found by `q` (the ISRC without dashes and spaces, the title of
   * the track meta, a pseudonym of a split row or participation), sorted by ISRC or by the shown title (a track
   * without one last in either direction, then by ISRC) and cut by `limit` / `offset`.
   */
  const pageOfIsrcs = (
    items: readonly CatalogItem[],
    titleOf: ReadonlyMap<string, string | null>,
    f: { q?: string; sort?: 'isrc' | 'title'; dir?: 'asc' | 'desc'; limit?: number; offset?: number },
  ) => {
    const needle = (f.q ?? '').trim().toLocaleLowerCase('ru');
    const isrcNeedle = needle.replace(/[-\s]/g, '');
    const found =
      needle === ''
        ? items
        : items.filter(
            (i) =>
              (isrcNeedle !== '' && i.isrc.toLocaleLowerCase('ru').replace(/[-\s]/g, '').includes(isrcNeedle)) ||
              (i.meta?.title ?? '').toLocaleLowerCase('ru').includes(needle) ||
              i.artists.some((a) => a.pseudonym.toLocaleLowerCase('ru').includes(needle)),
          );
    const sign = f.dir === 'desc' ? -1 : 1;
    const byIsrc = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
    const isrcs = found.map((i) => i.isrc);
    if (f.sort === 'title') {
      isrcs.sort((a, b) => {
        const ta = titleOf.get(a) ?? null;
        const tb = titleOf.get(b) ?? null;
        if (ta === null || tb === null) return ta === tb ? byIsrc(a, b) : ta === null ? 1 : -1;
        return sign * TITLE_ORDER.compare(ta, tb) || byIsrc(a, b);
      });
    } else isrcs.sort((a, b) => sign * byIsrc(a, b));
    const limit = f.limit ?? CATALOG_PAGE;
    const offset = f.offset ?? 0;
    return { isrcs: isrcs.slice(offset, offset + limit), total: isrcs.length, limit, offset };
  };

  const api = {
    /**
     * The payables list (N4): one calculation, a per-owner index of the units and publishing lines, then the very
     * `ownerBalance()` per owner. `from` / `to` / `basis` shape `waitingBreakdown` only (the totals are all-time).
     */
    async ownerPayables(
      f: { from?: string; to?: string; basis?: 'report' | 'sales'; ids?: string; label?: string; book?: string; asOf?: string; area?: PayoutArea } = {},
    ) {
      // D-173: `asOf` cuts the inputs of every balance (one calculation, `as-of.ts`); `area` changes only the gate (FIX-7)
      const { asOf, area } = f;
      const period = cutFilter({ from: f.from, to: f.to, basis: f.basis }, asOf);
      // `ids` (the visible rows of P9, D-163): only these owners, from a calculation of the units of their reach;
      // under a label (D-168): the owners visible under it, each balance projected to the label's book
      const only = f.ids === undefined ? undefined : parseIdList(f.ids);
      // D-425: `book` = the money of one book of the label (a book alone names its label)
      const view = await ctx.viewOf(f.label, f.book);
      const lc = await labelContext(view?.labelId);
      const { list, ops, admission } = await db.snapshot(async () => ({
        list: (await owners.listOwners()).filter((o) => (only === undefined || only.has(o.id)) && (!lc || lc.visible.ownerIds.has(o.id))),
        ops: await settlements.listOperations({}),
        // the admission (D-176): the payee, holds and answers of every owner, the contract thresholds under the label
        admission: await admissionIndex(settlements, contractThresholds(await owners.approvedContracts(), view?.labelId)),
      }));
      const calc = cutCalculation(
        only ? await calcScoped({ isrcs: (await ownersReach(modules, list.map((o) => o.id))).isrcs }) : await calcWithOps(),
        asOf,
      );
      const index = ownerIndex(calc);
      const canon = (id: string) => calc.artistIndex.get(id)?.id ?? id;
      const opsOf = groupBy(
        cutOperations(ops, asOf).filter((o) => o.ownerId),
        (o) => o.ownerId as string,
      );
      const items = list.map((o) => {
        const b = ownerBalance(calc, o.id, opsOf.get(o.id) ?? [], period, index.get(o.id) ?? { units: [], publishing: [] }, view);
        const payouts = (opsOf.get(o.id) ?? []).filter((x) => x.active && x.kind === 'payout' && (!view || (view.bookId ? x.bookId === view.bookId : x.labelId === view.labelId)));
        const adm = admissionOf(admission.byOwner.get(o.id), { active: admission.active, thresholdCents: admission.thresholdOf(o.id), labelId: view?.labelId, bookId: view?.bookId, operations: opsOf.get(o.id) ?? [], canon });
        const lastOf = (xs: typeof payouts) => xs.reduce<string | null>((m, x) => (m === null || x.date > m ? x.date : m), null);
        return {
          ownerId: o.id,
          name: o.name,
          kind: o.kind,
          status: o.status,
          confirmed: b.confirmed,
          earned: b.total.earned,
          waiting: b.total.waiting,
          waitingBreakdown: b.period.waitingBreakdown,
          recouped: b.total.recouped,
          paid: b.total.paid,
          returns: b.total.returns,
          credits: b.total.credits,
          buyouts: b.total.buyouts,
          forgiven: b.total.forgiven,
          writtenOff: b.total.writtenOff,
          adjustments: b.total.adjustments,
          payable: b.total.payable,
          payableShown: b.total.payableShown,
          payableNegative: b.total.payableNegative,
          payout: gateOf(b, area, adm),
          blockingPayouts: b.blockingPayouts.length,
          pendingOperations: b.pendingOperations.length,
          lastPayoutDate: lastOf(payouts),
          // D-365: the money on the owner's own position (publishing without a pseudonym): shown, never paid until named
          unnamedPosition: b.total.ownerPosition,
          // D-365: what is paid is a pseudonym: its position, the gate of its own payout and its last payout
          artists: b.artists.map((a) => ({
            artistId: a.artistId,
            pseudonym: a.pseudonym,
            earned: a.earned,
            waiting: a.waiting,
            recouped: a.recouped,
            unrecouped: a.unrecouped,
            position: a.position,
            positionNegative: a.positionNegative,
            payout: gateOf(b, area, adm, a.artistId),
            lastPayoutDate: lastOf(payouts.filter((x) => x.artistId !== null && canon(x.artistId) === a.artistId)),
          })),
        };
      });
      return { calculatedAt: new Date().toISOString(), items };
    },

    /**
     * All tracks with their money (N5): the units of one calculation grouped by ISRC (optionally only one account
     * and one report month), joined with the tracks of module 1 and the names of the report. A track without money
     * shows zeros. Units without an ISRC are not tracks and are left out (they are on the signals page).
     */
    async trackSummary(f: { account?: string; month?: string; isrcs?: string; label?: string } = {}) {
      // one account and/or one report month, or a list of ISRCs (the visible rows of P5): only those units, splits,
      // tracks and names can appear in the answer, and the B17 side is not read (D-161, D-162); under a label the
      // units of its files and the ISRCs of those files (D-168, D-169)
      const lc = await labelContext(f.label);
      const asked = f.isrcs === undefined ? undefined : parseIsrcList(f.isrcs);
      const only = lc ? (asked ?? [...lc.visible.isrcs].sort()).filter((i) => lc.visible.isrcs.has(i)) : asked;
      const calc = await calcScoped({
        ...(f.account !== undefined ? { accounts: [f.account] } : {}),
        ...(f.month !== undefined ? { from: f.month, to: f.month, basis: 'report' as const } : {}),
        ...(only ? { isrcs: only } : {}),
        ...(lc ? { labelIds: [lc.book.id] } : {}),
        publishingLines: false,
      });
      const byIsrcs = only ? { isrcs: only } : {};
      const { tracks, splitList, partList, artistsOf } = await db.snapshot(async () => {
        const tracks = await owners.listTracks(byIsrcs);
        const splitList = await splits.listSplits(byIsrcs);
        const partList = await splits.listParticipations(byIsrcs);
        // the pseudonyms of every ISRC (D-166, D-233): the rows and participations above
        const index = (await owners.artistIndex()) as ArtistIndex;
        return { tracks, splitList, partList, artistsOf: artistsByIsrc({ splits: splitList, participations: partList, index }) };
      });
      const { attrs, byIsrc } = await nameMaps(byIsrcs);
      const onlySet = only ? new Set(only) : undefined;
      const units = calc.units.filter(
        (u) =>
          u.isrc !== '' &&
          (f.account === undefined || u.account === f.account) &&
          (f.month === undefined || u.reportingMonth === f.month),
      );
      const unitsOf = groupBy(units, (u) => u.isrc);
      const tracksOf = groupBy(
        tracks.filter((t) => t.isrc),
        (t) => t.isrc as string,
      );
      const withSplit = new Set(splitList.map((s) => s.isrc));
      const withParts = new Set(partList.map((p) => p.isrc));
      // `only` is also a filter of the answer (not just of the read): the same rows with the scope switched off
      const isrcs = new Set([...unitsOf.keys(), ...tracksOf.keys()].filter((i) => onlySet === undefined || onlySet.has(i)));
      const metaOf = await metaLookup(owners, isrcs); // D-242: the track meta of each row, no money
      const items = [...isrcs].sort().map((isrc) => {
        const us = unitsOf.get(isrc) ?? [];
        const ts = tracksOf.get(isrc) ?? [];
        const ms = sortedMonths(us);
        const upcs = [...new Set([...us.map((u) => u.upc), ...ts.map((t) => t.upc).filter((x): x is string => !!x)])].sort();
        const names = upcs.map((u) => attrs.get(`${isrc}|${u}`)).find((x) => x) ?? byIsrc.get(isrc);
        return {
          isrc,
          upcs,
          title: ts[0]?.title ?? names?.trackTitle ?? '',
          artistName: names?.artistName ?? '',
          artists: artistsOf.get(isrc) ?? [],
          ...sumUnits(calc, us),
          months: { from: ms[0] ?? null, to: ms.at(-1) ?? null, count: ms.length },
          hasSplit: withSplit.has(isrc),
          hasParticipations: withParts.has(isrc),
          meta: metaOf(isrc),
        };
      });
      return { calculatedAt: new Date().toISOString(), items };
    },

    /** The catalog rows of P5 without money (D-162): see `catalogRows`. */
    async trackCatalog(f: { label?: string } = {}) {
      return { items: (await catalogRows(f)).items };
    },

    /**
     * `GET /tracks/catalog` since D-262: the ISRCs of the catalog (`catalogRows`: the same set under the same label),
     * found by `q`, sorted and cut to one page by the server. `q` (any case) is found in the title of the
     * track meta, a pseudonym of a split row or a participation (any period), or the ISRC (dashes and spaces ignored);
     * not in the report strings. `sort=title` orders by the shown title (`displayTitleOf`, the rule of the screen),
     * a track without one last in either direction, then by ISRC; `sort=isrc` (default) by ISRC. Navigation, no money.
     */
    async trackCatalogPage(f: {
      label?: string;
      q?: string;
      sort?: 'isrc' | 'title';
      dir?: 'asc' | 'desc';
      limit?: number;
      offset?: number;
    }) {
      const { items, titleOf } = await catalogRows({ label: f.label });
      return pageOfIsrcs(items, titleOf, f);
    },

    /**
     * `GET /splits/catalog` (D-283, P15): the ISRCs of the catalog of P5 (`catalogRows`, the same set under the same
     * label) and every ISRC with a split or a participation outside it (under a label those of its ISRC rule: its files or
     * no loaded file); found, sorted and paged as
     * `GET /tracks/catalog`. Filters: `artistId` = a split row or a participation of that pseudonym (any period);
     * `state` = `split` (has a split), `unconfirmed` (a split whose document is missing or not approved), `none` (no
     * split), `participation` (has a participation). Only the ISRCs: the splits come from `POST /splits/query`, the
     * names from `POST /tracks/query`. No money, no calculation.
     */
    async splitCatalogPage(f: {
      label?: string;
      q?: string;
      sort?: 'isrc' | 'title';
      dir?: 'asc' | 'desc';
      limit?: number;
      offset?: number;
      artistId?: string;
      state?: 'split' | 'unconfirmed' | 'none' | 'participation';
    }) {
      const { items, titleOf, splitList, partList, artistsOf, underLabel } = await catalogRows({ label: f.label });
      // the ISRCs with a split or a participation outside the catalog: under «Все» every one; under a label those of
      // the ISRC rule of the label (its files, or no loaded file at all: a new track, e.g. a split just imported)
      const all: CatalogItem[] = [...items];
      const known = new Set(items.map((i) => i.isrc));
      const mayTouch = underLabel && f.label ? await ctx.scopeOf(labelsViewer([f.label])).isrcFilter() : () => true;
      const extra = new Set([...splitList.map((x) => x.isrc), ...partList.map((x) => x.isrc)].filter((i) => !known.has(i) && mayTouch(i)));
      for (const isrc of extra) all.push({ isrc, meta: null, artists: artistsOf.get(isrc) ?? [] });
      let keep: ((isrc: string) => boolean) | null = null;
      if (f.artistId) {
        const id = f.artistId;
        const of = new Set([...splitList.filter((x) => x.shares.some((sh) => sh.artistId === id)).map((x) => x.isrc), ...partList.filter((x) => x.artistId === id).map((x) => x.isrc)]);
        keep = (i) => of.has(i);
      }
      const withSplit = new Set(splitList.map((x) => x.isrc));
      let byState: ((isrc: string) => boolean) | null = null;
      if (f.state === 'split') byState = (i) => withSplit.has(i);
      else if (f.state === 'none') byState = (i) => !withSplit.has(i);
      else if (f.state === 'participation') {
        const withParts = new Set(partList.map((x) => x.isrc));
        byState = (i) => withParts.has(i);
      } else if (f.state === 'unconfirmed') {
        const statuses = await owners.documentStatuses([...new Set(splitList.flatMap((x) => (x.documentId ? [x.documentId] : [])))]);
        const open = new Set(splitList.filter((x) => !x.documentId || statuses.get(x.documentId) !== 'approved').map((x) => x.isrc));
        byState = (i) => open.has(i);
      }
      const kept = all.filter((i) => (keep === null || keep(i.isrc)) && (byState === null || byState(i.isrc)));
      return pageOfIsrcs(kept, titleOf, f);
    },

    /**
     * The money of one ISRC by month with the state after every layer (N6; no breakdown, that is N7). The trace is
     * kept for this ISRC only, so it is cheap.
     */
    async trackMoney(isrcRaw: string) {
      const isrc = assertIsrc(isrcRaw);
      const calc = await calculate(scoped(modules, { isrcs: [isrc], publishingLines: false }), [], { traceIsrc: isrc });
      const [tracks, ownerList, splitList, partList] = await Promise.all([
        owners.listTracks({ isrcs: [isrc] }),
        owners.listOwners(),
        lists.listSplits({ isrc, limit: 5000 }),
        lists.listParticipations({ isrc }),
      ]);
      const { attrs } = await nameMaps({ isrcs: [isrc] });
      const ownerName = new Map(ownerList.map((o) => [o.id, o.name]));
      const units = calc.units.filter((u) => u.isrc === isrc);
      const mine = tracks.filter((t) => t.isrc === isrc);
      const named = [...attrs.entries()].filter(([k]) => k.startsWith(`${isrc}|`)).sort(([a], [b]) => (a < b ? -1 : 1))[0]?.[1];
      const artistsOf = artistsByIsrc({ splits: splitList.items, participations: partList.items, index: calc.artistIndex });
      return {
        isrc,
        tracks: mine,
        title: mine[0]?.title ?? named?.trackTitle ?? '',
        artistName: named?.artistName ?? '',
        artists: artistsOf.get(isrc) ?? [],
        splits: splitList.items,
        participations: partList.items,
        totals: sumUnits(calc, units),
        byArtist: byArtistOf(units, calc),
        months: units.map(({ layers, ...u }) => ({
          account: u.account,
          upc: u.upc,
          reportingMonth: u.reportingMonth,
          salesMonth: u.salesMonth,
          labelName: u.labelName,
          ourLabelName: u.ourLabelName,
          bookLabelId: u.bookLabelId,
          bookLabelName: u.bookLabelName,
          net: u.net,
          labelShare: u.labelShare,
          labelShareCategory: u.labelShareCategory,
          ours: u.ours,
          status: u.status,
          allocations: u.allocations.map((a) => ({
            ...a,
            pseudonym: calc.artistIndex.get(a.artistId)?.pseudonym ?? '?',
            ownerName: a.ownerId ? (ownerName.get(a.ownerId) ?? null) : null,
            documentStatus: calc.documentStatus(a.documentId),
          })),
          shortfalls: u.shortfalls,
          layers: (layers ?? []).map(({ layer, state }) => ({
            layer,
            status: state.status,
            ourLabelId: state.ourLabelId,
            ourLabelName: state.ourLabelName,
            scaledNet: state.scaledNet,
            labelShare: state.labelShare,
            labelShareCategory: state.labelShareCategory,
            allocations: state.rows,
            shortfalls: state.shortfalls,
          })),
        })),
      };
    },

    /** Platform and country rows of one report month of an ISRC, over the loaded files (N7); no calculation. */
    async trackBreakdown(isrcRaw: string, monthRaw: string) {
      const isrc = assertIsrc(isrcRaw);
      const month = assertMonth(monthRaw);
      return { isrc, month, rows: await sources.breakdown(isrc, month) };
    },
    /**
     * One release (N9): its header, tracks and registry rows. No money and no calculation (D-257): the money of
     * the tracks and of the report months is `masterRows` (scope `release`).
     */
    async release(upc: string, label?: string) {
      const lc = await labelContext(label);
      // the ISRCs of the release: the pairs (ISRC, UPC) of the files of the book (under a label only its files, so a
      // manager sees what the units of the book gave before) and the visible tracks of the UPC; the header reads the
      // pairs of every file, as before
      const [tracks, { attrs }, bookPairs] = await Promise.all([
        owners.listTracks(),
        nameMaps({ upcs: [upc] }),
        lc ? sources.pairAttributes({ upcs: [upc], labelIds: [lc.book.id] }) : Promise.resolve(undefined),
      ]);
      const mine = tracks.filter((t) => t.upc === upc && (!lc || (t.isrc !== null && lc.visible.isrcs.has(t.isrc))));
      // a line without an ISRC is no track (the units of the old answer skipped it too)
      const paired = [...(bookPairs ?? attrs).keys()].map((k) => k.slice(0, k.indexOf('|'))).filter((isrc) => isrc !== '');
      // the release registry rows of the UPC (D-172, no money): under a label its row only
      const registry = (await registryByUpc(lc?.book.id, [upc])).get(upc) ?? [];
      if (mine.length === 0 && paired.length === 0 && registry.length === 0) throw new NotFoundError('Release', upc);
      const pair = [...attrs.entries()].filter(([k]) => k.endsWith(`|${upc}`)).sort(([a], [b]) => (a < b ? -1 : 1))[0]?.[1];
      const titleOf = new Map(mine.map((t) => [t.isrc, t.title]));
      const isrcs = [...new Set([...paired, ...mine.map((t) => t.isrc).filter((x): x is string => !!x)])].sort();
      // the pseudonyms of the tracks of the release (D-166): the rows, participations and registry links of its ISRCs
      const { artistsOf, coverOf, releaseCover } = await db.snapshot(async () => {
        const [splitList, partList, index, metaList, releaseMeta] = await Promise.all([
          splits.listSplits({ isrcs }),
          splits.listParticipations({ isrcs }),
          owners.artistIndex() as Promise<ArtistIndex>,
          isrcs.length > 0 ? owners.trackMeta.of(isrcs) : Promise.resolve([]),
          /^\d{11,14}$/.test(upc) ? owners.releaseMeta.of([upc]) : Promise.resolve([]),
        ]);
        return {
          artistsOf: artistsByIsrc({ splits: splitList, participations: partList, index }),
          // D-240: the cover of each track (the track meta, D-238); the meta itself is the track directory's (D-256)
          coverOf: new Map(metaList.map((x) => [x.isrc, x.coverUrl])),
          // D-267: the cover of the release meta (D-265) comes first
          releaseCover: releaseMeta[0]?.coverUrl ?? null,
        };
      });
      return {
        upc,
        title: pair?.releaseTitle ?? '',
        artistName: pair?.artistName ?? '',
        artists: unionArtists(artistsOf, isrcs),
        tracks: isrcs.map((isrc) => ({
          isrc,
          title: titleOf.get(isrc) ?? attrs.get(`${isrc}|${upc}`)?.trackTitle ?? '',
          artists: artistsOf.get(isrc) ?? [],
        })),
        // D-267: the cover of the release meta; without one (D-240) the cover of the first track that has one
        coverUrl: releaseCover ?? isrcs.map((i) => coverOf.get(i)).find((c): c is string => !!c) ?? null,
        registry,
      };
    },

    /**
     * Where a document is used and what waits for it (N13): the records that cite it, and the category C money that
     * cites it (allocations) or that its contracts would release (`owner_unconfirmed` of the contract owners).
     * A viewer of some labels (D-171): a document of its labels or of any label (else 404, as an unknown id); the
     * records listed are those of the ISRC rule and its operations; `waiting` stays the document's whole.
     */
    async documentUses(documentId: string, viewer: Viewer = ALL_VIEWER) {
      if (viewer.kind !== 'all' && !viewerSees(viewer, (await owners.getDocument(documentId)).labelId))
        throw new NotFoundError('Document', documentId);
      const mayTouch = await ctx.scopeOf(viewer).isrcFilter();
      const calc = await calcWithOps();
      const { document, splitList, partList, ownerContracts, ops } = await db.snapshot(async () => {
        const document = await owners.getDocument(documentId);
        const ownerList = await owners.listOwners();
        const ids = document.ownerId ? [document.ownerId] : ownerList.map((o) => o.id);
        return {
          document,
          splitList: await lists.listSplits({ limit: 100000 }),
          partList: await lists.listParticipations(),
          ownerContracts: (
            await Promise.all(ids.map(async (id) => (await owners.contractsOfOwner(id)).map((c) => ({ ...c, ownerId: id }))))
          ).flat(),
          ops: await settlements.listOperations({}),
        };
      });
      const contracts = ownerContracts.filter((c) => c.documentId === documentId);
      const contractOwners = new Set(contracts.map((c) => c.ownerId));
      const waiting: Partial<Record<CReason, Decimal>> = {};
      let amount = ZERO;
      const add = (reason: CReason, v: Decimal) => {
        waiting[reason] = (waiting[reason] ?? ZERO).add(v);
        amount = amount.add(v);
      };
      for (const u of calc.units)
        for (const a of u.allocations) {
          if (a.category !== 'C') continue;
          if (
            a.documentId === documentId ||
            (a.reason === 'owner_unconfirmed' && a.ownerId && contractOwners.has(a.ownerId))
          )
            add(a.reason as CReason, a.amount);
        }
      for (const p of calc.publishing)
        if (p.category === 'C' && p.reason === 'owner_unconfirmed' && p.ownerId && contractOwners.has(p.ownerId))
          add('owner_unconfirmed', p.authorAmount);
      const splitsOf = splitList.items.filter((s) => s.documentId === documentId && mayTouch(s.isrc));
      return {
        document,
        splits: splitsOf,
        rowsOnly: splitList.items.filter((s) => mayTouch(s.isrc)).flatMap((s) =>
          s.shares
            .filter((x) => x.documentId === documentId)
            .map((x) => ({ splitId: s.id, isrc: s.isrc, artistId: x.artistId })),
        ),
        participations: partList.items.filter((p) => p.documentId === documentId && mayTouch(p.isrc)),
        contracts: contracts.map(({ ownerId: _o, ...c }) => c),
        operations: ops.filter((o) => (o.documentId === documentId || o.paymentProofId === documentId) && viewerHolds(viewer, o.labelId)),
        waiting: { amount, cByReason: waiting },
      };
    },
  };
  return api;
}

/**
 * D-237: what each pseudonym of a track got per report month, summed over the units of the month whatever the status
 * (the waiting part beside it), with the label share that is ours and the net. Sums of the allocations as calculated:
 * no new multiplication.
 */
function byArtistOf(units: readonly UnitResult[], calc: Calculation) {
  const months = [...new Set(units.map((u) => u.reportingMonth))].sort();
  type Acc = { artistId: string; ownerId: string | null; months: Map<string, { amount: Decimal; waiting: Decimal }> };
  const rows = new Map<string, Acc>();
  const ours = new Map<string, Decimal>();
  const net = new Map<string, Decimal>();
  const add = (m: Map<string, Decimal>, k: string, v: Decimal) => m.set(k, (m.get(k) ?? ZERO).add(v));
  for (const u of units) {
    add(ours, u.reportingMonth, u.ours);
    add(net, u.reportingMonth, u.net);
    for (const a of u.allocations) {
      const r = rows.get(a.artistId) ?? rows.set(a.artistId, { artistId: a.artistId, ownerId: a.ownerId, months: new Map() }).get(a.artistId)!;
      const cur = r.months.get(u.reportingMonth) ?? { amount: ZERO, waiting: ZERO };
      r.months.set(u.reportingMonth, {
        amount: cur.amount.add(a.amount),
        waiting: a.category === 'C' ? cur.waiting.add(a.amount) : cur.waiting,
      });
    }
  }
  const sum = (xs: Decimal[]) => xs.reduce((s, x) => s.add(x), ZERO);
  const series = (m: Map<string, Decimal>) => ({
    months: months.filter((k) => m.has(k)).map((k) => ({ month: k, amount: m.get(k) as Decimal })),
    amount: sum([...m.values()]),
  });
  return {
    months,
    rows: [...rows.values()]
      .map((r) => {
        const list = months.filter((k) => r.months.has(k)).map((k) => ({ month: k, ...(r.months.get(k) as { amount: Decimal; waiting: Decimal }) }));
        return {
          artistId: r.artistId,
          pseudonym: calc.artistIndex.get(r.artistId)?.pseudonym ?? '?',
          ownerId: r.ownerId,
          months: list,
          amount: sum(list.map((x) => x.amount)),
          waiting: sum(list.map((x) => x.waiting)),
        };
      })
      .sort((a, b) => b.amount.cmp(a.amount) || a.pseudonym.localeCompare(b.pseudonym)),
    ours: series(ours),
    net: series(net),
  };
}
