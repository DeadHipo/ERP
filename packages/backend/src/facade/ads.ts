import { Decimal, ZERO } from '../shared/money';
import { monthStart } from '../shared/dates';
import type { AdExpense, RecoupTerm } from '../modules/ads';
import type { Position, Scope } from '../modules/settlements';
import { distribute, pct, sumOf } from './layers/exact';
import { boughtOfShare, takeBought, type LayerContext } from './layers';

// Advertising expenses (D-155, D-156, D-340) as a pure function over one snapshot: who bears an expense and which debt
// positions it creates. Nothing is stored; calculate() runs it for every active expense. An expense is a fact (ISRC,
// month, amount, payer); by default every artist's part is charged in full; a no-recoup rule (pseudonym × ISRC ×
// period, a percent) is the exception (D-340).

export type AdStatus = 'allocated' | 'no_split' | 'no_artist';

export interface AdPart {
  artistId: string;
  ownerId: string | null;
  /** The weight of the artist: its split percent (the signed share). */
  weight: Decimal;
  /** The artist's part of the expense. */
  amount: Decimal;
  /** What the artist recovers: pct(part − bought, percent); the debt position on the artist. */
  recovered: Decimal;
  /** The no-recoup rule in force for the artist on the ISRC at the month; null = the default (100 %). */
  termId: string | null;
  /** The recovery percent applied: the rule's, else 100. */
  percent: Decimal;
  /** The part of the part bought by the label (D-330, `takeBought`): never charged. */
  bought: Decimal;
  /** part − recovered (by subtraction): `bought` for the buyout, the rest by the rule. */
  unrecovered: Decimal;
  /** The pseudonym has no owner: the charge counts on the pseudonym; the book shows it once it has one (§8-3). */
  noOwner: boolean;
}

/** A row of the split in force that bears no advertising (information for the screens: why it has no part). */
export interface AdOutsideRow {
  artistId: string;
  ownerId: string | null;
  share: Decimal;
  source: 'mc' | 'label_row' | 'zero_share';
}

export interface AdResult {
  adId: string;
  isrc: string;
  month: string;
  amount: Decimal;
  status: AdStatus;
  /** The payer (D-169, R9): the record's own label, the book the expense charges. */
  ourLabelId: string;
  ourLabelName: string | null;
  /** The book the expense charges (D-425): the record's book, a book of the payer. */
  bookId: string | null;
  /**
   * The book of the ISRC's income at the month of the expense (the label of the files of its units, D-169); null when
   * the ISRC has no unit or its units sit in files without a label. Information only: decides no money.
   */
  incomeBookLabelId: string | null;
  incomeBookLabelName: string | null;
  parts: AdPart[];
  /** The rows of the split in force that bear nothing (MC, label rows, share 0). */
  outside: AdOutsideRow[];
  /** amount − Σ recovered: the label's in the money (D-232; who bears it in the reports: `ad-bearer.ts`, D-341). */
  unrecovered: Decimal;
  borneBy: { kind: 'ours'; amount: Decimal };
}

export interface AdContext {
  splitAt: LayerContext['splitAt'];
  labelOf: LayerContext['labelOf'];
  labelName: LayerContext['labelName'];
  artistIndex: LayerContext['artistIndex'];
  /** Owners of kind label (brand, sublabels, buyers): their rows never bear advertising. */
  labelOwners: Set<string>;
  /** The Believe label string of an ISRC at a month (the nearest month that has a line), or undefined. */
  labelStringOf: (isrc: string, month: string) => string | undefined;
  /**
   * The book of an ISRC's income at a month (the same nearest month as `labelStringOf`; of several books that month the
   * one with the larger net, a tie: the first by name): an own label id, null = files without a label, undefined = no unit.
   */
  bookOf: (isrc: string, month: string) => string | null | undefined;
  /** The acting buyout items of an ISRC at a date (the same as the layers', section C3 of the buyouts SPEC). */
  buyoutsAt: LayerContext['buyoutsAt'];
  /**
   * The live no-recoup rule of a pseudonym on an ISRC at a date (first day of the month; D-340); absent = no rules (the
   * tests build the context as a literal).
   */
  termAt?: (artistId: string, isrc: string, date: string) => RecoupTerm | undefined;
}

