import { centsToDecimal, Decimal } from '../../src/shared/money';
import { monthStart } from '../../src/shared/dates';
import { distribute, pct, sumOf } from '../../src/facade/layers/exact';
import { boughtOfShare, takeBought } from '../../src/facade/layers';
import type { AdContext } from '../../src/facade/ads';

// The `allocateAd` of aef0fd0 (before D-340), byte for byte except the names of its types: the oracle of the equality
// test of SPEC §2.1 (a record with an ISRC, recovery 100 and no pseudonym gives the same parts as the new function).

export interface LegacyAd {
  id: string;
  isrc: string | null;
  month: string;
  amountCents: number;
  recoveryPercent: string;
  scope: 'any' | 'publishing' | 'isrc';
  artistId: string | null;
  labelId: string | null;
  bearerSublabelId: string | null;
}
interface LegacyPart {
  artistId: string;
  ownerId: string | null;
  weight: Decimal;
  amount: Decimal;
  recovered: Decimal;
}
export interface LegacyResult {
  adId: string;
  isrc: string | null;
  month: string;
  amount: Decimal;
  recoveryPercent: Decimal;
  scope: LegacyAd['scope'];
  status: 'allocated' | 'pre_allocated' | 'no_split' | 'no_artist';
  ourLabelId: string | null;
  ourLabelName: string | null;
  incomeBookLabelId: string | null;
  incomeBookLabelName: string | null;
  bearerSublabelId: string | null;
  parts: LegacyPart[];
  unrecovered: Decimal;
  borneBy: { kind: 'ours'; amount: Decimal };
}

export function legacyAllocateAd(ad: LegacyAd, ctx: AdContext): LegacyResult {
  const amount = centsToDecimal(ad.amountCents);
  const percent = new Decimal(ad.recoveryPercent);
  const date = monthStart(ad.month);
  // the payer is the record's label (D-169, R9), whatever the line says
  const ourLabelId = ad.labelId;
  const incomeBookLabelId = ad.isrc ? (ctx.bookOf(ad.isrc, ad.month) ?? null) : null;
  const canon = (id: string) => ctx.artistIndex.get(id);

  let status: LegacyResult['status'];
  let weights: { artistId: string; weight: Decimal }[] = [];
  /** seller → [signed share, bought] of the split of the month (only sellers with an acting item). */
  const bought = new Map<string, [Decimal, Decimal]>();
  if (ad.artistId) {
    status = 'pre_allocated';
    weights = [{ artistId: canon(ad.artistId)?.id ?? ad.artistId, weight: new Decimal(100) }];
  } else {
    const sp = ctx.splitAt(ad.isrc as string, date);
    if (!sp) status = 'no_split';
    else {
      weights = sp.shares
        .filter((sh) => !sh.percent.isZero())
        // an MC row of the split in force never bears advertising (D-155 by the mark of the row, D-233; never by the name)
        .filter((sh) => sh.isMc !== true)
        .map((sh) => ({ a: canon(sh.artistId), id: sh.artistId, weight: sh.percent }))
        .filter((x) => !(x.a && x.a.ownerId && ctx.labelOwners.has(x.a.ownerId)))
        .map((x) => ({ artistId: x.a?.id ?? x.id, weight: x.weight }));
      status = weights.length > 0 ? 'allocated' : 'no_artist';
      const items = ctx.buyoutsAt(ad.isrc as string, date);
      for (const seller of new Set(items.map((i) => canon(i.artistId)?.id ?? i.artistId))) {
        const signed = sumOf(sp.shares.filter((sh) => (canon(sh.artistId)?.id ?? sh.artistId) === seller).map((sh) => sh.percent));
        const b = boughtOfShare(signed, items.filter((i) => (canon(i.artistId)?.id ?? i.artistId) === seller));
        if (!b.isZero()) bought.set(seller, [signed, b]);
      }
    }
  }
  const amounts = distribute(
    amount,
    weights.map((w) => ({ key: w.artistId, weight: w.weight })),
  );
  const parts: LegacyPart[] = weights.map((w, i) => {
    const part = amounts[i] as Decimal;
    const sold = bought.get(w.artistId);
    const charged = sold ? part.sub(takeBought(part, sold[0], sold[1])) : part;
    return {
      artistId: w.artistId,
      ownerId: canon(w.artistId)?.ownerId ?? null,
      weight: w.weight,
      amount: part,
      recovered: pct(charged, percent),
    };
  });
  // the rest by subtraction: Σ recovered + unrecovered = amount exactly
  const unrecovered = amount.sub(sumOf(parts.map((p) => p.recovered)));
  // the unrecovered part is the label's (D-232: no sublabel rule; who bears it for a sublabel's report is set by hand, D-231)
  const borneBy: LegacyResult['borneBy'] = { kind: 'ours', amount: unrecovered };
  return {
    adId: ad.id,
    isrc: ad.isrc,
    month: ad.month,
    amount,
    recoveryPercent: percent,
    scope: ad.scope,
    status,
    ourLabelId,
    ourLabelName: ourLabelId ? (ctx.labelName(ourLabelId) ?? null) : null,
    incomeBookLabelId,
    incomeBookLabelName: incomeBookLabelId ? (ctx.labelName(incomeBookLabelId) ?? null) : null,
    parts,
    bearerSublabelId: ad.bearerSublabelId,
    unrecovered,
    borneBy,
  };
}
