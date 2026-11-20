import { useMemo } from 'react';
import { queryOptions, useQueries, useQuery } from '@tanstack/react-query';
import type { ArtistView, ReleaseEntry } from '@erp/shared/api-responses';
import { releasesLoader } from '../releases-loader';
import * as api from '../client';
import { catalog } from '../catalog';
import { labelQuery } from '../../lib/label';
import { MONEY_QUERY } from './core';

// The release reads take the label view (D-168): `labelId` '' = «Все».
export const releaseKeys = {
  list: (q?: string, labelId = '') => ['releases', 'list', q ?? null, labelId || null] as const,
  /** Not a money key (D-257): the card of a release has no money and runs no calculation. */
  detail: (upc: string, labelId = '') => ['releases', 'detail', upc, labelId || null] as const,
  /** Not a money key: the registry has no money (D-172). */
  registry: (q?: string, labelId = '') => ['releases', 'registry', q ?? null, labelId || null] as const,
  /** D-273: one page of the catalog of the releases (UPCs only); not a money key. */
  catalog: (q: QueryReleaseCatalog) => ['releases', 'catalog', q.labelId || null, q.q, q.sort, q.dir, q.limit, q.offset] as const,
  /** D-273: the release as it is shown, one cache entry per UPC; `['releases', 'view']` is every one of them. Not a money key. */
  view: (upc: string) => ['releases', 'view', upc] as const,
};

/** The request of one page of the catalog of the releases (D-271): the label view, the search, the order, the page. */
export interface QueryReleaseCatalog {
  labelId: string;
  q: string;
  sort: 'upc' | 'title' | 'date';
  dir: 'asc' | 'desc';
  limit: number;
  offset: number;
}

/** A release view is reused for ten minutes, as a track view (D-250); a write that may change it invalidates it. */
const RELEASE_VIEW_STALE_MS = 600_000;

export const releaseQueries = {
  /** P7: net per UPC of the loaded files (N8); `q` filters on the server; under a label its tracks and units. */
  list: (q?: string, labelId = '') =>
    queryOptions({ queryKey: releaseKeys.list(q, labelId), queryFn: () => catalog.releases({ q: q || undefined, ...labelQuery(labelId) }), ...MONEY_QUERY }),
  /** P8: the header, the tracks and the registry rows of a UPC (N9), a reference read: no money, no calculation (D-257). */
  detail: (upc: string, labelId = '') =>
    queryOptions({ queryKey: releaseKeys.detail(upc, labelId), queryFn: () => catalog.release(upc, labelQuery(labelId)) }),
  /** P7 «Реестр» (D-172): the release registry of the label (every label under «Все»), no money. */
  registry: (q?: string, labelId = '') =>
    queryOptions({ queryKey: releaseKeys.registry(q, labelId), queryFn: () => api.releases.registry({ q: q || undefined, ...labelQuery(labelId) }) }),
  /** D-273: one page of the catalog of the releases, asked by the data source of the grid through `fetchQuery`. */
  catalog: (q: QueryReleaseCatalog) =>
    queryOptions({
      queryKey: releaseKeys.catalog(q),
      queryFn: () =>
        catalog.releaseCatalog({ ...labelQuery(q.labelId), ...(q.q !== '' ? { q: q.q } : {}), sort: q.sort, dir: q.dir, limit: q.limit, offset: q.offset }),
    }),
  /** D-273: the release as it is shown, through the batch loader, fresh for ten minutes. */
  view: (upc: string) => queryOptions({ queryKey: releaseKeys.view(upc), queryFn: () => releasesLoader.load(upc), staleTime: RELEASE_VIEW_STALE_MS }),
};

const NO_RELEASE = { release: null, artists: {} } as const;

/**
 * The releases of the UPCs on the screen (D-273): one cache entry per UPC, only the missing ones asked, the asks of one
 * frame in one `POST /releases/query`. `release(upc)` is `undefined` while its answer is on the way and `null` for a UPC
 * the directory gives nothing of (and for a failed ask); `artist(id)` gives the pseudonyms the arrived releases name.
 */
export function useReleases(upcs: readonly string[]) {
  const joined = upcs.join(',');
  const list = useMemo(() => [...new Set(joined === '' ? [] : joined.split(','))], [joined]);
  const entries = useQueries({
    queries: list.map((upc) => releaseQueries.view(upc)),
    combine: (results) => results.map((r) => r.data ?? (r.isError ? NO_RELEASE : undefined)),
  });
  return useMemo(() => {
    const releases = new Map<string, ReleaseEntry | null>();
    const artists = new Map<string, ArtistView>();
    list.forEach((upc, i) => {
      const entry = entries[i];
      if (!entry) return;
      releases.set(upc, entry.release);
      for (const a of Object.values(entry.artists)) artists.set(a.id, a);
    });
    return {
      release: (upc: string): ReleaseEntry | null | undefined => releases.get(upc),
      artist: (id: string): ArtistView | undefined => artists.get(id),
    };
  }, [list, entries]);
}

/** The directory entry of a UPC as the cache has it, never asked from here (the page asks the shown rows with `useReleases`). */
export function useCachedReleaseEntry(upc: string) {
  return useQuery({ ...releaseQueries.view(upc), enabled: false }).data;
}
