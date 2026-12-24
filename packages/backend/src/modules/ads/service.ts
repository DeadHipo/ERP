import { ConflictError, NotFoundError, ValidationError } from '../../shared/errors';
import { assertIsrc, newId } from '../../shared/identifiers';
import { assertMonth, monthStart, nowIso } from '../../shared/dates';
import { Decimal, parsePico, picoToString } from '../../shared/money';
import type { Db } from '../../shared/pg-db';
import type { OrgScope } from '../../shared/org-scope';
import { createAdsRepository, type ExpenseFilter, type ExpenseRow, type RecoupTermRow } from './repository';

/** An advertising expense (D-340): only the fact. Who is charged is decided by the facade (facade/ads.ts). */
export interface AdExpense {
  id: string;
  isrc: string;
  /** YYYY-MM */
  month: string;
  /** USD, exact decimal string (up to 12 decimals). */
  amount: string;
  /** The payer (D-169, R9): the own label whose book the expense charges. */
  labelId: string;
  /** The book the expense charges (D-425): a book of the payer. */
  bookId: string;
  comment: string;
  createdAt: string;
  active: boolean;
  deactivatedReason: string | null;
}

export interface AdExpenseInput {
  isrc: string;
  /** YYYY-MM */
  month: string;
  /** USD decimal string, > 0, up to 12 decimals. */
  amount: string;
  /** Required (400 `label_required`); optional in the type so the module answers it. */
  labelId?: string;
  /** The book of the payer (D-425), required (400 `book_required`): the facade resolves it. */
  bookId?: string;
  comment?: string;
}

export interface AdExpenseFilter {
  isrc?: string;
  /**
   * Kept for `owner-scope.ts` (closed, SPEC R2): a record names no pseudonym since D-340 (an ad reaches a pseudonym
   * only through its split row, already in the reach), so a filter by pseudonyms matches no record.
   */
  artistIds?: string[];
  isrcs?: string[];
  /** YYYY-MM, inclusive. */
  from?: string;
  to?: string;
  active?: boolean;
  /** The payer (D-169): an own label id. */
  labelId?: string;
  /** The expenses of one book (D-425). */
  bookId?: string;
}

/** A no-recoup rule (D-340): how much of its part of the expenses of an ISRC a pseudonym recovers in a period. */
export interface RecoupTerm {
  id: string;
  artistId: string;
  isrc: string;
  /** 0..100, canonical decimal text. */
  recoveryPercent: string;
  /** The first month, YYYY-MM. */
  from: string;
  /** The last month, inclusive, YYYY-MM; null = open. */
  to: string | null;
  /** The stored bounds: first days, `validTo` exclusive (D-025). */
  validFrom: string;
  validTo: string | null;
  bearerSublabelId: string | null;
  comment: string;
  createdAt: string;
  createdBy: string;
  closedAt: string | null;
  closedBy: string | null;
  cancelledAt: string | null;
  cancelledBy: string | null;
  cancelReason: string | null;
}

export type RecoupTermAction =
  | {
      action: 'set';
      artistId: string;
      isrc: string;
      recoveryPercent: string;
      /** YYYY-MM */
      from: string;
      /** YYYY-MM, inclusive; absent / null = open. */
      to?: string | null;
      bearerSublabelId?: string | null;
      comment?: string;
    }
  | { action: 'close'; id: string; /** YYYY-MM, the last month in force (inclusive). */ lastMonth: string }
  | { action: 'cancel'; id: string; reason: string };

/** The class of one action of a batch (R4): what the apply will do. */
export type RecoupTermClass = 'new' | 'replaces' | 'unchanged' | 'overlap' | 'closes' | 'cancels' | 'error';

