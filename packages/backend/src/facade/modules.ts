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
import { zeroSplitsWrap } from './zero-splits-source';

/**
 * The 9 PostgreSQL modules opened under one organization (D-170): every statement of every repository is filtered by
 * `org` (`shared/org-scope.ts`), so a facade over them never sees a row of another organization. The sources module
 * is opened by the caller (`sourcesFor` in `connect-sources.ts`) under the same organization.
 *
 * The splits are read as signed (section C of the buyouts SPEC: the overlay of D-321 is gone; the buyout is the layer
 * `layers/buyout.ts`), through `zeroSplitsWrap` when configured (D-303).
 *
 * `buyoutItems` (D-323, the dry run of the transfer): the items of the registry the money reads (`buyouts.activeItems()`
 * in `calculate()`) and the marks of the split reads come from this function instead of the module (in memory, no row
 * in the schema `buyouts`, which may even be missing). Absent = the module, as always.
 */
export interface ModuleOptions {
  publishingDir: string;
  zeroSplitsFile?: string;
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
  const zero = zeroFile ? zeroSplitsWrap(zeroFile, org.id, { links, owners }) : undefined;
  const module = openBuyoutsModule(db, org).service;
  const items = opts.buyoutItems;
  const buyouts: typeof module = items
    ? Object.assign(Object.create(module) as typeof module, { activeItems: (): Promise<ActiveBuyoutItem[]> => items() })
    : module;
  const splits = openSplitsModule(db, org, zero).service;
  const labels = openLabelsModule(db, org).service;
  const ads = openAdsModule(db, org).service;
  return {
    owners,
    splits,
    buyouts,
    labels,
    settlements: openSettlementsModule(db, org).service,
    pubv2: openPubV2Module(db, org, join(opts.publishingDir, 'v2')).service,
    links,
    audit: openAuditModule(db, org).service,
    ads,
    // the no-recoup rules the money reads (D-340, `Modules.adTerms`); a preview replaces it with draft terms
    adTerms: { activeTerms: () => ads.activeTerms() },
  };
}

export type OrgModules = ReturnType<typeof openModules>;
