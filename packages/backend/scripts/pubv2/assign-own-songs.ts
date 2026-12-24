/**
 * D-294: puts the publishing that lands on no pseudonym onto a pseudonym of its owner, as a split of the song
 * (the whole song to one pseudonym, the owner and its percent unchanged):
 * - the owner has one pseudonym: every such song goes to it;
 * - the owner has several: a song goes to the one pseudonym of the owner found on the split rows of the catalog tracks
 *   with the title of the song; a song with none or with several is left and listed.
 * An owner without a pseudonym and a song that already has a split are left. Dry run by default (the transaction is
 * rolled back); the tables before and after go to `data/mvp-load/song-splits/`.
 *
 *   npx tsx packages/backend/scripts/pubv2/assign-own-songs.ts [--apply] [--operator <login>] [--org <id>]
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { openFacade } from '../../src/facade';
import { connectOrg, takeOrgArgument } from '../../src/connect-sources';
import { calculate } from '../../src/facade/calculation';
import { baseTitle } from '../../src/facade/pubv2-links';
import { Decimal } from '../../src/shared/money';
import { publishingTable, tableDiff, tableSums } from './publishing-table';

const args = process.argv.slice(2);
const ORG = takeOrgArgument(args);
const apply = args.includes('--apply');
const operatorAt = args.indexOf('--operator');
const operator = operatorAt >= 0 ? (args[operatorAt + 1] as string) : 'loader';
const dataDir = join(resolve(import.meta.dirname, '..', '..', '..', '..'), 'data');
const outDir = join(dataDir, 'mvp-load', 'song-splits');
const stack = await connectOrg({ dataDir, org: ORG });
const f = openFacade({ db: stack.db, orgId: stack.orgId, dataDir, payoutThresholdCents: 5000, sources: stack.sources, defaultBook: stack.book });
/** The split acts for every report: before the first quarter of any of them. */
const FROM = '2000-01-01';

class Rollback extends Error {}

try {
  const calc = await calculate({ ...f.modules, db: stack.db }, []);
  const nicks = new Map<string, { id: string; pseudonym: string }[]>();
  for (const [id, a] of calc.artistIndex) if (id === a.id && a.ownerId) nicks.set(a.ownerId, [...(nicks.get(a.ownerId) ?? []), { id: a.id, pseudonym: a.pseudonym }]);
  // the money of each song that lands on no pseudonym, by owner and title
  const money = new Map<string, Decimal>();
  for (const p of calc.publishing) {
    if (!p.ownerId || p.artistId) continue;
    const k = `${p.ownerId}|${p.workTitle}`;
    money.set(k, (money.get(k) ?? new Decimal(0)).add(p.authorAmount));
  }
  // the pseudonyms on the split rows of the tracks with a title
  const byTitle = new Map<string, Set<string>>();
  const shares = new Map<string, string[]>();
  for (const sp of await f.modules.splits.listSplits()) shares.set(sp.isrc, [...(shares.get(sp.isrc) ?? []), ...sp.shares.map((s) => calc.artistIndex.get(s.artistId)?.id ?? s.artistId)]);
  for (const t of await f.modules.owners.listTracks()) {
    if (!t.isrc) continue;
    const set = byTitle.get(baseTitle(t.title)) ?? new Set<string>();
    for (const a of shares.get(t.isrc) ?? []) set.add(a);
    byTitle.set(baseTitle(t.title), set);
  }
  const load: { songId: string; versions: { validFrom: string; rows: { artistId: string; share: string }[]; note: string }[] }[] = [];
  const left: string[] = [];
  let sum = new Decimal(0);
  for (const s of await f.pubV2Songs()) {
    if (!s.ownerId || s.split !== null) continue;
    const amount = money.get(`${s.ownerId}|${s.title}`);
    if (amount === undefined) continue;
    const mine = nicks.get(s.ownerId) ?? [];
    if (mine.length === 0) continue; // an owner without a pseudonym: nothing to put the song on
    let nick = mine.length === 1 ? mine[0] : undefined;
    let how = 'the only pseudonym of the owner';
    if (!nick) {
      const found = mine.filter((n) => byTitle.get(baseTitle(s.title))?.has(n.id));
      if (found.length === 1) {
        nick = found[0];
        how = 'the one pseudonym of the owner on the tracks with this title';
      } else {
        left.push(`${s.title} — ${amount.toFixed(2)} — ${found.length === 0 ? 'no pseudonym of the owner on a track with this title' : `several: ${found.map((n) => n.pseudonym).join(', ')}`}`);
        continue;
      }
    }
    if (!nick) continue;
    sum = sum.add(amount);
    load.push({ songId: s.songId, versions: [{ validFrom: FROM, rows: [{ artistId: nick.id, share: '100' }], note: `D-294: ${how}` }] });
    console.log(`${nick.pseudonym} ← ${s.title} — ${amount.toFixed(2)} (${how})`);
  }
  for (const l of left) console.log(`left: ${l}`);
  console.log(`to assign: ${load.length} songs, ${sum.toFixed(2)}; left: ${left.length}`);

  const before = await publishingTable(f, stack.db);
  let after = before;
  try {
    await stack.db.transaction(async () => {
      await f.importPubV2SongSplits(load, operator);
      after = await publishingTable(f, stack.db);
      if (!apply) throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
  const b = tableSums(before);
  const a = tableSums(after);
  console.log(`label: ${new Decimal(before.label).toFixed(2)} -> ${new Decimal(after.label).toFixed(2)}; B ${b.B.toFixed(2)} -> ${a.B.toFixed(2)}; C ${b.C.toFixed(2)} -> ${a.C.toFixed(2)}; positions that differ: ${tableDiff(before, after).length}`);
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, `own-songs-${apply ? 'applied' : 'dry-run'}.json`), JSON.stringify({ before, after, left }, null, 1));
  console.log(apply ? 'APPLIED' : 'dry run, rolled back');
} finally {
  await stack.close();
}
