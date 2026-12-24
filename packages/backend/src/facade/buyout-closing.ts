import { BUYOUT_CLOSING } from '@erp/shared/operation-kinds';
import { ConflictError, RuleViolationError, ValidationError } from '../shared/errors';
import { Decimal, ZERO } from '../shared/money';
import type { OperationView } from '../modules/settlements';
import { calculate } from './calculation';
import { scoped } from './scope';
import type { FacadeContext } from './context';
import type { payoutsApi } from './payouts';
import type { buyoutsApi } from './buyouts-api';
import type { BuyoutsService } from '../modules/buyouts';

// D-335: the closing of a buyout deal. A bought track leaves the seller's position from the start (the registry's
// items «from the start», the layer `layers/buyout.ts`): every later recalculation of it (an MC, a split, a late
// report) is the label's. What the seller was paid for it before the buyout leaves his position with it: one
// adjustment per seller and book, dated the buyout, citing the deal's buyout contract (`buyout-closing:<dealId>`).
// The amount is the operator's and is frozen; the recommendation is the seller's confirmed row money on the bought
// ISRCs in the report months before the month of the buyout, computed without this deal's items. The layers, the
// balance and `calculate()` are untouched: the closing is an operation like any other.

type Writes = Pick<ReturnType<typeof payoutsApi>, 'createOperation'>;
type Deals = Pick<ReturnType<typeof buyoutsApi>, 'cancelBuyout' | 'updateBuyout'>;

export interface BuyoutClosingBook {
  /** The book (own label) of the money; null = files without a label. */
  labelId: string | null;
  labelName: string | null;
  /** The book of the money (D-425); null = files without a label. */
  bookId: string | null;
  bookName: string | null;
  /** The seller's confirmed row money on the bought ISRCs before the month of the buyout, in cents rounded half up. */
  recommended: string;
  /** The active closing of this seller and book, if any (its amount as the seller's gain, positive). */
  closing: { operationId: string; amount: string; date: string; comment: string; createdAt: string } | null;
}

export interface BuyoutClosingSeller {
  artistId: string;
  pseudonym: string;
  /** The earliest buyout date of the seller's live items in the deal (the date of the closing). */
  buyoutDate: string | null;
  /** The first report month that is not the seller's any more: the recommendation counts the months before it. */
  boundMonth: string | null;
  isrcCount: number;
  books: BuyoutClosingBook[];
}

const cents = (d: Decimal) => d.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

