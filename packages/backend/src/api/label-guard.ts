import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { Facade } from '../facade';
import { ValidationError } from '../shared/errors';
import { drain } from './upload';

const nonEmpty = (v: unknown): v is string => typeof v === 'string' && v !== '';

/** The label of every book a request names (D-425), resolved once by `labelGuard` and read by `requestLabelsOf`. */
const BOOK_LABELS = Symbol('bookLabels');
const bookLabelsOf = (req: Request): Map<string, string> => (req as unknown as Record<symbol, Map<string, string> | undefined>)[BOOK_LABELS] ?? new Map<string, string>();

/** The books a request names: `?book=`, `body.bookId`, `body.items[].bookId`. `?book=` given twice = `400 validation_error`. */
function requestBooksOf(req: Request): string[] {
  const ids = new Set<string>();
  const query = req.query as Record<string, unknown>;
  if (query.book !== undefined && typeof query.book !== 'string') throw new ValidationError('book must be one id');
  if (nonEmpty(query.book)) ids.add(query.book);
  const body: unknown = req.body;
  if (body && typeof body === 'object' && !Array.isArray(body)) {
    const b = body as Record<string, unknown>;
    if (nonEmpty(b.bookId)) ids.add(b.bookId);
    if (Array.isArray(b.items))
      for (const item of b.items as unknown[]) {
        const bookId = item && typeof item === 'object' ? (item as Record<string, unknown>).bookId : undefined;
        if (nonEmpty(bookId)) ids.add(bookId);
      }
  }
  return [...ids];
}

/**
 * The labels a request names: `?label=`, `body.labelId`, `body.items[].labelId` (empty strings are none);
 * `itemWithout` = an item of `body.items[]` names none. `?label=` given twice = `400 validation_error`. A book the
 * request names (D-425: `?book=`, `body.bookId`, `body.items[].bookId`) names its label too, so the rights of a label
 * manager are checked for a request that names only a book.
 */
export function requestLabelsOf(req: Request): { labelIds: string[]; itemWithout: boolean } {
  const ids = new Set<string>();
  let itemWithout = false;
  const books = bookLabelsOf(req);
  const labelOfBook = (v: unknown) => (nonEmpty(v) ? books.get(v) : undefined);
  const query = req.query as Record<string, unknown>;
  for (const l of [labelOfBook(query.book)]) if (l) ids.add(l);
  if (query.label !== undefined && typeof query.label !== 'string') throw new ValidationError('label must be one id');
  if (nonEmpty(query.label)) ids.add(query.label);
  const body: unknown = req.body;
  if (body && typeof body === 'object' && !Array.isArray(body)) {
    const b = body as Record<string, unknown>;
    if (nonEmpty(b.labelId)) ids.add(b.labelId);
    const ofBody = labelOfBook(b.bookId);
    if (ofBody) ids.add(ofBody);
    if (Array.isArray(b.items))
      for (const item of b.items as unknown[]) {
        const labelId = item && typeof item === 'object' ? (item as Record<string, unknown>).labelId : undefined;
        const ofItem = item && typeof item === 'object' ? labelOfBook((item as Record<string, unknown>).bookId) : undefined;
        if (ofItem) ids.add(ofItem);
        if (nonEmpty(labelId)) ids.add(labelId);
        else if (!ofItem) itemWithout = true;
      }
  }
  return { labelIds: [...ids], itemWithout };
}

/**
 * The labels a request names (`?label=`, `body.labelId`, `body.items[].labelId`) must be labels of the organization
 * (D-170): checked once before the route with the labels module of the organization, 404 `not_found` otherwise (a
 * foreign label is an unknown one). A second lock, not a replacement: the facade checks them too, and `400
 * label_not_own` for a sublabel stays the facade's.
 */
export function labelGuard(facade: Facade): RequestHandler {
  return async (req: Request, _res: Response, next: NextFunction) => {
    try {
      // D-425: the books first (404 for an unknown one), so that their labels count as named
      const books = new Map<string, string>();
      for (const id of requestBooksOf(req)) books.set(id, (await facade.modules.labels.getBook(id)).labelId);
      (req as unknown as Record<symbol, Map<string, string>>)[BOOK_LABELS] = books;
      for (const id of requestLabelsOf(req).labelIds) await facade.modules.labels.getLabel(id);
    } catch (e) {
      await drain(req); // an upload is refused before its body is read: let the client finish writing first
      throw e;
    }
    next();
  };
}
