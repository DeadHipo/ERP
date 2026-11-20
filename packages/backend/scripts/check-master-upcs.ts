/**
 * D-272 check on real data: the master rows of a list of UPCs at the grain `upc` are, UPC by UPC, the totals of the
 * scope `release` of that UPC (character for character), and they add up to the totals of the list. For every own label
 * (a book) and for «all»: the first UPCs of the catalog of the releases sorted by title (the way the page asks, up to
 * `--count`, default 200) and the times of the list and of the releases one by one.
 *
 *   PGOPTIONS='-c default_transaction_read_only=on' npx tsx packages/backend/scripts/check-master-upcs.ts [--count N] [dataDir]
 *
 * Read-only: it refuses to start unless the PostgreSQL session is read-only, and its facade cannot open a write. The
 * organization is `ERP_DEFAULT_ORG`. The console gets counters, times and the verdict only (the books are numbered,
 * nothing is named; a difference is printed as its position in the list). Exit code 0 = no difference, 2 = differences,
 * 1 = not proven (no row compared, a refused start).
 */
import { join, resolve } from 'node:path';
import { openFacade } from '../src/facade';
import { connectStores, resolveOrg, sourcesFor } from '../src/connect-sources';
import type { MoneySums } from '../src/facade/money';

const args = process.argv.slice(2);
const countAt = args.indexOf('--count');
const COUNT = countAt >= 0 ? Number(args[countAt + 1]) : 200;
const positional = args.filter((a, i) => !a.startsWith('--') && args[i - 1] !== '--count');
const root = resolve(import.meta.dirname, '..', '..', '..');
const dataDir = resolve(positional[0] ?? join(root, 'data'));

const text = (s: MoneySums) => JSON.stringify([s.net.toFixed(12), s.B.toFixed(12), s.C.toFixed(12), s.ours.toFixed(12), Object.entries(s.cByReason).map(([k, v]) => [k, v.toFixed(12)])]);

async function main(): Promise<number> {
  const stores = connectStores();
  try {
    const shown = await stores.pool.query<{ default_transaction_read_only: string }>('SHOW default_transaction_read_only');
    if (shown.rows[0]?.default_transaction_read_only !== 'on') {
      console.error("The PostgreSQL session is not read-only: запусти с PGOPTIONS='-c default_transaction_read_only=on'");
      return 1;
    }
    const found = await resolveOrg(stores, [process.env.ERP_DEFAULT_ORG]);
    if (!found.ok) {
      console.error('ERP_DEFAULT_ORG is not set or names no organization of this database');
      return 1;
    }
    const orgId = found.org.id;
    const db = { ...stores.db, transaction: () => Promise.reject(new Error('check-master-upcs is read-only: a write transaction was asked')) };
    const f = openFacade({ db, orgId, dataDir, payoutThresholdCents: 10000, sources: sourcesFor(stores, orgId, dataDir) });
    const labels = await f.modules.labels.listLabels();
    const books = [...labels.map((l, i) => ({ name: `book ${i + 1}`, labelId: l.id as string | undefined })), { name: 'all', labelId: undefined }];
    let compared = 0;
    let differences = 0;
    for (const book of books) {
      const upcs = (await f.releaseCatalogPage({ label: book.labelId, sort: 'title', limit: Math.min(COUNT, 500) })).upcs;
      const t0 = performance.now();
      const listed = await f.masterRows({ scope: { kind: 'upcs', upcs }, grain: 'upc' }, book.labelId);
      const listMs = performance.now() - t0;
      const t1 = performance.now();
      let rowsSum: MoneySums | undefined;
      for (const r of listed.rows) {
        const one = await f.masterRows({ scope: { kind: 'release', upc: r.upc as string }, grain: 'month' }, book.labelId);
        compared += 1;
        if (text(one.totals) !== text(r.sums)) {
          differences += 1;
          console.log(`${book.name}: a difference at position ${upcs.indexOf(r.upc as string)}`);
        }
        rowsSum = rowsSum
          ? { net: rowsSum.net.plus(r.sums.net), B: rowsSum.B.plus(r.sums.B), C: rowsSum.C.plus(r.sums.C), ours: rowsSum.ours.plus(r.sums.ours), cByReason: {} }
          : { ...r.sums, cByReason: {} };
      }
      const oneByOneMs = performance.now() - t1;
      if (rowsSum && rowsSum.net.toFixed(12) !== listed.totals.net.toFixed(12)) {
        differences += 1;
        console.log(`${book.name}: the rows do not add up to the totals`);
      }
      console.log(`${book.name}: ${upcs.length} UPCs asked, ${listed.rows.length} with money; the list ${(listMs / 1000).toFixed(2)} s, the releases one by one ${(oneByOneMs / 1000).toFixed(2)} s`);
    }
    console.log(`compared ${compared}, differences ${differences}`);
    if (compared === 0) return 1;
    return differences === 0 ? 0 : 2;
  } finally {
    await stores.close();
  }
}

process.exitCode = await main();