export interface RecoupTermPlanRow {
  index: number;
  action: RecoupTermAction['action'];
  class: RecoupTermClass;
  /** `replaces`: the open term the new one closes at its first month; `overlap`: the term it overlaps. */
  termId: string | null;
  /** `set`: the normalized new term (no id yet); `close` / `cancel`: the term as it will be. */
  artistId: string | null;
  isrc: string | null;
  recoveryPercent: string | null;
  validFrom: string | null;
  validTo: string | null;
  bearerSublabelId: string | null;
  comment: string;
  /** `close`: the new exclusive bound; `cancel`: the reason. */
  newValidTo: string | null;
  reason: string | null;
  error: { code: string; message: string } | null;
}

export interface RecoupTermFilter {
  artistId?: string;
  isrc?: string;
  isrcs?: string[];
  /** YYYY-MM: the terms in force that month. */
  at?: string;
  bearerSublabelId?: string;
  includeCancelled?: boolean;
}

const HUNDRED = new Decimal(100);

/** Recovery percent: 0..100 with at most 2 decimals, canonical text. */
export function parseRecoveryPercent(raw: string): string {
  const t = String(raw).trim();
  if (!/^\d+(\.\d{1,2})?$/.test(t)) throw new ValidationError(`Invalid recovery percent "${raw}" (0..100, up to 2 decimals)`, undefined, 'percent_invalid');
  const d = new Decimal(t);
  if (d.gt(HUNDRED)) throw new ValidationError(`Recovery percent ${raw} is above 100`, undefined, 'percent_invalid');
  return d.toFixed();
}

/** The first day of the month after `m` (YYYY-MM). */
export function nextMonthStart(m: string): string {
  const [y, mo] = m.split('-').map((x) => Number.parseInt(x, 10)) as [number, number];
  const ny = mo === 12 ? y + 1 : y;
  const nm = mo === 12 ? 1 : mo + 1;
  return `${String(ny).padStart(4, '0')}-${String(nm).padStart(2, '0')}-01`;
}

/** The month before an exclusive first-day bound (YYYY-MM). */
export function monthBefore(firstDay: string): string {
  const [y, mo] = firstDay.slice(0, 7).split('-').map((x) => Number.parseInt(x, 10)) as [number, number];
  const py = mo === 1 ? y - 1 : y;
  const pm = mo === 1 ? 12 : mo - 1;
  return `${String(py).padStart(4, '0')}-${String(pm).padStart(2, '0')}`;
}

/** An amount of an expense: > 0, up to 12 decimals, no rounding (D-340, §8-6). */
export function parseAdAmount(raw: string): bigint {
  if (!/^\d+(\.\d+)?$/.test(String(raw).trim())) throw new ValidationError(`Not a decimal amount: "${raw}"`, undefined, 'amount_invalid');
  let pico: bigint;
  try {
    pico = parsePico(String(raw));
  } catch (e) {
    if (e instanceof ValidationError) throw new ValidationError(e.message, undefined, 'amount_invalid');
    throw e;
  }
  if (pico <= 0n) throw new ValidationError(`Amount ${raw} must be above 0`, undefined, 'amount_invalid');
  return pico;
}

const view = (r: ExpenseRow): AdExpense => ({
  id: r.id,
  isrc: r.isrc,
  month: r.month.slice(0, 7),
  amount: picoToString(r.amountPico),
  labelId: r.labelId,
  bookId: r.bookId,
  comment: r.comment,
  createdAt: r.createdAt,
  active: r.deactivatedAt === null,
  deactivatedReason: r.deactivatedReason,
});

export const termView = (r: RecoupTermRow): RecoupTerm => ({
  id: r.id,
  artistId: r.artistId,
  isrc: r.isrc,
  recoveryPercent: new Decimal(r.recoveryPercent).toFixed(),
  from: r.validFrom.slice(0, 7),
  to: r.validTo ? monthBefore(r.validTo) : null,
  validFrom: r.validFrom,
  validTo: r.validTo,
  bearerSublabelId: r.bearerSublabelId,
  comment: r.comment,
  createdAt: r.createdAt,
  createdBy: r.createdBy,
  closedAt: r.closedAt,
  closedBy: r.closedBy,
  cancelledAt: r.cancelledAt,
  cancelledBy: r.cancelledBy,
  cancelReason: r.cancelReason,
});

