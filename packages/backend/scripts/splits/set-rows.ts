/**
 * Sets the rows of a split from a date by a plan, through the facade (`changeSplit`): for the corrections of single
 * tracks that have a basis (a row held twice, a stale row), each with its document and note.
 *
 *   npx tsx packages/backend/scripts/splits/set-rows.ts <plan.json> [--apply] [--org <id>]
 *
 * plan.json: [{ "isrc": "…", "from": "YYYY-MM-DD", "documentId": "…", "note": "…",
 *               "rows": [{ "artistId": "…", "percent": "…", "isMc": false }] }]
 * Dry run by default (prints the rows in force at the date and the new ones); `--apply` writes all or nothing.
 * Idempotent: a split whose rows at the date already equal the plan is skipped.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { openFacade } from '../../src/facade';
import { connectOrg, takeOrgArgument } from '../../src/connect-sources';

interface Item {
  isrc: string;
  from: string;
  documentId: string;
  note: string;
  rows: { artistId: string; percent: string; isMc?: boolean }[];
}

const args = process.argv.slice(2);
const ORG = takeOrgArgument(args);
const apply = args.includes('--apply');
const planPath = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--org');
if (!planPath) {
  console.error('usage: set-rows.ts <plan.json> [--apply] [--org <id>]');
  process.exit(1);
}
const plan = JSON.parse(readFileSync(planPath, 'utf8')) as Item[];
const dataDir = join(resolve(import.meta.dirname, '..', '..', '..', '..'), 'data');
const stack = await connectOrg({ dataDir, org: ORG });
const f = openFacade({ db: stack.db, orgId: stack.orgId, dataDir, payoutThresholdCents: 10000, sources: stack.sources, defaultBook: stack.book });
const key = (rows: { artistId: string; percent: string; isMc?: boolean }[]) =>
  rows.map((r) => `${r.artistId}=${Number(r.percent)}${r.isMc ? '*' : ''}`).sort().join(';');
try {
  let done = 0;
  await stack.db.transaction(async () => {
    for (const item of plan) {
      const live = (await f.modules.splits.listSplits({ isrc: item.isrc })).filter((s) => s.validTo === null || s.validTo > s.validFrom);
      const now = live.find((s) => s.validFrom <= item.from && (s.validTo === null || s.validTo > item.from));
      if (now && key(now.shares) === key(item.rows)) {
        console.log(`${item.isrc}: already so`);
        continue;
      }
      console.log(`${item.isrc} from ${item.from}: ${now ? key(now.shares) : '(no split)'}\n   -> ${key(item.rows)}`);
      if (apply) await f.changeSplit({ isrc: item.isrc, from: item.from, shares: item.rows, documentId: item.documentId, note: item.note });
      done += 1;
    }
  });
  console.log(`${apply ? 'APPLIED' : 'dry run'}: ${done} of ${plan.length} splits`);
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  await stack.close();
}
