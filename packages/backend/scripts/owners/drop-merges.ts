/**
 * «One pseudonym, one id» (D-338): the merged records leave the store. Every split row of a merged pseudonym is moved
 * to the pseudonym it was merged into (the last of a chain), then the merged pseudonyms, the merged owners and the
 * merge records (`owners.merges`) are deleted. Nothing else in the store names a merged id (checked on 2026-12-05 by a
 * scan of every text column of the live `erp`; the script checks the tables it knows and stops on anything else).
 *
 *   npx tsx packages/backend/scripts/owners/drop-merges.ts [--apply] [--org <id>]
 *
 * Dry run by default: everything is written inside one transaction, the master money of every pseudonym (all time,
 * grain artist) and the payables of every owner are calculated before and after, the difference is printed and the
 * transaction is rolled back. `--apply` commits only when nothing moved. Idempotent: a clean store has nothing to do.
 * The money reads the merged id as its survivor already (`artistIndex`), so the expected difference is none.
 */
import { join, resolve } from 'node:path';
import { openFacade } from '../../src/facade';
import { connectOrg, takeOrgArgument } from '../../src/connect-sources';

const args = process.argv.slice(2);
const ORG = takeOrgArgument(args);
const apply = args.includes('--apply');
const root = resolve(import.meta.dirname, '..', '..', '..', '..');
const dataDir = join(root, 'data');
const stack = await connectOrg({ dataDir, org: ORG });
const f = openFacade({ db: stack.db, orgId: stack.orgId, dataDir, payoutThresholdCents: 10000, sources: stack.sources, defaultBook: stack.book });
const db = stack.db;
const org = stack.orgId;

class Rollback extends Error {}

async function money() {
  const rows = await f.masterRows({ scope: { kind: 'artists' }, grain: 'artist' });
  const artists = new Map(rows.rows.map((r) => [r.artistId as string, `${r.sums.B.toFixed()} / ${r.sums.C.toFixed()}`]));
  const payables = await f.ownerPayables({});
  const owners = new Map(payables.items.map((p) => [p.ownerId, JSON.stringify(p)]));
  return { artists, owners, net: rows.totals.net.toFixed() };
}

function diff(a: Map<string, string>, b: Map<string, string>) {
  const out: string[] = [];
  for (const k of new Set([...a.keys(), ...b.keys()])) if (a.get(k) !== b.get(k)) out.push(`${k}: ${a.get(k) ?? '—'} -> ${b.get(k) ?? '—'}`);
  return out;
}

