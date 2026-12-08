import { queryOptions } from '@tanstack/react-query';
import type { z } from 'zod';
import type { adsCatalogQuery, adsMoneyQueryBody, adsQuery, recoupTermsQuery } from '@erp/shared/api-schemas';
import { catalog } from '../catalog';
import { ads } from '../client';
import { MONEY_QUERY } from './core';

type QueryList = z.input<typeof adsQuery>;
type QueryCatalog = z.input<typeof adsCatalogQuery>;
type QueryMoney = z.input<typeof adsMoneyQueryBody>;
type QueryTerms = z.input<typeof recoupTermsQuery>;

/** Every answer comes from a recalculation or carries money: money keys (`MONEY_KEYS`), never fresh. */
export const adKeys = {
  list: (filter: QueryList = {}) => ['ads', 'list', filter] as const,
  detail: (id: string) => ['ads', 'detail', id] as const,
  catalog: (filter: QueryCatalog = {}) => ['ads', 'catalog', filter] as const,
  money: (body: QueryMoney, labelId = '') => ['ads', 'money', body, labelId] as const,
  terms: (filter: QueryTerms = {}) => ['ads', 'terms', filter] as const,
};

export const adQueries = {
  list: (filter: QueryList = {}) => queryOptions({ queryKey: adKeys.list(filter), queryFn: () => ads.list(filter), ...MONEY_QUERY }),
  detail: (id: string) => queryOptions({ queryKey: adKeys.detail(id), queryFn: () => ads.get(id), ...MONEY_QUERY }),
  audit: (id: string) => queryOptions({ queryKey: ['audit', 'list', id] as const, queryFn: () => catalog.audit({ entityId: id, limit: 200 }), staleTime: 0 }),
  catalog: (filter: QueryCatalog = {}) => queryOptions({ queryKey: adKeys.catalog(filter), queryFn: () => ads.catalog(filter), ...MONEY_QUERY }),
  /** `POST /money/ads/query` (D-342): the allocation as rows of a grain, under the payer label of the switch. */
  money: (body: QueryMoney, labelId = '') =>
    queryOptions({ queryKey: adKeys.money(body, labelId), queryFn: () => ads.moneyQuery(body, labelId), ...MONEY_QUERY }),
  terms: (filter: QueryTerms = {}) => queryOptions({ queryKey: adKeys.terms(filter), queryFn: () => ads.recoupTerms(filter), ...MONEY_QUERY }),
};
