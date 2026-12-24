import { Router } from 'express';
import * as S from '@erp/shared/api-schemas';
import type { Facade } from '../../facade';
import { param, parse } from '../http';

/** The buyout registry of the master (D-321, D-322): deals and items; the money reads them through the split overlay. */
export function buyoutsRouter(facade: Facade) {
  const r = Router();
  const operator = (res: { locals: Record<string, unknown> }) => res.locals.operator as string;

  r.get('/buyouts', async (req, res) => {
    const q = parse(S.buyoutsQuery, req.query);
    res.json(
      await facade.listBuyouts({
        ...(q.ownerId ? { ownerId: q.ownerId } : {}),
        ...(q.artistId ? { artistId: q.artistId } : {}),
        ...(q.isrc ? { isrc: q.isrc } : {}),
        ...(q.state ? { state: q.state } : {}),
      }),
    );
  });
  r.post('/buyouts', async (req, res) => {
    const { buyerLabelId, ...body } = parse(S.createBuyoutBody, req.body);
    res.status(201).json(await facade.createBuyout({ ...body, labelId: buyerLabelId }, operator(res)));
  });
  r.post('/buyouts/items/:id/cancel', async (req, res) =>
    res.json(await facade.cancelBuyoutItem(param(req, 'id'), parse(S.cancelBuyoutBody, req.body).reason, operator(res))),
  );
  // D-335: the closing of a deal (the recommendation and the frozen amount per seller and book)
  r.get('/buyouts/:id/closing', async (req, res) => res.json(await facade.getBuyoutClosing(param(req, 'id'))));
  r.post('/buyouts/:id/closing', async (req, res) => {
    const { bookLabelId, ...body } = parse(S.setBuyoutClosingBody, req.body);
    res.json(await facade.setBuyoutClosing(param(req, 'id'), { ...body, labelId: bookLabelId }, operator(res))); // `bookId` rides in the body (D-425)
  });
  r.get('/buyouts/:id', async (req, res) => res.json(await facade.getBuyout(param(req, 'id'))));
  r.patch('/buyouts/:id', async (req, res) => {
    const { buyerLabelId, ...body } = parse(S.updateBuyoutBody, req.body);
    res.json(await facade.updateBuyout(param(req, 'id'), { ...body, ...(buyerLabelId !== undefined ? { labelId: buyerLabelId } : {}) }));
  });
  r.post('/buyouts/:id/items', async (req, res) =>
    res.status(201).json(await facade.addBuyoutItems(param(req, 'id'), parse(S.addBuyoutItemsBody, req.body).items, operator(res))),
  );
  r.post('/buyouts/:id/cancel', async (req, res) =>
    res.json(await facade.cancelBuyout(param(req, 'id'), parse(S.cancelBuyoutBody, req.body).reason, operator(res))),
  );
  return r;
}
