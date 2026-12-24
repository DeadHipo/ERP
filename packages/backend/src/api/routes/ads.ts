import { Router } from 'express';
import * as S from '@erp/shared/api-schemas';
import type { Facade } from '../../facade';
import { param, parse } from '../http';
import { defaultLimit } from '../paging';
import { viewerOf } from '../viewer';

/**
 * Advertising expenses (D-155, D-156, D-340, D-342): the facts (preview / apply), the catalog of their ISRCs and the
 * no-recoup rules. Every static path is registered before `GET /ads/:id`. The money as rows is
 * `POST /money/ads/query` (`aggregatesRouter`).
 */
export function adsRouter(facade: Facade) {
  const r = Router();

  r.get('/ads', async (req, res) => {
    const q = parse(S.adsQuery, req.query);
    const limit = q.limit ?? defaultLimit(res);
    res.json(
      await facade.listAds({
        ...(q.isrc ? { isrc: q.isrc } : {}),
        ...(q.from ? { from: q.from } : {}),
        ...(q.to ? { to: q.to } : {}),
        ...(q.includeInactive === 'true' ? { includeInactive: true } : {}),
        ...(limit !== undefined ? { limit } : {}),
        ...(q.offset !== undefined ? { offset: q.offset } : {}),
        ...(q.label ? { labelId: q.label } : {}),
        ...(q.book ? { bookId: q.book } : {}),
      }),
    );
  });
  r.get('/ads/catalog', async (req, res) => {
    const { hasTerm, ...q } = parse(S.adsCatalogQuery, req.query);
    res.json(await facade.adsCatalogPage({ ...q, ...(hasTerm ? { hasTerm: hasTerm === 'true' } : {}) }));
  });
  // a preview writes nothing and leaves no audit row (`RESPONSE_SUMMARY_ROUTES`)
  r.post('/ads/preview', async (req, res) => res.json(await facade.previewAds(parse(S.adsBatchBody, req.body).items)));
  r.post('/ads/apply', async (req, res) => res.status(201).json(await facade.applyAds(parse(S.adsBatchBody, req.body).items)));

  r.get('/ads/recoup-terms', async (req, res) => {
    const { includeCancelled, ...q } = parse(S.recoupTermsQuery, req.query);
    res.json(await facade.listRecoupTerms({ ...q, ...(includeCancelled === 'true' ? { includeCancelled: true } : {}) }));
  });
  r.post('/ads/recoup-terms/preview', async (req, res) =>
    res.json(await facade.previewRecoupTerms(parse(S.recoupTermsPreviewBody, req.body).items)),
  );
  r.post('/ads/recoup-terms/apply', async (req, res) => {
    const body = parse(S.recoupTermsApplyBody, req.body);
    res.status(201).json(await facade.applyRecoupTerms(body.items, body.expected, res.locals.operator as string));
  });
  r.patch('/ads/recoup-terms/:id', async (req, res) =>
    res.json(await facade.updateRecoupTermComment(param(req, 'id'), parse(S.updateRecoupTermBody, req.body).comment)),
  );

  r.get('/ads/:id', async (req, res) => res.json(await facade.getAd(param(req, 'id'), viewerOf(res))));
  r.patch('/ads/:id', async (req, res) => res.json(await facade.updateAd(param(req, 'id'), parse(S.updateAdBody, req.body), viewerOf(res))));
  r.post('/ads/:id/deactivate', async (req, res) =>
    res.json(await facade.deactivateAd(param(req, 'id'), parse(S.deactivateAdBody, req.body).reason, viewerOf(res))),
  );

  return r;
}
