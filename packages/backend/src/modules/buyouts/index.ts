import type { Db } from '../../shared/pg-db';
import type { OrgScope } from '../../shared/org-scope';
import { createBuyoutsService } from './service';

export * from './service';

/** Opens the buyouts module under one organization (D-170) on the shared PostgreSQL database (schema `buyouts`, migrations/postgres/0046_buyouts.sql). */
export function openBuyoutsModule(db: Db, org: OrgScope) {
  return { service: createBuyoutsService(db, org) };
}
