/**
 * D-295: the packets of the reconciliation's investigators (stage 3): for the first N pseudonyms by the size of the
 * difference, everything an agent reads about one pseudonym in one file: the base line and the causes by rule, the
 * rows of Main of its nicknames, the ERP side by month and ISRC (net of the unit, the pseudonym's allocation, layer,
 * percent, confirmed or waiting with the reason), the split versions and participations of its ISRCs, its publishing
 * lines and its operations. Read-only. Pseudonyms and ids only.
 *
 *   MVP_LOAD_DIR=… npx tsx packages/backend/scripts/reconcile/top-packets.ts --out <dir> [--top 100]
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { arg, bootstrap, calculateAll, D, money, MVP, readJson, ROOT, ZERO, type Decimal } from '../mvp/compare-common';

const out = resolve(ROOT, arg('out') ?? 'data/mvp-load/reconcile-main/latest');
const top = Number(arg('top') ?? 100);
interface Cause { key: string; artistId: string | null; pseudonym: string | null; nicknames: string[]; total: string; absTotal: string; over: boolean; primary: string | null; components: unknown[] }
const causes = readJson<Cause[]>(join(out, 'causes.json'));
const base = new Map(readJson<{ key: string }[]>(join(out, 'base.json')).map((l) => [l.key, l]));
const rows = readJson<{ nickname: string; rowNo: number; reportMonth: string | null; date: string; category: string; amount: string; side: string; load: string; comment: string }[]>(join(MVP, 'main', 'cash_rows.json'));
const chosen = causes.filter((c) => c.over).sort((a, b) => D(b.absTotal).cmp(D(a.absTotal))).slice(0, top);

const b = await bootstrap();
try {
  const { calc, ops } = await calculateAll(b);
  const canon = (id: string) => calc.artistIndex.get(id)?.id ?? id;
  const label = (await b.f.modules.labels.listLabels()).find((l) => l.name === (arg('label') ?? '0to8'));
  const want = new Set(chosen.flatMap((c) => (c.artistId ? [c.artistId] : [])));
  type Cell = { net: Decimal; amount: Decimal; waiting: Decimal; layers: Set<string>; percents: Set<string>; reasons: Set<string> };
  const cells = new Map<string, Map<string, Cell>>(); // artist -> `${month}|${isrc}`
  const isrcsOf = new Map<string, Set<string>>();
  for (const u of calc.units) {
    if (u.bookLabelId !== label?.id) continue;
    for (const a of u.allocations) {
      const id = canon(a.artistId);
      if (!want.has(id)) continue;
      const m = cells.get(id) ?? new Map<string, Cell>();
      cells.set(id, m);
      const k = `${u.reportingMonth}|${u.isrc}`;
      const c = m.get(k) ?? { net: ZERO, amount: ZERO, waiting: ZERO, layers: new Set(), percents: new Set(), reasons: new Set() };
      c.net = c.net.add(u.net);
      if (a.category === 'B') c.amount = c.amount.add(a.amount);
      else {
        c.waiting = c.waiting.add(a.amount);
        if (a.reason) c.reasons.add(a.reason);
      }
      c.layers.add(a.layer);
      c.percents.add(a.percent.toFixed());
      m.set(k, c);
      isrcsOf.set(id, (isrcsOf.get(id) ?? new Set()).add(u.isrc));
    }
  }
  const splits = await b.f.modules.splits.listSplits();
  const parts = await b.f.modules.splits.listParticipations();
  const name = (id: string) => calc.artistIndex.get(id)?.pseudonym ?? id;
  const dir = join(out, 'packets');
  mkdirSync(dir, { recursive: true });
  const index: { n: number; file: string; pseudonym: string; total: string; absTotal: string; primary: string | null }[] = [];
  chosen.forEach((c, i) => {
    const id = c.artistId;
    const mine = id ? [...(cells.get(id) ?? [])] : [];
    const isrcs = id ? [...(isrcsOf.get(id) ?? [])] : [];
    const packet = {
      n: i + 1,
      key: c.key,
      pseudonym: c.pseudonym ?? c.nicknames.join(' / '),
      artistId: id,
      ownerId: id ? (calc.artistIndex.get(id)?.ownerId ?? null) : null,
      otherPseudonymsOfOwner: id ? [...calc.artistIndex].filter(([k, a]) => k === a.id && a.id !== id && a.ownerId && a.ownerId === calc.artistIndex.get(id)?.ownerId).map(([, a]) => a.pseudonym) : [],
      base: base.get(c.key),
      causesByRule: c.components,
      mainRows: rows.filter((r) => c.nicknames.includes(r.nickname)).map((r) => ({ row: r.rowNo, side: r.side, category: r.category, reportMonth: r.reportMonth, date: r.date, amount: r.amount, load: r.load, comment: r.comment })),
      erpByMonthAndIsrc: mine
        .map(([k, v]) => ({ month: k.split('|')[0], isrc: k.split('|')[1], net: money(v.net), confirmed: money(v.amount), waiting: money(v.waiting), layers: [...v.layers], percents: [...v.percents], waitingReasons: [...v.reasons] }))
        .sort((x, y) => String(x.month).localeCompare(String(y.month)) || D(y.net).cmp(D(x.net))),
      splits: splits
        .filter((s) => isrcs.includes(s.isrc))
        .map((s) => ({ isrc: s.isrc, validFrom: s.validFrom, validTo: s.validTo, documentId: s.documentId, rows: s.shares.map((sh) => ({ pseudonym: name(sh.artistId), percent: sh.percent, isMc: (sh as { isMc?: boolean }).isMc ?? false })) })),
      participations: parts
        .filter((p) => isrcs.includes(p.isrc))
        .map((p) => ({ isrc: p.isrc, pseudonym: name(p.artistId), percent: p.percent, base: p.base, fundedFrom: p.fundedFrom, validFrom: p.validFrom, validTo: p.validTo })),
      publishing: id ? calc.publishing.filter((p) => p.artistId && canon(p.artistId) === id).map((p) => ({ period: p.period, work: p.workTitle, payable: money(p.payable), percent: p.percent.toFixed(), amount: money(p.authorAmount), category: p.category, reason: p.reason })) : [],
      operations: id ? ops.filter((o) => o.active && o.artistId && canon(o.artistId) === id).map((o) => ({ kind: o.kind, date: o.date, amount: money(D(o.amountCents).div(100)), area: o.area, comment: o.comment, book: o.labelId === label?.id ? '0to8' : 'other' })) : [],
    };
    const file = `${String(i + 1).padStart(3, '0')}.json`;
    writeFileSync(join(dir, file), JSON.stringify(packet, null, 1));
    index.push({ n: i + 1, file, pseudonym: packet.pseudonym, total: c.total, absTotal: c.absTotal, primary: c.primary });
  });
  writeFileSync(join(dir, 'index.json'), JSON.stringify(index, null, 1));
  console.log(`packets: ${index.length} in ${dir}; Σ|diff| of them ${money(index.reduce((s, x) => s.add(D(x.absTotal)), ZERO))}`);
} finally {
  await b.close();
}