const toRepoFilter = (f: AdExpenseFilter): ExpenseFilter => ({
  isrc: f.isrc ? assertIsrc(f.isrc) : undefined,
  isrcs: f.isrcs?.map((i) => assertIsrc(i)),
  from: f.from ? monthStart(assertMonth(f.from)) : undefined,
  to: f.to ? monthStart(assertMonth(f.to)) : undefined,
  active: f.active,
  labelId: f.labelId,
  bookId: f.bookId,
});

/** [from, to) of two terms overlap (null = open). */
const overlaps = (a: { validFrom: string; validTo: string | null }, b: { validFrom: string; validTo: string | null }) =>
  (a.validTo === null || b.validFrom < a.validTo) && (b.validTo === null || a.validFrom < b.validTo);

/**
 * The ads module records advertising expenses and recoup terms and checks their shape. It computes no money: who bears
 * an expense and what it recoups is decided in the facade (facade/ads.ts), recalculated from scratch.
 */
export function createAdsService(db: Db, org: OrgScope) {
  const repo = createAdsRepository(db, org);

  /** One expense input checked and normalized (the row to insert). */
  function validate(input: AdExpenseInput, createdAt: string) {
    if (!input.isrc || !String(input.isrc).trim()) throw new ValidationError('An expense needs an ISRC', undefined, 'isrc_required');
    const isrc = assertIsrc(String(input.isrc).trim().toUpperCase());
    const month = assertMonth(input.month);
    const amountPico = parseAdAmount(input.amount);
    const labelId = input.labelId?.trim() || null;
    if (!labelId) throw new ValidationError('An expense needs the own label that pays it (labelId)', undefined, 'label_required');
    const bookId = input.bookId?.trim() || null;
    if (!bookId) throw new ValidationError('An expense needs the book it charges (bookId)', undefined, 'book_required');
    return {
      id: newId(),
      isrc,
      month: monthStart(month),
      amountPico,
      comment: input.comment?.trim() ?? '',
      createdAt,
      deactivatedAt: null,
      deactivatedReason: null,
      labelId,
      bookId,
    };
  }

  /** Normalizes one `set` action (throws a ValidationError with a code). */
  function normalizeSet(a: Extract<RecoupTermAction, { action: 'set' }>) {
    const artistId = a.artistId?.trim();
    if (!artistId) throw new ValidationError('A term needs a pseudonym (artistId)', undefined, 'artist_required');
    if (!a.isrc || !String(a.isrc).trim()) throw new ValidationError('A term needs an ISRC', undefined, 'isrc_required');
    const isrc = assertIsrc(String(a.isrc).trim().toUpperCase());
    const recoveryPercent = parseRecoveryPercent(a.recoveryPercent);
    const validFrom = monthStart(assertMonth(a.from));
    const validTo = a.to ? nextMonthStart(assertMonth(a.to)) : null;
    if (validTo !== null && validTo <= validFrom)
      throw new ValidationError(`The term ends (${a.to ?? ''}) before it starts (${a.from})`, undefined, 'empty_period');
    return {
      artistId,
      isrc,
      recoveryPercent,
      validFrom,
      validTo,
      bearerSublabelId: a.bearerSublabelId?.trim() || null,
      comment: a.comment?.trim() ?? '',
    };
  }

  /**
   * Classifies a batch of actions over the terms as stored, each action seeing the earlier ones of the batch (R1, R4).
   * `set`: `unchanged` (a live term with the same period, percent and bearer), `replaces` (it starts after the one open
   * live term of the pair and overlaps nothing else: that term is closed at its first month), `overlap` (any other
   * overlap: the apply refuses), `new`. `close`: `closes` (the new bound after the start and not after a bound it
   * already has). `cancel`: `cancels` (a cancelled term never reopens the one it closed). Errors are rows.
   */
  async function classify(actions: readonly RecoupTermAction[]): Promise<RecoupTermPlanRow[]> {
    const ids = actions.flatMap((a) => (a.action === 'set' ? [] : [a.id]));
    const stored = new Map<string, RecoupTermRow>();
    for (const id of new Set(ids)) {
      const t = await repo.getTerm(id);
      if (t) stored.set(id, t);
    }
    const pairIsrcs = new Set<string>();
    for (const a of actions) if (a.action === 'set' && a.isrc) pairIsrcs.add(String(a.isrc).trim().toUpperCase());
    for (const t of stored.values()) pairIsrcs.add(t.isrc);
    const live = new Map<string, { id: string; artistId: string; isrc: string; validFrom: string; validTo: string | null; recoveryPercent: string; bearerSublabelId: string | null }>();
    const valid = [...pairIsrcs].filter((i) => /^[A-Z]{2}[A-Z0-9]{3}[0-9]{7}$/.test(i));
    for (const t of await repo.listTerms({ isrcs: valid }))
      live.set(t.id, { ...t, recoveryPercent: new Decimal(t.recoveryPercent).toFixed() });
    const touched = new Set<string>();
    const rows: RecoupTermPlanRow[] = [];
    const base = (index: number, action: RecoupTermAction['action']): RecoupTermPlanRow => ({
      index,
      action,
      class: 'error',
      termId: null,
      artistId: null,
      isrc: null,
      recoveryPercent: null,
      validFrom: null,
      validTo: null,
      bearerSublabelId: null,
      comment: '',
      newValidTo: null,
      reason: null,
      error: null,
    });
    actions.forEach((a, index) => {
      const row = base(index, a.action);
      rows.push(row);
      try {
        if (a.action === 'set') {
          const n = normalizeSet(a);
          Object.assign(row, n);
          const same = [...live.values()].filter((t) => t.artistId === n.artistId && t.isrc === n.isrc);
          const twin = same.find(
            (t) => t.validFrom === n.validFrom && t.validTo === n.validTo && t.recoveryPercent === n.recoveryPercent && t.bearerSublabelId === n.bearerSublabelId,
          );
          // a rule of this very batch is never replaced or repeated: one action per pseudonym × ISRC × months (D-340)
          const ofBatch = (t: { id: string }) => t.id.startsWith('new:');
          if (twin && ofBatch(twin)) {
            row.class = 'overlap';
            return;
          }
          if (twin) {
            row.class = 'unchanged';
            row.termId = twin.id;
            return;
          }
          const hits = same.filter((t) => overlaps(t, n));
          if (hits.length === 0) {
            row.class = 'new';
          } else if (hits.length === 1 && hits[0]?.validTo === null && hits[0].validFrom < n.validFrom && !touched.has(hits[0].id) && !ofBatch(hits[0])) {
            const open = hits[0];
            row.class = 'replaces';
            row.termId = open.id;
            row.newValidTo = n.validFrom;
            open.validTo = n.validFrom;
            touched.add(open.id);
          } else {
            row.class = 'overlap';
            row.termId = hits.find((t) => !ofBatch(t))?.id ?? null;
            return;
          }
          const key = `new:${index}`;
          live.set(key, { id: key, ...n });
          return;
        }
        const t = stored.get(a.id);
        if (!t) throw new NotFoundError('Recoup term', a.id);
        const cur = live.get(t.id);
        Object.assign(row, {
          termId: t.id,
          artistId: t.artistId,
          isrc: t.isrc,
          recoveryPercent: new Decimal(t.recoveryPercent).toFixed(),
          validFrom: t.validFrom,
          validTo: cur ? cur.validTo : t.validTo,
          bearerSublabelId: t.bearerSublabelId,
          comment: t.comment,
        });
        if (!cur || t.cancelledAt) throw new ValidationError(`Recoup term ${t.id} is cancelled`, undefined, 'term_cancelled');
        if (touched.has(t.id)) throw new ValidationError(`Recoup term ${t.id} is changed twice in one batch`, undefined, 'term_repeated');
        if (a.action === 'close') {
          const bound = nextMonthStart(assertMonth(a.lastMonth));
          if (bound <= t.validFrom)
            throw new ValidationError(`The last month ${a.lastMonth} is before the term starts (${t.validFrom.slice(0, 7)})`, undefined, 'empty_period');
          if (cur.validTo !== null && bound >= cur.validTo)
            throw new ValidationError(`Recoup term ${t.id} already ends at ${monthBefore(cur.validTo)}`, undefined, 'term_already_closed');
          row.class = 'closes';
          row.newValidTo = bound;
          cur.validTo = bound;
        } else {
          const reason = a.reason?.trim();
          if (!reason) throw new ValidationError('A cancellation needs a reason', undefined, 'reason_required');
          row.class = 'cancels';
          row.reason = reason;
          live.delete(t.id);
        }
        touched.add(t.id);
      } catch (e) {
        if (e instanceof ValidationError || e instanceof NotFoundError) {
          row.class = 'error';
          row.error = { code: (e as { code?: string }).code ?? 'invalid', message: e.message };
        } else throw e;
      }
    });
    return rows;
  }

  return {
    /** Records a batch of expenses: every arrival of data is a new record (no guard against a repeat). All or nothing. */
    async create(inputs: AdExpenseInput[]): Promise<AdExpense[]> {
      if (inputs.length === 0) throw new ValidationError('No expenses given');
      const now = nowIso();
      const rows = inputs.map((i, n) => {
        try {
          return validate(i, now);
        } catch (e) {
          if (e instanceof ValidationError) throw new ValidationError(`Item ${n + 1}: ${e.message}`, e.details, e.code);
          throw e;
        }
      });
      return repo.transaction(async () => {
        for (let i = 0; i < rows.length; i += 2000) await repo.insert(rows.slice(i, i + 2000));
        return rows.map(view);
      });
    },
    /** Checks one input without writing (the preview); throws the ValidationError of the row. */
    check(input: AdExpenseInput): { isrc: string; month: string; amount: string; labelId: string; bookId: string; comment: string } {
      const r = validate(input, nowIso());
      return { isrc: r.isrc, month: r.month.slice(0, 7), amount: picoToString(r.amountPico), labelId: r.labelId, bookId: r.bookId, comment: r.comment };
    },
    async get(id: string): Promise<AdExpense> {
      const r = await repo.get(id);
      if (!r) throw new NotFoundError('Ad expense', id);
      return view(r);
    },
    async list(f: AdExpenseFilter = {}): Promise<AdExpense[]> {
      if (f.artistIds) return [];
      return (await repo.list(toRepoFilter(f))).map(view);
    },
    /** The only fields that change: the payer (the facade checks it is an own label) and the comment. */
    async update(id: string, patch: { labelId?: string; bookId?: string; comment?: string }): Promise<AdExpense> {
      return repo.transaction(async () => {
        const cur = await this.get(id);
        if (!cur.active) throw new ValidationError(`Ad expense ${id} is deactivated`);
        if (patch.labelId === undefined && patch.comment === undefined) throw new ValidationError('Nothing to change (labelId or comment)');
        const labelId = patch.labelId?.trim();
        if (patch.labelId !== undefined && !labelId)
          throw new ValidationError('An expense needs the own label that pays it (labelId)', undefined, 'label_required');
        // the payer changes together with its book (D-425)
        const bookId = patch.bookId?.trim();
        if (labelId && !bookId) throw new ValidationError('An expense needs the book it charges (bookId)', undefined, 'book_required');
        await repo.update(id, {
          ...(labelId ? { labelId, bookId } : {}),
          ...(patch.comment === undefined ? {} : { comment: patch.comment.trim() }),
        });
        return this.get(id);
      });
    },
    async deactivate(id: string, reason: string): Promise<AdExpense> {
      return repo.transaction(async () => {
        const cur = await this.get(id);
        if (!cur.active) throw new ValidationError(`Ad expense ${id} is already deactivated`);
        if (!reason.trim()) throw new ValidationError('A deactivation needs a reason');
        await repo.update(id, { deactivatedAt: nowIso(), deactivatedReason: reason.trim() });
        return this.get(id);
      });
    },

    // ---- recoup terms (no-recoup rules) ----

    async getTerm(id: string): Promise<RecoupTerm> {
      const t = await repo.getTerm(id);
      if (!t) throw new NotFoundError('Recoup term', id);
      return termView(t);
    },
    async listTerms(f: RecoupTermFilter = {}): Promise<RecoupTerm[]> {
      return (
        await repo.listTerms({
          ...(f.artistId ? { artistId: f.artistId } : {}),
          ...(f.isrc ? { isrc: assertIsrc(f.isrc) } : {}),
          ...(f.isrcs ? { isrcs: f.isrcs } : {}),
          ...(f.at ? { at: monthStart(assertMonth(f.at)) } : {}),
          ...(f.bearerSublabelId ? { bearerSublabelId: f.bearerSublabelId } : {}),
          ...(f.includeCancelled ? { includeCancelled: true } : {}),
        })
      ).map(termView);
    },
    /** Every live (not cancelled) term: what the money reads (`Modules.adTerms`). */
    async activeTerms(): Promise<RecoupTerm[]> {
      return (await repo.listTerms()).map(termView);
    },
    /** The classification of a batch (the preview and, inside the apply's transaction, the apply). */
    classifyTerms: classify,
    /**
     * Writes a classified batch (inside the caller's transaction, after `classifyTerms` in it): refuses an `overlap`
     * (409 `recoup_term_overlap`) or an error row (400 `terms_invalid`). Returns the ids written.
     */
    async writeTerms(rows: readonly RecoupTermPlanRow[], operator: string) {
      const bad = rows.filter((r) => r.class === 'error');
      if (bad.length > 0) throw new ValidationError('Some actions are invalid', { rows: bad }, 'terms_invalid');
      const over = rows.filter((r) => r.class === 'overlap');
      if (over.length > 0) throw new ConflictError('A recoup term overlaps a term of the same pseudonym and ISRC', 'recoup_term_overlap', { rows: over });
      const now = nowIso();
      const created: string[] = [];
      const closed: string[] = [];
      const cancelled: string[] = [];
      return repo.transaction(async () => {
        for (const r of rows) {
          if (r.class === 'replaces' || r.class === 'closes') {
            await repo.updateTerm(r.termId as string, { validTo: r.newValidTo, closedAt: now, closedBy: operator });
            closed.push(r.termId as string);
          }
          if (r.class === 'cancels') {
            await repo.updateTerm(r.termId as string, { cancelledAt: now, cancelledBy: operator, cancelReason: r.reason });
            cancelled.push(r.termId as string);
          }
          if (r.class === 'new' || r.class === 'replaces') {
            const id = newId();
            await repo.insertTerms([
              {
                id,
                artistId: r.artistId as string,
                isrc: r.isrc as string,
                recoveryPercent: r.recoveryPercent as string,
                validFrom: r.validFrom as string,
                validTo: r.validTo,
                bearerSublabelId: r.bearerSublabelId,
                comment: r.comment,
                createdAt: now,
                createdBy: operator,
                closedAt: null,
                closedBy: null,
                cancelledAt: null,
                cancelledBy: null,
                cancelReason: null,
              },
            ]);
            created.push(id);
          }
        }
        return { created, closed, cancelled };
      });
    },
    /** The only change of a term that does not touch money. */
    async updateTermComment(id: string, comment: string): Promise<RecoupTerm> {
      return repo.transaction(async () => {
        const t = await this.getTerm(id);
        if (t.cancelledAt) throw new ValidationError(`Recoup term ${id} is cancelled`, undefined, 'term_cancelled');
        await repo.updateTerm(id, { comment: comment.trim() });
        return this.getTerm(id);
      });
    },
  };
}

export type AdsService = ReturnType<typeof createAdsService>;
