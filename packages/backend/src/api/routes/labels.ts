import { Router } from 'express';
import * as S from '@erp/shared/api-schemas';
import type { Facade } from '../../facade';
import { param, parse } from '../http';

/** Labels: own labels, their Believe label strings (aliases) and accounts (D-125, D-168; no sublabel since D-232). */
export function labelsRouter(facade: Facade) {
  const { labels } = facade.modules;
  const r = Router();

  r.get('/labels', async (_req, res) => res.json(await facade.listLabels()));
  r.post('/labels', async (req, res) =>
    res.status(201).json(await labels.createLabel(parse(S.createLabelBody, req.body))),
  );
  r.post('/labels/:id/accounts', async (req, res) =>
    res.status(201).json(await labels.addAccount(param(req, 'id'), parse(S.addAccountBody, req.body).account)),
  );
  r.post('/labels/:id/accounts/:account/remove', async (req, res) =>
    res.json(await facade.removeLabelAccount(param(req, 'id'), param(req, 'account'))),
  );
  // the books of a label (D-425): all the finances; a new book starts at zero
  r.post('/labels/:id/books', async (req, res) => {
    const b = parse(S.createBookBody, req.body);
    await labels.createBook({ labelId: param(req, 'id'), name: b.name, cabinets: b.cabinets ?? [], createdBy: String(res.locals.operator) });
    res.status(201).json(await labels.getLabel(param(req, 'id')));
  });
  r.patch('/labels/books/:id', async (req, res) => {
    const book = await labels.renameBook(param(req, 'id'), parse(S.renameBookBody, req.body).name);
    res.json(await labels.getLabel(book.labelId));
  });
  r.post('/labels/books/:id/cabinets', async (req, res) => {
    const book = await labels.addBookCabinet(param(req, 'id'), parse(S.addAccountBody, req.body).account);
    res.status(201).json(await labels.getLabel(book.labelId));
  });
  r.post('/labels/books/:id/cabinets/:account/remove', async (req, res) => {
    const book = await facade.removeBookCabinet(param(req, 'id'), param(req, 'account'));
    res.json(await labels.getLabel(book.labelId));
  });
  r.post('/labels/:id/aliases', async (req, res) =>
    res.status(201).json(await labels.addAlias(param(req, 'id'), parse(S.addAliasBody, req.body).alias)),
  );

  return r;
}
