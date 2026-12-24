/**
 * The operation import (D-173) of a csv file from the command line, through the facade as the API does.
 * Dry run by default; `--apply` writes all or nothing.
 *
 *   npx tsx packages/backend/scripts/import-operations-file.ts <file.csv> [--label 0to8] [--book <main | book name>] [--apply] [--org <id>]
 */
import { basename, join, resolve } from 'node:path';
import { openFacade } from '../src/facade';
import { connectOrg, takeBookArgument, takeOrgArgument } from '../src/connect-sources';

const ORG = takeOrgArgument();
const BOOK = takeBookArgument(); // D-428: `--book <main | name>` for a label of several books
const args = process.argv.slice(2);
const apply = args.includes('--apply');
const li = args.indexOf('--label');
const labelName = li >= 0 ? (args[li + 1] as string) : '0to8';
const file = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--label');
if (!file) {
  console.error('usage: import-operations-file.ts <file.csv> [--label <name>] [--book <main | name>] [--apply] [--org <id>]');
  process.exit(1);
}
const dataDir = join(resolve(import.meta.dirname, '..', '..', '..'), 'data');
const stack = await connectOrg({ dataDir, org: ORG, book: BOOK });
const f = openFacade({ db: stack.db, orgId: stack.orgId, dataDir, payoutThresholdCents: 5000, sources: stack.sources, defaultBook: stack.book });
try {
  const label = (await f.modules.labels.index()).ownLabels().find((l) => l.name === labelName);
  if (!label) throw new Error(`no own label named ${labelName}`);
  const path = resolve(file);
  const preview = await f.importOperations({ path, fileName: basename(path), labelId: label.id, dryRun: true });
  console.log(`preview: rows ${preview.totals.rows}, create ${preview.totals.create}, unchanged ${preview.totals.unchanged}, errors ${preview.totals.errors}`);
  for (const r of preview.rows.filter((x) => x.issues.length > 0)) console.log(`  line ${r.line} ${r.pseudonym ?? ''}: ${r.issues.map((i) => i.code).join(' ')}`);
  if (apply) {
    if (preview.totals.errors > 0) throw new Error('the preview has errors: nothing applied');
    const res = await f.importOperations({ path, fileName: basename(path), labelId: label.id, dryRun: false });
    console.log(`applied: ${res.totals.create} created, ${res.totals.unchanged} unchanged`);
  }
} finally {
  await stack.close();
}
