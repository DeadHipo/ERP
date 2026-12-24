/**
 * ASCAP accruals of a plan as operations of the publishing book: one `credit` per row (a negative row is an
 * `adjustment` that lowers the position), on the pseudonym, book 0to8, with one approved basis document (made if missing). Idempotent by
 * `externalRef`. Dry run by default (writes in a transaction and rolls back); `--apply` writes.
 *
 *   npx tsx packages/backend/scripts/ascap/load-credits.ts <plan.json> [--apply] [--org <id>]
 *
 * plan: { basisTitle, fileRef, rows: [{ artistId, date, amount, externalRef, comment }] }
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { openFacade } from '../../src/facade';
import { connectOrg, takeOrgArgument } from '../../src/connect-sources';
import { Decimal } from '../../src/shared/money';

interface Plan { basisTitle: string; fileRef: string; rows: { artistId: string; date: string; amount: string; externalRef: string; comment: string }[] }
const ORG = takeOrgArgument();
const args = process.argv.slice(2);
const apply = args.includes('--apply');
const file = args.find((a) => !a.startsWith('--'));
if (!file) {
  console.error('usage: load-credits.ts <plan.json> [--apply] [--org <id>]');
  process.exit(1);
}
const plan = JSON.parse(readFileSync(resolve(file), 'utf8')) as Plan;
const dataDir = join(resolve(import.meta.dirname, '..', '..', '..', '..'), 'data');
const stack = await connectOrg({ dataDir, org: ORG });
const f = openFacade({ db: stack.db, orgId: stack.orgId, dataDir, payoutThresholdCents: 5000, sources: stack.sources, defaultBook: stack.book });
class Rollback extends Error {}
try {
  const label = (await f.modules.labels.index()).ownLabels().find((l) => l.name === '0to8');
  if (!label) throw new Error('no own label named 0to8');
  const have = new Set((await f.modules.settlements.listOperations()).filter((o) => o.externalRef && o.active).map((o) => o.externalRef as string));
  const todo = plan.rows.filter((r) => !have.has(r.externalRef));
  let created = 0;
  let sum = new Decimal(0);
  try {
    await stack.db.transaction(async () => {
      const { owners } = f.modules;
      let basis = (await owners.listDocuments()).find((d) => d.title === plan.basisTitle && d.kind === 'adjustment_basis');
      if (!basis) {
        basis = await owners.createDocument({ kind: 'adjustment_basis', title: plan.basisTitle, fileRef: plan.fileRef, ownerId: null, requiresApproval: true, labelId: label.id });
        await owners.approveDocument(basis.id, 'ASCAP credits loader: the owner\'s decision of 2026-12-15');
      }
      for (const r of todo) {
        const amount = new Decimal(r.amount);
        if (amount.isZero()) continue;
        await f.createOperation({
          kind: amount.gt(0) ? 'credit' : 'adjustment',
          direction: 'in',
          // Both kinds are stored negated: a negative stored amount raises the position (D-378).
          amount: amount.neg().toFixed(2),
          artistId: r.artistId,
          date: r.date,
          documentId: basis.id,
          labelId: label.id,
          area: 'publishing',
          externalRef: r.externalRef,
          comment: r.comment,
        });
        created += 1;
        sum = sum.add(amount);
      }
      if (!apply) throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
  console.log(`${apply ? 'created' : 'to create'}: ${created} operations, Σ ${sum.toFixed(2)}; already there: ${plan.rows.length - todo.length}`);
} finally {
  await stack.close();
}
