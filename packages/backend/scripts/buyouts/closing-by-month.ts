/**
 * Read-only (D-335): the money a seller earned on the ISRCs he sold in a live buyout deal, per report month before
 * the month of the buyout — the months of the recommendation of `GET /buyouts/:id/closing`, one row each, so that
 * `closing_main.py` can keep only the months Main shows paid. Writes nothing to the store.
 *
 *   npx tsx packages/backend/scripts/buyouts/closing-by-month.ts [--out <dir>] [--org <id>]
 *
 * Writes `<out>/выкуп_по_месяцам.csv`: deal; seller; artistId; documented; buyout date; report month; book; B (the
 * confirmed row money, the recommendation's basis); C (the row money that waits, for information).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { arg, bootstrap, ROOT } from '../mvp/compare-common';
import { Decimal, ZERO } from '../../src/shared/money';
import { calculate } from '../../src/facade/calculation';
import { scoped } from '../../src/facade/scope';

const date = new Date().toISOString().slice(0, 10);
const out = arg('out') ?? join(ROOT, 'data', 'mvp-load', 'buyouts', `${date}-closing`);
process.env.DATA_DIR ??= join(ROOT, 'data');

const b = await bootstrap();
try {
  const f = b.f;
  const deals = (await f.listBuyouts({})).items.filter((d) => d.state !== 'cancelled');
  const index = await b.owners.artistIndex();
  const live = (id: string) => index.get(id)?.id ?? id;
  const labels = new Map((await b.f.modules.labels.listLabels()).map((l) => [l.id, l.name]));
  const ops = await b.settlements.allOperations();
  const docIds = ops.flatMap((o) => [o.documentId, o.paymentProofId].filter((x): x is string => !!x));
  const all = await b.modules.buyouts.activeItems();
  const rows: string[] = ['deal;продавец;artistId;договор;дата выкупа;месяц отчёта;книга;B;C'];
  let n = 0;
  for (const d of deals) {
    process.stdout.write(`\r${++n}/${deals.length} deals`);
    const card = await f.getBuyout(d.id);
    const sellers = new Map<string, { isrcs: Set<string>; buyoutDate: string }>();
    for (const i of card.items) {
      if (i.cancelledAt) continue;
      const a = live(i.artistId);
      const s = sellers.get(a) ?? { isrcs: new Set<string>(), buyoutDate: i.buyoutDate };
      s.isrcs.add(i.isrc);
      if (i.buyoutDate < s.buyoutDate) s.buyoutDate = i.buyoutDate;
      sellers.set(a, s);
    }
    const isrcs = [...new Set([...sellers.values()].flatMap((s) => [...s.isrcs]))];
    if (isrcs.length === 0) continue;
    const ours = new Set(card.items.map((i) => i.id));
    const items = all.filter((i) => !ours.has(i.itemId));
    const calc = await calculate({ ...scoped(b.modules, { isrcs, publishingLines: false }), buyouts: { activeItems: () => Promise.resolve(items) } }, docIds);
    const sums = new Map<string, { B: Decimal; C: Decimal }>();
    for (const u of calc.units)
      for (const a of u.allocations) {
        if (a.kind !== 'row') continue;
        const id = live(a.artistId);
        const s = sellers.get(id);
        if (!s || !s.isrcs.has(u.isrc) || u.reportingMonth.slice(0, 7) >= s.buyoutDate.slice(0, 7)) continue;
        const k = `${id}|${u.reportingMonth.slice(0, 7)}|${u.bookLabelId ?? ''}`;
        const v = sums.get(k) ?? { B: ZERO, C: ZERO };
        if (a.category === 'B') v.B = v.B.add(a.amount);
        else v.C = v.C.add(a.amount);
        sums.set(k, v);
      }
    for (const [k, v] of [...sums.entries()].sort()) {
      const [id, month, book] = k.split('|') as [string, string, string];
      const s = sellers.get(id) as { buyoutDate: string };
      rows.push([d.id, index.get(id)?.pseudonym ?? '?', id, d.documentId ? 'да' : 'нет', s.buyoutDate, month, labels.get(book) ?? '—', v.B.toFixed(12), v.C.toFixed(12)].join(';'));
    }
  }
  process.stdout.write('\n');
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'выкуп_по_месяцам.csv'), rows.join('\n') + '\n');
  console.log(`${rows.length - 1} rows → ${join(out, 'выкуп_по_месяцам.csv')}`);
} finally {
  await b.close();
}
