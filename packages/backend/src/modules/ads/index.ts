import type { Db } from '../../shared/pg-db';
import type { OrgScope } from '../../shared/org-scope';
import type { AdsRepository } from './repository';
import { createAdsService } from './service';

export * from './service';
export type { AdsRepository, ExpenseRow, ExpenseFilter } from './repository';

/** Opens the ads module under one organization (D-170) on the shared PostgreSQL database (schema `ads`, migrations/postgres/0012_ads.sql). */
export function openAdsModule(db: Db, org: OrgScope, wrap?: (base: AdsRepository) => AdsRepository) {
  return { service: createAdsService(db, org, wrap) };
}
