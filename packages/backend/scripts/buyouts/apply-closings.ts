/**
 * The closings of buyout deals from a plan (D-335, D-350): one adjustment per seller and book through the facade
 * (`setBuyoutClosing`), the amount the operator's.
 *
 *   npx tsx packages/backend/scripts/buyouts/apply-closings.ts <plan.json> [--apply] [--operator <login>] [--org <id>]
 *
 * plan.json: [{ "dealId": "<id or its prefix>", "pseudonym": "…", "label": "0to8", "amount": "123.45", "comment": "…" }].
 * Dry run by default: prints the recommendation, the active closing and the amount of the plan. `--apply` writes all
 * or nothing. Idempotent: an equal active closing is left as it is.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { openFacade } from '../../src/facade';
import { connectOrg, takeOrgArgument } from '../../src/connect-sources';

interface Step {
  dealId: string;
  pseudonym: string;
  label: string;
  amount: string;
  comment: string;
}

const ORG = takeOrgArgument();
const args = process.argv.slice(2);
const apply = args.includes('--apply');
const opIdx = args.indexOf('--operator');
const operator = opIdx >= 0 ? args[opIdx + 1]! : 'script:apply-closings';
const planPath = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--operator' && args[i - 1] !== '--org');
if (!planPath) {
  console.error('usage: apply-closings.ts <plan.json> [--apply] [--operator <login>] [--org <id>]');
  process.exit(1);
}
const plan = JSON.parse(readFileSync(planPath, 'utf8')) as Step[];
const dataDir = join(resolve(import.meta.dirname, '..', '..', '..', '..'), 'data');
const stack = await connectOrg({ dataDir, org: ORG });
const f = openFacade({ db: stack.db, orgId: stack.orgId, dataDir, payoutThresholdCents: 10000, sources: stack.sources, defaultBook: stack.book });

try {
  const labels = await f.modules.labels.listLabels();
  const deals = await f.modules.buyouts.listDeals();
  const run = async (write: boolean) => {
    for (const s of plan) {
      const label = labels.find((l) => l.name === s.label);
      const found = deals.filter((d) => d.id.startsWith(s.dealId));
      if (!label || found.length !== 1) throw new Error(`${s.pseudonym}: label or deal not found (${s.label}, ${s.dealId})`);
      const dealId = found[0]!.id;
      const card = await f.getBuyoutClosing(dealId);
      const seller = card.sellers.find((x) => x.pseudonym === s.pseudonym);
      if (!seller) throw new Error(`${s.pseudonym}: not a seller of the deal ${dealId}`);
      const book = seller.books.find((b) => b.labelId === label.id);
      const was = book?.closing?.amount ?? null;
      const same = was !== null && Number(was) === Number(s.amount);
      console.log(
        `${s.pseudonym}: buyout ${seller.buyoutDate}, recommended ${book?.recommended ?? '0.00'}, closing ${was ?? 'none'} -> ${s.amount}${same ? ' (unchanged)' : ''}`,
      );
      if (write && !same) await f.setBuyoutClosing(dealId, { artistId: seller.artistId, labelId: label.id, amount: s.amount, comment: s.comment }, operator);
    }
    console.log(write ? 'applied' : 'dry run');
  };
  if (apply) await stack.db.transaction(() => run(true));
  else await run(false);
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  await stack.close?.();
  process.exit();
}
