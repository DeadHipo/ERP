/**
 * D-295: a nickname of Main that the registry holds twice, once with an owner and once without (a record made from a
 * split before its owner was known): the record without an owner is merged into the one with the owner, so the
 * nickname means one pseudonym and its money reaches the owner. Only the nicknames Main names and the registry holds
 * ambiguously (`<MVP_LOAD_DIR>/main/nicknames.json`), and only where exactly one record has an owner. Two records
 * with owners are left (two people, or one person twice: an operator's call).
 *
 *   MVP_LOAD_DIR=… npx tsx packages/backend/scripts/reconcile/merge-duplicate-nicks.ts [--apply]
 */
import { join } from 'node:path';
import { normalizeName } from '../../src/shared/identifiers';
import { bootstrap, flag, MVP, readJson } from '../mvp/compare-common';

const apply = flag('apply');
const nicks = readJson<Record<string, { nickname: string; status: string }>>(join(MVP, 'main', 'nicknames.json'));
const b = await bootstrap();
try {
  const index = await b.owners.artistIndex();
  const live = [...index].filter(([id, a]) => id === a.id).map(([, a]) => a);
  const byName = new Map<string, typeof live>();
  for (const a of live) byName.set(normalizeName(a.pseudonym), [...(byName.get(normalizeName(a.pseudonym)) ?? []), a]);
  let merged = 0;
  for (const n of Object.values(nicks)) {
    if (n.status !== 'ambiguous') continue;
    const group = byName.get(normalizeName(n.nickname)) ?? [];
    const owned = group.filter((a) => a.ownerId);
    const free = group.filter((a) => !a.ownerId);
    if (owned.length !== 1 || free.length === 0) {
      console.log(`left: ${n.nickname}: ${owned.length} with an owner, ${free.length} without`);
      continue;
    }
    for (const f of free) {
      console.log(`${apply ? 'merge' : 'would merge'}: ${n.nickname} ${f.id.slice(0, 8)} (no owner) -> ${(owned[0] as { id: string }).id.slice(0, 8)}`);
      if (apply) await b.owners.mergeArtists(f.id, (owned[0] as { id: string }).id, 'D-295: the same nickname of Main, the record without an owner');
      merged += 1;
    }
  }
  console.log(`${apply ? 'merged' : 'to merge'}: ${merged}`);
} finally {
  await b.close();
}
