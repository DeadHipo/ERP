/**
 * Stage 3 of `docs/идеи/паблишинг_источник_долей/план.md`, the careful variant (D-315): the live data moves to the
 * source of D-313. Reads the `plan.json` of `track-source-dryrun.ts` and, through the facade, in one transaction:
 * 1. leaves one ISRC (the earliest release) on every song that has several;
 * 2. marks the registrars;
 * 3. gives each song of a registrar whose stored split equals the master split of its track that track and removes
 *    the stored copy (the song follows its track from now on);
 * 4. gives an author whose owner has exactly one pseudonym that pseudonym.
 * The publishing per owner and pseudonym is calculated before and after and the difference is written beside the
 * plan. Dry run by default: the transaction is rolled back.
 *
 *   npx tsx packages/backend/scripts/pubv2/apply-track-source.ts <plan.json> [--apply] [--operator <login>] [--org <id>]
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { openFacade } from '../../src/facade';
import { connectOrg, takeOrgArgument } from '../../src/connect-sources';
import { Decimal } from '../../src/shared/money';
import { publishingTable, tableDiff, tableSums } from './publishing-table';

const ORG = takeOrgArgument();
const args = process.argv.slice(2);
const apply = args.includes('--apply');
const operatorAt = args.indexOf('--operator');
const operator = operatorAt >= 0 ? (args[operatorAt + 1] as string) : 'loader-track-source';
const file = args.find((a, i) => !a.startsWith('--') && (operatorAt < 0 || i !== operatorAt + 1));
if (!file) {
  console.error('usage: apply-track-source.ts <plan.json> [--apply] [--operator <login>] [--org <id>]');
  process.exit(1);
}
interface Plan {
  registrars: { songwriterId: string; ownerId: string }[];
  exact: { songId: string; title: string; isrc: string }[];
  several: { songId: string; keep: string; of: number }[];
  authors: { songwriterId: string; ownerId: string; artistId: string }[];
}
const plan = JSON.parse(readFileSync(resolve(file), 'utf8')) as Plan;
const dataDir = join(resolve(import.meta.dirname, '..', '..', '..', '..'), 'data');
const stack = await connectOrg({ dataDir, org: ORG });
const f = openFacade({ db: stack.db, orgId: stack.orgId, dataDir, payoutThresholdCents: 10000, sources: stack.sources, defaultBook: stack.book });

class Rollback extends Error {}

try {
  const before = await publishingTable(f, stack.db);
  const skipped: { songId: string; title: string; why: string }[] = [];
  const done = { several: 0, registrars: 0, tracks: 0, copies: 0, authors: 0 };
  let after = before;
  const work = async () => {
    for (const s of plan.several) {
      await f.setPubV2SongIsrcs(s.songId, [s.keep], operator);
      done.several++;
    }
    for (const r of plan.registrars) {
      await f.linkSongwriter({ songwriterId: r.songwriterId, ownerId: r.ownerId, registrar: true }, operator);
      done.registrars++;
    }
    for (const s of plan.exact) {
      try {
        await f.setPubV2SongIsrcs(s.songId, [s.isrc], operator);
      } catch (e) {
        // a refusal of the write (before D-386 also an ISRC already under another song of the same songwriter): the stored split stays
        skipped.push({ songId: s.songId, title: s.title, why: e instanceof Error ? e.message : String(e) });
        continue;
      }
      done.tracks++;
      done.copies += (await f.setPubV2SongSplit(s.songId, { rows: null }, operator)).versions.length === 0 ? 1 : 0;
    }
    for (const a of plan.authors) {
      await f.linkSongwriter({ songwriterId: a.songwriterId, ownerId: a.ownerId, artistId: a.artistId }, operator);
      done.authors++;
    }
    after = await publishingTable(f, stack.db);
    if (!apply) throw new Rollback();
  };
  try {
    await stack.db.transaction(work);
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
  const zero = { owner: '', pseudonym: '', B: '0', C: '0' };
  const diff = tableDiff(before, after)
    .map((k) => {
      const [x, y] = [before.table[k] ?? zero, after.table[k] ?? zero];
      return { owner: x.owner || y.owner, pseudonym: x.pseudonym || y.pseudonym, B: [new Decimal(x.B).toFixed(2), new Decimal(y.B).toFixed(2)], C: [new Decimal(x.C).toFixed(2), new Decimal(y.C).toFixed(2)], delta: new Decimal(y.B).add(y.C).sub(x.B).sub(x.C) };
    })
    .sort((x, y) => y.delta.abs().cmp(x.delta.abs()));
  // an owner whose total over its pseudonyms changes (a move between the pseudonyms of one owner is not a change)
  const perOwner = new Map<string, Decimal>();
  for (const d of diff) perOwner.set(d.owner, (perOwner.get(d.owner) ?? new Decimal(0)).add(d.delta));
  const owners = [...perOwner].filter(([, d]) => d.abs().gt(0.005)).sort((x, y) => y[1].abs().cmp(x[1].abs()));
  const [b, a] = [tableSums(before), tableSums(after)];
  const outDir = dirname(resolve(file));
  writeFileSync(join(outDir, apply ? 'applied.json' : 'dry-run.json'), JSON.stringify({ done, skipped, before: { label: before.label, ...sumsText(b) }, after: { label: after.label, ...sumsText(a) }, owners: owners.map(([name, d]) => ({ name, delta: d.toFixed(2) })), diff: diff.map((d) => ({ ...d, delta: d.delta.toFixed(2) })) }, null, 1));
  console.log(`${apply ? 'APPLIED' : 'dry run (rolled back)'}: ${JSON.stringify(done)}; skipped ${skipped.length}`);
  console.log(`label ${new Decimal(before.label).toFixed(2)} → ${new Decimal(after.label).toFixed(2)}; B ${b.B.toFixed(2)} → ${a.B.toFixed(2)}; C ${b.C.toFixed(2)} → ${a.C.toFixed(2)}; positions ${b.positions} → ${a.positions}; differ ${diff.length}`);
  console.log(`owners whose total changes by a cent or more: ${owners.length}`);
  for (const [name, d] of owners.slice(0, 40)) console.log(`  ${name}: ${d.gt(0) ? '+' : ''}${d.toFixed(2)}`);
} finally {
  await stack.close();
}

function sumsText(s: ReturnType<typeof tableSums>) {
  return { B: s.B.toFixed(2), C: s.C.toFixed(2), positions: s.positions };
}