export function buyoutClosingApi(ctx: FacadeContext, buyouts: BuyoutsService, writes: Writes, deals: Deals) {
  const { db, owners, settlements, modules, opDocIds, labels } = ctx;

  const closingOps = async (dealId: string): Promise<OperationView[]> =>
    (await settlements.listOperations({ kind: 'adjustment' })).filter((o) => o.active && o.externalRef === BUYOUT_CLOSING + dealId);

  /** The sellers of the live items of a deal (by live pseudonym), their ISRCs and earliest buyout date. */
  async function sellersOf(dealId: string) {
    const deal = await buyouts.getDeal(dealId);
    const index = await owners.artistIndex();
    const live = (id: string) => index.get(id)?.id ?? id;
    const sellers = new Map<string, { isrcs: Set<string>; buyoutDate: string; itemIds: Set<string> }>();
    for (const i of deal.items) {
      if (i.cancelledAt !== null) continue;
      const a = live(i.artistId);
      const s = sellers.get(a) ?? { isrcs: new Set<string>(), buyoutDate: i.buyoutDate, itemIds: new Set<string>() };
      s.isrcs.add(i.isrc);
      s.itemIds.add(i.id);
      if (i.buyoutDate < s.buyoutDate) s.buyoutDate = i.buyoutDate;
      sellers.set(a, s);
    }
    return { deal, index, live, sellers };
  }

  /**
   * `GET /buyouts/:id/closing`: per seller and book the recommended closing (the seller's confirmed row money on the
   * deal's ISRCs before the month of the buyout, this deal's items left out) and the active closing. One
   * calculation over the deal's ISRCs.
   */
  async function getBuyoutClosing(dealId: string): Promise<{ dealId: string; documentId: string | null; sellers: BuyoutClosingSeller[] }> {
    const docIds = await opDocIds();
    return db.snapshot(async () => {
      const { deal, index, live, sellers } = await sellersOf(dealId);
      const ops = await closingOps(dealId);
      const own = await labels.listLabels();
      const names = new Map(own.map((l) => [l.id, l.name]));
      // D-425: a closing is of a seller in a book
      const bookOf = new Map(own.flatMap((l) => l.books.map((b) => [b.id, b] as const)));
      const recommended = new Map<string, Map<string | null, Decimal>>();
      const allIsrcs = [...new Set([...sellers.values()].flatMap((s) => [...s.isrcs]))];
      if (allIsrcs.length > 0) {
        const ours = new Set([...sellers.values()].flatMap((s) => [...s.itemIds]));
        const items = (await buyouts.activeItems()).filter((i) => !ours.has(i.itemId));
        const m = scoped(modules, { isrcs: allIsrcs, publishingLines: false });
        const calc = await calculate({ ...m, buyouts: { activeItems: () => Promise.resolve(items) } }, docIds);
        for (const u of calc.units) {
          for (const a of u.allocations) {
            if (a.kind !== 'row' || a.category !== 'B') continue;
            const s = sellers.get(a.artistId);
            if (!s || !s.isrcs.has(u.isrc) || u.reportingMonth >= s.buyoutDate.slice(0, 7)) continue;
            const byBook = recommended.get(a.artistId) ?? new Map<string | null, Decimal>();
            byBook.set(u.bookId, (byBook.get(u.bookId) ?? ZERO).add(a.amount));
            recommended.set(a.artistId, byBook);
          }
        }
      }
      const ids = new Set([...sellers.keys(), ...ops.flatMap((o) => (o.artistId ? [live(o.artistId)] : []))]);
      const out: BuyoutClosingSeller[] = [...ids].map((artistId) => {
        const s = sellers.get(artistId);
        const rec = recommended.get(artistId) ?? new Map<string | null, Decimal>();
        const mine = ops.filter((o) => o.artistId !== null && live(o.artistId) === artistId);
        const books = new Set<string | null>([...rec.keys(), ...mine.map((o) => o.bookId)]);
        // nothing earned and nothing closed yet: the buying label of the deal, else every own label (a closing may be
        // needed for a payout of the history without any income in the loaded reports)
        if (books.size === 0) for (const l of own) if (!deal.labelId || deal.labelId === l.id) for (const b of l.books) books.add(b.id);
        return {
          artistId,
          pseudonym: index.get(artistId)?.pseudonym ?? '?',
          buyoutDate: s?.buyoutDate ?? null,
          boundMonth: s ? s.buyoutDate.slice(0, 7) : null,
          isrcCount: s?.isrcs.size ?? 0,
          books: [...books].map((bookId) => {
            const op = mine.find((o) => o.bookId === bookId);
            const labelId = bookId ? (bookOf.get(bookId)?.labelId ?? null) : null;
            return {
              labelId,
              labelName: labelId ? (names.get(labelId) ?? null) : null,
              bookId,
              bookName: bookId ? (bookOf.get(bookId)?.name ?? null) : null,
              recommended: cents(rec.get(bookId) ?? ZERO).toFixed(2),
              closing: op
                ? { operationId: op.id, amount: new Decimal(-op.amountCents).div(100).toFixed(2), date: op.date, comment: op.comment, createdAt: op.createdAt }
                : null,
            };
          }),
        };
      });
      out.sort((x, y) => x.pseudonym.localeCompare(y.pseudonym) || x.artistId.localeCompare(y.artistId));
      return { dealId: deal.id, documentId: deal.documentId, sellers: out };
    });
  }

  return {
    /** `GET /buyouts/:id/closing`. */
    getBuyoutClosing,

    /**
     * `POST /buyouts/:id/closing`: set the closing of one seller in one book (the amount the seller's position gains,
     * ≥ 0; 0 removes it). The active closing of the pair is deactivated and the new one written in one transaction:
     * an adjustment of the amount negated, dated the seller's earliest buyout date, citing the deal's contract.
     */
    async setBuyoutClosing(dealId: string, input: { artistId: string; labelId?: string | undefined; bookId?: string | undefined; amount: string; comment?: string | null | undefined }, operator: string) {
      const amount = new Decimal(input.amount);
      if (amount.isNegative() || !amount.mul(100).isInteger())
        throw new ValidationError('The closing is a non-negative amount in whole cents', { amount: input.amount }, 'invalid_amount');
      await db.transaction(async () => {
        const { deal, live, sellers } = await sellersOf(dealId);
        if (deal.cancelledAt !== null) throw new ConflictError('The deal is cancelled', 'buyout_cancelled');
        const artistId = live(input.artistId);
        // D-425: the book of the closing (a label alone = its only book, else `400 book_required`)
        const book = await ctx.bookOfWrite(input);
        if (!book) throw new ValidationError('A closing is set in a book of a label (labelId or bookId)', undefined, 'label_required');
        const ops = (await closingOps(dealId)).filter((o) => o.artistId !== null && live(o.artistId) === artistId && o.bookId === book.bookId);
        const s = sellers.get(artistId);
        if (!s && !(amount.isZero() && ops.length > 0))
          throw new RuleViolationError('The pseudonym sells nothing live in this deal', 'buyout_closing_seller', { artistId: input.artistId });
        for (const o of ops) await settlements.deactivate(o.id, `закрытие выкупа заменено (${operator})`);
        if (amount.isZero() || !s) return;
        if (!deal.documentId)
          throw new RuleViolationError('A closing cites the contract of the deal: the deal waits for it', 'buyout_closing_document');
        await writes.createOperation({
          kind: 'adjustment',
          direction: 'in',
          amount: amount.neg().toFixed(2),
          artistId,
          documentId: deal.documentId,
          date: s.buyoutDate,
          comment: input.comment?.trim() || `Закрыто выкупом: выплаченное за выкупленные треки до ${s.buyoutDate.slice(0, 7)}`,
          labelId: book.labelId,
          bookId: book.bookId,
          externalRef: BUYOUT_CLOSING + dealId,
        });
      });
      return getBuyoutClosing(dealId);
    },

    /** `POST /buyouts/:id/cancel` (D-322) also deactivates the deal's closings (D-335). */
    async cancelBuyout(id: string, reason: string, operator: string) {
      return db.transaction(async () => {
        const card = await deals.cancelBuyout(id, reason, operator);
        for (const o of await closingOps(id)) await settlements.deactivate(o.id, `сделка выкупа отменена: ${reason}`);
        return card;
      });
    },

    /** `PATCH /buyouts/:id` (D-322): the document of a deal with a closing is not changed (the closing cites it, D-335). */
    async updateBuyout(id: string, input: Parameters<Deals['updateBuyout']>[1]) {
      return db.transaction(async () => {
        if (input.documentId !== undefined && (await closingOps(id)).length > 0) {
          const deal = await buyouts.getDeal(id);
          if (input.documentId !== deal.documentId)
            throw new ConflictError('The closing cites the document of the deal: remove the closing first', 'buyout_closing_exists');
        }
        return deals.updateBuyout(id, input);
      });
    },
  };
}
