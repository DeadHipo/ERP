/**
 * The import of operations from a csv through the facade (`importOperations`, D-173), as `POST /settlements/operations/import`.
 *
 *   npx tsx packages/backend/scripts/import-operations.ts <file.csv> --label <own label name> [--apply] [--org <id>]
 *
 * Dry run by default: the preview totals and the rows with errors. `--apply` writes only a preview without errors.
 * Idempotent by `external_id`.
 */
import { basename, join, resolve } from 'node:path';
import { openFacade } from '../src/facade';
import { connectOrg, takeOrgArgument } from '../src/connect-sources';

const ORG = takeOrgArgument();
const args = process.argv.slice(2);
const apply = args.includes('--apply');
const labelName = args[args.indexOf('--label') + 1];
const file = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--label' && args[i - 1] !== '--org');
if (!file || !args.includes('--label') || !labelName) {
  console.error('usage: import-operations.ts <file.csv> --label <own label name> [--apply] [--org <id>]');
  process.exit(1);
}
const dataDir = join(resolve(import.meta.dirname, '..', '..', '..'), 'data');
const stack = await connectOrg({ dataDir, org: ORG });
const f = openFacade({ db: stack.db, orgId: stack.orgId, dataDir, payoutThresholdCents: 10000, sources: stack.sources, defaultBook: stack.book });
try {
  const label = (await f.modules.labels.listLabels()).find((l) => l.name === labelName);
  if (!label) throw new Error(`no own label ${labelName}`);
  const path = resolve(file);
  const preview = await f.importOperations({ path, fileName: basename(path), labelId: label.id, dryRun: true });
  console.log(`preview: rows ${preview.totals.rows}, create ${preview.totals.create}, unchanged ${preview.totals.unchanged}, errors ${preview.totals.errors}`);
  for (const r of preview.rows.filter((x) => x.action === 'error')) console.log(`  line ${r.line} ${r.pseudonym}: ${r.issues.map((i) => i.code).join(' ')}`);
  if (apply) {
    if (preview.totals.errors > 0) throw new Error('the preview has errors: nothing applied');
    const res = await f.importOperations({ path, fileName: basename(path), labelId: label.id, dryRun: false });
    console.log(`applied: ${res.totals.create} created, ${res.totals.unchanged} unchanged`);
  }
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  await stack.close();
}
