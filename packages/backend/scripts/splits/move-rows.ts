/**
 * D-354: the rows of one pseudonym on the given ISRCs are handed to another pseudonym in every live version (the
 * share belonged to that other side from the start: the percent, the MC mark and the dates stay). Through the facade
 * (`changeSplit` from the first day of each version: the old version stays as an empty period).
 *
 *   npx tsx packages/backend/scripts/splits/move-rows.ts <plan.json> [--apply] [--operator <login>] [--org <id>]
 *
 * plan.json: { "documentTitle": "…", "fileRef": "…", "from": "<pseudonym>", "to": "<pseudonym>", "isrcs": ["…"],
 *              "note": "…" } (the note of the new versions; without it «from → to (D-354)»).
 * The document is a `label_decision` created and approved on the first apply. Dry run by default; `--apply` writes all
 * or nothing. Idempotent: a version without a row of `from` is left alone.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { openFacade } from '../../src/facade';
import { connectOrg, takeOrgArgument } from '../../src/connect-sources';

interface Plan {
  documentTitle: string;
  fileRef: string;
  from: string;
  to: string;
  isrcs: string[];
  note?: string;
}

const args = process.argv.slice(2);
const ORG = takeOrgArgument(args);
const apply = args.includes('--apply');
const opIdx = args.indexOf('--operator');
const operator = opIdx >= 0 ? args[opIdx + 1]! : 'script:move-rows';
const planPath = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--operator' && args[i - 1] !== '--org');
if (!planPath) {
  console.error('usage: move-rows.ts <plan.json> [--apply] [--operator <login>] [--org <id>]');
  process.exit(1);
}
const plan = JSON.parse(readFileSync(planPath, 'utf8')) as Plan;
const dataDir = join(resolve(import.meta.dirname, '..', '..', '..', '..'), 'data');
const stack = await connectOrg({ dataDir, org: ORG });
const f = openFacade({ db: stack.db, orgId: stack.orgId, dataDir, payoutThresholdCents: 10000, sources: stack.sources, defaultBook: stack.book });

try {
  const owners = f.modules.owners;
  const index = await owners.artistIndex();
  const byName = (name: string) => {
    const found = [...index.values()].filter((a) => a.pseudonym === name);
    if (found.length !== 1) throw new Error(`pseudonym «${name}»: ${found.length} found`);
    return found[0]!.id;
  };
  const fromId = byName(plan.from);
  const toId = byName(plan.to);
  const todo: { isrc: string; from: string; rows: { artistId: string; percent: string; isMc: boolean }[] }[] = [];
  for (const isrc of plan.isrcs) {
    const versions = (await f.modules.splits.listSplits({ isrc })).filter((s) => s.validTo === null || s.validTo > s.validFrom).sort((a, b) => a.validFrom.localeCompare(b.validFrom));
    for (const v of versions) {
      if (!v.shares.some((r) => r.artistId === fromId)) continue;
      if (v.shares.some((r) => r.artistId === toId)) throw new Error(`${isrc} ${v.validFrom}: «${plan.to}» already has a row`);
      todo.push({ isrc, from: v.validFrom, rows: v.shares.map((r) => ({ artistId: r.artistId === fromId ? toId : r.artistId, percent: r.percent, isMc: Boolean(r.isMc) })) });
      console.log(`${isrc} ${v.validFrom}…${v.validTo ?? '∞'}: ${v.shares.map((r) => `${index.get(r.artistId)?.pseudonym ?? r.artistId} ${r.percent}${r.isMc ? '*' : ''}`).join(', ')}`);
    }
  }
  if (apply && todo.length > 0) {
    await stack.db.transaction(async () => {
      const found = (await owners.listDocuments({ kind: 'label_decision', q: plan.documentTitle })).find((d) => d.title === plan.documentTitle);
      const created = found ?? (await owners.createDocument({ kind: 'label_decision', title: plan.documentTitle, requiresApproval: true, fileRef: plan.fileRef }));
      const doc = created.fileRef ? created : await owners.attachFile(created.id, plan.fileRef);
      const approved = doc.status === 'approved' ? doc : await owners.approveDocument(doc.id, operator);
      for (const t of todo)
        await f.changeSplit({ isrc: t.isrc, from: t.from, shares: t.rows, documentId: approved.id, note: plan.note ?? `${plan.from} → ${plan.to} (D-354)` });
    });
  }
  console.log(`${apply ? 'APPLIED' : 'dry run'}: ${todo.length} versions, the rows of «${plan.from}» ${apply ? 'handed' : 'to hand'} to «${plan.to}»`);
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  await stack.close();
}
