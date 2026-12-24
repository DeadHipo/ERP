import type { CutView, OperationView } from '../modules/settlements';
import { Decimal, ZERO } from '../shared/money';
import { calculate, type Calculation } from './calculation';
import { scoped } from './scope';
import { ownerReach, ownersReach } from './owner-scope';
import { parseIdList } from './aggregates';
import { ownerBalance, ownerIndex } from './balance';
import { cutBoundsOf, cutCalculationBy, cutOperationsBy } from './as-of';
import { randomUUID } from 'node:crypto';
import { ValidationError } from '../shared/errors';
import type { FacadeContext } from './context';
import { ALL_VIEWER, type Viewer } from './viewer';
import type { payoutsApi } from './payouts';
import { CUT_TRANSFER } from '@erp/shared/operation-kinds';

// The cuts (D-198): the state of a label's book at a moment, cumulative. A cut is a view of the very balance (the one
// calculation cut by the bounds, `as-of.ts`) plus the operations attributed to it (`operations.cut_id`); nothing is
// stored but the cut itself, and `calculate()` and the layers never see it. The state is per position (D-181: a
// pseudonym's or the owner's own), never netted over the owner.

/** A position is settled at the cut when |balance| < 1 cent. */
const CENT = new Decimal('0.01');

export interface CutPosition {
  ownerId: string;
  ownerName: string;
  /** null = the owner's own position (publishing and operations without a pseudonym). */
  artistId: string | null;
  pseudonym: string | null;
  balance: Decimal;
  /** |balance| < 0.01: nothing to bring to zero (the client never compares money). */
  settled: boolean;
}

type Ctx = Pick<FacadeContext, 'db' | 'owners' | 'settlements' | 'modules' | 'opDocIds' | 'labelContext'>;
type Op = OperationView;

/** One read for every cut: one full calculation, every operation, the cuts and the owners. */
async function readWorld(ctx: Ctx, calc?: Calculation) {
  const { db, owners, settlements, modules, opDocIds } = ctx;
  const read = await db.snapshot(async () => ({
    ownerList: await owners.listOwners(),
    ops: await settlements.listOperations({}),
    cuts: await settlements.listCuts({}),
  }));
  return { ...read, calc: calc ?? (await calculate(modules, await opDocIds())) };
}
type World = Awaited<ReturnType<typeof readWorld>>;

/**
 * The world of one owner: the calculation of the units of its reach only (D-163: the balance over the reach equals the
 * full one, `tests/scope.test.ts`), so the owner's page and the transfer do not recalculate the whole catalogue.
 */
async function ownerWorld(ctx: Ctx, ownerId: string): Promise<World> {
  const { isrcs } = await ownerReach(ctx.modules, ownerId); // as the owner balance (`balanceWithFiles`)
  return readWorld(ctx, await calculate(scoped(ctx.modules, { isrcs }), await ctx.opDocIds()));
}

/** The inputs of every balance at a cut (or now, without a cut): the calculation and the operations cut by its bounds. */
function inputsAt(w: World, cut: CutView | null) {
  const bounds = cut ? cutBoundsOf(cut, w.cuts) : null;
  const calc = bounds ? cutCalculationBy(w.calc, bounds) : w.calc;
  const opsOf = new Map<string, Op[]>();
  for (const o of bounds ? cutOperationsBy(w.ops, bounds) : w.ops) if (o.ownerId) (opsOf.get(o.ownerId) ?? opsOf.set(o.ownerId, []).get(o.ownerId))?.push(o);
  return { calc, index: ownerIndex(calc), opsOf };
}

