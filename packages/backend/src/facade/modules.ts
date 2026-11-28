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
import { zeroSplitsWrap } from './zero-splits-source';
import { zeroAdsConfig, zeroAdsWrap } from './zero-ads-source';

/**
 * The 8 PostgreSQL modules opened under one organization (D-170): every statement of every repository is filtered by
 * `org` (`shared/org-scope.ts`), so a facade over them never sees a row of another organization. The sources module
 * is opened by the caller (`sourcesFor` in `connect-sources.ts`) under the same organization.
 */
export function openModules(db: Db, org: OrgScope, opts: { publishingDir: string; zeroSplitsFile?: string; zeroPromo?: { promo: string[]; recoup: string[]; from: string } | null }) {
  const owners = openOwnersModule(db, org).service;
  const links = openLinksModule(db, org).service;
  // D-303 (development): the splits of the ISRCs of a zero-erp download are read from it
  const zeroRaw = opts.zeroSplitsFile ?? process.env.ZERO_SPLITS_FILE;
  // a relative path is of the repository root (the same for the host and the dev containers)
  const repoPath = (p: string) => (isAbsolute(p) ? p : resolve(import.meta.dirname, '..', '..', '..', '..', p));
  const zeroFile = zeroRaw ? repoPath(zeroRaw) : undefined;
  const splits = openSplitsModule(db, org, zeroFile ? zeroSplitsWrap(zeroFile, org.id, { links, owners }) : undefined).service;
  const labels = openLabelsModule(db, org).service;
  // D-309 (development): the advertising of the promo downloads of zero-erp from ZERO_PROMO_FROM on (ZERO_PROMO_FILE,
  // ZERO_RECOUP_FILE), allocated by the splits above (the zero-erp ones when D-303 is on)
  const zeroAds = opts.zeroPromo === null ? undefined : (opts.zeroPromo ?? zeroAdsConfig(process.env, repoPath));
  return {
    owners,
    splits,
    labels,
    settlements: openSettlementsModule(db, org).service,
    pubv2: openPubV2Module(db, org, join(opts.publishingDir, 'v2')).service,
    links,
    audit: openAuditModule(db, org).service,
    ads: openAdsModule(db, org, zeroAds ? zeroAdsWrap(zeroAds, org.id, () => ({ owners, links, labels, splits })) : undefined).service,
  };
}

export type OrgModules = ReturnType<typeof openModules>;
