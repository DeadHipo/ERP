/**
 * The debt of a pseudonym moved from the master to the publishing (a decision of the team, as Main enters it by an
 * Income row «перенос долга в паблишинг»): per row of the plan an `adjustment` of the master book that raises the
 * position by the amount, and a non-cash `advance` of the same amount with the recoup scope `publishing`, so the debt
 * waits for the pseudonym's publishing income and never lowers its master money. An approved basis document of each kind (made
 * if missing). Idempotent by `externalRef` (`<ref>:master`, `<ref>:publishing`). Dry run by default (writes in a
 * transaction and rolls back); `--apply` writes.
 *
 *   npx tsx packages/backend/scripts/reconcile/move-debt-to-publishing.ts <plan.json> [--apply] [--org <id>]
 *
 * plan: { basisTitle, fileRef, rows: [{ artistId, date, amount, ref, comment }] }
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { openFacade } from '../../src/facade';
import { connectOrg, takeOrgArgument } from '../../src/connect-sources';
import { Decimal } from '../../src/shared/money';

interface Plan { basisTitle: string; fileRef: string; rows: { artistId: string; date: string; amount: string; ref: string; comment: string }[] }
const ORG = takeOrgArgument();
const args = process.argv.slice(2);
const apply = args.includes('--apply');
const file = args.find((a) => !a.startsWith('--'));
if (!file) {
  console.error('usage: move-debt-to-publishing.ts <plan.json> [--apply] [--org <id>]');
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
  let created = 0;
  try {
    await stack.db.transaction(async () => {
      const { owners } = f.modules;
      // an adjustment and an advance take different kinds of basis: one approved document of each, the same title
      const basisOf = async (kind: 'adjustment_basis' | 'advance_basis') => {
        const found = (await owners.listDocuments()).find((d) => d.title === plan.basisTitle && d.kind === kind);
        if (found) return found;
        const made = await owners.createDocument({ kind, title: plan.basisTitle, fileRef: plan.fileRef, ownerId: null, requiresApproval: true, labelId: label.id });
        await owners.approveDocument(made.id, 'move-debt-to-publishing: the decision of the team');
        return made;
      };
      const adjustmentBasis = await basisOf('adjustment_basis');
      const advanceBasis = await basisOf('advance_basis');
      for (const r of plan.rows) {
        const amount = new Decimal(r.amount);
        if (!amount.gt(0)) throw new Error(`${r.ref}: the amount must be positive`);
        const common = { artistId: r.artistId, date: r.date, labelId: label.id, migration: true };
        if (!have.has(`${r.ref}:master`)) {
          // an adjustment «in» is stored negated: a negative amount raises the position
          await f.createOperation({ ...common, documentId: adjustmentBasis.id, kind: 'adjustment', direction: 'in', amount: amount.neg().toFixed(2), area: 'master', externalRef: `${r.ref}:master`, comment: `${r.comment} — долг снят с мастера` });
          created += 1;
        }
        if (!have.has(`${r.ref}:publishing`)) {
          await f.createOperation({ ...common, documentId: advanceBasis.id, kind: 'advance', direction: 'out', amount: amount.toFixed(2), scope: { kind: 'publishing' }, externalRef: `${r.ref}:publishing`, comment: `${r.comment} — долг ждёт дохода паблишинга (без движения денег)` });
          created += 1;
        }
      }
      if (!apply) throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
  console.log(`${apply ? 'created' : 'to create'}: ${created} operations for ${plan.rows.length} rows`);
} finally {
  await stack.close();
}
