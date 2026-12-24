/**
 * D-296: the ASCAP credits of group «Б» of the owner's list of 2026-11-06, the way the pseudonym 2KE got its own
 * (D-280 notes): one `credit` per statement on the pseudonym, area publishing, book 0to8, the basis document of the
 * list. The input is the json of `group_b.py` (the amounts per statement). An artist is skipped when the pseudonym
 * already has its group «Б» credits; an artist whose pseudonym the registry does not know (or knows twice), and an
 * artist the list or the old ERP leaves open, go to the review list. Dry run by default (the transaction is rolled
 * back); `--apply` commits. Writes `result.json`, `review.csv` and `summary.md` beside the input.
 *
 *   npx tsx packages/backend/scripts/ascap/load-group-b.ts <group_b.json> [--overrides <nick_overrides.json>] [--apply]
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { openFacade } from '../../src/facade';
import { connectOrg, takeOrgArgument } from '../../src/connect-sources';
import { Decimal } from '../../src/shared/money';
import { publishingTable } from '../pubv2/publishing-table';

const args = process.argv.slice(2);
const ORG = takeOrgArgument(args);
const apply = args.includes('--apply');
const overridesAt = args.indexOf('--overrides');
const overrides: Record<string, { artistId: string }> = overridesAt >= 0 ? (JSON.parse(readFileSync(resolve(args[overridesAt + 1] as string), 'utf8')) as Record<string, { artistId: string }>) : {};
const file = args.find((a, i) => !a.startsWith('--') && (overridesAt < 0 || i !== overridesAt + 1));
if (!file) {
  console.error('usage: load-group-b.ts <group_b.json> [--overrides <nick_overrides.json>] [--apply]');
  process.exit(1);
}
interface Item {
  artist: string;
  amount: string;
  note: string;
  problem: string | null;
  credits: { date: string; type: string; number: string; amount: string }[];
}
const BASIS_TITLE = 'ASCAP вне старта — список владельца 2026-11-06';
const MARK = 'Группа Б списка 2026-11-06';
const squash = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[\W_]+/gu, '');
const dataDir = join(resolve(import.meta.dirname, '..', '..', '..', '..'), 'data');
const stack = await connectOrg({ dataDir, org: ORG });
const f = openFacade({ db: stack.db, orgId: stack.orgId, dataDir, payoutThresholdCents: 5000, sources: stack.sources, defaultBook: stack.book });
class Rollback extends Error {}

try {
  const items = JSON.parse(readFileSync(resolve(file), 'utf8')) as Item[];
  const index = await f.modules.owners.artistIndex();
  const byName = new Map<string, Set<string>>();
  for (const [id, a] of index) if (id === a.id) byName.set(squash(a.pseudonym), (byName.get(squash(a.pseudonym)) ?? new Set()).add(a.id));
  const label = (await f.modules.labels.listLabels()).find((l) => l.name === '0to8');
  if (!label) throw new Error('No label 0to8');
  const basis = (await f.modules.owners.listDocuments()).find((d) => d.title === BASIS_TITLE && d.kind === 'adjustment_basis');
  if (!basis) throw new Error(`No basis document «${BASIS_TITLE}»`);
  const ops = (await f.modules.settlements.allOperations()).filter((o) => o.active && o.kind === 'credit');
  const done = new Set(ops.filter((o) => (o.comment ?? '').includes(MARK) && o.artistId).map((o) => index.get(o.artistId as string)?.id ?? (o.artistId as string)));

  const review: { artist: string; amount: string; reason: string }[] = [];
  const todo: { artist: string; artistId: string; credits: Item['credits'] }[] = [];
  let already = 0;
  for (const it of items) {
    if (it.problem) {
      review.push({ artist: it.artist, amount: it.amount, reason: it.problem });
      continue;
    }
    const forced = overrides[it.artist]?.artistId;
    const ids = forced ? [index.get(forced)?.id ?? forced] : [...(byName.get(squash(it.artist)) ?? [])];
    if (ids.length !== 1) {
      review.push({ artist: it.artist, amount: it.amount, reason: ids.length === 0 ? 'the registry has no pseudonym with this name' : `the registry has this name ${ids.length} times` });
      continue;
    }
    const artistId = ids[0] as string;
    if (!index.get(artistId)?.ownerId) {
      review.push({ artist: it.artist, amount: it.amount, reason: 'the pseudonym has no owner' });
      continue;
    }
    if (done.has(artistId)) {
      already += 1;
      continue;
    }
    todo.push({ artist: it.artist, artistId, credits: it.credits });
  }
  const sum = (xs: { amount: string }[]) => xs.reduce((a, x) => a.add(x.amount), new Decimal(0));
  const toCredit = sum(todo.flatMap((t) => t.credits));
  console.log(`group Б: ${items.length} artists; already credited ${already}; to credit ${todo.length} artists, ${todo.reduce((n, t) => n + t.credits.length, 0)} credits, ${toCredit.toFixed(2)}; to the review list ${review.length}, ${sum(review).toFixed(2)}`);

  const before = await publishingTable(f, stack.db);
  let after = before;
  let created = 0;
  try {
    await stack.db.transaction(async () => {
      for (const t of todo)
        for (const c of t.credits) {
          await f.createOperation({
            kind: 'credit',
            direction: 'in',
            amount: new Decimal(c.amount).neg().toFixed(2),
            artistId: t.artistId,
            date: c.date,
            documentId: basis.id,
            labelId: label.id,
            area: 'publishing',
            comment: `ASCAP ${c.type} ${c.date} (выписка ${c.number}): начисление артисту по выписке, как в прежнем расчёте ASCAP. ${MARK} (D-296).`,
          });
          created += 1;
        }
      after = await publishingTable(f, stack.db);
      if (!apply) throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
  const two = (t: typeof before) => Object.values(t.table).filter((r) => r.pseudonym === '2KE').map((r) => r.B).join(', ');
  const lines = [
    `credits ${apply ? 'created' : 'to create'}: ${created}, ${toCredit.toFixed(2)}`,
    `B17 received: ${new Decimal(before.total).toFixed(2)} -> ${new Decimal(after.total).toFixed(2)}`,
    `2KE publishing: ${two(before)} -> ${two(after)}`,
  ];
  for (const l of lines) console.log(l);
  const dir = dirname(resolve(file));
  const esc = (s: string) => `"${s.replace(/"/g, '""')}"`;
  writeFileSync(join(dir, 'review.csv'), ['artist;amount;reason', ...review.map((r) => [esc(r.artist), r.amount, esc(r.reason)].join(';'))].join('\n'));
  writeFileSync(join(dir, 'result.json'), JSON.stringify({ applied: apply, already, credited: todo.map((t) => ({ artist: t.artist, artistId: t.artistId, amount: sum(t.credits).toFixed(2), credits: t.credits })), review }, null, 1));
  writeFileSync(
    join(dir, 'summary.md'),
    ['# ASCAP, группа Б списка от 06.11: итог (D-296)', '', apply ? 'Записано в базу.' : 'Пробный прогон, в базу ничего не записано.', '', `- артистов в группе: ${items.length}`, `- уже были зачислены раньше: ${already}`, `- зачислено сейчас: ${todo.length} артистов, ${created} зачислений, ${toCredit.toFixed(2)}`, `- в списке на проверку: ${review.length} артистов, ${sum(review).toFixed(2)}`, ...lines.slice(1).map((l) => `- ${l}`), ''].join('\n'),
  );
  console.log(`${apply ? 'APPLIED' : 'dry run, rolled back'}; files in ${dir}`);
} finally {
  await stack.close();
}
