/**
 * Deactivates operations by a plan through the facade (the same as the API's `…/operations/:id/deactivate`).
 *
 *   npx tsx packages/backend/scripts/deactivate-operations.ts <plan.json> [--apply] [--org <id>]
 *
 * plan.json: [{ "id": "<operation id>", "reason": "…" }, …] (other fields are for the reader). Dry run by default:
 * prints each operation as the store has it. `--apply` writes all or nothing; an operation that is already inactive
 * is skipped, so a second run changes nothing.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { openFacade } from '../src/facade';
import { connectOrg, takeOrgArgument } from '../src/connect-sources';

const args = process.argv.slice(2);
const ORG = takeOrgArgument(args);
const apply = args.includes('--apply');
const planPath = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--org');
if (!planPath) {
  console.error('usage: deactivate-operations.ts <plan.json> [--apply] [--org <id>]');
  process.exit(1);
}
const plan = JSON.parse(readFileSync(planPath, 'utf8')) as { id: string; reason: string }[];
const dataDir = join(resolve(import.meta.dirname, '..', '..', '..'), 'data');
const stack = await connectOrg({ dataDir, org: ORG });
const f = openFacade({ db: stack.db, orgId: stack.orgId, dataDir, payoutThresholdCents: 10000, sources: stack.sources, defaultBook: stack.book });
try {
  let done = 0;
  let skipped = 0;
  let cents = 0n;
  await stack.db.transaction(async () => {
    for (const p of plan) {
      const o = await f.modules.settlements.getOperation(p.id);
      if (!o.active) {
        skipped += 1;
        continue;
      }
      console.log(`${o.kind} ${o.amountCents} ${o.date} ${(o.comment ?? '').slice(0, 90)}`);
      cents += BigInt(o.amountCents);
      if (apply) await f.deactivateOperation(p.id, p.reason);
      done += 1;
    }
  });
  console.log(`${apply ? 'APPLIED' : 'dry run'}: ${done} operations (${cents} cents) ${apply ? 'deactivated' : 'to deactivate'}, ${skipped} already inactive`);
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  await stack.close();
}
