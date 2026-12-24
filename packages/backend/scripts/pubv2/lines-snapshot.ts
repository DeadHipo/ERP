/**
 * The publishing of the calculation per pseudonym, quarter, song and kind of rights-holder, exactly as `calculate()`
 * gives it: the table to compare before and after a change of the rules of a registrar's line
 * (`docs/идеи/паблишинг_деление_строк/SPEC.md`, P6b).
 *
 *   npx tsx packages/backend/scripts/pubv2/lines-snapshot.ts --out <dir> [--compare <dir>] [--org <id>]
 *
 * `--out` writes `snapshot.json` (keyed rows), `by-nick-quarter-song.csv` and `by-nick.csv`; `--compare` reads the
 * `snapshot.json` of an earlier run and also writes `diff.csv` (every key whose author amount differs) and
 * `diff-by-nick.csv` (differences of half a cent and more). Read-only. No rights-holder name is written: a registrar is `registrar:<id8>`, anyone else
 * `personal`.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { openFacade } from '../../src/facade';
import { calculate } from '../../src/facade/calculation';
import { connectOrg, takeOrgArgument } from '../../src/connect-sources';
import { Decimal } from '../../src/shared/money';

const ORG = takeOrgArgument();
const arg = (name: string) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const out = arg('--out');
if (!out) {
  console.error('usage: lines-snapshot.ts --out <dir> [--compare <dir>] [--org <id>]');
  process.exit(1);
}
const dataDir = join(resolve(import.meta.dirname, '..', '..', '..', '..'), 'data');
const stack = await connectOrg({ dataDir, org: ORG });
const f = openFacade({ db: stack.db, orgId: stack.orgId, dataDir, payoutThresholdCents: 10000, sources: stack.sources, defaultBook: stack.book });

interface Row {
  pseudonym: string;
  artistId: string;
  ownerId: string;
  period: string;
  song: string;
  holder: string;
  payable: string;
  author: string;
  label: string;
  B: string;
  C: string;
  reasons: string;
}
type Snapshot = Record<string, Row>;
const csv = (v: string) => (/[";\n]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v);
const line = (cells: string[]) => cells.map(csv).join(';');

try {
  const calc = await calculate({ ...f.modules, db: stack.db }, []);
  const artists = await f.modules.owners.artistIndex();
  const registrarIds = new Set((await f.modules.links.songwriterOwners()).filter((l) => l.registrar).map((l) => l.songwriterId));
  // the calculation carries the rights-holder by name only: the names of the registrars stay in memory
  const holderOf = new Map<string, string>();
  for (const w of await f.modules.pubv2.listSongwriters()) if (registrarIds.has(w.id)) holderOf.set(w.name, `registrar:${w.id.slice(0, 8)}`);

  const ZERO = new Decimal(0);
  const acc = new Map<string, { row: Row; payable: Decimal; author: Decimal; label: Decimal; B: Decimal; C: Decimal; reasons: Set<string> }>();
  for (const p of calc.publishing) {
    const holder = holderOf.get(p.writerName) ?? 'personal';
    const key = [p.ownerId ?? '', p.artistId ?? '', p.period, p.workTitle, holder].join('|');
    let a = acc.get(key);
    if (!a) {
      const row: Row = {
        pseudonym: p.artistId ? (artists.get(p.artistId)?.pseudonym ?? p.artistId) : holder !== 'personal' ? '(лейбл: строка регистратора)' : p.ownerId ? '(владелец без псевдонима)' : '(никому: ждёт связи)',
        artistId: p.artistId ?? '',
        ownerId: p.ownerId ?? '',
        period: p.period,
        song: p.workTitle,
        holder,
        payable: '0',
        author: '0',
        label: '0',
        B: '0',
        C: '0',
        reasons: '',
      };
      a = { row, payable: ZERO, author: ZERO, label: ZERO, B: ZERO, C: ZERO, reasons: new Set() };
      acc.set(key, a);
    }
    a.payable = a.payable.add(p.payable);
    a.author = a.author.add(p.authorAmount);
    a.label = a.label.add(p.labelAmount);
    if (p.category === 'B') a.B = a.B.add(p.authorAmount);
    else a.C = a.C.add(p.ownerId ? p.authorAmount : p.payable);
    if (p.reason) a.reasons.add(p.reason);
  }
  const snapshot: Snapshot = {};
  for (const [key, a] of [...acc].sort(([x], [y]) => x.localeCompare(y)))
    snapshot[key] = { ...a.row, payable: a.payable.toFixed(12), author: a.author.toFixed(12), label: a.label.toFixed(12), B: a.B.toFixed(12), C: a.C.toFixed(12), reasons: [...a.reasons].sort().join(',') };

  const dir = resolve(out);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'snapshot.json'), JSON.stringify(snapshot, null, 1));
  const rows = Object.values(snapshot);
  const money = (v: string) => new Decimal(v).toFixed(2);
  const sorted = [...rows].sort((a, b) => a.pseudonym.localeCompare(b.pseudonym) || a.period.localeCompare(b.period) || a.song.localeCompare(b.song) || a.holder.localeCompare(b.holder));
  writeFileSync(
    join(dir, 'by-nick-quarter-song.csv'),
    [line(['pseudonym', 'quarter', 'song', 'holder', 'line_part', 'author', 'label', 'confirmed_B', 'waiting_C', 'reasons']), ...sorted.map((r) => line([r.pseudonym, r.period, r.song, r.holder, money(r.payable), money(r.author), money(r.label), money(r.B), money(r.C), r.reasons]))].join('\n') + '\n',
  );
  const nickKey = (r: Row) => `${r.ownerId}|${r.artistId}`;
  const byNick = (list: Row[]) => {
    const m = new Map<string, { pseudonym: string; registrar: Decimal; personal: Decimal; B: Decimal; C: Decimal }>();
    for (const r of list) {
      const s = m.get(nickKey(r)) ?? { pseudonym: r.pseudonym, registrar: ZERO, personal: ZERO, B: ZERO, C: ZERO };
      if (r.holder === 'personal') s.personal = s.personal.add(r.author);
      else s.registrar = s.registrar.add(r.author);
      s.B = s.B.add(r.B);
      s.C = s.C.add(r.C);
      m.set(nickKey(r), s);
    }
    return m;
  };
  const nicks = byNick(rows);
  writeFileSync(
    join(dir, 'by-nick.csv'),
    [line(['pseudonym', 'author_from_registrar_lines', 'author_from_personal_lines', 'confirmed_B', 'waiting_C']), ...[...nicks.values()].sort((a, b) => a.pseudonym.localeCompare(b.pseudonym)).map((s) => line([s.pseudonym, s.registrar.toFixed(2), s.personal.toFixed(2), s.B.toFixed(2), s.C.toFixed(2)]))].join('\n') + '\n',
  );
  const sum = (k: 'payable' | 'author' | 'label') => rows.reduce((a, r) => a.add(r[k]), ZERO);
  const of = (pred: (r: Row) => boolean, k: 'payable' | 'author') => rows.filter(pred).reduce((a, r) => a.add(r[k]), ZERO).toFixed(2);
  console.log(`publishing: received ${sum('payable').toFixed(2)}, authors ${sum('author').toFixed(2)}, label ${sum('label').toFixed(2)}; rows ${rows.length}, pseudonyms ${nicks.size}`);
  for (const h of [...new Set(rows.map((r) => r.holder))].sort()) console.log(`  ${h}: received ${of((r) => r.holder === h, 'payable')}, authors ${of((r) => r.holder === h, 'author')}`);
  console.log(`written ${dir}`);

  const before = arg('--compare');
  if (before) {
    const old = JSON.parse(readFileSync(join(resolve(before), 'snapshot.json'), 'utf8')) as Snapshot;
    const keys = [...new Set([...Object.keys(old), ...Object.keys(snapshot)])].sort();
    // a difference below half a cent is the rounding of the division (whole pico), not a change of the rule
    const moves = (x: string | undefined, y: string | undefined) => new Decimal(x ?? '0').sub(y ?? '0').abs().gte('0.005');
    const differ = keys.filter((k) => moves(old[k]?.author, snapshot[k]?.author) || moves(old[k]?.C, snapshot[k]?.C));
    writeFileSync(
      join(dir, 'diff.csv'),
      [
        line(['pseudonym', 'quarter', 'song', 'holder', 'author_before', 'author_after', 'difference']),
        ...differ.map((k) => {
          const r = (snapshot[k] ?? old[k]) as Row;
          const b = new Decimal(old[k]?.author ?? '0');
          const a = new Decimal(snapshot[k]?.author ?? '0');
          return line([r.pseudonym, r.period, r.song, r.holder, b.toFixed(2), a.toFixed(2), a.sub(b).toFixed(2)]);
        }),
      ].join('\n') + '\n',
    );
    const was = byNick(Object.values(old));
    const nickKeys = [...new Set([...was.keys(), ...nicks.keys()])];
    const total = (s: { registrar: Decimal; personal: Decimal } | undefined) => (s ? s.registrar.add(s.personal) : ZERO);
    const moved = nickKeys
      .map((k) => ({ pseudonym: (nicks.get(k) ?? was.get(k))?.pseudonym ?? k, before: total(was.get(k)), after: total(nicks.get(k)), personalBefore: was.get(k)?.personal ?? ZERO, personalAfter: nicks.get(k)?.personal ?? ZERO }))
      .filter((x) => x.after.sub(x.before).abs().gte('0.005') || x.personalAfter.sub(x.personalBefore).abs().gte('0.005'))
      .sort((a, b) => b.after.sub(b.before).abs().cmp(a.after.sub(a.before).abs()));
    writeFileSync(
      join(dir, 'diff-by-nick.csv'),
      [line(['pseudonym', 'author_before', 'author_after', 'difference', 'personal_lines_difference']), ...moved.map((x) => line([x.pseudonym, x.before.toFixed(2), x.after.toFixed(2), x.after.sub(x.before).toFixed(2), x.personalAfter.sub(x.personalBefore).toFixed(2)]))].join('\n') + '\n',
    );
    const personalMoved = moved.filter((x) => x.personalAfter.sub(x.personalBefore).abs().gte('0.005')).length;
    console.log(`compare: keys that differ ${differ.length}; pseudonyms that differ ${moved.length}; of them on personal lines ${personalMoved}`);
  }
} finally {
  await stack.close();
}
