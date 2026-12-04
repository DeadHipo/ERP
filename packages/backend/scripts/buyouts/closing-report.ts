/**
 * Read-only (D-335): the recommended closing of every live buyout deal, per seller and book, with the seller's
 * position now and the position with the recommendation. Writes nothing to the store.
 *
 *   npx tsx packages/backend/scripts/buyouts/closing-report.ts [--out <dir>] [--org <id>]
 *
 * Writes `<out>/закрытия_по_сделкам.csv` (one row per deal × seller × book), `<out>/закрытия_по_продавцам.csv` (one
 * row per seller: Σ of the recommendations of all his deals, the position now and after) and `<out>/summary.json`.
 * The recommendation is `GET /buyouts/:id/closing`: the seller's confirmed row money on the bought ISRCs in the
 * report months before the month of the buyout, computed without the deal's own items. Whether it was all paid is
 * not known (a payout names no track): a seller whose position after the closing is above what he earned outside the
 * bought tracks since the buyout probably has an unpaid tail. The variant «на дату выкупа» closes the seller's debt at
 * the end of the month before his earliest buyout, capped by the recommendation (nobody owes anybody at the buyout).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { arg, bootstrap, ROOT } from '../mvp/compare-common';
import { Decimal, ZERO } from '../../src/shared/money';

const date = new Date().toISOString().slice(0, 10);
const out = arg('out') ?? join(ROOT, 'data', 'mvp-load', 'buyouts', `${date}-closing`);
process.env.DATA_DIR ??= join(ROOT, 'data');
const csv = (v: unknown) => {
  const s = String(v ?? '');
  return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const line = (xs: unknown[]) => xs.map(csv).join(';');

const b = await bootstrap();
try {
  const f = b.f;
  const deals = (await f.listBuyouts({})).items.filter((d) => d.state !== 'cancelled');
  const owners = new Map((await b.owners.listOwners()).map((o) => [o.id, o.name]));
  const dealRows: string[] = [];
  interface Seller { artistId: string; pseudonym: string; ownerId: string; deals: Set<string>; isrcs: number; recommended: Decimal; closed: Decimal; waiting: boolean; bound: string | null }
  const sellers = new Map<string, Seller>();
  const isrcDeals = new Map<string, Set<string>>();
  let n = 0;
  for (const d of deals) {
    n++;
    process.stdout.write(`\r${n}/${deals.length} deals`);
    const card = await f.getBuyout(d.id);
    for (const i of card.items) if (!i.cancelledAt) isrcDeals.set(`${i.isrc}|${i.artistId}`, (isrcDeals.get(`${i.isrc}|${i.artistId}`) ?? new Set()).add(d.id));
    const c = await f.getBuyoutClosing(d.id);
    for (const s of c.sellers) {
      const row = sellers.get(s.artistId) ?? { artistId: s.artistId, pseudonym: s.pseudonym, ownerId: d.ownerId, deals: new Set<string>(), isrcs: 0, recommended: ZERO, closed: ZERO, waiting: false, bound: null as string | null };
      if (s.boundMonth && (row.bound === null || s.boundMonth < row.bound)) row.bound = s.boundMonth;
      row.deals.add(d.id);
      row.isrcs += s.isrcCount;
      if (d.documentId === null) row.waiting = true;
      for (const bk of s.books) {
        row.recommended = row.recommended.add(bk.recommended);
        if (bk.closing) row.closed = row.closed.add(bk.closing.amount);
        if (new Decimal(bk.recommended).isZero() && !bk.closing && s.books.length > 1) continue; // the empty fallback books
        dealRows.push(
          line([d.id, owners.get(d.ownerId) ?? d.ownerId, d.state, d.documentId ? 'да' : 'ждёт договора', s.pseudonym, s.artistId, bk.labelName ?? '—', s.buyoutDate, s.boundMonth, s.isrcCount, bk.recommended, bk.closing?.amount ?? '']),
        );
      }
      sellers.set(s.artistId, row);
    }
  }
  process.stdout.write('\n');

  const sellerRows: string[] = [];
  const list = [...sellers.values()].sort((x, y) => y.recommended.cmp(x.recommended));
  let total = ZERO, negNow = 0, negAfter = 0, sumNegNow = ZERO, sumNegAfter = ZERO, totalC = ZERO, negC = 0, sumNegC = ZERO;
  n = 0;
  for (const s of list) {
    n++;
    process.stdout.write(`\r${n}/${list.length} sellers`);
    const bal = await f.artistBalance(s.artistId);
    const t = bal.settlement.total;
    const now = new Decimal(t.position);
    // the closings already written are in `now`; the recommendation replaces them
    const after = now.sub(s.closed).add(s.recommended);
    // variant «на дату выкупа»: the seller's position at the end of the month before his earliest buyout (the bought
    // tracks already out from the start); its debt, capped by the recommendation, is what the buyout closes
    let atBound = ZERO;
    if (s.bound) {
      const [y, m] = s.bound.split('-').map((x) => Number(x)) as [number, number];
      const prev = m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
      const ob = await f.ownerBalance(s.ownerId, { asOf: prev });
      atBound = ob.artists.find((a) => a.artistId === s.artistId)?.position ?? ZERO;
    }
    const debtAtBound = atBound.isNegative() ? atBound.neg() : ZERO;
    const closeC = Decimal.min(debtAtBound, s.recommended);
    const afterC = now.sub(s.closed).add(closeC);
    totalC = totalC.add(closeC);
    if (afterC.isNegative()) { negC++; sumNegC = sumNegC.add(afterC); }
    total = total.add(s.recommended);
    if (now.isNegative()) { negNow++; sumNegNow = sumNegNow.add(now); }
    if (after.isNegative()) { negAfter++; sumNegAfter = sumNegAfter.add(after); }
    const flags = [s.waiting ? 'ждёт договора' : '', after.isNegative() ? 'после закрытия всё ещё минус' : '', s.deals.size > 1 ? `сделок: ${s.deals.size}` : ''].filter(Boolean).join(', ');
    sellerRows.push(line([s.pseudonym, s.artistId, owners.get(s.ownerId) ?? s.ownerId, s.deals.size, s.isrcs, new Decimal(t.earned).toFixed(2), new Decimal(t.paid).toFixed(2), now.toFixed(2), s.recommended.toFixed(2), after.toFixed(2), s.bound ?? '', atBound.toFixed(2), closeC.toFixed(2), afterC.toFixed(2), flags]));
  }
  process.stdout.write('\n');
  const doubled = [...isrcDeals.entries()].filter(([, ds]) => ds.size > 1).map(([k, ds]) => ({ isrcSeller: k, deals: [...ds] }));

  mkdirSync(out, { recursive: true });
  writeFileSync(
    join(out, 'закрытия_по_сделкам.csv'),
    [line(['deal', 'владелец', 'состояние', 'договор', 'продавец', 'artistId', 'книга', 'дата выкупа', 'месяц границы', 'ISRC', 'рекомендовано', 'закрыто сейчас']), ...dealRows].join('\n') + '\n',
  );
  writeFileSync(
    join(out, 'закрытия_по_продавцам.csv'),
    [line(['продавец', 'artistId', 'владелец', 'сделок', 'ISRC', 'заработано (без выкупленного)', 'выплачено', 'позиция сейчас', 'рекомендовано', 'позиция после', 'месяц выкупа', 'позиция на дату выкупа', 'закрытие до нуля на дату выкупа', 'позиция после (вариант на дату)', 'пометки']), ...sellerRows].join('\n') + '\n',
  );
  const summary = {
    date,
    deals: deals.length,
    dealsWaitingDocument: deals.filter((d) => d.documentId === null).length,
    sellers: list.length,
    recommendedTotal: total.toFixed(2),
    negativeNow: { sellers: negNow, sum: sumNegNow.toFixed(2) },
    negativeAfter: { sellers: negAfter, sum: sumNegAfter.toFixed(2) },
    atBuyoutDate: { closingTotal: totalC.toFixed(2), negativeAfter: { sellers: negC, sum: sumNegC.toFixed(2) } },
    sameIsrcInSeveralDeals: doubled,
  };
  writeFileSync(join(out, 'summary.json'), JSON.stringify(summary, null, 2));
  console.log(JSON.stringify(summary, null, 2));
  console.log(`reports: ${out}`);
} finally {
  await b.close();
}