const HUNDRED = new Decimal(100);

/** The rule index the calculation hands to `allocateAd`: at most one live rule per pseudonym, ISRC and month (R1). */
export function recoupTermIndex(terms: readonly RecoupTerm[]): NonNullable<AdContext['termAt']> {
  const byPair = new Map<string, RecoupTerm[]>();
  for (const t of terms) {
    if (t.cancelledAt) continue;
    const k = `${t.artistId}|${t.isrc}`;
    const list = byPair.get(k);
    if (list) list.push(t);
    else byPair.set(k, [t]);
  }
  return (artistId, isrc, date) =>
    byPair.get(`${artistId}|${isrc}`)?.find((t) => t.validFrom <= date && (t.validTo === null || date < t.validTo));
}

/**
 * One expense: the split of its month, the parts of the artists, the recovered and unrecovered parts (D-340, SPEC §2.1).
 * The parts follow the signed split (no MC rows, no label rows, no share 0); of a part, what an acting buyout bought
 * (C3, `takeBought`) is never charged; of the rest the artist recovers `pct(charged, percent)`, the percent of its
 * no-recoup rule in force at the month or 100. Σ recovered + unrecovered = amount exactly.
 */
export function allocateAd(ad: AdExpense, ctx: AdContext): AdResult {
  const amount = new Decimal(ad.amount);
  const date = monthStart(ad.month);
  // the payer is the record's label (D-169, R9), whatever the line says
  const ourLabelId = ad.labelId;
  const incomeBookLabelId = ctx.bookOf(ad.isrc, ad.month) ?? null;
  const canon = (id: string) => ctx.artistIndex.get(id);

  let status: AdStatus;
  let weights: { artistId: string; weight: Decimal }[] = [];
  const outside: AdOutsideRow[] = [];
  /** seller → [signed share, bought] of the split of the month (only sellers with an acting item). */
  const bought = new Map<string, [Decimal, Decimal]>();
  const sp = ctx.splitAt(ad.isrc, date);
  if (!sp) status = 'no_split';
  else {
    for (const sh of sp.shares) {
      const a = canon(sh.artistId);
      const id = a?.id ?? sh.artistId;
      const ownerId = a?.ownerId ?? null;
      // an MC row of the split in force never bears advertising (D-155 by the mark of the row, D-233; never by the name)
      if (sh.percent.isZero()) outside.push({ artistId: id, ownerId, share: sh.percent, source: 'zero_share' });
      else if (sh.isMc === true) outside.push({ artistId: id, ownerId, share: sh.percent, source: 'mc' });
      else if (a && a.ownerId && ctx.labelOwners.has(a.ownerId)) outside.push({ artistId: id, ownerId, share: sh.percent, source: 'label_row' });
      else weights.push({ artistId: id, weight: sh.percent });
    }
    status = weights.length > 0 ? 'allocated' : 'no_artist';
    const items = ctx.buyoutsAt(ad.isrc, date);
    for (const seller of new Set(items.map((i) => canon(i.artistId)?.id ?? i.artistId))) {
      const signed = sumOf(sp.shares.filter((sh) => (canon(sh.artistId)?.id ?? sh.artistId) === seller).map((sh) => sh.percent));
      const b = boughtOfShare(signed, items.filter((i) => (canon(i.artistId)?.id ?? i.artistId) === seller));
      if (!b.isZero()) bought.set(seller, [signed, b]);
    }
  }
  if (status !== 'allocated') weights = [];
  const amounts = distribute(
    amount,
    weights.map((w) => ({ key: w.artistId, weight: w.weight })),
  );
  const parts: AdPart[] = weights.map((w, i) => {
    const part = amounts[i] as Decimal;
    const sold = bought.get(w.artistId);
    const boughtPart = sold ? takeBought(part, sold[0], sold[1]) : ZERO;
    const charged = part.sub(boughtPart);
    const term = ctx.termAt?.(w.artistId, ad.isrc, date);
    const percent = term ? new Decimal(term.recoveryPercent) : HUNDRED;
    const recovered = pct(charged, percent);
    const ownerId = canon(w.artistId)?.ownerId ?? null;
    return {
      artistId: w.artistId,
      ownerId,
      weight: w.weight,
      amount: part,
      recovered,
      termId: term?.id ?? null,
      percent,
      bought: boughtPart,
      unrecovered: part.sub(recovered),
      noOwner: ownerId === null,
    };
  });
  // the rest by subtraction: Σ recovered + unrecovered = amount exactly
  const unrecovered = amount.sub(sumOf(parts.map((p) => p.recovered)));
  // the unrecovered part is the label's in the money (D-232); who bears it in the reports is `ad-bearer.ts` (D-341)
  const borneBy: AdResult['borneBy'] = { kind: 'ours', amount: unrecovered };
  return {
    adId: ad.id,
    isrc: ad.isrc,
    month: ad.month,
    amount,
    status,
    ourLabelId,
    ourLabelName: ctx.labelName(ourLabelId) ?? null,
    bookId: ad.bookId || null,
    incomeBookLabelId,
    incomeBookLabelName: incomeBookLabelId ? (ctx.labelName(incomeBookLabelId) ?? null) : null,
    parts,
    outside,
    unrecovered,
    borneBy,
  };
}

