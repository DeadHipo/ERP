/**
 * D-295: the link fixes of the reconciliation with Main that follow one rule each (the investigators found the
 * pattern on single pseudonyms; here it is applied to every row of its kind). Dry run by default.
 *
 * 1. `carves`: a «вычет доли» row of Main loaded as a deduction («carve without a participation») although the ERP
 *    already gives the named participant its share of the same tracks, as a split row or a participation: the
 *    deduction takes that share from the artist a second time. Such an operation is deactivated. The participant is
 *    matched by its normalised name on the ISRCs of the UPCs of the row; a row whose participant is on none of its
 *    ISRCs stays (the ERP does not carve it, the deduction is the only carve).
 * 2. `books`: an operation loaded from Main (the workbook of 0to8) that the label rule put into another book
 *    although the pseudonym has master income in the book of 0to8: moved to 0to8.
 * 3. `merges`: duplicate records of one nickname under ONE owner, named in `--merge <from>:<into>` (repeatable).
 *
 *   MVP_LOAD_DIR=… npx tsx packages/backend/scripts/reconcile/apply-link-fixes.ts [--apply] [--merge from:into]…
 */
import { join } from 'node:path';
import { normalizeName, normalizeUpc } from '../../src/shared/identifiers';
import { bootstrap, D, flag, money, MVP, readJson, ZERO } from '../mvp/compare-common';

const apply = flag('apply');
const merges = process.argv.flatMap((a, i) => (a === '--merge' ? [String(process.argv[i + 1])] : []));
interface Row { rowNo: number; nickname: string; amount: string; load: string; side: string; carve?: { upcs: string[]; participants: string[]; title: string } }
const rows = readJson<Row[]>(join(MVP, 'main', 'cash_rows.json'));
const REASON = 'D-295: the reconciliation with Main';

const b = await bootstrap();
try {
  const f = b.f;
  const ops = (await b.settlements.allOperations()).filter((o) => o.active);
  const opByRow = new Map<number, (typeof ops)[number]>();
  for (const o of ops) {
    const m = /^mvp:main:(\d+)/.exec(o.comment ?? '');
    if (m) opByRow.set(Number(m[1]), o);
  }
  const index = await b.owners.artistIndex();
  const nameOf = (id: string) => normalizeName(index.get(id)?.pseudonym ?? '');
  // the pseudonyms (normalised names) on the split rows and participations of every ISRC, any period
  const onIsrc = new Map<string, Set<string>>();
  const put = (isrc: string, artistId: string) => onIsrc.set(isrc, (onIsrc.get(isrc) ?? new Set()).add(nameOf(artistId)));
  for (const s of await f.modules.splits.listSplits()) for (const sh of s.shares) put(s.isrc, sh.artistId);
  for (const p of await f.modules.splits.listParticipations()) put(p.isrc, p.artistId);
  const byUpc = new Map<string, string[]>();
  for (const t of await b.owners.listTracks()) if (t.isrc && t.upc) byUpc.set(normalizeUpc(t.upc), [...(byUpc.get(normalizeUpc(t.upc)) ?? []), t.isrc]);

  const baseLines = readJson<{ artistId: string | null; diff: { total: string }; erp: { masterB: string; masterC: string } }[]>(join(process.cwd(), 'data', 'mvp-load', 'reconcile-main', '2026-11-24', 'base.json'));
  const totalOf = new Map(baseLines.flatMap((l) => (l.artistId ? [[l.artistId, D(l.diff.total)] as const] : [])));
  // ---- 1. carves
  let carved = ZERO;
  let nCarves = 0;
  for (const r of rows) {
    if (r.load !== 'carve_pair' || r.side !== 'expense' || !r.carve) continue;
    const op = opByRow.get(r.rowNo);
    if (!op || op.kind !== 'deduction') continue;
    const isrcs = [...new Set(r.carve.upcs.flatMap((u) => byUpc.get(normalizeUpc(u)) ?? []))];
    const names = r.carve.participants.map((n) => normalizeName(n));
    const hit = isrcs.find((i) => names.some((n) => onIsrc.get(i)?.has(n)));
    if (!hit) continue;
    // the check by money: without the deduction the pseudonym's difference (ERP − Main) rises by its amount; the
    // deduction goes only if that brings the pseudonym closer to Main (a carve the ERP does not make for the months
    // of the row would move it away)
    const artist = op.artistId ? (index.get(op.artistId)?.id ?? op.artistId) : '';
    const amount = D(op.amountCents).div(100);
    const now = totalOf.get(artist);
    if (now === undefined || now.add(amount).abs().gte(now.abs())) {
      console.log(`carve kept: row ${r.rowNo} ${r.nickname} ${money(amount)}: the difference ${now ? money(now) : '?'} would not improve`);
      continue;
    }
    totalOf.set(artist, now.add(amount));
    nCarves += 1;
    carved = carved.add(amount);
    console.log(`carve: row ${r.rowNo} ${r.nickname} ${money(amount)}: ${r.carve.participants.join(', ')} is on ${hit}; difference ${money(now)} -> ${money(now.add(amount))}`);
    if (apply) await f.deactivateOperation(op.id, `${REASON}: the split already gives the participant its share (a double carve)`);
  }
  console.log(`carves ${apply ? 'deactivated' : 'to deactivate'}: ${nCarves}, ${money(carved)}`);

  // ---- 2. books
  const labels = await f.modules.labels.listLabels();
  const zero = labels.find((l) => l.name === '0to8');
  if (!zero) throw new Error('No label 0to8');
  const hasZeroIncome = new Set(baseLines.filter((l) => l.artistId && D(l.erp.masterB).add(D(l.erp.masterC)).gt(0)).map((l) => l.artistId as string));
  let moved = 0;
  for (const o of ops) {
    if (!/^mvp:main:/.test(o.comment ?? '') || o.labelId === zero.id || !o.artistId) continue;
    const id = index.get(o.artistId)?.id ?? o.artistId;
    if (!hasZeroIncome.has(id)) continue;
    moved += 1;
    console.log(`book: ${o.kind} ${money(D(o.amountCents).div(100))} of ${index.get(id)?.pseudonym} -> 0to8`);
    if (apply) await f.setOperationLabel(o.id, zero.id, `${REASON}: the row is of the workbook of 0to8 and the pseudonym earns in its book`);
  }
  console.log(`operations ${apply ? 'moved' : 'to move'} to the book of 0to8: ${moved}`);

  // ---- 3. merges
  for (const m of merges) {
    const [from, into] = m.split(':') as [string, string];
    const a = index.get(from);
    const z = index.get(into);
    console.log(`merge: ${a?.pseudonym} ${from.slice(0, 8)} -> ${z?.pseudonym} ${into.slice(0, 8)} (owners ${a?.ownerId?.slice(0, 8)} / ${z?.ownerId?.slice(0, 8)})`);
    if (apply) await b.owners.mergeArtists(from, into, `${REASON}: the same nickname of Main, one owner`);
  }
  console.log(apply ? 'APPLIED' : 'dry run, nothing written');
} finally {
  await b.close();
}
