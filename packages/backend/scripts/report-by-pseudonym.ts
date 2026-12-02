/**
 * Read-only: the money of ONE Believe report (account + reporting month) per pseudonym and owner by splits:
 * B (confirmed, owed), C (waiting, by reason), the label's share. Same calculate() as the balance.
 *
 *   npx tsx packages/backend/scripts/report-by-pseudonym.ts --account 1052428 --month 2026-10 [--out <dir>] [--org <id>]
 * Writes `<out>/по_никам.csv` (pseudonym rows) and `<out>/summary.json`; prints A = B + C + ours and the top rows.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { arg, bootstrap, calculateAll, ROOT } from './mvp/compare-common';
import { Decimal, ZERO } from '../src/shared/money';

const account = arg('account') ?? '1052428';
const month = arg('month');
if (!month) {
  console.error('usage: report-by-pseudonym.ts --account <id> --month YYYY-MM [--out <dir>]');
  process.exit(1);
}
const out = arg('out') ?? join(ROOT, 'data', 'reports', `${account}_${month}`);
process.env.DATA_DIR ??= join(ROOT, 'data');

const b = await bootstrap();
try {
  const { calc } = await calculateAll(b);
  const owners = new Map((await b.owners.listOwners()).map((o) => [o.id, o.name]));
  interface Row { artistId: string; pseudonym: string; ownerId: string | null; B: Decimal; C: Decimal; cReasons: Map<string, Decimal>; isrcs: Set<string> }
  const rows = new Map<string, Row>();
  let A = ZERO, B = ZERO, C = ZERO, ours = ZERO, units = 0;
  const labelC = new Map<string, Decimal>();
  const add = (m: Map<string, Decimal>, k: string, v: Decimal) => m.set(k, (m.get(k) ?? ZERO).add(v));
  for (const u of calc.units) {
    if (u.account !== account || u.reportingMonth.slice(0, 7) !== month) continue;
    units++;
    A = A.add(u.net);
    if (u.labelShareCategory === 'ours') ours = ours.add(u.labelShare);
    else if (!u.labelShare.isZero()) {
      C = C.add(u.labelShare);
      add(labelC, u.labelShareCategory, u.labelShare);
    }
    for (const a of u.allocations) {
      const art = calc.artistIndex.get(a.artistId);
      const id = art?.id ?? a.artistId;
      let r = rows.get(id);
      if (!r) {
        r = { artistId: id, pseudonym: art?.pseudonym ?? '?', ownerId: art?.ownerId ?? a.ownerId, B: ZERO, C: ZERO, cReasons: new Map(), isrcs: new Set() };
        rows.set(id, r);
      }
      r.isrcs.add(u.isrc);
      if (a.category === 'B') {
        r.B = r.B.add(a.amount);
        B = B.add(a.amount);
      } else {
        r.C = r.C.add(a.amount);
        C = C.add(a.amount);
        add(r.cReasons, a.reason ?? '?', a.amount);
      }
    }
  }
  if (units === 0) throw new Error(`no units for account ${account} month ${month}: is the file loaded?`);
  const list = [...rows.values()].sort((x, y) => y.B.add(y.C).cmp(x.B.add(x.C)));
  mkdirSync(out, { recursive: true });
  const q = (s: string) => `"${s.replace(/"/g, '""')}"`;
  const csv = [
    'pseudonym;owner;owed_B;waiting_C;c_reasons;isrcs;artist_id;owner_id',
    ...list.map((r) =>
      [q(r.pseudonym), q(r.ownerId ? (owners.get(r.ownerId) ?? '') : ''), r.B.toFixed(2), r.C.toFixed(2),
        q([...r.cReasons].map(([k, v]) => `${k} ${v.toFixed(2)}`).join(', ')), r.isrcs.size, r.artistId, r.ownerId ?? ''].join(';'),
    ),
  ];
  writeFileSync(join(out, 'по_никам.csv'), '﻿' + csv.join('\n') + '\n');
  const cByReason = new Map<string, Decimal>(labelC);
  for (const r of list) for (const [k, v] of r.cReasons) add(cByReason, k, v);
  const summary = {
    account, month, units,
    A_received: A.toFixed(2), B_owed: B.toFixed(2), C_waiting: C.toFixed(2), ours: ours.toFixed(2),
    discrepancy: A.sub(B).sub(C).sub(ours).toFixed(12),
    C_byReason: Object.fromEntries([...cByReason].map(([k, v]) => [k, v.toFixed(2)])),
    pseudonyms: list.length, pseudonymsWithB: list.filter((r) => r.B.gt(0)).length,
  };
  writeFileSync(join(out, 'summary.json'), JSON.stringify(summary, null, 2));
  console.log(JSON.stringify(summary, null, 2));
  console.log('top by B:');
  for (const r of [...list].sort((x, y) => y.B.cmp(x.B)).slice(0, 15))
    console.log(`  ${r.pseudonym.slice(0, 28).padEnd(28)} B ${r.B.toFixed(2).padStart(10)}  C ${r.C.toFixed(2).padStart(9)}`);
  console.log(`→ ${out}`);
} finally {
  await b.close();
}
