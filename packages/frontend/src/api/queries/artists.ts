import { queryOptions } from '@tanstack/react-query';
import type { z } from 'zod';
import type { periodQuery } from '@erp/shared/api-schemas';
import * as api from '../client';
import { reference } from '../reference';
import { labelQuery } from '../../lib/label';
import { MONEY_QUERY } from './core';

type QueryPeriod = z.input<typeof periodQuery>;
/** The request of one page of P11 (D-336): the label view, the search, the filters, the order and the page. */
export interface QueryArtistCatalog {
  labelId: string;
  q: string;
  status: '' | 'no_owner' | 'unconfirmed' | 'confirmed';
  sublabel: string;
  sort: 'pseudonym' | 'owner' | 'tracks';
  dir: 'asc' | 'desc';
  limit: number;
  offset: number;
}

// Every money read takes the label view (D-168): `labelId` '' = «Все»; the key carries it, so a switch refetches.
export const artistKeys = {
  list: (labelId = '') => ['artists', 'list', labelId || null] as const,
  detail: (artistId: string) => ['artists', 'detail', artistId] as const,
  /** A money key (`MONEY_KEYS`): the calculation of the pseudonym's reach (D-165). */
  balance: (artistId: string, period: QueryPeriod = {}, labelId = '') => ['artists', 'balance', artistId, period, labelId || null] as const,
  duplicates: () => ['artists', 'duplicates'] as const,
  /** P11 (D-336): one page of the catalog of the pseudonyms (no money). */
  catalog: (q: QueryArtistCatalog) => ['artists', 'catalog', q.labelId || null, q.q, q.status, q.sublabel, q.sort, q.dir, q.limit, q.offset] as const,
  /** A money key: one calculation for every pseudonym (P11 «Посчитать все», D-167). */
  balances: (labelId = '') => ['artists', 'balances', labelId || null] as const,
  /** The balances of a list of pseudonyms (the visible rows of P11, D-167); the key is the sorted list. */
  balancesOf: (ids: readonly string[], labelId = '', bookId = '') => ['artists', 'balances', 'ids', ids.join(','), labelId || null, bookId || null] as const,
};

export const artistQueries = {
  list: (labelId = '') => queryOptions({ queryKey: artistKeys.list(labelId), queryFn: () => api.artists.list(labelQuery(labelId)) }),
  detail: (artistId: string) =>
    queryOptions({ queryKey: artistKeys.detail(artistId), queryFn: () => api.artists.get(artistId) }),
  balance: (artistId: string, period: QueryPeriod = {}, labelId = '') =>
    queryOptions({
      queryKey: artistKeys.balance(artistId, period, labelId),
      queryFn: () => api.artists.balance(artistId, { ...period, ...labelQuery(labelId) }),
      ...MONEY_QUERY,
    }),
  duplicates: () => queryOptions({ queryKey: artistKeys.duplicates(), queryFn: () => reference.artistDuplicates() }),
  catalog: (q: QueryArtistCatalog) =>
    queryOptions({
      queryKey: artistKeys.catalog(q),
      queryFn: () =>
        api.artists.catalog({
          ...labelQuery(q.labelId),
          ...(q.q ? { q: q.q } : {}),
          ...(q.status ? { status: q.status } : {}),
          ...(q.sublabel ? { sublabel: q.sublabel } : {}),
          sort: q.sort,
          dir: q.dir,
          limit: q.limit,
          offset: q.offset,
        }),
    }),
  balances: (labelId = '') =>
    queryOptions({ queryKey: artistKeys.balances(labelId), queryFn: () => api.artists.balances(labelQuery(labelId)), ...MONEY_QUERY }),
  /** P11 (D-167): the money of the visible rows only; one calculation of the units of their union reach. */
  balancesOf: (ids: readonly string[], labelId = '', bookId = '') =>
    queryOptions({
      queryKey: artistKeys.balancesOf(ids, labelId, bookId),
      queryFn: () => api.artists.balances({ ...labelQuery(labelId), ...(bookId ? { book: bookId } : {}), ids: ids.join(',') }),
      enabled: ids.length > 0,
      ...MONEY_QUERY,
    }),
};
