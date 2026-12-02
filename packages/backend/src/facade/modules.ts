import { isAbsolute, join, resolve } from 'node:path';
import type { Db } from '../shared/pg-db';
import type { OrgScope } from '../shared/org-scope';
import { openOwnersModule } from '../modules/owners';
import { openLabelsModule } from '../modules/labels';
import { openSplitsModule } from '../modules/splits';
import { openSettlementsModule } from '../modules/settlements';
import { openPubV2Module } from '../modules/pubv2';
import { openLinksModule } from '../modules/links';
import { openAuditModule } from '../modules/audit';
import { openAdsModule } from '../modules/ads';
import { openBuyoutsModule, type ActiveBuyoutItem } from '../modules/buyouts';
import type { SplitsRepository } from '../modules/splits';
import { zeroSplitsWrap } from './zero-splits-source';
import { buyoutsWrap } from './buyouts-overlay';

/**
 * The 9 PostgreSQL modules opened under one organization (D-170): every statement of every repository is filtered by
 * `org` (`shared/org-scope.ts`), so a facade over them never sees a row of another organization. The sources module
 * is opened by the caller (`sourcesFor` in `connect-sources.ts`) under the same organization.
 *
 * The splits module is opened twice (D-321): `splits` reads through the chain repository → `zeroSplitsWrap` (when
 * configured, D-303 / D-320) → `buyoutsWrap` (the registry of buyouts laid over the versions: the money, the reports,
 * the read screens); `splitsRaw` is the same chain without `buyoutsWrap` (the signed shares: every write of the facade
 * and the reads that feed an edit form).
 *
 * `buyoutItems` (D-323, the dry run of the transfer): the items the overlay lays over the splits come from this
 * function instead of the module's `activeItems()` (in memory, no row in the schema `buyouts`, which may even be
 * missing). Absent = the module, as always.
 */
export interface ModuleOptions {
  publishingDir: string;
  zeroSplitsFile?: string;
  zeroBuyoutsFile?: string;
  buyoutItems?: () => Promise<ActiveBuyoutItem[]>;
}

export function openModules(db: Db, org: OrgScope, opts: ModuleOptions) {
  const owners = openOwnersModule(db, org).service;
  const links = openLinksModule(db, org).service;
  // D-303 (development): the splits of the ISRCs of a zero-erp download are read from it
  const zeroRaw = opts.zeroSplitsFile ?? process.env.ZERO_SPLITS_FILE;
  // a relative path is of the repository root (the same for the host and the dev containers)
  const repoPath = (p: string) => (isAbsolute(p) ? p : resolve(import.meta.dirname, '..', '..', '..', '..', p));
  const zeroFile = zeroRaw ? repoPath(zeroRaw) : undefined;
  // D-320 (development): the buyout list over the splits of zero-erp
  const buyoutsRaw = opts.zeroBuyoutsFile ?? process.env.ZERO_BUYOUTS_FILE;
  const buyoutsFile = zeroFile && buyoutsRaw ? repoPath(buyoutsRaw) : undefined;
  const zero = zeroFile ? zeroSplitsWrap(zeroFile, org.id, { links, owners }, buyoutsFile) : undefined;
  const buyouts = openBuyoutsModule(db, org).service;
  const overlay = buyoutsWrap(db, { buyouts: opts.buyoutItems ? { activeItems: opts.buyoutItems } : buyouts, owners });
  const splitsRaw = openSplitsModule(db, org, zero).service;
  const splits = openSplitsModule(db, org, (base: SplitsRepository) => overlay(zero ? zero(base) : base)).service;
  const labels = openLabelsModule(db, org).service;
  return {
    owners,
    splits,
    splitsRaw,
    buyouts,
    labels,
    settlements: openSettlementsModule(db, org).service,
    pubv2: openPubV2Module(db, org, join(opts.publishingDir, 'v2')).service,
    links,
    audit: openAuditModule(db, org).service,
    ads: openAdsModule(db, org).service,
  };
}

export type OrgModules = ReturnType<typeof openModules>;
