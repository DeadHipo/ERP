import type { ArtistView, ReleaseEntry, ReleaseMetaView } from '@erp/shared/api-responses';
import { displayReleaseTitleOf, pageRegistryRow } from '@erp/shared/release-title';
import { assertUpc } from '../shared/identifiers';
import type { FacadeContext } from './context';
import type { ReleaseMetaRecord } from '../modules/owners';
import { artistsByIsrc } from './track-artists';
import { ALL_VIEWER, viewerSees, type Viewer } from './viewer';

// The release directory (D-270): what a screen needs to show a release, keyed by UPC, and the pseudonyms it names.
// Navigation, not money: nothing here calculates, and this file imports neither the calculation nor the money
// aggregates (`tests/boundaries.test.ts`). Every title is given as it is stored; the screen (and the catalog of the
// releases) chooses which one to show with `displayReleaseTitleOf` of `@erp/shared/release-title`.

type Ctx = Pick<FacadeContext, 'owners' | 'labels' | 'sources' | 'splits' | 'db' | 'scopeOf'>;

/** An empty string is «no value» (D-243). */
const orNull = (v: string | null | undefined): string | null => (v === null || v === undefined || v === '' ? null : v);

/** Plain code-unit order, the same on every machine. */
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** The pair keys `isrc|upc` in the order of the rule: the album line (`|upc`, no ISRC) first, then by key. */
const pairOrder = (a: string, b: string) => (a.startsWith('|') === b.startsWith('|') ? cmp(a, b) : a.startsWith('|') ? -1 : 1);

/** The page of the catalog of the releases (D-271): 50 rows by default, at most 500 (the request schema). */
const CATALOG_PAGE = 50;
const TITLE_ORDER = new Intl.Collator('ru', { sensitivity: 'base', numeric: true });
const WELL_FORMED = /^\d{11,14}$/;

/** The labels whose files a viewer reads (`undefined` = every loaded file). */
const filesOf = (viewer: Viewer) => (viewer.kind === 'all' ? {} : { labelIds: [...viewer.labelIds] });

/**
 * The release title and the artist string of the reports of some UPCs (D-270), from the pairs of the files of the
 * viewer (every loaded file for `ALL_VIEWER`): the first non-empty value of the pairs of the UPC, the album line first,
 * then in key order. One rule for the catalog of the releases and for the directory.
 */
export async function releaseReportTitles(
  ctx: Pick<Ctx, 'sources'>,
  viewer: Viewer,
  upcs?: string[],
): Promise<{ pairs: Map<string, { artistName: string; trackTitle: string; releaseTitle: string; labelName: string }>; titles: Map<string, { title: string | null; artist: string | null }> }> {
  const pairs = await ctx.sources.pairAttributes({ ...(upcs ? { upcs } : {}), ...filesOf(viewer) });
  const titles = new Map<string, { title: string | null; artist: string | null }>();
  for (const k of [...pairs.keys()].sort(pairOrder)) {
    const upc = k.slice(k.indexOf('|') + 1);
    if (upc === '') continue;
    const p = pairs.get(k);
    const cur = titles.get(upc) ?? titles.set(upc, { title: null, artist: null }).get(upc);
    if (!cur || !p) continue;
    cur.title ??= orNull(p.releaseTitle);
    cur.artist ??= orNull(p.artistName);
  }
  return { pairs, titles };
}

/** The release meta as the directories give it (D-267): no `updatedAt` / `updatedBy`. */
export function releaseMetaViewOf(r: ReleaseMetaRecord): ReleaseMetaView {
  return {
    title: orNull(r.title),
    artists: orNull(r.artists),
    releaseType: orNull(r.releaseType),
    trackCount: r.trackCount,
    releaseDate: r.releaseDate,
    coverUrl: orNull(r.coverUrl),
    primaryPlatform: orNull(r.primaryPlatform),
  };
}