/** The recoup scope of an artist's expense position: the whole balance (the scope of a record is gone, D-340; D-157: it decided nothing). */
export function scopeOf(): Scope {
  return { kind: 'any' };
}

/**
 * An amount an expense charges to an owner, with what it is for. The balance takes it off payable at once (D-157).
 */
export interface AdPosition extends Position {
  adId: string;
  isrc: string;
  adMonth: string;
  role: 'artist';
}

/** Every charge of every owner, by owner (the balance reads its own). */
export function adPositionsByOwner(results: AdResult[]): Map<string, AdPosition[]> {
  const out = new Map<string, AdPosition[]>();
  const add = (p: AdPosition) => {
    const list = out.get(p.ownerId);
    if (list) list.push(p);
    else out.set(p.ownerId, [p]);
  };
  for (const r of results) {
    for (const p of r.parts) {
      if (!p.ownerId || !p.recovered.gt(0)) continue;
      add({
        id: `ad:${r.adId}:${p.artistId}`,
        ownerId: p.ownerId,
        artistId: p.artistId,
        month: null,
        amount: p.recovered,
        scope: scopeOf(),
        labelId: r.ourLabelId,
        bookId: r.bookId,
        adId: r.adId,
        isrc: r.isrc,
        adMonth: r.month,
        role: 'artist',
      });
    }
  }
  return out;
}

/** A record whose payer is not the book of its ISRC's income at the month (D-169, signal `adOutsideBook`). */
export interface AdOutsideBook {
  adId: string;
  isrc: string;
  month: string;
  amount: Decimal;
  payerLabelName: string;
  bookLabelName: string;
}

/**
 * The records whose payer differs from the book of the ISRC's income at the month (both known). One pure function for
 * the full signals and the signals under a label (D-169): newest month first, then by id.
 */
export function adsOutsideBook(results: readonly AdResult[]): AdOutsideBook[] {
  return results
    .filter((r) => r.incomeBookLabelId !== null && r.ourLabelId !== r.incomeBookLabelId)
    .map((r) => ({
      adId: r.adId,
      isrc: r.isrc,
      month: r.month,
      amount: r.amount,
      payerLabelName: r.ourLabelName ?? '?',
      bookLabelName: r.incomeBookLabelName ?? '?',
    }))
    .sort((a, b) => b.month.localeCompare(a.month) || a.adId.localeCompare(b.adId));
}