try {
  const q = async <R extends Record<string, unknown>>(text: string, values: unknown[] = []) => (await db.query<R>(text, [org, ...values])).rows;
  const mergedArtists = await q<{ id: string; pseudonym: string; into: string }>(
    `select id, pseudonym, merged_into as into from owners.artists where org_id = $1 and merged_into is not null order by pseudonym`,
  );
  const mergedOwners = await q<{ id: string; into: string }>(`select id, merged_into as into from owners.owners where org_id = $1 and merged_into is not null`);
  const merges = await q<{ n: string }>(`select count(*)::text as n from owners.merges where org_id = $1`);
  console.log(`merged pseudonyms: ${mergedArtists.length}, merged owners: ${mergedOwners.length}, merge records: ${merges[0]?.n}`);

  // the survivor of each merged pseudonym: the end of its chain
  const into = new Map(mergedArtists.map((a) => [a.id, a.into]));
  const finalOf = (id: string) => {
    let cur = id;
    for (let n = 0; into.has(cur); n += 1) {
      if (n > 50) throw new Error(`a merge cycle at ${id}`);
      cur = into.get(cur) as string;
    }
    return cur;
  };
  const owned = new Set((await q<{ id: string }>(`select id from owners.artists where org_id = $1 and merged_into is null`)).map((r) => r.id));
  for (const a of mergedArtists) if (!owned.has(finalOf(a.id))) throw new Error(`${a.pseudonym}: its survivor ${finalOf(a.id)} is not a live pseudonym`);

  // the references the store may hold: only split rows are expected; anything else stops the script
  const ids = [...mergedArtists.map((a) => a.id), ...mergedOwners.map((o) => o.id)];
  const elsewhere: [string, string][] = [
    ['owners.artists (owner_id)', `select count(*)::text as n from owners.artists where org_id = $1 and owner_id = any($2)`],
    ['owners.artists (merged_into)', `select count(*)::text as n from owners.artists where org_id = $1 and merged_into = any($2)`],
    ['owners.owners (merged_into)', `select count(*)::text as n from owners.owners where org_id = $1 and merged_into = any($2)`],
    ['splits.participations', `select count(*)::text as n from splits.participations where org_id = $1 and artist_id = any($2)`],
    ['owners.contract_artists', `select count(*)::text as n from owners.contract_artists where org_id = $1 and artist_id = any($2)`],
    ['settlements.operations', `select count(*)::text as n from settlements.operations o where org_id = $1 and exists (select 1 from unnest($2::text[]) i where position(i in o::text) > 0)`],
    ['settlements.holds', `select count(*)::text as n from settlements.holds h where org_id = $1 and exists (select 1 from unnest($2::text[]) i where position(i in h::text) > 0)`],
    ['buyouts.items', `select count(*)::text as n from buyouts.items b where org_id = $1 and exists (select 1 from unnest($2::text[]) i where position(i in b::text) > 0)`],
    ['ads.expenses', `select count(*)::text as n from ads.expenses e where org_id = $1 and exists (select 1 from unnest($2::text[]) i where position(i in e::text) > 0)`],
  ];
  // a merged pseudonym's own artists rows: (owner_id) of a merged owner counts the pseudonyms that still name it
  for (const [name, sql] of elsewhere) {
    const n = Number((await q<{ n: string }>(sql, [ids]))[0]?.n ?? '0');
    const expected = name === 'owners.artists (merged_into)' ? mergedArtists.filter((a) => ids.includes(a.into)).length : 0;
    if (n !== expected) throw new Error(`${name} names a merged id ${n} times: not handled by this script`);
  }
  const collisions = await q<{ n: string }>(
    `select count(*)::text as n from splits.split_shares s join owners.artists a on a.org_id = s.org_id and a.id = s.artist_id and a.merged_into is not null
       join splits.split_shares t on t.org_id = s.org_id and t.split_id = s.split_id and t.artist_id = a.merged_into where s.org_id = $1`,
  );
  if (collisions[0]?.n !== '0') throw new Error(`${collisions[0]?.n} splits hold a merged pseudonym and its survivor: not handled by this script`);

  const before = await money();
  let after = before;
  let moved = 0;
  try {
    await db.transaction(async () => {
      for (const a of mergedArtists) {
        const r = await db.query(`update splits.split_shares set artist_id = $3 where org_id = $1 and artist_id = $2`, [org, a.id, finalOf(a.id)]);
        moved += r.rowCount ?? 0;
        console.log(`  ${a.pseudonym} ${a.id.slice(0, 8)} -> ${finalOf(a.id).slice(0, 8)}: ${r.rowCount ?? 0} split rows`);
      }
      const da = await db.query(`delete from owners.artists where org_id = $1 and merged_into is not null`, [org]);
      const doo = await db.query(`delete from owners.owners where org_id = $1 and merged_into is not null`, [org]);
      const dm = await db.query(`delete from owners.merges where org_id = $1`, [org]);
      console.log(`written in the transaction: ${moved} split rows moved, ${da.rowCount} pseudonyms, ${doo.rowCount} owners, ${dm.rowCount} merge records deleted`);
      after = await money();
      const changed = [...diff(before.artists, after.artists), ...diff(before.owners, after.owners)];
      if (changed.length > 0 || before.net !== after.net) {
        for (const c of changed.slice(0, 30)) console.log(`  differs: ${c}`);
        throw new Error(`the money moved (${changed.length} rows, net ${before.net} -> ${after.net}): rolled back`);
      }
      if (!apply) throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
  console.log(`master net of every pseudonym: ${before.net} -> ${after.net}; pseudonyms with money: ${before.artists.size} -> ${after.artists.size}; owners in the payables: ${before.owners.size} -> ${after.owners.size}`);
  console.log(apply ? 'APPLIED' : 'dry run, rolled back (nothing written); --apply commits');
} finally {
  await stack.close();
}
