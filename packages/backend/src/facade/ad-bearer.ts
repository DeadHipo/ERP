import type { Decimal } from '../shared/money';
import { monthStart } from '../shared/dates';
import type { RecoupTerm } from '../modules/ads';
import type { AdResult } from './ads';

// Who bears the unrecovered part of an expense in the reports (D-341, SPEC §2.2). The money does not read it: the
// unrecovered part is the label's (D-232), charged to the payer's book; a sublabel has no recipient, its report takes
// the pieces it bears off its part. Pure: `calculate()` and `ads.ts` never import it (`boundaries.test.ts`).

export type AdPieceCause = 'term' | 'bought' | 'no_split' | 'no_artist';

export interface AdBearer {
  kind: 'label' | 'sublabel';
  id: string;
}

export interface AdPiece {
  amount: Decimal;
  bearer: AdBearer;
  cause: AdPieceCause;
  /** The pseudonym whose part the piece is; null for an expense without parts (`no_split` / `no_artist`). */
  artistId: string | null;
  /** The no-recoup rule of the part (a `term` piece); null = none (the piece is then the rule-less rest, normally 0). */
  termId: string | null;
}

/** The sublabel of an ISRC at a month (`links.sublabel_terms`, one live term per ISRC and month, D-217). */
export type SublabelTermAt = (isrc: string, month: string) => { sublabelId: string; percent: Decimal } | undefined;

/**
 * The pieces of `result.unrecovered` with their bearer. Per part up to two: `bought` (what an acting buyout bought,
 * D-330) — always the payer label, the label's own share (§8-8); `term` (part − recovered − bought) — the rule's
 * bearer sublabel, else the sublabel of the ISRC at the month (the whole piece, §8-2), else the payer label. An
 * expense without parts is one piece (`no_split` / `no_artist`) by the same order without a rule. Zero pieces are
 * left out; Σ amount = `result.unrecovered` exactly (a residue, never expected, goes to the largest piece).
 */
export function adBearerPieces(
  result: AdResult,
  payerLabelId: string,
  termById: (id: string) => RecoupTerm | undefined,
  sublabelTermAt: SublabelTermAt,
): AdPiece[] {
  const payer: AdBearer = { kind: 'label', id: payerLabelId };
  const ofIsrc = (): AdBearer => {
    const s = sublabelTermAt(result.isrc, result.month);
    return s ? { kind: 'sublabel', id: s.sublabelId } : payer;
  };
  const pieces: AdPiece[] = [];
  if (result.status !== 'allocated') {
    if (!result.unrecovered.isZero())
      pieces.push({ amount: result.unrecovered, bearer: ofIsrc(), cause: result.status, artistId: null, termId: null });
    return pieces;
  }
  for (const p of result.parts) {
    if (!p.bought.isZero()) pieces.push({ amount: p.bought, bearer: payer, cause: 'bought', artistId: p.artistId, termId: null });
    const rest = p.unrecovered.sub(p.bought);
    if (rest.isZero()) continue;
    const rule = p.termId ? termById(p.termId) : undefined;
    const bearer: AdBearer = rule?.bearerSublabelId ? { kind: 'sublabel', id: rule.bearerSublabelId } : ofIsrc();
    pieces.push({ amount: rest, bearer, cause: 'term', artistId: p.artistId, termId: p.termId });
  }
  const residue = pieces.reduce((r, x) => r.sub(x.amount), result.unrecovered);
  if (!residue.isZero()) {
    if (pieces.length === 0) pieces.push({ amount: residue, bearer: ofIsrc(), cause: 'term', artistId: null, termId: null });
    else {
      let at = 0;
      pieces.forEach((x, i) => {
        if (x.amount.abs().gt((pieces[at] as AdPiece).amount.abs())) at = i;
      });
      const big = pieces[at] as AdPiece;
      pieces[at] = { ...big, amount: big.amount.add(residue) };
    }
  }
  return pieces;
}

/** `SublabelTermAt` over the live sublabel terms read once (month YYYY-MM; `validTo` exclusive). */
export function sublabelTermIndex(
  terms: readonly { isrc: string; sublabelId: string; percent: string; validFrom: string; validTo: string | null }[],
  toDecimal: (v: string) => Decimal,
): SublabelTermAt {
  const byIsrc = new Map<string, typeof terms>();
  for (const t of terms) byIsrc.set(t.isrc, [...(byIsrc.get(t.isrc) ?? []), t]);
  return (isrc, month) => {
    const day = monthStart(month);
    const t = byIsrc.get(isrc)?.find((x) => x.validFrom <= day && (x.validTo === null || day < x.validTo));
    return t ? { sublabelId: t.sublabelId, percent: toDecimal(t.percent) } : undefined;
  };
}
