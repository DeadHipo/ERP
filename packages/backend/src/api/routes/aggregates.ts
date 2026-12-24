import { Router } from 'express';
import * as S from '@erp/shared/api-schemas';
import type { Facade } from '../../facade';
import { param, parse } from '../http';
import { pagedField } from '../paging';
import { drain, receiveUpload } from '../upload';
import { viewerOf } from '../viewer';
import { AppError } from '../../shared/errors';
import { RELEASE_IMPORT_MAX_BYTES } from '@erp/shared/release-import';

/** Money aggregates for the screens (D-142): payables, tracks, releases, document uses. Mounted before the owner routes. */
export function aggregatesRouter(facade: Facade, opts: { tmpDir: string }) {
  const r = Router();

  r.get('/owners/payables', async (req, res) => {
    const { limit, offset, ...q } = parse(S.payablesAsOfQuery, req.query);
    res.json(pagedField(res, await facade.ownerPayables(q), 'items', { limit, offset }));
  });
  // the payroll of a label (D-173 §1.4): json (every sheet) or one sheet as csv; before /owners/:id
  r.get('/owners/payroll', async (req, res) => {
    const q = parse(S.payrollQuery, req.query);
    if (q.format === 'csv') {
      const { fileName, text } = await facade.payrollCsv(q.label, { asOf: q.asOf, area: q.area, sheet: q.sheet, bookId: q.book }, viewerOf(res));
      const ascii = fileName.replace(/[^A-Za-z0-9._-]/g, '_');
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`);
      res.send(text);
      return;
    }
    res.json(pagedField(res, await facade.payroll(q.label, { asOf: q.asOf, area: q.area, bookId: q.book }, viewerOf(res)), 'rows', q));
  });
  r.get('/tracks/summary', async (req, res) => {
    const { limit, offset, ...q } = parse(S.trackSummaryQuery, req.query);
    res.json(pagedField(res, await facade.trackSummary(q), 'items', { limit, offset }));
  });
  // D-262: one page of ISRCs, always paged (50 by default), found and sorted by the server
  r.get('/tracks/catalog', async (req, res) => res.json(await facade.trackCatalogPage(parse(S.trackCatalogQuery, req.query))));
  // the track directory (D-245): a read sent as a POST (D-246), no operator and no audit row
  r.post('/tracks/query', async (req, res) => res.json(await facade.tracksOf(parse(S.tracksQueryBody, req.body).isrcs, viewerOf(res))));
  // the master money as rows (D-248): a read sent as a POST (D-246); the right is `can()` by `?label=`, no viewer
  r.post('/money/master/query', async (req, res) => {
    const { label } = parse(S.masterQueryQuery, req.query);
    res.json(await facade.masterRows(parse(S.masterQueryBody, req.body), label));
  });
  // the advertising allocation as rows (D-342): a read sent as a POST; the right is `can()` by `?label=` (the payer)
  r.post('/money/ads/query', async (req, res) => {
    const { label } = parse(S.adsMoneyQueryQuery, req.query);
    res.json(await facade.adsMoney(parse(S.adsMoneyQueryBody, req.body), label));
  });
  // the label history of an ISRC (D-172): navigation, not money
  r.get('/tracks/:isrc/labels', async (req, res) => res.json(await facade.trackLabels(param(req, 'isrc'))));
  r.post('/tracks/:isrc/label', async (req, res) =>
    res.status(201).json(await facade.setTrackLabel(param(req, 'isrc'), parse(S.setTrackLabelBody, req.body), viewerOf(res))),
  );
  // the metadata of a recording (D-238): navigation, not money
  r.get('/tracks/:isrc/meta', async (req, res) => res.json(await facade.trackMeta(param(req, 'isrc'))));
  r.patch('/tracks/:isrc/meta', async (req, res) =>
    res.json(await facade.setTrackMeta(param(req, 'isrc'), parse(S.trackMetaBody, req.body), res.locals.operator as string, viewerOf(res))),
  );
  r.post('/tracks/:isrc/platforms', async (req, res) =>
    res
      .status(201)
      .json(await facade.addTrackPlatform(param(req, 'isrc'), parse(S.trackPlatformBody, req.body), res.locals.operator as string, viewerOf(res))),
  );
  r.patch('/tracks/platforms/:id', async (req, res) =>
    res.json(await facade.updateTrackPlatform(param(req, 'id'), parse(S.trackPlatformPatchBody, req.body), res.locals.operator as string, viewerOf(res))),
  );
  r.post('/tracks/platforms/:id/remove', async (req, res) => res.json(await facade.removeTrackPlatform(param(req, 'id'), viewerOf(res))));
  // the metadata of a release (D-266): navigation, not money; read by everyone, written under the UPC rule
  r.get('/releases/:upc/meta', async (req, res) => res.json(await facade.releaseMeta(param(req, 'upc'))));
  r.patch('/releases/:upc/meta', async (req, res) =>
    res.json(await facade.setReleaseMeta(param(req, 'upc'), parse(S.releaseMetaBody, req.body), res.locals.operator as string, viewerOf(res))),
  );
  r.post('/releases/:upc/platforms', async (req, res) =>
    res
      .status(201)
      .json(await facade.addReleasePlatform(param(req, 'upc'), parse(S.releasePlatformBody, req.body), res.locals.operator as string, viewerOf(res))),
  );
  r.patch('/releases/platforms/:id', async (req, res) =>
    res.json(await facade.updateReleasePlatform(param(req, 'id'), parse(S.releasePlatformPatchBody, req.body), res.locals.operator as string, viewerOf(res))),
  );
  r.post('/releases/platforms/:id/remove', async (req, res) => res.json(await facade.removeReleasePlatform(param(req, 'id'), viewerOf(res))));
  r.get('/tracks/:isrc/money', async (req, res) => res.json(await facade.trackMoney(param(req, 'isrc'))));
  r.get('/tracks/:isrc/breakdown/:month', async (req, res) =>
    res.json(await facade.trackBreakdown(param(req, 'isrc'), param(req, 'month'))),
  );
  // the release registry (D-172, no money): before /releases/:upc (a static segment before the parameter)
  r.get('/releases/registry', async (req, res) => res.json(await facade.releaseRegistry(parse(S.releaseRegistryQuery, req.query))));
  // D-195: the preview of a release export against the registry (nothing written); the label is checked before the body
  r.post('/releases/preview', async (req, res) => {
    let q: { label?: string; source: 'believe' };
    try {
      q = parse(S.releasePreviewQuery, req.query);
      await facade.assertUploadLabel(q.label);
    } catch (e) {
      await drain(req);
      throw e;
    }
    const up = await receiveUpload(req, opts.tmpDir, {
      maxBytes: RELEASE_IMPORT_MAX_BYTES,
      error: () => new AppError('The release export is larger than 10 MB', 413, 'import_too_large', { maxBytes: RELEASE_IMPORT_MAX_BYTES }),
    });
    try {
      res.json(await facade.previewReleases({ path: up.path, fileName: up.fileName, labelId: q.label, source: q.source }, viewerOf(res)));
    } finally {
      await up.cleanup();
    }
  });
  // D-195: the accepted changes of a preview
  r.post('/releases/preview/apply', async (req, res) => {
    const q = parse(S.uploadLabelQuery, req.query);
    const body = parse(S.releaseApplyBody, req.body);
    res.status(201).json(await facade.applyReleases({ labelId: q.label, changes: body.changes }, viewerOf(res)));
  });
  // the catalog and the directory of the releases (D-271): navigation, not money
  r.get('/releases/catalog', async (req, res) => res.json(await facade.releaseCatalogPage(parse(S.releaseCatalogQuery, req.query), viewerOf(res))));
  r.post('/releases/query', async (req, res) => res.json(await facade.releasesOf(parse(S.releasesQueryBody, req.body).upcs, viewerOf(res))));
  r.get('/releases/:upc', async (req, res) =>
    res.json(await facade.release(param(req, 'upc'), parse(S.releaseQuery, req.query).label)),
  );
  r.get('/documents/:id/uses', async (req, res) => res.json(await facade.documentUses(param(req, 'id'), viewerOf(res))));

  return r;
}
