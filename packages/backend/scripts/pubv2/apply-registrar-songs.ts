/**
 * D-296: writes the decisions of `registrar_songs.py` as song splits (D-287) and the list for review.
 * `label` → a version without rows (the whole song is the label's), `split` → the pseudonyms and their shares, both
 * from 2000-01-01 (every report); `review` and `has_split` write nothing. A row whose pseudonym has no owner or whose
 * owner is not a person turns its song into `review`. Dry run by default: the transaction is rolled back; the
 * publishing per owner and pseudonym is calculated before and after.
 *
 * Writes beside the input: `review.csv` (title, money, reason, source, and as a HINT only the pseudonyms on the master
 * splits of the catalog tracks with the title: never used to decide), `result.json`, `summary.md`.
 *
 *   npx tsx packages/backend/scripts/pubv2/apply-registrar-songs.ts <decisions.json> [--apply] [--operator <login>]
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { openFacade } from '../../src/facade';
import { connectOrg, takeOrgArgument } from '../../src/connect-sources';
import { baseTitle } from '../../src/facade/pubv2-links';
import { Decimal } from '../../src/shared/money';
import { publishingTable, tableDiff, tableSums } from './publishing-table';

const args = process.argv.slice(2);
const ORG = takeOrgArgument(args);
const apply = args.includes('--apply');
const operatorAt = args.indexOf('--operator');
const operator = operatorAt >= 0 ? (args[operatorAt + 1] as string) : 'loader';
const file = args.find((a, i) => !a.startsWith('--') && (operatorAt < 0 || i !== operatorAt + 1));
if (!file) {
  console.error('usage: apply-registrar-songs.ts <decisions.json> [--apply] [--operator <login>]');
  process.exit(1);
}
interface Decision {
  title: string;
  songIds: string[];
  money: string;
  decision: 'label' | 'split' | 'review' | 'has_split';
  source: string;
  reason: string;
  rows: { artistId: string; pseudonym: string; share: string }[];
}
const FROM = '2000-01-01';
const dataDir = join(resolve(import.meta.dirname, '..', '..', '..', '..'), 'data');
const stack = await connectOrg({ dataDir, org: ORG });
const f = openFacade({ db: stack.db, orgId: stack.orgId, dataDir, payoutThresholdCents: 5000, sources: stack.sources, defaultBook: stack.book });
class Rollback extends Error {}

try {
  const decisions = JSON.parse(readFileSync(resolve(file), 'utf8')) as Decision[];
  const index = await f.modules.owners.artistIndex();
  const kind = new Map((await f.modules.owners.listOwners()).map((o) => [o.id, o.kind]));
  const resolveOwner = await f.modules.owners.ownerResolver();
  // the hint of the review list: the pseudonyms on the master splits of the tracks with the title
  const onIsrc = new Map<string, Set<string>>();
  for (const sp of await f.modules.splits.listSplits()) for (const sh of sp.shares) onIsrc.set(sp.isrc, (onIsrc.get(sp.isrc) ?? new Set()).add(index.get(sh.artistId)?.pseudonym ?? '?'));
  const hints = new Map<string, Set<string>>();
  for (const t of await f.modules.owners.listTracks()) {
    if (!t.isrc) continue;
    const h = hints.get(baseTitle(t.title)) ?? new Set<string>();
    for (const p of onIsrc.get(t.isrc) ?? []) h.add(p);
    hints.set(baseTitle(t.title), h);
  }
  const load: { songId: string; versions: { validFrom: string; rows: { artistId: string; share: string }[]; note: string }[] }[] = [];
  for (const d of decisions) {
    if (d.decision === 'split') {
      const bad = d.rows.find((r) => {
        const a = index.get(r.artistId);
        return !a?.ownerId || kind.get(resolveOwner(a.ownerId)) !== 'person';
      });
      if (bad) {
        d.decision = 'review';
        d.reason = `the pseudonym «${bad.pseudonym}» has no owner who is a person`;
        continue;
      }
    }
    if (d.decision !== 'split' && d.decision !== 'label') continue;
    for (const songId of d.songIds)
      load.push({ songId, versions: [{ validFrom: FROM, rows: d.decision === 'label' ? [] : d.rows.map((r) => ({ artistId: r.artistId, share: r.share })), note: `D-296: ${d.source}: ${d.reason}`.slice(0, 500) }] });
  }
  const count = (k: Decision['decision']) => decisions.filter((d) => d.decision === k);
  const sum = (list: Decision[]) => list.reduce((a, d) => a.add(d.money), new Decimal(0)).toFixed(2);
  for (const k of ['split', 'label', 'review', 'has_split'] as const) console.log(`${k}: ${count(k).length} songs, ${sum(count(k))}`);

  const before = await publishingTable(f, stack.db);
  let after = before;
  try {
    await stack.db.transaction(async () => {
      await f.importPubV2SongSplits(load, operator);
      after = await publishingTable(f, stack.db);
      if (!apply) throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
  const b = tableSums(before);
  const a = tableSums(after);
  const two = (t: typeof before) => Object.values(t.table).filter((r) => r.pseudonym === '2KE').map((r) => r.B).join(', ');
  const lines = [
    `received: ${new Decimal(before.total).toFixed(2)} -> ${new Decimal(after.total).toFixed(2)}`,
    `label: ${new Decimal(before.label).toFixed(2)} -> ${new Decimal(after.label).toFixed(2)}`,
    `owners confirmed (B): ${b.B.toFixed(2)} -> ${a.B.toFixed(2)}; waiting (C): ${b.C.toFixed(2)} -> ${a.C.toFixed(2)}`,
    `positions that differ: ${tableDiff(before, after).length}`,
    `2KE publishing: ${two(before)} -> ${two(after)}`,
  ];
  for (const l of lines) console.log(l);
  const dir = dirname(resolve(file));
  const esc = (s: string) => `"${s.replace(/"/g, '""')}"`;
  const review = count('review').sort((x, y) => new Decimal(y.money).cmp(x.money));
  writeFileSync(
    join(dir, 'review.csv'),
    ['title;money;source;reason;hint_master_split_pseudonyms', ...review.map((d) => [esc(d.title), d.money, esc(d.source), esc(d.reason), esc([...(hints.get(baseTitle(d.title)) ?? [])].sort().join(', '))].join(';'))].join('\n'),
  );
  writeFileSync(join(dir, 'result.json'), JSON.stringify({ applied: apply, decisions, before, after }, null, 1));
  writeFileSync(
    join(dir, 'summary.md'),
    [
      '# Песни регистратора: итог (D-296)',
      '',
      apply ? 'Записано в базу.' : 'Пробный прогон, в базу ничего не записано.',
      '',
      '| Решение | Песен | Деньги автора по B17 |',
      '|---|---|---|',
      `| Сплит по никам | ${count('split').length} | ${sum(count('split'))} |`,
      `| Вся песня лейблу | ${count('label').length} | ${sum(count('label'))} |`,
      `| На проверку | ${count('review').length} | ${sum(count('review'))} |`,
      `| Сплит уже был | ${count('has_split').length} | ${sum(count('has_split'))} |`,
      '',
      ...lines.map((l) => `- ${l}`),
      '',
    ].join('\n'),
  );
  console.log(`${apply ? 'APPLIED' : 'dry run, rolled back'}; review.csv, result.json, summary.md in ${dir}`);
} finally {
  await stack.close();
}
