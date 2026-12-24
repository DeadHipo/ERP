/**
 * D-355: an ISRC whose only version is «100 % label» from its first day gets its artists' rows back until a date
 * (a rule that gave the label everything acts from the day it was decided, not from the release): the rows act from
 * the start of the version until `until`, «100 % label» from `until`. Through the facade (`changeSplit` twice).
 *
 *   npx tsx packages/backend/scripts/splits/rows-until.ts <plan.json> [--apply] [--operator <login>] [--org <id>]
 *
 * plan.json: { "documentTitle": "…", "fileRef": "…", "until": "YYYY-MM-01",
 *              "items": [{ "isrc": "…", "documentId": "<the document of the rows>", "rows": [{ "artistId": "…", "percent": "…" }] }] }
 * The `label_decision` of the title confirms the «100 % label» version. Dry run by default; `--apply` writes all or
 * nothing. Idempotent: an ISRC that already has a version with rows is left alone.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { openFacade } from '../../src/facade';
import { connectOrg, takeOrgArgument } from '../../src/connect-sources';

interface Plan {
  documentTitle: string;
  fileRef: string;
  until: string;
  items: { isrc: string; documentId: string; rows: { artistId: string; percent: string; isMc?: boolean }[] }[];
}

const args = process.argv.slice(2);
const ORG = takeOrgArgument(args);
const apply = args.includes('--apply');
const opIdx = args.indexOf('--operator');
const operator = opIdx >= 0 ? args[opIdx + 1]! : 'script:rows-until';
const planPath = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--operator' && args[i - 1] !== '--org');
if (!planPath) {
  console.error('usage: rows-until.ts <plan.json> [--apply] [--operator <login>] [--org <id>]');
  process.exit(1);
}
const plan = JSON.parse(readFileSync(planPath, 'utf8')) as Plan;
const dataDir = join(resolve(import.meta.dirname, '..', '..', '..', '..'), 'data');
const stack = await connectOrg({ dataDir, org: ORG });
const f = openFacade({ db: stack.db, orgId: stack.orgId, dataDir, payoutThresholdCents: 10000, sources: stack.sources, defaultBook: stack.book });

try {
  const owners = f.modules.owners;
  const todo: { item: Plan['items'][number]; from: string }[] = [];
  for (const item of plan.items) {
    const live = (await f.modules.splits.listSplits({ isrc: item.isrc })).filter((s) => s.validTo === null || s.validTo > s.validFrom);
    const only = live[0];
    if (live.length !== 1 || !only || only.shares.length > 0 || only.validTo !== null || only.validFrom >= plan.until) {
      console.log(`left ${item.isrc}: not a single open «100 % label» version before ${plan.until}`);
      continue;
    }
    todo.push({ item, from: only.validFrom });
    console.log(`${item.isrc}: ${only.validFrom}…${plan.until} ${item.rows.map((r) => `${r.artistId.slice(0, 8)} ${r.percent}`).join(', ')}; ${plan.until}…∞ 100 % label`);
  }
  if (apply && todo.length > 0) {
    await stack.db.transaction(async () => {
      const found = (await owners.listDocuments({ kind: 'label_decision', q: plan.documentTitle })).find((d) => d.title === plan.documentTitle);
      const created = found ?? (await owners.createDocument({ kind: 'label_decision', title: plan.documentTitle, requiresApproval: true, fileRef: plan.fileRef }));
      const doc = created.fileRef ? created : await owners.attachFile(created.id, plan.fileRef);
      const approved = doc.status === 'approved' ? doc : await owners.approveDocument(doc.id, operator);
      for (const t of todo) {
        await f.changeSplit({ isrc: t.item.isrc, from: t.from, shares: t.item.rows, documentId: t.item.documentId, note: `до правила «клипы 100 % лейблу»: прежний сплит (D-355)` });
        await f.changeSplit({ isrc: t.item.isrc, from: plan.until, shares: [], documentId: approved.id, note: `клипы 100 % лейблу с ${plan.until} (D-355)` });
      }
    });
  }
  console.log(`${apply ? 'APPLIED' : 'dry run'}: ${todo.length} of ${plan.items.length} ISRCs`);
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  await stack.close();
}