/** One owner's book of a label from those inputs: its positions (every pseudonym with the book, and the owner's own) and the book. */
function ownerBookAt(inputs: ReturnType<typeof inputsAt>, owner: { id: string; name: string }, labelId: string, bookId: string) {
  const { calc, index, opsOf } = inputs;
  const b = ownerBalance(calc, owner.id, opsOf.get(owner.id) ?? [], {}, index.get(owner.id) ?? { units: [], publishing: [] }, { labelId, bookId });
  const positions: CutPosition[] = [];
  for (const a of b.artists) {
    const book = Object.values(a.byLabel).find((x) => x.bookId === bookId);
    if (book) positions.push({ ownerId: owner.id, ownerName: owner.name, artistId: a.artistId, pseudonym: a.pseudonym, balance: book.position, settled: book.position.abs().lt(CENT) });
  }
  const book = Object.values(b.byLabel).find((x) => x.bookId === bookId);
  if (book) positions.push({ ownerId: owner.id, ownerName: owner.name, artistId: null, pseudonym: null, balance: book.ownerPosition, settled: book.ownerPosition.abs().lt(CENT) });
  return { positions, book };
}

/** Every position of the cut's book at the cut (the owners visible under its label), the settled ones too. */
async function positionsAt(ctx: Ctx, w: World, cut: CutView, visible?: Set<string>): Promise<CutPosition[]> {
  const ownerIds = visible ?? (await ctx.labelContext(cut.labelId))?.visible.ownerIds;
  const inputs = inputsAt(w, cut);
  const out = w.ownerList.filter((o) => ownerIds?.has(o.id)).flatMap((o) => ownerBookAt(inputs, o, cut.labelId, cut.bookId).positions);
  return out.sort((x, y) => x.ownerName.localeCompare(y.ownerName) || (x.pseudonym ?? '').localeCompare(y.pseudonym ?? ''));
}

type Book = { earned: Decimal; paid: Decimal; adsCharged: Decimal; payable: Decimal };
const FIELDS = ['earned', 'paid', 'adsCharged', 'payable'] as const;
/** The movement of a book between two states (a missing book is zero): earned, paid, ads, the rest of payable, payable. */
function movement(from: Book | undefined, to: Book | undefined) {
  const d = Object.fromEntries(FIELDS.map((k) => [k, (to?.[k] ?? ZERO).minus(from?.[k] ?? ZERO)])) as Record<(typeof FIELDS)[number], Decimal>;
  // the rest: what moved payable besides the income, the payouts and the ads (recoup, adjustments, credits …)
  return { ...d, other: d.payable.minus(d.earned).plus(d.paid).plus(d.adsCharged) };
}

/** Nothing of the owner in the book: every position and every field at zero (the view always names its label's book). */
const emptyBook = (x: { positions: CutPosition[]; book: Book | undefined }) =>
  x.positions.every((p) => p.balance.isZero()) && FIELDS.every((k) => (x.book?.[k] ?? ZERO).isZero());

const unsettledIn = (positions: CutPosition[]) => positions.filter((p) => !p.settled);

/**
 * The signal «незакрытые на срезе» (D-200): every cut (of a label, or of every label) with a position not at zero.
 * Nothing is calculated when there is no cut; `calc` = a full calculation with the operations' documents the caller
 * already has (the overview). The cost is cuts × visible owners × one balance.
 */
export async function unsettledCuts(ctx: Ctx, labelId?: string, calc?: Calculation) {
  const cuts = await ctx.settlements.listCuts(labelId === undefined ? {} : { labelId });
  if (cuts.length === 0) return [];
  const w = await readWorld(ctx, calc);
  const out = [];
  const visibleOf = new Map<string, Set<string> | undefined>(); // the visibility of a label, once per label
  for (const cut of cuts) {
    if (!visibleOf.has(cut.labelId)) visibleOf.set(cut.labelId, (await ctx.labelContext(cut.labelId))?.visible.ownerIds);
    const unsettled = unsettledIn(await positionsAt(ctx, w, cut, visibleOf.get(cut.labelId))).length;
    if (unsettled > 0) out.push({ cutId: cut.id, labelId: cut.labelId, name: cut.name, cutDate: cut.cutDate, unsettled });
  }
  return out;
}

