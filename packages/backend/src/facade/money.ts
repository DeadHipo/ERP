import { ZERO } from '../shared/money';
import { assertIsrc } from '../shared/identifiers';
import { assertMonth, inMonthRange } from '../shared/dates';
import type { UnitResult } from './calculation';
import type { FacadeContext } from './context';
import { groupBy, sortedMonths, sumUnits, type Sums } from './aggregates';
import type { LinksService } from '../modules/links';
import { artistsReach } from './owner-scope';
import { sublabelTermIndex } from './artists-catalog';
import { Decimal } from '../shared/money';

// The master money as rows (D-247): one answer for the screens that used to read the money of a release
// (`release().tracks` / `.months`, which left that answer with D-257) and of a list of ISRCs (`trackSummary().items`). Nothing is decided here: the units
// are those of the same scoped calculation the old answers ran, a row is `sumUnits` of the units of its key (so the
// C side is the same `cItems`), and no amount is multiplied or rounded. The rights are `can()` by `?label=` (no viewer).

/** B, C (by reason), ours and net of a row: the very `Sums` of the money aggregates. */
export type MoneySums = Sums;

export type MasterScope =
  | { kind: 'release'; upc: string }
  | { kind: 'isrcs'; isrcs?: string[] }
  | { kind: 'upcs'; upcs: string[] }
  | { kind: 'artists'; ids?: string[] };
export type MasterGrain = 'isrc' | 'month' | 'isrc,month' | 'upc' | 'artist' | 'artist,isrc';

export interface MasterQuery {
  scope: MasterScope;
  grain: MasterGrain;
  /** Report months, inclusive; an open bound is not a limit. */
  period?: { from?: string; to?: string };
  /** D-336: only the units of an ISRC in a report month of a live term of this sublabel. */
  sublabelId?: string;
}

export interface MasterRow {
  isrc?: string;
  /** D-272: only at the grain `upc`. */
  upc?: string;
  /** D-336: only at the grain `artist`. */
  artistId?: string;
  month?: string;
  sums: MoneySums;
  /** The report months of the units of the row (metadata, not money): only at the grain `isrc`. */
  months?: { from: string; to: string; count: number };
}

const noSums = (): MoneySums => ({ net: ZERO, B: ZERO, C: ZERO, ours: ZERO, cByReason: {} });

/** The key of a unit at a grain; an ISRC has no `|`, so the pair key sorts by ISRC, then by month. */
const keyOf: Record<Exclude<MasterGrain, 'artist' | 'artist,isrc'>, (u: UnitResult) => string> = {
  isrc: (u) => u.isrc,
  month: (u) => u.reportingMonth,
  'isrc,month': (u) => `${u.isrc}|${u.reportingMonth}`,
  upc: (u) => u.upc,
};

/**
 * The rows of the grain `artist` (D-336): per pseudonym of an allocation, its own B and C (by reason) over the units, so
 * the money of the pseudonym after the splits, the carves and the buyouts; net = B + C, ours 0. Nothing is multiplied:
 * the amounts are the allocations of the calculation. `only` keeps the pseudonyms asked (the scope `artists`).
 * D-337: `byIsrc` = the grain `artist,isrc`, the same per pseudonym and ISRC (the tracks of the panel of P11).
 */
