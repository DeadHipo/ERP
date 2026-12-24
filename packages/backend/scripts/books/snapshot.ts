/**
 * The books of a label (docs/идеи/книги_лейбла, stage 0): a read-only picture of the money, to compare before and
 * after a change that must not move it. Writes, for the organization of the store:
 *   reconciliation.json          facade.reconciliation()
 *   owners.jsonl                 one line per owner: the pure ownerBalance() over one full calculation
 *   payables-<label|all>.json    facade.ownerPayables() without a label and under every own label
 *   payroll-<label>.json         facade.payroll() of every own label
 *
 *   npx tsx packages/backend/scripts/books/snapshot.ts --out <dir> [--compare <dir>] [--org <id>]
 *
 * `--compare` prints the files and the owners that differ from another picture (exit 1 when any does).
 * Needs the stack of `.env`; `DB_DATABASE=<copy>` reads a copy of the store.
 */
import { mkdirSync, readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { openFacade } from '../../src/facade';
import { connectOrg, takeOrgArgument } from '../../src/connect-sources';
import { calculate } from '../../src/facade/calculation';
import { ownerBalance, ownerIndex } from '../../src/facade/balance';

const ORG = takeOrgArgument();
const arg = (name: string) => {
  const i = process.argv.indexOf(name);
  return i < 0 ? undefined : process.argv[i + 1];
};
const out = arg('--out');
const compare = arg('--compare');
if (!out) {
  console.error('usage: snapshot.ts --out <dir> [--compare <dir>] [--org <id>]');
  process.exit(1);
}
const root = resolve(import.meta.dirname, '..', '..', '..', '..');
const dataDir = join(root, 'data');
const dir = resolve(out);
mkdirSync(dir, { recursive: true });

// the moment of the calculation is not money
const text = (x: unknown) => JSON.stringify(x, (k, v: unknown) => (k === 'calculatedAt' || k === 'generatedAt' ? undefined : v));

const stack = await connectOrg({ dataDir, org: ORG });
const f = openFacade({ db: stack.db, orgId: stack.orgId, dataDir, payoutThresholdCents: Number(process.env.PAYOUT_THRESHOLD_CENTS ?? 5000), sources: stack.sources });
try {
  const modules = { ...f.modules, db: stack.db };
  const labels = await f.modules.labels.listLabels();
  const ops = await f.modules.settlements.allOperations();
  const docIds = ops.flatMap((o) => [o.documentId, o.paymentProofId].filter((x): x is string => !!x));
  const t0 = performance.now();
  const calc = await calculate(modules, docIds);
  console.log(`calculation: ${((performance.now() - t0) / 1000).toFixed(1)} s, ${calc.units.length} units`);

  writeFileSync(join(dir, 'reconciliation.json'), text(await f.reconciliation()));

  const owners = await f.modules.owners.listOwners();
  const index = ownerIndex(calc);
  const opsOf = new Map<string, typeof ops>();
  for (const o of ops) if (o.ownerId) (opsOf.get(o.ownerId) ?? opsOf.set(o.ownerId, []).get(o.ownerId))?.push(o);
  const lines = owners
    .map((o) => o.id)
    .sort()
    .map((id) => `${id}\t${text(ownerBalance(calc, id, opsOf.get(id) ?? [], {}, index.get(id) ?? { units: [], publishing: [] }))}`);
  writeFileSync(join(dir, 'owners.jsonl'), lines.join('\n') + '\n');
  console.log(`owners: ${lines.length}`);

  writeFileSync(join(dir, 'payables-all.json'), text(await f.ownerPayables({})));
  for (const l of labels) {
    writeFileSync(join(dir, `payables-${l.id}.json`), text(await f.ownerPayables({ label: l.id })));
    // the payroll is of one book (D-427): the main book keeps the label's file name, so the runs before the books compare
    for (const b of l.books) {
      writeFileSync(join(dir, b.isMain ? `payroll-${l.id}.json` : `payroll-${l.id}-book-${b.id}.json`), text(await f.payroll(l.id, { bookId: b.id })));
      if (!b.isMain) writeFileSync(join(dir, `payables-${l.id}-book-${b.id}.json`), text(await f.ownerPayables({ label: l.id, book: b.id })));
    }
    if (l.books.length > 1) writeFileSync(join(dir, `payables-${l.id}-main.json`), text(await f.ownerPayables({ label: l.id, book: l.books.find((b) => b.isMain)?.id })));
    console.log(`label ${l.name}: payables, payroll`);
  }

  if (compare) {
    const other = resolve(compare);
    let differs = 0;
    for (const name of new Set([...readdirSync(dir), ...readdirSync(other)])) {
      if (!name.endsWith('.json') && !name.endsWith('.jsonl')) continue;
      const a = existsSync(join(dir, name)) ? readFileSync(join(dir, name), 'utf8') : '';
      const b = existsSync(join(other, name)) ? readFileSync(join(other, name), 'utf8') : '';
      if (a === b) continue;
      differs += 1;
      if (name === 'owners.jsonl') {
        const rows = (t: string) => new Map(t.split('\n').filter(Boolean).map((r) => [r.slice(0, r.indexOf('\t')), r] as const));
        const [x, y] = [rows(a), rows(b)];
        const ids = [...new Set([...x.keys(), ...y.keys()])].filter((id) => x.get(id) !== y.get(id));
        console.log(`differs: ${name}: ${ids.length} owners: ${ids.slice(0, 20).join(', ')}${ids.length > 20 ? ' …' : ''}`);
      } else console.log(`differs: ${name}`);
    }
    console.log(differs === 0 ? 'equal: every file' : `${differs} files differ`);
    process.exitCode = differs === 0 ? 0 : 1;
  }
} finally {
  await stack.close();
}
