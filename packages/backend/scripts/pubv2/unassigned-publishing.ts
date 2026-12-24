/**
 * D-294: the publishing that lands on no pseudonym (the owner's own position), per owner and song, with the pseudonyms
 * of the owner; and the operations of those owners without a pseudonym. Read-only.
 *
 *   npx tsx packages/backend/scripts/pubv2/unassigned-publishing.ts [--out <file.json>] [--org <id>]
 */
import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { openFacade } from '../../src/facade';
import { connectOrg, takeOrgArgument } from '../../src/connect-sources';
import { calculate } from '../../src/facade/calculation';
import { Decimal } from '../../src/shared/money';

const ORG = takeOrgArgument();
const outAt = process.argv.indexOf('--out');
const out = outAt >= 0 ? process.argv[outAt + 1] : undefined;
const dataDir = join(resolve(import.meta.dirname, '..', '..', '..', '..'), 'data');
const stack = await connectOrg({ dataDir, org: ORG });
const f = openFacade({ db: stack.db, orgId: stack.orgId, dataDir, payoutThresholdCents: 5000, sources: stack.sources, defaultBook: stack.book });

try {
  const calc = await calculate({ ...f.modules, db: stack.db }, []);
  const owners = new Map((await f.modules.owners.listOwners()).map((o) => [o.id, o]));
  const nicks = new Map<string, { id: string; pseudonym: string }[]>();
  for (const [id, a] of calc.artistIndex) if (id === a.id && a.ownerId) nicks.set(a.ownerId, [...(nicks.get(a.ownerId) ?? []), { id: a.id, pseudonym: a.pseudonym }]);
  const songs = await f.pubV2Songs();
  const songsByTitle = new Map<string, typeof songs>();
  for (const s of songs) songsByTitle.set(s.title, [...(songsByTitle.get(s.title) ?? []), s]);
  type Row = { title: string; B: Decimal; C: Decimal };
  const by = new Map<string, Map<string, Row>>();
  for (const p of calc.publishing) {
    if (!p.ownerId || p.artistId) continue;
    const m = by.get(p.ownerId) ?? new Map<string, Row>();
    const r = m.get(p.workTitle) ?? { title: p.workTitle, B: new Decimal(0), C: new Decimal(0) };
    if (p.category === 'B') r.B = r.B.add(p.authorAmount);
    else r.C = r.C.add(p.authorAmount);
    m.set(p.workTitle, r);
    by.set(p.ownerId, m);
  }
  const ops = (await f.modules.settlements.allOperations()).filter((o) => o.active && !o.artistId);
  const report = [...by].map(([ownerId, m]) => {
    const rows = [...m.values()].sort((a, b) => b.B.add(b.C).cmp(a.B.add(a.C)));
    return {
      ownerId,
      owner: owners.get(ownerId)?.name ?? ownerId,
      pseudonyms: nicks.get(ownerId) ?? [],
      B: rows.reduce((a, r) => a.add(r.B), new Decimal(0)).toFixed(2),
      C: rows.reduce((a, r) => a.add(r.C), new Decimal(0)).toFixed(2),
      songs: rows.map((r) => ({
        title: r.title,
        B: r.B.toFixed(2),
        C: r.C.toFixed(2),
        songIds: (songsByTitle.get(r.title) ?? []).filter((s) => s.ownerId === ownerId).map((s) => s.songId),
        split: (songsByTitle.get(r.title) ?? []).some((s) => s.ownerId === ownerId && s.split !== null),
      })),
      operationsWithoutPseudonym: ops.filter((o) => o.ownerId === ownerId).map((o) => ({ id: o.id, kind: o.kind, date: o.date, amountCents: o.amountCents, area: o.area })),
    };
  });
  report.sort((a, b) => Number(b.B) + Number(b.C) - (Number(a.B) + Number(a.C)));
  for (const r of report)
    console.log(`${r.pseudonyms.length} pseudonym(s) [${r.pseudonyms.map((p) => p.pseudonym).join(', ')}] · ${r.songs.length} songs · B ${r.B} · C ${r.C} · operations without a pseudonym ${r.operationsWithoutPseudonym.length} · owner ${r.ownerId.slice(0, 8)}`);
  console.log(`operations without a pseudonym in all: ${ops.length}`);
  if (out) writeFileSync(resolve(out), JSON.stringify(report, null, 1));
} finally {
  await stack.close();
}
