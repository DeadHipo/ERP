/**
 * Deletes participations that never should have existed (a carve loaded on the wrong ISRCs), by a plan of ids.
 * Migration-only (D-137): a participation has no "cancel" in the module, only a close, and a close keeps the money
 * of the past months. The plan is kept beside the report as the record of what was removed.
 *
 *   npx tsx packages/backend/scripts/splits/delete-participations.ts <plan.json> [--apply] [--org <id>]
 *
 * plan.json: { "reason": "…", "ids": ["…"] }. Dry run by default; prints every participation it would delete.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { openFacade } from '../../src/facade';
import { connectOrg, takeOrgArgument } from '../../src/connect-sources';

const args = process.argv.slice(2);
const ORG = takeOrgArgument(args);
const apply = args.includes('--apply');
const planPath = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--org');
if (!planPath) {
  console.error('usage: delete-participations.ts <plan.json> [--apply] [--org <id>]');
  process.exit(1);
}
const plan = JSON.parse(readFileSync(planPath, 'utf8')) as { reason: string; ids: string[] };
const dataDir = join(resolve(import.meta.dirname, '..', '..', '..', '..'), 'data');
const stack = await connectOrg({ dataDir, org: ORG });
const f = openFacade({ db: stack.db, orgId: stack.orgId, dataDir, payoutThresholdCents: 10000, sources: stack.sources, defaultBook: stack.book });
try {
  const wanted = new Set(plan.ids);
  const found = (await f.modules.splits.listParticipations()).filter((p) => wanted.has(p.id));
  for (const p of found) console.log(`${p.isrc} ${p.artistId} ${p.percent} ${p.validFrom}…${p.validTo ?? ''} ${p.note ?? ''}`);
  console.log(`${found.length} of ${plan.ids.length} participations found; reason: ${plan.reason}`);
  if (apply) {
    const n = await f.modules.splits.deleteParticipations(found.map((p) => p.id));
    writeFileSync(join(dirname(planPath), 'deleted-participations.json'), JSON.stringify(found, null, 1));
    console.log(`APPLIED: ${n} deleted`);
  } else console.log('dry run');
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  await stack.close();
}
