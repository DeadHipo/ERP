/**
 * The publishing of the calculation per owner and pseudonym (D-287), to compare before and after a change of the
 * song splits: Σ author amount in B and in C, and the label's part, exactly as `calculate()` gives them.
 *
 *   npx tsx packages/backend/scripts/pubv2/publishing-by-artist.ts [--out <file.json>] [--compare <file.json>] [--org <id>]
 *
 * `--out` writes the table; `--compare` prints every owner + pseudonym whose numbers differ from a table written
 * before (exit 1 if any). Read-only. Needs the stack of `.env`.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { openFacade } from '../../src/facade';
import { connectOrg, takeOrgArgument } from '../../src/connect-sources';
import { Decimal } from '../../src/shared/money';
import { publishingTable, tableDiff, tableSums, type PublishingTable } from './publishing-table';

const ORG = takeOrgArgument();
const arg = (name: string) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const dataDir = join(resolve(import.meta.dirname, '..', '..', '..', '..'), 'data');
const stack = await connectOrg({ dataDir, org: ORG });
const f = openFacade({ db: stack.db, orgId: stack.orgId, dataDir, payoutThresholdCents: 10000, sources: stack.sources, defaultBook: stack.book });

try {
  const now = await publishingTable(f, stack.db);
  const sums = tableSums(now);
  console.log(`publishing: received ${new Decimal(now.total).toFixed(2)}, label ${new Decimal(now.label).toFixed(2)}, B ${sums.B.toFixed(2)}, C ${sums.C.toFixed(2)}; owner + pseudonym positions: ${sums.positions}`);
  const out = arg('--out');
  if (out) {
    mkdirSync(dirname(resolve(out)), { recursive: true });
    writeFileSync(resolve(out), JSON.stringify(now, null, 1));
    console.log(`written ${out}`);
  }
  const before = arg('--compare');
  if (before) {
    const old = JSON.parse(readFileSync(resolve(before), 'utf8')) as PublishingTable;
    const differ = tableDiff(old, now);
    console.log(`label: ${new Decimal(old.label).toFixed(2)} -> ${new Decimal(now.label).toFixed(2)}; positions that differ: ${differ.length}`);
    for (const k of differ) {
      const a = old.table[k];
      const b = now.table[k];
      console.log(`  ${(b ?? a)?.pseudonym || '(owner)'} [${k.slice(0, 8)}] B ${new Decimal(a?.B ?? 0).toFixed(2)} -> ${new Decimal(b?.B ?? 0).toFixed(2)}; C ${new Decimal(a?.C ?? 0).toFixed(2)} -> ${new Decimal(b?.C ?? 0).toFixed(2)}`);
    }
    if (differ.length > 0) process.exitCode = 1;
  }
} finally {
  await stack.close();
}
