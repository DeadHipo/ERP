/**
 * The song splits of publishing v2 from a past distribution (D-287). The input is the json of `alloc_to_json.py`:
 * per song title and quarter the pseudonyms and their shares of the song. A title is matched to the songs of the
 * reports by its normal form (accents and a known broken encoding repaired); consecutive quarters with the same rows
 * are one version from the report month of the first of them. Written through the facade, all or nothing.
 *
 *   npx tsx packages/backend/scripts/pubv2/load-song-splits.ts <alloc.json> [--apply] [--operator <login>] [--overrides <nick_overrides.json>] [--org <id>]
 *
 * Dry run by default: everything is applied inside one transaction, the publishing per owner and pseudonym is
 * calculated before and after, the difference is printed and written to `data/mvp-load/song-splits/`, and the
 * transaction is rolled back. `--apply` commits. Idempotent: the versions of a loaded song are replaced by the same.
 *
 * Left as they are (reported with their money):
 * - a quarter where the distribution gave the whole song to the label without a decision (no reliable source then);
 *   only a bought-out song becomes «the whole song is the label's»;
 * - a song with a pseudonym the registry does not know, knows twice, or whose owner is missing or a label;
 * - a song with a split the operator set by hand.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { openFacade } from '../../src/facade';
import { connectOrg, takeOrgArgument } from '../../src/connect-sources';
import { monthStart, quarterEndMonth } from '../../src/shared/dates';
import { normalizeName } from '../../src/shared/identifiers';
import { Decimal } from '../../src/shared/money';
import { publishingTable, tableDiff, tableSums } from './publishing-table';

const args = process.argv.slice(2);
const ORG = takeOrgArgument(args);
const apply = args.includes('--apply');
const operatorAt = args.indexOf('--operator');
const operator = operatorAt >= 0 ? (args[operatorAt + 1] as string) : 'loader';
const overridesAt = args.indexOf('--overrides');
const overrides: Record<string, { artistId: string }> = overridesAt >= 0 ? (JSON.parse(readFileSync(resolve(args[overridesAt + 1] as string), 'utf8')) as Record<string, { artistId: string }>) : {};
const file = args.find((a, i) => !a.startsWith('--') && (operatorAt < 0 || i !== operatorAt + 1) && (overridesAt < 0 || i !== overridesAt + 1));
if (!file) {
  console.error('usage: load-song-splits.ts <alloc.json> [--apply] [--operator <login>] [--org <id>]');
  process.exit(1);
}

interface Item {
  title: string;
  quarter: string;
  source: string;
  rows: { pseudonym: string; share: string }[];
}
type Version = { validFrom: string; rows: { artistId: string; share: string }[]; note: string };

// UTF-8 read as MacRoman, as some report titles carry it
const BROKEN: [string, string][] = [
  ['√ß', 'ç'], ['√á', 'Ç'], ['√∫', 'ú'], ['√£', 'ã'], ['√©', 'é'], ['√≥', 'ó'], ['√°', 'á'], ['√≠', 'í'], ['√µ', 'õ'], ['√™', 'ê'], ['√¢', 'â'], ['√±', 'ñ'], ['√º', 'ü'], ['√¥', 'ô'],
];
const titleKey = (raw: string) => {
  let t = raw;
  for (const [bad, good] of BROKEN) t = t.split(bad).join(good);
  return normalizeName(t.normalize('NFKD').replace(/\p{M}+/gu, ''));
};

const root = resolve(import.meta.dirname, '..', '..', '..', '..');
const dataDir = join(root, 'data');
const outDir = join(dataDir, 'mvp-load', 'song-splits');
const stack = await connectOrg({ dataDir, org: ORG });
const f = openFacade({ db: stack.db, orgId: stack.orgId, dataDir, payoutThresholdCents: 10000, sources: stack.sources, defaultBook: stack.book });

class Rollback extends Error {}

try {
  const items = JSON.parse(readFileSync(resolve(file), 'utf8')) as Item[];
  const byTitle = new Map<string, Item[]>();
  for (const it of items) byTitle.set(titleKey(it.title), [...(byTitle.get(titleKey(it.title)) ?? []), it]);

  // the registry: a pseudonym by its normal form (the surviving record), its owner a person
  const index = await f.modules.owners.artistIndex();
  const ownerKind = new Map((await f.modules.owners.listOwners()).map((o) => [o.id, o.kind]));
  const resolveOwner = await f.modules.owners.ownerResolver();
  const byPseudonym = new Map<string, Set<string>>();
  for (const a of index.values()) byPseudonym.set(normalizeName(a.pseudonym), (byPseudonym.get(normalizeName(a.pseudonym)) ?? new Set()).add(a.id));
  const artistOf = (pseudonym: string): { id: string } | { problem: string } => {
    // D-295: «this name is this pseudonym» decided by the reconciliation with Main (`--overrides <json>`)
    const forced = overrides[pseudonym];
    const ids = forced ? new Set([index.get(forced.artistId)?.id ?? forced.artistId]) : byPseudonym.get(normalizeName(pseudonym));
    if (!ids) return { problem: `unknown pseudonym: ${pseudonym}` };
    if (ids.size > 1) return { problem: `ambiguous pseudonym: ${pseudonym}` };
    const a = index.get([...ids][0] as string);
    if (!a?.ownerId) return { problem: `pseudonym without an owner: ${pseudonym}` };
    if (ownerKind.get(resolveOwner(a.ownerId)) !== 'person') return { problem: `the owner of the pseudonym is a label: ${pseudonym}` };
    return { id: a.id };
  };

  /** The versions of a title: a new one where the rows change; a quarter without a decision keeps the one before. */
  const versionsOf = (list: Item[]): { versions: Version[] } | { problem: string } => {
    const versions: Version[] = [];
    let last = '';
    for (const it of [...list].sort((a, b) => a.quarter.localeCompare(b.quarter))) {
      if (it.rows.length === 0 && it.source !== 'BOUGHT_OUT_TRACK') continue;
      const rows: Version['rows'] = [];
      for (const r of it.rows) {
        const a = artistOf(r.pseudonym);
        if ('problem' in a) return a;
        const same = rows.find((x) => x.artistId === a.id);
        if (same) same.share = new Decimal(same.share).add(r.share).toFixed();
        else rows.push({ artistId: a.id, share: r.share });
      }
      rows.sort((a, b) => a.artistId.localeCompare(b.artistId));
      if (rows.reduce((s, r) => s.add(r.share), new Decimal(0)).gt(100)) return { problem: `shares over 100 in ${it.quarter}` };
      const signature = JSON.stringify(rows);
      if (signature === last) continue;
      last = signature;
      versions.push({ validFrom: monthStart(quarterEndMonth(it.quarter)), rows, note: `past distribution ${it.quarter} (${it.source})` });
    }
    return versions.length === 0 ? { problem: 'no decision in the distribution (the whole song went to the label)' } : { versions };
  };

  const songs = await f.modules.pubv2.listSongs();
  const manual = new Set((await f.modules.links.songSplits()).filter((v) => v.source === 'manual').map((v) => v.songId));
  const load: { songId: string; versions: Version[] }[] = [];
  const left = new Map<string, { songs: number; payable: Decimal; examples: string[] }>();
  const leave = (reason: string, song: { title: string; payable: string }) => {
    const group = reason.replace(/: .*$/, '');
    const l = left.get(group) ?? { songs: 0, payable: new Decimal(0), examples: [] };
    l.songs += 1;
    l.payable = l.payable.add(song.payable);
    if (l.examples.length < 400) l.examples.push(`${song.title} — ${reason} — ${new Decimal(song.payable).toFixed(2)}`);
    left.set(group, l);
  };
  let loadPayable = new Decimal(0);
  for (const s of songs) {
    const list = byTitle.get(titleKey(s.title));
    if (!list) leave('not in the distribution', s);
    else if (manual.has(s.id)) leave('a split set by hand', s);
    else {
      const v = versionsOf(list);
      if ('problem' in v) leave(v.problem, s);
      else {
        load.push({ songId: s.id, versions: v.versions });
        loadPayable = loadPayable.add(s.payable);
      }
    }
  }
  const total = songs.reduce((a, s) => a.add(s.payable), new Decimal(0));
  console.log(`songs of the reports: ${songs.length}, payable ${total.toFixed(2)}`);
  console.log(`to load: ${load.length} songs, ${load.reduce((a, l) => a + l.versions.length, 0)} versions, payable ${loadPayable.toFixed(2)}`);
  for (const [reason, l] of [...left].sort((a, b) => b[1].payable.cmp(a[1].payable))) console.log(`left as it is — ${reason}: ${l.songs} songs, payable ${l.payable.toFixed(2)}`);

  const before = await publishingTable(f, stack.db);
  let after = before;
  try {
    await stack.db.transaction(async () => {
      const done = await f.importPubV2SongSplits(load, operator);
      console.log(`written in the transaction: ${done.songs} songs, ${done.versions} versions`);
      after = await publishingTable(f, stack.db);
      if (!apply) throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
  const b = tableSums(before);
  const a = tableSums(after);
  const differ = tableDiff(before, after);
  console.log(`label: ${new Decimal(before.label).toFixed(2)} -> ${new Decimal(after.label).toFixed(2)}`);
  console.log(`owners, confirmed (B): ${b.B.toFixed(2)} -> ${a.B.toFixed(2)}; waiting (C): ${b.C.toFixed(2)} -> ${a.C.toFixed(2)}`);
  console.log(`owner + pseudonym positions: ${b.positions} -> ${a.positions}; that differ: ${differ.length}`);
  mkdirSync(outDir, { recursive: true });
  const stamp = apply ? 'applied' : 'dry-run';
  writeFileSync(
    join(outDir, `${stamp}.json`),
    JSON.stringify({ before, after, differ, left: Object.fromEntries([...left].map(([k, v]) => [k, { songs: v.songs, payable: v.payable.toFixed(2), examples: v.examples }])) }, null, 1),
  );
  console.log(`${apply ? 'APPLIED' : 'dry run, rolled back'}; the tables and the lists: ${join(outDir, `${stamp}.json`)}`);
} finally {
  await stack.close();
}
