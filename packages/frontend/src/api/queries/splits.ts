import { queryOptions } from '@tanstack/react-query';
import type { z } from 'zod';
import type { listQuery, participationsQuery } from '@erp/shared/api-schemas';
import * as api from '../client';
import { labelQuery } from '../../lib/label';

/** The request of one page of P15 (D-283): the label view, the search, the filters, the order and the page. */
export interface QuerySplitCatalog {
  labelId: string;
  q: string;
  state: '' | 'split' | 'unconfirmed' | 'none' | 'participation';
  sort: 'isrc' | 'title';
  dir: 'asc' | 'desc';
  limit: number;
  offset: number;
}

export const splitKeys = {
  list: (isrc?: string, artistId?: string) => ['splits', 'list', isrc ?? null, artistId ?? null] as const,
  participations: (isrc?: string, artistId?: string) =>
    ['splits', 'participations', isrc ?? null, artistId ?? null] as const,
};

type QueryPage = z.input<typeof listQuery>;

export const splitQueries = {
  /** D-283: one page of the ISRCs of P15, asked by the data source of the grid through `fetchQuery`. */
  catalog: (q: QuerySplitCatalog) =>
    queryOptions({
      queryKey: [
        'splits',
        'catalog',
        q.labelId || null,
        q.q,
        q.state,
        q.sort,
        q.dir,
        q.limit,
        q.offset,
      ] as const,
      queryFn: () =>
        api.splits.catalog({
          ...labelQuery(q.labelId),
          ...(q.q !== '' ? { q: q.q } : {}),
          ...(q.state !== '' ? { state: q.state } : {}),
          sort: q.sort,
          dir: q.dir,
          limit: q.limit,
          offset: q.offset,
        }),
    }),
  /** D-283: the splits and participations of the ISRCs on the screen, one request (the list sorted, so a key is a set). */
  ofIsrcs: (isrcs: readonly string[]) =>
    queryOptions({
      queryKey: ['splits', 'query', isrcs.join(',')] as const,
      queryFn: () => api.splits.query(isrcs),
    }),
  page: (query: QueryPage) =>
    queryOptions({ queryKey: ['splits', 'page', query] as const, queryFn: () => api.splits.list(query) }),
  /** D-285: one page of P16, asked by the data source of the grid through `fetchQuery`. */
  participationsPage: (query: z.input<typeof participationsQuery>) =>
    queryOptions({
      queryKey: ['splits', 'participationsPage', query] as const,
      queryFn: () => api.participations.list(query),
    }),
  list: (isrc?: string, artistId?: string) =>
    queryOptions({
      queryKey: splitKeys.list(isrc, artistId),
      queryFn: () => api.splits.list({ isrc, artistId }),
    }),
  participations: (isrc?: string, artistId?: string) =>
    queryOptions({
      queryKey: splitKeys.participations(isrc, artistId),
      queryFn: () => api.participations.list({ isrc, artistId }),
    }),
};
