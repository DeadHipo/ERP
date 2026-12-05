import type { LinksService } from '../modules/links';
import type { FacadeContext } from './context';
import type { artistViewApi } from './artist-view';

/** The default size of a page of the catalog of the pseudonyms (as the tracks and the releases, D-262, D-271). */
const CATALOG_PAGE = 50;
const NAME_ORDER = new Intl.Collator('ru', { sensitivity: 'base', numeric: true });

type ArtistItem = Awaited<ReturnType<ReturnType<typeof artistViewApi>['artistList']>>[number];

/**
 * The ISRCs and report months of the live terms of a sublabel (D-336): `inTerm(isrc, month)` is true when a term of that
 * ISRC covers the month (`validFrom` inclusive, `validTo` exclusive, both month starts, D-218). An unknown sublabel is 404.
 */
export async function sublabelTermIndex(ctx: FacadeContext, links: LinksService, sublabelId: string) {
  await ctx.labels.getSublabel(sublabelId);
  const terms = await links.sublabelTerms({ sublabelId });
  const byIsrc = new Map<string, { validFrom: string; validTo: string | null }[]>();
  for (const t of terms) byIsrc.set(t.isrc, [...(byIsrc.get(t.isrc) ?? []), { validFrom: t.validFrom, validTo: t.validTo }]);
  const inTerm = (isrc: string, month: string) => {
    const day = `${month.slice(0, 7)}-01`;
    return (byIsrc.get(isrc) ?? []).some((t) => t.validFrom <= day && (t.validTo === null || day < t.validTo));
  };
  return { isrcs: [...byIsrc.keys()].sort(), inTerm };
}

/**
 * `GET /artists/catalog` (D-336, P11): one page of the pseudonyms as the catalogs of the tracks and the releases. The
 * rows are the very items of `artistList` (under a label the pseudonyms visible under it); found by `q` in the
 * pseudonym or the owner's name, filtered by `status` and `sublabel` (a split row or a participation, any period, on an
 * ISRC of a live term of it), sorted by pseudonym, owner or tracks; always paged. No money: the money of the rows is
 * `POST /money/master/query` (scope artists, grain artist).
 */
export function artistsCatalogApi(ctx: FacadeContext, m: { links: LinksService; artistList: ReturnType<typeof artistViewApi>['artistList'] }) {
  const { owners, splits, db } = ctx;
  return {
    async artistCatalogPage(f: {
      label?: string;
      q?: string;
      status?: 'no_owner' | 'unconfirmed' | 'confirmed';
      sublabel?: string;
      sort?: 'pseudonym' | 'owner' | 'tracks';
      dir?: 'asc' | 'desc';
      limit?: number;
      offset?: number;
    }) {
      let items: ArtistItem[] = await m.artistList({ label: f.label });
      if (f.sublabel) {
        const { isrcs } = await sublabelTermIndex(ctx, m.links, f.sublabel);
        const on = new Set<string>();
        if (isrcs.length > 0) {
          await db.snapshot(async () => {
            const [idx, splitList, partList] = await Promise.all([
              owners.artistIndex(),
              splits.listSplits({ isrcs }),
              splits.listParticipations({ isrcs }),
            ]);
            const canon = (id: string) => idx.get(id)?.id ?? id;
            for (const s of splitList) for (const sh of s.shares) on.add(canon(sh.artistId));
            for (const p of partList) on.add(canon(p.artistId));
          });
        }
        items = items.filter((a) => on.has(a.id));
      }
      if (f.status) items = items.filter((a) => a.status === f.status);
      const needle = (f.q ?? '').trim().toLocaleLowerCase('ru');
      if (needle !== '')
        items = items.filter((a) => [a.pseudonym, a.owner?.name ?? ''].some((s) => s.toLocaleLowerCase('ru').includes(needle)));
      const sign = f.dir === 'desc' ? -1 : 1;
      const byName = (x: ArtistItem, y: ArtistItem) => NAME_ORDER.compare(x.pseudonym, y.pseudonym) || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0);
      const sorted = [...items].sort((x, y) => {
        if (f.sort === 'owner') {
          const ox = x.owner?.name ?? null;
          const oy = y.owner?.name ?? null;
          // a pseudonym without an owner is last in both directions
          if (ox === null || oy === null) return ox === oy ? byName(x, y) : ox === null ? 1 : -1;
          return sign * NAME_ORDER.compare(ox, oy) || byName(x, y);
        }
        if (f.sort === 'tracks') return sign * (x.tracks - y.tracks) || byName(x, y);
        return sign * byName(x, y);
      });
      const limit = f.limit ?? CATALOG_PAGE;
      const offset = f.offset ?? 0;
      return { items: sorted.slice(offset, offset + limit), total: sorted.length, limit, offset };
    },
  };
}
