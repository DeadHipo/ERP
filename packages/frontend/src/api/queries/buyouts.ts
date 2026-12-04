import { queryOptions } from '@tanstack/react-query';
import type { z } from 'zod';
import type { buyoutsQuery } from '@erp/shared/api-schemas';
import * as api from '../client';

type Query = z.input<typeof buyoutsQuery>;

export const buyoutKeys = {
  list: (q: Query) => ['buyouts', 'list', q.ownerId ?? null, q.artistId ?? null, q.isrc ?? null, q.state ?? null] as const,
  deal: (id: string) => ['buyouts', 'deal', id] as const,
  closing: (id: string) => ['buyouts', 'closing', id] as const,
};

/** The buyout registry (D-322): the deals (`GET /buyouts`) and one deal with its items and price (`GET /buyouts/:id`). */
export const buyoutQueries = {
  list: (q: Query = {}) => queryOptions({ queryKey: buyoutKeys.list(q), queryFn: () => api.buyouts.list(q) }),
  deal: (id: string) => queryOptions({ queryKey: buyoutKeys.deal(id), queryFn: () => api.buyouts.get(id) }),
  /** D-335: the closing of a deal per seller and book (`GET /buyouts/:id/closing`). */
  closing: (id: string) => queryOptions({ queryKey: buyoutKeys.closing(id), queryFn: () => api.buyouts.closing(id) }),
};