export function cutsApi(ctx: FacadeContext, writes: Pick<ReturnType<typeof payoutsApi>, 'createOperation'>) {
  const { db, owners, settlements, assertOwnLabel, bookOfWrite, scopeOf } = ctx;

  return {
    async listCuts(labelId?: string, bookId?: string) {
      if (labelId !== undefined) await assertOwnLabel(labelId);
      const names = new Map((await ctx.labels.listBooks()).map((b) => [b.id, b.name]));
      const view = await ctx.viewOf(labelId, bookId);
      const cuts = await settlements.listCuts(view === undefined ? {} : view.bookId ? { bookId: view.bookId } : { labelId: view.labelId });
      return cuts.map((c) => ({ ...c, bookName: names.get(c.bookId) ?? null }));
    },
    getCut: (id: string) => settlements.getCut(id),
    async createCut(input: { labelId?: string; bookId?: string; name: string; cutDate: string; masterTo?: string; publishingTo?: string; adsTo?: string; comment?: string }, operator: string) {
      // D-425: a cut is a state of one book
      const book = await bookOfWrite(input);
      if (!book) throw new ValidationError('A cut is made in a book of a label (labelId or bookId)', undefined, 'label_required');
      return settlements.createCut({ ...input, ...book, createdBy: operator });
    },
    updateCut: (id: string, patch: { name?: string; cutDate?: string; masterTo?: string; publishingTo?: string; adsTo?: string; comment?: string }) =>
      settlements.updateCut(id, patch),
    deleteCut: (id: string) => settlements.deleteCut(id),

    /**
     * The transfer of a position's balance at the cut to after it (D-199): the backend reads the position at the cut and
     * moves it whole (in cents), two adjustments of the cut's label with one
     * basis document and one `cut-transfer:` reference, in one transaction, both dated the day after the cut (so the
     * second is inside every later cut, as the first is). The first is attributed to the cut and takes `amount` off the
     * position there (a positive adjustment lowers payable, D-173); the second gives it back after the cut.
     * Deactivating one deactivates both.
     */
    async transferAtCut(cutId: string, input: { ownerId: string; artistId?: string | null; documentId: string; comment?: string }) {
      const cut = await settlements.getCut(cutId);
      // the amount is the position at the cut in whole cents (a sub-cent rest is settled already, |balance| < 0.01)
      const ownerId = await owners.resolveOwnerId(input.ownerId);
      const owner = await owners.getOwner(ownerId);
      const date = new Date(Date.parse(`${cut.cutDate}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
      const externalRef = `${CUT_TRANSFER}${randomUUID()}`;
      const comment = input.comment?.trim() || `Перенос на срезе «${cut.name}»`;
      const row = (amt: Decimal, atCut: boolean) =>
        writes.createOperation({
          kind: 'adjustment',
          direction: 'in',
          amount: amt.toFixed(2),
          ownerId,
          artistId: input.artistId ?? null,
          documentId: input.documentId,
          date,
          comment,
          labelId: cut.labelId,
          bookId: cut.bookId,
          externalRef,
          cutId: atCut ? cut.id : null,
        });
      // the position is read inside the write transaction (one advisory lock): no write between the read and the rows
      return db.transaction(async () => {
        const w = await ownerWorld(ctx, ownerId);
        const position = ownerBookAt(inputsAt(w, cut), owner, cut.labelId, cut.bookId).positions.find((p) => p.artistId === (input.artistId ?? null));
        const amount = (position?.balance ?? ZERO).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
        if (amount.isZero()) throw new ValidationError('Nothing to transfer: the position at the cut is zero', undefined, 'transfer_zero');
        return { atCut: await row(amount, true), after: await row(amount.neg(), false) };
      });
    },

    /**
     * The cuts of one owner (D-200), the page «Срезы» of the owner: per label with cuts (one, or every label the owner
     * has a book in), per cut by date its positions at the cut, the operations attributed to it, and the movement of
     * the book since the previous cut (the difference of the two states: earned, paid, ads, the rest, payable); last,
     * «after the last cut» = now less the last cut. One calculation of the owner's reach.
     */
    async ownerCuts(ownerIdIn: string, labelId?: string, viewer: Viewer = ALL_VIEWER) {
      if (labelId !== undefined) await assertOwnLabel(labelId);
      const ownerId = await owners.resolveOwnerId(ownerIdIn);
      if (viewer.kind !== 'all') await scopeOf(viewer).assertOwnerVisible(ownerId); // another label's owner: 404
      const owner = await owners.getOwner(ownerId);
      const cuts = await settlements.listCuts(labelId === undefined ? {} : { labelId });
      const w = cuts.length === 0 ? null : await ownerWorld(ctx, ownerId);
      // D-425: a cut is a state of one book; the sections go per book
      const bookIds = [...new Set(cuts.map((c) => c.bookId))];
      const bookNames = new Map((await ctx.labels.listBooks()).map((b) => [b.id, b.name]));
      const labelOfBookId = new Map(cuts.map((c) => [c.bookId, c.labelId]));
      const now = w ? inputsAt(w, null) : null;
      const pick = (p: CutPosition) => ({ artistId: p.artistId, pseudonym: p.pseudonym, balance: p.balance, settled: p.settled });
      const out = [];
      for (const B of bookIds) {
        if (!w || !now) break;
        const L = labelOfBookId.get(B) as string;
        const nowBook = ownerBookAt(now, owner, L, B);
        const states = cuts.filter((c) => c.bookId === B).map((cut) => ({ cut, ...ownerBookAt(inputsAt(w, cut), owner, L, B) }));
        if ([nowBook, ...states].every(emptyBook)) continue; // the owner has nothing in this book
        let prev: Book | undefined;
        const sections = states.map(({ cut, positions, book }) => {
          const section = {
            cut,
            positions: positions.map(pick),
            unsettled: unsettledIn(positions).length,
            operations: w.ops.filter((o) => o.cutId === cut.id && o.ownerId === ownerId),
            movement: movement(prev, book),
          };
          prev = book;
          return section;
        });
        out.push({ labelId: L, bookId: B, bookName: bookNames.get(B) ?? '?', cuts: sections, after: { positions: nowBook.positions.map(pick), movement: movement(prev, nowBook.book) } });
      }
      return { ownerId, calculatedAt: new Date().toISOString(), labels: out };
    },

    /**
     * The state of a cut: its positions (`all` = the settled ones too) and their sum. `ids` (D-206, ≤ 200 owner ids: the
     * visible rows of P35, as `ownerPayables({ ids })` of P9) = only those owners of the book, from a calculation of the
     * units of their reach (D-163: the same balances); the sums are then of those owners only.
     */
    async cutState(id: string, opts: { all?: boolean; ids?: string } = {}) {
      const cut = await settlements.getCut(id);
      const only = opts.ids === undefined ? undefined : parseIdList(opts.ids);
      const visible = (await ctx.labelContext(cut.labelId))?.visible.ownerIds ?? new Set<string>();
      const asked = only ? new Set([...only].filter((o) => visible.has(o))) : visible;
      const reach = async () => calculate(scoped(ctx.modules, { isrcs: (await ownersReach(ctx.modules, [...asked])).isrcs }), await ctx.opDocIds());
      // no visible owner asked: nothing to calculate
      const positions = only && asked.size === 0 ? [] : await positionsAt(ctx, await readWorld(ctx, only ? await reach() : undefined), cut, asked);
      const open = unsettledIn(positions);
      return {
        cut,
        calculatedAt: new Date().toISOString(),
        total: positions.reduce((s, p) => s.plus(p.balance), ZERO),
        unsettled: open.length,
        items: opts.all ? positions : open,
      };
    },
  };
}
