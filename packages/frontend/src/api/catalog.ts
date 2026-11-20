import type { z } from 'zod';
import type * as S from '@erp/shared/api-schemas';
import * as R from '@erp/shared/api-responses';
import { call } from './client';

// Client functions of the catalogue pages: the track summary and money, the breakdown of a month,
// releases, and the audit trail of an entity. One function per operation of packages/backend/src/api/operations.ts.

const id = encodeURIComponent;

export const catalog = {
  /** Every track with B, C, ours and net from one calculation, optionally one account and report month (N5). */
  trackSummary: (query: z.input<typeof S.trackSummaryQuery> = {}) =>
    call('GET', '/tracks/summary', { query, schema: R.trackSummarySchema }),
  /** One page of the ISRCs of the catalog (D-262): found, sorted and paged by the server; no names, no money. */
  trackCatalog: (query: z.input<typeof S.trackCatalogQuery> = {}) => call('GET', '/tracks/catalog', { query, schema: R.trackCatalogPageSchema }),
  /** Whose money of one ISRC by month: allocations with labels and the state after every layer (N6). */
  trackMoney: (isrc: string) => call('GET', `/tracks/${id(isrc)}/money`, { schema: R.trackMoneySchema }),
  /** Platform and country rows of one report month of an ISRC (N7, no calculation). */
  trackBreakdown: (isrc: string, month: string) =>
    call('GET', `/tracks/${id(isrc)}/breakdown/${id(month)}`, { schema: R.trackBreakdownSchema }),
  /** Releases (UPC) with track count and net of the loaded files (N8, no calculation). */
  /** D-271: one page of the UPCs of the catalog of the releases (no names, no money). */
  releaseCatalog: (query: z.input<typeof S.releaseCatalogQuery> = {}) => call('GET', '/releases/catalog', { query, schema: R.releaseCatalogPageSchema }),
  releases: (query: z.input<typeof S.releasesQuery> = {}) =>
    call('GET', '/releases', { query, schema: R.releasesSchema }),
  /** One release: its header, tracks and registry rows (N9); no money since D-257 (the money is `masterRows`). */
  release: (upc: string, query: z.input<typeof S.releaseQuery> = {}) => call('GET', `/releases/${id(upc)}`, { query, schema: R.releaseSchema }),
  /**
   * The master money of a release or of a list of ISRCs as rows of a grain (D-251, `POST /money/master/query`): a
   * read sent as a POST, so no operator. The label view goes in the query only (`labelId` '' = «Все»): the body is strict.
   */
  masterRows: (body: z.input<typeof S.masterQueryBody>, labelId = '') =>
    call('POST', '/money/master/query', { query: (labelId ? { label: labelId } : {}) satisfies z.input<typeof S.masterQueryQuery>, body, schema: R.masterRowsSchema, readOnly: true }),
  /** The audit trail of an entity (N16). */
  audit: (query: z.input<typeof S.auditQuery> = {}) => call('GET', '/audit', { query, schema: R.auditListSchema }),
};