function artistRows(units: UnitResult[], only: ReadonlySet<string> | undefined, byIsrc = false): MasterRow[] {
  const acc = new Map<string, { artistId: string; isrc: string; sums: MoneySums; months: Set<string> }>();
  for (const u of units)
    for (const a of u.allocations) {
      if (only !== undefined && !only.has(a.artistId)) continue;
      // an artist id and an ISRC have no `|`: the key sorts by pseudonym, then by ISRC
      const key = byIsrc ? `${a.artistId}|${u.isrc}` : a.artistId;
      let r = acc.get(key);
      if (!r) acc.set(key, (r = { artistId: a.artistId, isrc: u.isrc, sums: noSums(), months: new Set() }));
      r.months.add(u.reportingMonth);
      if (a.category === 'B') r.sums.B = r.sums.B.add(a.amount);
      else {
        r.sums.C = r.sums.C.add(a.amount);
        if (a.reason !== null) r.sums.cByReason[a.reason] = (r.sums.cByReason[a.reason] ?? ZERO).add(a.amount);
      }
    }
  return [...acc.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, r]) => {
      const ms = [...r.months].sort();
      return {
        artistId: r.artistId,
        ...(byIsrc ? { isrc: r.isrc } : {}),
        sums: { ...r.sums, net: r.sums.B.add(r.sums.C) },
        months: { from: ms[0] as string, to: ms.at(-1) as string, count: ms.length },
      };
    });
}

/** The sum of the rows (the totals of the grain `artist`, where the rows are not the units). */
function sumRows(rows: MasterRow[]): MoneySums {
  const s = noSums();
  for (const r of rows) {
    s.net = s.net.add(r.sums.net);
    s.B = s.B.add(r.sums.B);
    s.C = s.C.add(r.sums.C);
    s.ours = s.ours.add(r.sums.ours);
    for (const [k, v] of Object.entries(r.sums.cByReason) as [keyof MoneySums['cByReason'], Decimal][])
      s.cByReason[k] = (s.cByReason[k] ?? ZERO).add(v);
  }
  return s;
}

