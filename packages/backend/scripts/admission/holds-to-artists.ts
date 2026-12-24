/**
 * D-292: moves the active holds that are on an owner (no pseudonym) onto its pseudonyms. An owner with one pseudonym:
 * the hold moves to it. An owner with several: the hold moves to the first (by name) and a copy with the same fields
 * is put on each of the others, so every pseudonym stays closed as before. An owner without a pseudonym: left as it
 * is. Dry run by default; idempotent (a moved hold has a pseudonym).
 *
 *   npx tsx packages/backend/scripts/admission/holds-to-artists.ts [--apply] [--org <id>]
 */
import { join, resolve } from 'node:path';
import { openFacade } from '../../src/facade';
import { connectOrg, takeOrgArgument } from '../../src/connect-sources';
import { centsToDecimal } from '../../src/shared/money';

const args = process.argv.slice(2);
const ORG = takeOrgArgument(args);
const apply = args.includes('--apply');
const dataDir = join(resolve(import.meta.dirname, '..', '..', '..', '..'), 'data');
const stack = await connectOrg({ dataDir, org: ORG });
const f = openFacade({ db: stack.db, orgId: stack.orgId, dataDir, payoutThresholdCents: 5000, sources: stack.sources, defaultBook: stack.book });

try {
  const index = await f.modules.owners.artistIndex();
  const resolveOwner = await f.modules.owners.ownerResolver();
  const ofOwner = new Map<string, { id: string; pseudonym: string }[]>();
  for (const [id, a] of index) {
    if (id !== a.id || !a.ownerId) continue;
    const o = resolveOwner(a.ownerId);
    ofOwner.set(o, [...(ofOwner.get(o) ?? []), { id: a.id, pseudonym: a.pseudonym }]);
  }
  const holds = (await f.modules.settlements.listHolds({ status: 'active' })).filter((h) => h.artistId === null);
  let moved = 0;
  let copies = 0;
  let left = 0;
  await stack.db.transaction(async () => {
    for (const h of holds) {
      const owner = resolveOwner(h.ownerId);
      const nicks = [...(ofOwner.get(owner) ?? [])].sort((a, b) => a.pseudonym.localeCompare(b.pseudonym) || a.id.localeCompare(b.id));
      const [first, ...rest] = nicks;
      if (!first) {
        left += 1;
        console.log(`left: hold ${h.id} (${h.kind}): its owner has no pseudonym`);
        continue;
      }
      moved += 1;
      copies += rest.length;
      if (rest.length > 0) console.log(`hold ${h.id} (${h.kind}): ${nicks.length} pseudonyms: ${nicks.map((n) => n.pseudonym).join(', ')}`);
      if (!apply) continue;
      await f.modules.settlements.setHoldArtist(h.id, first.id);
      for (const n of rest)
        await f.createHold({
          ownerId: owner,
          artistId: n.id,
          labelId: h.labelId,
          kind: h.kind,
          blocks: h.blocks,
          reason: h.reason,
          releaseWhen: h.releaseWhen,
          amount: h.amountCents === null ? null : centsToDecimal(h.amountCents).toFixed(2),
          period: h.period,
          reviewOn: h.reviewOn,
          since: h.since,
          source: `D-292: copy of ${h.id}`,
        });
    }
  });
  console.log(`active holds on an owner: ${holds.length}; moved to a pseudonym: ${moved}; copies for the other pseudonyms: ${copies}; left: ${left}`);
  console.log(apply ? 'APPLIED' : 'dry run, nothing written');
} finally {
  await stack.close();
}
