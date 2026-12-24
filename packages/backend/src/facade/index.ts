import { ValidationError } from '../shared/errors';
import { join } from 'node:path';
import type { OwnersService } from '../modules/owners';
import type { LabelsService } from '../modules/labels';
import type { SplitsService } from '../modules/splits';
import type { SourcesService } from '../modules/sources';
import type { SettlementsService } from '../modules/settlements';
import type { PubV2Service } from '../modules/pubv2';
import type { LinksService } from '../modules/links';
import type { AuditService } from '../modules/audit';
import type { AdsService } from '../modules/ads';
import { orgScope } from '../shared/org-scope';
import { openModules } from './modules';
import { createFacadeContext, type FacadeConfig } from './context';
import { splitsApi } from './splits';
import { sourcesApi } from './sources';
import { pubV2LinksApi } from './pubv2-links';
import { pubV2PreviewApi } from './pubv2-preview';
import { zeroMapApi } from './zero-map';
import { pubV2Source } from './publishing-source';
import { reportsApi } from './reports';
import { ownerViewApi } from './owner-view';
import { artistViewApi } from './artist-view';
import { payoutsApi } from './payouts';
import { auditApi } from './audit';
import { aggregatesApi } from './aggregates';
import { searchApi } from './search';
import { adsApi } from './ads-api';
import { catalogApi } from './catalog';
import { splitImportApi } from './split-import';
import { releaseRegistryApi } from './release-registry';
import { onboardingApi } from './onboarding';
import { payrollApi } from './payroll';
import { operationImportApi } from './operation-import';
import { admissionApi } from './admission';
import { cutsApi } from './cuts';
import { sublabelsApi } from './sublabels';
import { sublabelReportApi } from './sublabel-report';
import { trackMetaApi } from './track-meta';
import { releaseMetaApi } from './release-meta';
import { releasesDirectoryApi } from './releases-directory';
import { tracksApi } from './tracks';
import { moneyApi } from './money';
import { artistsCatalogApi } from './artists-catalog';
import { buyoutMarks, buyoutsApi } from './buyouts-api';
import { buyoutClosingApi } from './buyout-closing';

export type { FacadeConfig, ShareSpec } from './context';

/**
 * The facade: the only place that composes modules. It recalculates everything from scratch for every request.
 * Modules do not know about it. Every module is opened under one organization (`config.orgId`, D-170). All modules live in one PostgreSQL database (config.db, a schema per module); the
 * facade wraps writes that span modules in one transaction and reads that span them in one snapshot (D-121). The methods are grouped by topic in the sibling files; this file only opens the
 * modules and puts the groups together.
 */
export function openFacade(config: FacadeConfig) {
  const { db } = config;
  const org = orgScope(config.orgId);
  // the sources service must be of the same organization: its registry gives the loaded files every read starts from
  if (config.sources.orgId !== config.orgId)
    throw new Error('The sources service is opened under another organization than the facade');
  const opened = openModules(db, org, {
    // the original statements of the organization (D-170): two organizations may load the same file
    publishingDir: join(config.dataDir, 'orgs', config.orgId, 'files', 'publishing'),
    ...config.modules,
  });
  const owners: OwnersService = opened.owners;
  const splits: SplitsService = opened.splits;
  const buyouts = opened.buyouts;
  const labels: LabelsService = opened.labels;
  const sources: SourcesService = config.sources;
  const settlements: SettlementsService = opened.settlements;
  const pubv2: PubV2Service = opened.pubv2;
  const links: LinksService = opened.links;
  const audit: AuditService = opened.audit;
  const ads: AdsService = opened.ads;
  const adTerms = opened.adTerms;
  // D-234: the publishing of the money is the report summaries of v2 and the links (the old module is gone).
  // A song whose source is its track (D-313) follows the signed master split and, by the rule of 17.12.2026, the buyout
  // registry: a seller bought on the track gets nothing of the line (the same items the master layer reads).
  const publishing = pubV2Source(db, { pubv2, links, owners, splits, buyouts });
  const ctx = createFacadeContext(config, {
    db,
    owners,
    splits,
    buyouts,
    labels,
    sources,
    settlements,
    publishing,
    audit,
    ads,
    adTerms,
  });

  // D-322: the split reads carry the buyout marks of the registry (the signed share of a bought row, the stored version of a piece)
  const splitsPart = splitsApi(ctx, buyoutMarks(ctx, buyouts));
  const payoutsPart = payoutsApi(ctx);
  const artistPart = artistViewApi(ctx, splitsPart);
  const buyoutsPart = buyoutsApi(ctx, buyouts);
  return {
    db,
    /** The organization every module of this facade is opened under (D-170). */
    orgId: config.orgId,
    modules: { owners, splits, buyouts, labels, sources, settlements, publishing, pubv2, links, audit, ads, adTerms },
    /** The book a record of a label goes into (D-425): `400 book_required` when the label has several and none is named. */
    bookOfWrite: ctx.bookOfWrite,
    /** Loads a B17 report into a book (D-425): the named one, else the only book of the label (`400 book_required`). */
    async ingestPubV2File(input: { path: string; fileName: string; labelId?: string; bookId?: string; replace?: boolean; expectReplaces?: string[] }) {
      // D-427: publishing always comes from one place, so without a book it is the main book of the label
      const book = input.labelId && !input.bookId ? { labelId: input.labelId, bookId: (await ctx.labels.mainBook((await ctx.assertOwnLabel(input.labelId)).id)).id } : await ctx.bookOfWrite(input);
      if (!book) throw new ValidationError('A report is loaded under an own label (label=)', undefined, 'label_required');
      return pubv2.ingest({ ...input, ...book });
    },

    ...splitsPart,
    ...aggregatesApi(ctx, splitsPart),
    ...sourcesApi(ctx),
    ...reportsApi(ctx),
    ...ownerViewApi(ctx),
    ...artistPart,
    ...payoutsPart,
    ...auditApi(ctx),
    ...searchApi(ctx),
    ...adsApi(ctx, { links }),
    ...catalogApi(ctx),
    ...trackMetaApi(ctx),
    ...releaseMetaApi(ctx),
    ...releasesDirectoryApi(ctx),
    ...tracksApi(ctx),
    ...moneyApi(ctx, { links }),
    ...artistsCatalogApi(ctx, { links, artistList: artistPart.artistList }),
    ...splitImportApi(ctx, splitsPart),
    ...releaseRegistryApi(ctx),
    ...onboardingApi(ctx),
    ...payrollApi(ctx),
    ...operationImportApi(ctx, payoutsPart),
    ...admissionApi(ctx),
    ...cutsApi(ctx, payoutsPart),
    ...pubV2LinksApi(ctx, { pubv2, links }),
    ...pubV2PreviewApi(ctx, { pubv2, links }),
    ...sublabelsApi(ctx, { links }),
    ...zeroMapApi(ctx, { links, artistBalance: artistPart.artistBalance }),
    ...sublabelReportApi(ctx, { links }),
    ...buyoutsPart,
    // D-335: the closing of a deal; its cancel and document change also look after the closing
    ...buyoutClosingApi(ctx, buyouts, payoutsPart, buyoutsPart),
  };
}

export type Facade = ReturnType<typeof openFacade>;
export type { PeriodFilter } from './calculation';
