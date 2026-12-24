/**
 * D-352: the splits of zero-erp become the splits of the ERP. The versions the readers see through the download of
 * `ZERO_SPLITS_FILE` (D-303: floored to months, people through `links.zero_participant`, the document «Сплиты из
 * zero-erp», the MC marks) are written into the splits module in place of the module's rows of the same ISRCs, which
 * the download was hiding. After `--apply` remove `ZERO_SPLITS_FILE` from `.env` and restart the API: the money is
 * the same, and the splits are changed in the ERP like any other.
 *
 *   npx tsx packages/backend/scripts/zero-sync/adopt-splits.ts [--apply] [--org <id>]
 *
 * Dry run by default (counts only). Needs `ZERO_SPLITS_FILE`. A migration-only bypass of the facade
 * (`splits.adoptSplits`), like the two deletes of D-137.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { openFacade } from '../../src/facade';
import { connectOrg, takeOrgArgument } from '../../src/connect-sources';
import { normalizeIsrc } from '../../src/shared/identifiers';

const ORG = takeOrgArgument();
const apply = process.argv.includes('--apply');
const root = resolve(import.meta.dirname, '..', '..', '..', '..');
const dataDir = join(root, 'data');
const stack = await connectOrg({ dataDir, org: ORG });
const raw = process.env.ZERO_SPLITS_FILE;
if (!raw) {
  console.error('ZERO_SPLITS_FILE is not set: nothing to adopt');
  process.exit(1);
}
const file = resolve(root, raw);
const isrcs = [
  ...new Set(
    readFileSync(file, 'utf8')
      .split('\n')
      .filter((l) => l.trim())
      .map((l) => (JSON.parse(l) as { isrc: string | null }).isrc)
      .filter((i): i is string => Boolean(i))
      .map(normalizeIsrc),
  ),
];
const f = openFacade({ db: stack.db, orgId: stack.orgId, dataDir, payoutThresholdCents: 10000, sources: stack.sources, defaultBook: stack.book });
try {
  const res = await f.modules.splits.adoptSplits(isrcs, apply);
  console.log(
    `${apply ? 'APPLIED' : 'dry run'}: ${isrcs.length} ISRCs of ${raw}; ${res.splits} versions with ${res.shares} rows ${apply ? 'written' : 'to write'}, ${res.deleted} module splits ${apply ? 'replaced' : '(counted on apply)'}, ${res.skippedIsrcs} ISRCs skipped (not an ISRC)`,
  );
  if (apply) console.log('now remove ZERO_SPLITS_FILE from .env and restart the API and the stage');
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  await stack.close();
}
