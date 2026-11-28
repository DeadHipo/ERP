/**
 * D-309, D-310: what the zero-erp promo source of the ads module gives (`facade/zero-ads-source.ts`), read-only, per
 * pseudonym and video month against Main. The same load as the wrapper over the modules of the organization (the
 * zero-erp splits of D-303 when `ZERO_SPLITS_FILE` is set): the records the artist balance reads (its `adsCharged` is
 * the recovered part).
 *
 *   npx tsx packages/backend/scripts/zero-sync/promo-ads-report.ts [--promo <json>[,<json>]] [--recoup <json>[,…]]
 *     [--from 2025-12] [--to <YYYY-MM>] [--main <main ads json>] [--label <own label name>] [--out data/mvp-load/zero-ads/<day>] [--org <id>]
 * Defaults: ZERO_PROMO_FILE, ZERO_RECOUP_FILE, ZERO_PROMO_FROM of the environment / `.env`.
 * Main: with `--main` the rows of a Main workbook (`main_ads_from_xlsx.py`: nickname, artistId, spendMonth, gross,
 * charged), else the Main records of the ads module the source hides. A Main row of the spend month S is the video
 * month S − 1. `--to` (default: the last video month of Main) closes the window of the tables. `--label` keeps the zero
 * records (and the hidden Main records) of that payer label only: the sheet INCOME / EXPENSE of Main is 0to8's.
 * Writes (git-ignored): `summary.json`, `сводная_ник_x_месяц.csv` (one line per pseudonym: zero / Main / difference per
 * month, the totals, a line «ВСЕГО»), `итог_по_артистам.csv`, `ник_месяц_подробно.csv`, `не_разнесено.csv` (the videos
 * without a track). Nothing is written to a database.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { connectOrg, takeOrgArgument } from '../../src/connect-sources';
import { openModules } from '../../src/facade/modules';
import { isMainInWindow, shiftMonth, zeroAdsConfig, zeroAdsData } from '../../src/facade/zero-ads-source';
import { Decimal } from '../../src/shared/money';
import { orgScope } from '../../src/shared/org-scope';

const ROOT = resolve(import.meta.dirname, '..', '..', '..', '..');
const ORG = takeOrgArgument();
const arg = (name: string): string | undefined => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const repoPath = (p: string) => (isAbsolute(p) ? p : resolve(ROOT, p));

try {
  process.loadEnvFile(join(ROOT, '.env')); // ZERO_PROMO_FILE and the rest before the stores read it; does not override
} catch {
  // no .env: the variables may come from the environment
}
const env = { ...process.env };
if (arg('promo')) env.ZERO_PROMO_FILE = arg('promo');
if (arg('recoup')) env.ZERO_RECOUP_FILE = arg('recoup');
if (arg('from')) env.ZERO_PROMO_FROM = arg('from');
const cfg = zeroAdsConfig(env, repoPath);
if (!cfg) {
  console.error('no promo download: --promo <json> or ZERO_PROMO_FILE');
  process.exit(1);
}
const mainFile = arg('main');
const out = repoPath(arg('out') ?? `data/mvp-load/zero-ads/${new Date().toISOString().slice(0, 10)}`);

interface MainRow {
  nickname: string;
  artistId: string | null;
  spendMonth: string | null;
  gross: string;
  charged: string;
}
type Cell = { zero: Decimal; recovered: Decimal; main: Decimal; mainCharged: Decimal };
const zeroCell = (): Cell => ({ zero: new Decimal(0), recovered: new Decimal(0), main: new Decimal(0), mainCharged: new Decimal(0) });

const stack = await connectOrg({ dataDir: join(ROOT, 'data'), org: ORG });
try {
  const m = openModules(stack.db, orgScope(stack.orgId), { publishingDir: join(ROOT, 'data', 'tmp-unused'), zeroPromo: null });
  const z = await stack.db.snapshot(() => zeroAdsData(cfg, m));
  const [records, index, labels] = await stack.db.snapshot(() => Promise.all([m.ads.list({ active: true }), m.owners.artistIndex(), m.labels.listLabels()]));
  const onlyLabel = arg('label');
  const labelId = onlyLabel ? labels.find((l) => l.name === onlyLabel)?.id : undefined;
  if (onlyLabel && !labelId) throw new Error(`no own label ${onlyLabel}`);
  const ofLabel = (id: string | null) => !labelId || id === labelId;
  const names = new Map<string, string>();
  const nick = (key: string) => (key === '' ? '(лейбл)' : (index.get(key)?.pseudonym ?? names.get(key) ?? key));
  const canon = (id: string | null) => (id ? (index.get(id)?.id ?? id) : '');

  const cells = new Map<string, Cell>();
  const cell = (key: string, month: string) => {
    const k = `${key}|${month}`;
    const c = cells.get(k) ?? zeroCell();
    cells.set(k, c);
    return c;
  };
  for (const r of z.rows) {
    if (!ofLabel(r.labelId)) continue;
    const c = cell(canon(r.artistId), r.month.slice(0, 7));
    const usd = new Decimal(r.amountCents).div(100);
    c.zero = c.zero.add(usd);
    c.recovered = c.recovered.add(usd.mul(r.recoveryPercent).div(100));
  }
  let mainRows = 0;
  let lastMain = cfg.from;
  if (mainFile) {
    for (const x of (JSON.parse(readFileSync(repoPath(mainFile), 'utf8')) as { records: MainRow[] }).records) {
      if (!x.spendMonth) continue;
      const video = shiftMonth(x.spendMonth, -1);
      if (video < cfg.from) continue;
      const key = x.artistId ? canon(x.artistId) : `nick:${x.nickname}`;
      if (!x.artistId) names.set(key, `${x.nickname} (нет в ERP)`);
      const c = cell(key, video);
      c.main = c.main.add(x.gross);
      c.mainCharged = c.mainCharged.add(x.charged);
      mainRows++;
      if (video > lastMain) lastMain = video;
    }
  } else {
    for (const a of records) {
      const row = { source: a.source, comment: a.comment, month: `${a.month}-01` };
      if (!(a.labelId && z.labels.has(a.labelId) && ofLabel(a.labelId) && isMainInWindow(row, cfg.from))) continue;
      const spend = /spend (\d{4}-\d{2})/.exec(a.comment)?.[1];
      const video = spend ? shiftMonth(spend, -1) : shiftMonth(a.month, 1);
      const c = cell(canon(a.artistId), video);
      const usd = new Decimal(a.amountCents).div(100);
      c.main = c.main.add(usd);
      c.mainCharged = c.mainCharged.add(usd.mul(a.recoveryPercent).div(100));
      mainRows++;
      if (video > lastMain) lastMain = video;
    }
  }
  const to = arg('to') ?? lastMain;
  const months: string[] = [];
  for (let mo = cfg.from; mo <= to; mo = shiftMonth(mo, 1)) months.push(mo);
  const inWindow = (mo: string) => mo >= cfg.from && mo <= to;

  // per pseudonym over the window
  const keys = [...new Set([...cells.keys()].map((k) => k.split('|')[0] as string))];
  const at = (key: string, mo: string) => cells.get(`${key}|${mo}`) ?? zeroCell();
  const total = (key: string) =>
    months.reduce((t, mo) => {
      const c = at(key, mo);
      return { zero: t.zero.add(c.zero), recovered: t.recovered.add(c.recovered), main: t.main.add(c.main), mainCharged: t.mainCharged.add(c.mainCharged) };
    }, zeroCell());
  const totals = new Map(keys.map((k) => [k, total(k)]));
  const order = keys.filter((k) => !totals.get(k)?.zero.isZero() || !totals.get(k)?.main.isZero()).sort((a, b) => {
    const ta = totals.get(a) as Cell;
    const tb = totals.get(b) as Cell;
    return Decimal.max(tb.zero, tb.main).comparedTo(Decimal.max(ta.zero, ta.main)) || nick(a).localeCompare(nick(b));
  });
  const f2 = (d: Decimal) => d.toFixed(2);
  const off10 = (c: Cell) => c.zero.sub(c.main).abs().gt(Decimal.max(10, Decimal.max(c.zero, c.main).mul('0.1')));
  const csv = (file: string, head: string[], rows: (string | number)[][]) =>
    writeFileSync(join(out, file), '﻿' + [head, ...rows].map((r) => r.map((v) => String(v).replace(/;/g, ',')).join(';')).join('\n') + '\n');
  mkdirSync(out, { recursive: true });

  csv(
    'сводная_ник_x_месяц.csv',
    ['ник', ...months.flatMap((mo) => [`${mo} zero`, `${mo} main`, `${mo} разница`]), 'ИТОГО zero', 'ИТОГО main', 'ИТОГО разница'],
    [
      ...order.map((k) => {
        const t = totals.get(k) as Cell;
        return [nick(k), ...months.flatMap((mo) => { const c = at(k, mo); return [f2(c.zero), f2(c.main), f2(c.zero.sub(c.main))]; }), f2(t.zero), f2(t.main), f2(t.zero.sub(t.main))];
      }),
      (() => {
        const per = months.map((mo) => order.reduce((s, k) => { const c = at(k, mo); return { z: s.z.add(c.zero), m: s.m.add(c.main) }; }, { z: new Decimal(0), m: new Decimal(0) }));
        const tz = per.reduce((a, p) => a.add(p.z), new Decimal(0));
        const tm = per.reduce((a, p) => a.add(p.m), new Decimal(0));
        return ['ВСЕГО', ...per.flatMap((p) => [f2(p.z), f2(p.m), f2(p.z.sub(p.m))]), f2(tz), f2(tm), f2(tz.sub(tm))];
      })(),
    ],
  );
  csv(
    'итог_по_артистам.csv',
    ['ник', 'artist_id', 'zero_реклама', 'zero_возвращается', 'main_брутто', 'main_взято_с_артиста', 'разница_брутто', 'разница_взято', 'zero_к_main', 'месяцев_с_расхождением_больше_10pct'],
    order.map((k) => {
      const t = totals.get(k) as Cell;
      const bad = months.filter((mo) => off10(at(k, mo))).length;
      return [nick(k), k.startsWith('nick:') ? '' : k, f2(t.zero), f2(t.recovered), f2(t.main), f2(t.mainCharged), f2(t.zero.sub(t.main)), f2(t.recovered.sub(t.mainCharged)), t.main.isZero() ? '' : t.zero.div(t.main).toFixed(2), bad];
    }),
  );
  csv(
    'ник_месяц_подробно.csv',
    ['ник', 'artist_id', 'месяц_ролика', 'месяц_main', 'zero_реклама', 'zero_возвращается', 'main_брутто', 'main_взято', 'разница_брутто'],
    order.flatMap((k) =>
      months.flatMap((mo) => {
        const c = at(k, mo);
        return c.zero.isZero() && c.main.isZero() ? [] : [[nick(k), k.startsWith('nick:') ? '' : k, mo, shiftMonth(mo, 1), f2(c.zero), f2(c.recovered), f2(c.main), f2(c.mainCharged), f2(c.zero.sub(c.main))]];
      }),
    ),
  );
  csv(
    'не_разнесено.csv',
    ['причина', 'лейбл', 'месяц', 'артист_в_ролике', 'трек_в_ролике', 'роликов', 'usd'],
    z.misses.filter((x) => inWindow(x.month) && (!onlyLabel || x.label === onlyLabel)).map((x) => [x.reason, x.label, x.month, x.artist, x.title, x.videos, f2(x.usd)]),
  );

  const buckets: Record<string, { artists: number; main: string; zero: string }> = {};
  const put = (b: string, t: Cell) => {
    const cur = buckets[b] ?? { artists: 0, main: '0', zero: '0' };
    buckets[b] = { artists: cur.artists + 1, main: f2(new Decimal(cur.main).add(t.main)), zero: f2(new Decimal(cur.zero).add(t.zero)) };
  };
  for (const k of order.filter((x) => x !== '')) {
    const t = totals.get(k) as Cell;
    if (t.main.isZero()) put('только zero', t);
    else if (t.zero.isZero()) put('только main', t);
    else {
      const r = t.zero.div(t.main);
      put(r.sub(1).abs().lte('0.1') ? '±10%' : r.sub(1).abs().lte('0.3') ? '10–30%' : r.gte('0.5') && r.lte(2) ? '30–100%' : 'больше чем вдвое', t);
    }
  }
  const sum = (f: (c: Cell) => Decimal) => order.reduce((a, k) => a.add(f(totals.get(k) as Cell)), new Decimal(0));
  const summary = {
    files: { ...cfg, main: mainFile ?? 'the hidden Main records of the ads module' },
    window: [cfg.from, to],
    label: onlyLabel ?? 'all',
    stats: z.stats,
    mainRows,
    zeroUsd: f2(sum((c) => c.zero)),
    zeroRecoveredUsd: f2(sum((c) => c.recovered)),
    zeroOnLabelUsd: f2(totals.get('')?.zero ?? new Decimal(0)),
    mainGrossUsd: f2(sum((c) => c.main)),
    mainChargedUsd: f2(sum((c) => c.mainCharged)),
    leftOutUsd: f2(z.misses.filter((x) => inWindow(x.month) && (!onlyLabel || x.label === onlyLabel)).reduce((a, x) => a.add(x.usd), new Decimal(0))),
    absDiffUsd: f2(order.filter((k) => k !== '').reduce((a, k) => { const t = totals.get(k) as Cell; return a.add(t.zero.sub(t.main).abs()); }, new Decimal(0))),
    artists: buckets,
  };
  writeFileSync(join(out, 'summary.json'), JSON.stringify(summary, null, 1) + '\n');
  console.log(JSON.stringify(summary, null, 1));
  console.log(`→ ${out}`);
} finally {
  await stack.close();
}