export function moneyApi(ctx: FacadeContext, m: { links: LinksService }) {
  const { labelContext, calcScoped, owners, modules } = ctx;

  return {
    /**
     * The master money of a release or of a list of ISRCs, grouped by ISRC, by report month or by both (D-247).
     * Under a label: the units of its files only (its book, D-169) and, for a list, the ISRCs visible under it.
     * `isrcs` not given = every ISRC of the scope; `isrcs: []` = nothing, without a calculation. Rows are sorted by
     * their keys; a key without units has no row.
     */
    async masterRows(q: MasterQuery, label?: string): Promise<{ rows: MasterRow[]; totals: MoneySums; calculatedAt: string }> {
      const from = q.period?.from === undefined ? undefined : assertMonth(q.period.from);
      const to = q.period?.to === undefined ? undefined : assertMonth(q.period.to);
      const period = {
        ...(from !== undefined ? { from } : {}),
        ...(to !== undefined ? { to } : {}),
        ...(from !== undefined || to !== undefined ? { basis: 'report' as const } : {}),
      };
      const lc = await labelContext(label);
      const book = lc ? { labelIds: [lc.book.id] } : {};
      // D-336: a sublabel narrows the units to the (ISRC, report month) of its live terms
      const terms = q.sublabelId === undefined ? undefined : await sublabelTermIndex(ctx, m.links, q.sublabelId);
      const empty = () => ({ rows: [], totals: noSums(), calculatedAt: new Date().toISOString() });
      if (terms !== undefined && terms.isrcs.length === 0) return empty();
      const termIsrcs = terms === undefined ? undefined : new Set(terms.isrcs);
      /** The ISRCs to calculate narrowed to the terms' (undefined = no list, the terms' list when there are terms). */
      const narrow = (list: string[] | undefined): string[] | undefined =>
        termIsrcs === undefined ? list : (list ?? [...termIsrcs]).filter((i) => termIsrcs.has(i));
      // the filters below repeat the scope of the read, so the answer is the same on the full calculation
      const picked = (u: UnitResult) =>
        u.isrc !== '' && inMonthRange(u.reportingMonth, from, to) && (terms === undefined || terms.inTerm(u.isrc, u.reportingMonth));
      let onlyArtists: Set<string> | undefined;

      let units: UnitResult[];
      let calc: Awaited<ReturnType<typeof calcScoped>>;
      if (q.scope.kind === 'upcs') {
        // D-272: the units of a list of UPCs, each as the scope `release` of that UPC (the lines with an ISRC)
        const list = [...new Set(q.scope.upcs.map((u) => u.trim()).filter((u) => u !== ''))].sort();
        if (list.length === 0) return empty();
        const upcSet = new Set(list);
        const isrcs = narrow(undefined);
        calc = await calcScoped({ upcs: list, ...(isrcs ? { isrcs } : {}), ...book, ...period, publishingLines: false });
        units = calc.units.filter((u) => upcSet.has(u.upc) && picked(u));
      } else if (q.scope.kind === 'release') {
        // the units of a release: the lines of the UPC with an ISRC (the card `release()` lists the same ISRCs, D-257)
        const upc = q.scope.upc;
        const isrcs = narrow(undefined);
        calc = await calcScoped({ upcs: [upc], ...(isrcs ? { isrcs } : {}), ...book, ...period, publishingLines: false });
        units = calc.units.filter((u) => u.upc === upc && picked(u));
      } else if (q.scope.kind === 'artists') {
        // D-336: the units of the reach of the pseudonyms asked (their rows, participations and ads: every unit where
        // one of them can have an allocation), under a label the pseudonyms visible under it; not given = every ISRC
        let reachIsrcs: string[] | undefined;
        if (q.scope.ids !== undefined) {
          const idx = await owners.artistIndex();
          const canon = [...new Set(q.scope.ids.flatMap((id) => (idx.get(id) ? [(idx.get(id) as { id: string }).id] : [])))];
          onlyArtists = new Set(lc ? canon.filter((id) => lc.visible.artistIds.has(id)) : canon);
          if (onlyArtists.size === 0) return empty();
          reachIsrcs = (await artistsReach(modules, [...onlyArtists])).isrcs;
        } else if (lc) onlyArtists = new Set(lc.visible.artistIds);
        const isrcs = narrow(reachIsrcs);
        if (isrcs !== undefined && isrcs.length === 0) return empty();
        calc = await calcScoped({ ...(isrcs ? { isrcs } : {}), ...book, ...period, publishingLines: false });
        const onlySet = isrcs ? new Set(isrcs) : undefined;
        units = calc.units.filter((u) => picked(u) && (onlySet === undefined || onlySet.has(u.isrc)));
      } else {
        // the units of `trackSummary({ isrcs, label })`: the list asked (checked, unique, sorted), under a label only
        // the ISRCs of its files
        const asked = q.scope.isrcs === undefined ? undefined : [...new Set(q.scope.isrcs.map(assertIsrc))].sort();
        const only = narrow(lc ? (asked ?? [...lc.visible.isrcs].sort()).filter((i) => lc.visible.isrcs.has(i)) : asked);
        if (only !== undefined && only.length === 0) return empty();
        calc = await calcScoped({ ...(only ? { isrcs: only } : {}), ...book, ...period, publishingLines: false });
        const onlySet = only ? new Set(only) : undefined;
        units = calc.units.filter((u) => picked(u) && (onlySet === undefined || onlySet.has(u.isrc)));
      }

      const { grain } = q;
      if (grain === 'artist' || grain === 'artist,isrc') {
        const rows = artistRows(units, onlyArtists, grain === 'artist,isrc');
        return { rows, totals: sumRows(rows), calculatedAt: new Date().toISOString() };
      }
      const rows = [...groupBy(units, keyOf[grain]).entries()]
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([, us]): MasterRow => {
          const first = us[0] as UnitResult;
          const ms = sortedMonths(us);
          return {
            ...(grain === 'isrc' || grain === 'isrc,month' ? { isrc: first.isrc } : {}),
            ...(grain === 'upc' ? { upc: first.upc } : {}),
            ...(grain === 'month' || grain === 'isrc,month' ? { month: first.reportingMonth } : {}),
            sums: sumUnits(calc, us),
            ...(grain === 'isrc' ? { months: { from: ms[0] as string, to: ms.at(-1) as string, count: ms.length } } : {}),
          };
        });
      return { rows, totals: sumUnits(calc, units), calculatedAt: new Date().toISOString() };
    },
  };
}