export function releasesDirectoryApi(ctx: FacadeContext) {
  const { owners, splits, labels, db } = ctx;
  return {
    /**
     * One page of the UPCs of the catalog of the releases (D-271): under a label the UPCs of the report pairs of its
     * files (the album lines too), of its registry rows and of the catalog rows (`owners.tracks`) whose ISRC is in its
     * files; under «Все» the same over every file, every registry row and every catalog row (a file without a label
     * counts only there). `q` (any case) is found in the shown title (`displayReleaseTitleOf`: the release meta, the
     * registry row of the page's label, the report title of the viewer's files) or in the UPC (spaces and dashes
     * ignored). `sort`: `upc` (default), `title` (Russian order; no title last either way), `date` (the meta's, else the
     * registry row's, no date last either way); ties by the UPC. No money, no calculation; the names of the rows come
     * from `releasesOf`, the money from `masterRows`.
     */
    async releaseCatalogPage(
      f: { label?: string; q?: string; sort?: 'upc' | 'title' | 'date'; dir?: 'asc' | 'desc'; limit?: number; offset?: number },
      viewer: Viewer = ALL_VIEWER,
    ) {
      const labelId = f.label;
      if (labelId !== undefined) await labels.getLabel(labelId); // 404 for an unknown label
      const setPairs = await ctx.sources.pairAttributes(labelId !== undefined ? { labelIds: [labelId] } : {});
      const { titles } = await releaseReportTitles(ctx, viewer);
      const read = await db.snapshot(async () => ({
        registry: await owners.releases.list(labelId !== undefined ? { labelId } : {}),
        trackRows: await owners.listTracks(),
      }));
      const fileIsrcs = new Set<string>();
      const set = new Set<string>();
      for (const k of setPairs.keys()) {
        const [isrc, upc] = k.split('|') as [string, string];
        if (upc !== '') set.add(upc);
        if (isrc !== '') fileIsrcs.add(isrc);
      }
      for (const r of read.registry) if (r.upc !== '') set.add(r.upc);
      for (const t of read.trackRows) if (t.upc && t.isrc && (labelId === undefined || fileIsrcs.has(t.isrc))) set.add(t.upc);
      const upcs = [...set];
      const metaOf = new Map((await owners.releaseMeta.of(upcs.filter((u) => WELL_FORMED.test(u)))).map((m) => [m.upc, m]));
      // the registry rows the title may read: those of the labels the viewer sees, the last updated first
      const rowsOf = new Map<string, typeof read.registry>();
      for (const r of [...read.registry].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || cmp(a.labelId, b.labelId)))
        if (viewerSees(viewer, r.labelId)) (rowsOf.get(r.upc) ?? rowsOf.set(r.upc, []).get(r.upc))?.push(r);
      const page = labelId ?? null;
      const shown = new Map<string, { title: string | null; date: string | null }>();
      for (const upc of upcs) {
        const m = metaOf.get(upc);
        const rows = rowsOf.get(upc) ?? [];
        const title = displayReleaseTitleOf({ upc, meta: m ? { title: m.title } : null, reportTitle: titles.get(upc)?.title ?? null, registry: rows }, page);
        const row = pageRegistryRow(rows, page);
        const date = m?.releaseDate ?? (row?.releasedAt ? row.releasedAt.slice(0, 10) : null);
        shown.set(upc, { title, date });
      }
      const needle = (f.q ?? '').trim().toLocaleLowerCase('ru');
      const digits = needle.replace(/[-\s]/g, '');
      const found =
        needle === ''
          ? upcs
          : upcs.filter((u) => (digits !== '' && u.includes(digits)) || (shown.get(u)?.title ?? '').toLocaleLowerCase('ru').includes(needle));
      const sign = f.dir === 'desc' ? -1 : 1;
      const lastIfNull = (a: string | null, b: string | null, order: (x: string, y: string) => number) =>
        a === null || b === null ? (a === b ? 0 : a === null ? 1 : -1) : sign * order(a, b);
      if (f.sort === 'title') found.sort((a, b) => lastIfNull(shown.get(a)?.title ?? null, shown.get(b)?.title ?? null, (x, y) => TITLE_ORDER.compare(x, y)) || cmp(a, b));
      else if (f.sort === 'date') found.sort((a, b) => lastIfNull(shown.get(a)?.date ?? null, shown.get(b)?.date ?? null, cmp) || cmp(a, b));
      else found.sort((a, b) => sign * cmp(a, b));
      const limit = f.limit ?? CATALOG_PAGE;
      const offset = f.offset ?? 0;
      return { upcs: found.slice(offset, offset + limit), total: found.length, limit, offset };
    },

    /**
     * The release directory of some UPCs (D-270): `releases` by UPC and the `artists` (by pseudonym id) they name. No
     * money.
     *
     * A UPC the viewer sees by the UPC rule (D-266: its files, its registry, or nobody's) has its tracks (the report
     * pairs of the viewer's files and the catalog rows of the ISRC rule), their pseudonyms, the report title and artist
     * of the viewer's files and the registry rows of the labels the viewer sees. Another one answers as an unknown UPC
     * (absent), unless it has a release meta, which is open to all: then only `{ upc, meta }`. A UPC with nothing at all
     * (no pair, no track row, no registry row of the viewer, no meta) is absent.
     */
    async releasesOf(upcsRaw: string[], viewer: Viewer = ALL_VIEWER): Promise<{ releases: Record<string, ReleaseEntry>; artists: Record<string, ArtistView> }> {
      const upcs = [...new Set(upcsRaw.map(assertUpc))].sort(cmp);
      if (upcs.length === 0) return { releases: {}, artists: {} };
      const scope = ctx.scopeOf(viewer);
      const [mayTouchUpc, mayTouchIsrc] = [await scope.upcFilter(upcs), await scope.isrcFilter()];
      const visible = upcs.filter(mayTouchUpc);
      // ClickHouse first (outside the PostgreSQL snapshot): the pairs of the viewer's files of the visible UPCs
      const { pairs, titles } = await releaseReportTitles(ctx, viewer, visible);

      const read = await db.snapshot(async () => {
        const meta = await owners.releaseMeta.of(upcs);
        const trackRows = await owners.listTracks({ upcs: visible });
        const registry = await owners.releases.list({ upcs: visible });
        const labelNames = new Map((await labels.listLabels()).map((l) => [l.id, l.name]));
        const index = await owners.artistIndex();
        return { meta, trackRows, registry, labelNames, index };
      });

      // the tracks of every visible UPC: the pairs of the viewer's files with an ISRC, and the catalog rows of the ISRC rule
      const isrcsOf = new Map<string, Set<string>>();
      const add = (upc: string, isrc: string) => (isrcsOf.get(upc) ?? isrcsOf.set(upc, new Set()).get(upc))?.add(isrc);
      for (const k of pairs.keys()) {
        const [isrc, upc] = k.split('|') as [string, string];
        if (isrc !== '' && upc !== '') add(upc, isrc);
      }
      for (const t of read.trackRows) if (t.isrc && t.upc && mayTouchIsrc(t.isrc)) add(t.upc, t.isrc);
      const allIsrcs = [...new Set([...isrcsOf.values()].flatMap((s) => [...s]))].sort(cmp);

      // the pseudonyms of those tracks, as the track directory names them (D-262): split rows, then the participations
      // that are no row of the track in any version
      const { artistsOf, participantsOf } =
        allIsrcs.length === 0
          ? { artistsOf: new Map<string, { id: string; pseudonym: string }[]>(), participantsOf: new Map<string, { id: string; pseudonym: string }[]>() }
          : await db.snapshot(async () => {
              const splitList = await splits.listSplits({ isrcs: allIsrcs });
              const partList = await splits.listParticipations({ isrcs: allIsrcs });
              return {
                artistsOf: artistsByIsrc({ splits: splitList, participations: [], index: read.index }),
                participantsOf: artistsByIsrc({ splits: [], participations: partList, index: read.index }),
              };
            });

      const registryOf = new Map<string, typeof read.registry>();
      for (const r of read.registry) if (viewerSees(viewer, r.labelId)) (registryOf.get(r.upc) ?? registryOf.set(r.upc, []).get(r.upc))?.push(r);
      const metaOf = new Map(read.meta.map((m) => [m.upc, m]));
      const visibleSet = new Set(visible);

      const releases: Record<string, ReleaseEntry> = {};
      const artists: Record<string, ArtistView> = {};
      const named = (a: { id: string; pseudonym: string }) => {
        artists[a.id] ??= { id: a.id, pseudonym: a.pseudonym, ownerId: read.index.get(a.id)?.ownerId ?? null };
        return a.id;
      };
      for (const upc of upcs) {
        const m = metaOf.get(upc);
        const meta = m ? releaseMetaViewOf(m) : null;
        if (!visibleSet.has(upc)) {
          // another book's UPC: absent, unless its release meta (open to all, D-266) exists
          if (meta) releases[upc] = { upc, registryTitle: null, reportTitle: null, meta, isrcs: null, artists: null, participants: null, reportArtist: null, registry: [] };
          continue;
        }
        const rows = [...(registryOf.get(upc) ?? [])].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || cmp(a.labelId, b.labelId));
        const isrcs = [...(isrcsOf.get(upc) ?? [])].sort(cmp);
        const reported = titles.get(upc);
        if (isrcs.length === 0 && rows.length === 0 && !meta && !reported) continue; // nothing known of it
        const rowIds = new Set<string>();
        const artistIds: string[] = [];
        for (const isrc of isrcs)
          for (const a of artistsOf.get(isrc) ?? [])
            if (!rowIds.has(a.id)) {
              rowIds.add(a.id);
              artistIds.push(named(a));
            }
        const partIds: string[] = [];
        const seen = new Set<string>();
        for (const isrc of isrcs)
          for (const a of participantsOf.get(isrc) ?? [])
            if (!rowIds.has(a.id) && !seen.has(a.id)) {
              seen.add(a.id);
              partIds.push(named(a));
            }
        releases[upc] = {
          upc,
          registryTitle: orNull(rows[0]?.releaseTitle),
          reportTitle: reported?.title ?? null,
          meta,
          isrcs,
          artists: artistIds,
          participants: partIds,
          reportArtist: reported?.artist ?? null,
          registry: rows.map((r) => ({
            labelId: r.labelId,
            labelName: read.labelNames.get(r.labelId) ?? '?',
            releaseTitle: r.releaseTitle,
            trackCount: r.trackCount,
            releasedAt: r.releasedAt,
          })),
        };
      }
      return { releases, artists };
    },
  };
}
