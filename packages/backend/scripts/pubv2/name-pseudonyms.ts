/**
 * Names the pseudonym of publishing money that would otherwise land on the owner itself (D-359), through the facade:
 * the default pseudonym of a songwriter's link, the ISRCs of a song (its track then names the pseudonym) and the
 * split of a song between the pseudonyms of one person.
 *
 *   npx tsx packages/backend/scripts/pubv2/name-pseudonyms.ts <plan.json> [--apply] [--org <id>]
 *
 * plan.json: { "songwriters": [{ "songwriterId", "ownerId", "artistId" }],
 *              "songIsrcs":   [{ "songId", "isrcs": ["…"] }],
 *              "songSplits":  [{ "songId", "validFrom", "note", "rows": [{ "artistId", "share" }] }] }
 * Dry run by default: it writes in a transaction and rolls back. Repeating an applied plan writes the same state.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { openFacade } from '../../src/facade';
import { connectOrg, takeOrgArgument } from '../../src/connect-sources';

interface Plan {
  songwriters?: { songwriterId: string; ownerId: string; artistId: string }[];
  songIsrcs?: { songId: string; isrcs: string[] }[];
  songSplits?: { songId: string; validFrom: string; note: string; rows: { artistId: string; share: string }[] }[];
}

const args = process.argv.slice(2);
const ORG = takeOrgArgument(args);
const apply = args.includes('--apply');
const planPath = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--org');
if (!planPath) {
  console.error('usage: name-pseudonyms.ts <plan.json> [--apply] [--org <id>]');
  process.exit(1);
}
const plan = JSON.parse(readFileSync(planPath, 'utf8')) as Plan;
const operator = 'script:name-pseudonyms';
const dataDir = join(resolve(import.meta.dirname, '..', '..', '..', '..'), 'data');
const stack = await connectOrg({ dataDir, org: ORG });
const f = openFacade({ db: stack.db, orgId: stack.orgId, dataDir, payoutThresholdCents: 10000, sources: stack.sources, defaultBook: stack.book });
class Rollback extends Error {}
try {
  await stack.db.transaction(async () => {
    for (const w of plan.songwriters ?? []) {
      await f.linkSongwriter({ songwriterId: w.songwriterId, ownerId: w.ownerId, artistId: w.artistId }, operator);
      console.log(`songwriter ${w.songwriterId.slice(0, 6)}: default pseudonym ${w.artistId}`);
    }
    for (const s of plan.songIsrcs ?? []) {
      await f.setPubV2SongIsrcs(s.songId, s.isrcs, operator);
      console.log(`song ${s.songId.slice(0, 8)}: ISRC ${s.isrcs.join(', ')}`);
    }
    for (const s of plan.songSplits ?? []) {
      await f.setPubV2SongSplit(s.songId, { validFrom: s.validFrom, rows: s.rows, note: s.note, source: 'manual' }, operator);
      console.log(`song ${s.songId.slice(0, 8)}: split ${s.rows.map((r) => `${r.artistId.slice(0, 8)} ${r.share}`).join(' / ')}`);
    }
    if (!apply) throw new Rollback();
  });
  console.log('APPLIED');
} catch (e) {
  if (e instanceof Rollback) console.log('dry run: rolled back');
  else {
    console.error(e);
    process.exitCode = 1;
  }
} finally {
  await stack.close();
}
