/**
 * D-309: what the zero-erp promo source of the ads module gives (`facade/zero-ads-source.ts`), read-only. The same
 * load as the wrapper over the modules of the organization (the zero-erp splits of D-303 when `ZERO_SPLITS_FILE` is
 * set), compared per pseudonym and video month with the Main records it hides.
 *
 *   npx tsx packages/backend/scripts/zero-sync/promo-ads-report.ts [--promo <json>[,<json>]] [--recoup <json>[,…]]
 *     [--from 2025-12] [--out data/mvp-load/zero-ads/<day>] [--org <id>]
 * Defaults: ZERO_PROMO_FILE, ZERO_RECOUP_FILE, ZERO_PROMO_FROM of the environment / `.env`.
 * Writes (git-ignored, outside the repository's code): `summary.json`, `по_артистам.csv` (pseudonym × month: zero
 * advertising, its recovered part and percent, the hidden Main), `итог_по_артистам.csv`, `не_разнесено.csv` (the
 * videos without a track, by reason). Nothing is written to a database.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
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

const env = { ...process.env };
if (arg('promo')) env.ZERO_PROMO_FILE = arg('promo');
if (arg('recoup')) env.ZERO_RECOUP_FILE = arg('recoup');
if (arg('from')) env.ZERO_PROMO_FROM = arg('from');
const cfg = zeroAdsConfig(env, repoPath);
if (!cfg) {
  console.error('no promo download: --promo <json> or ZERO_PROMO_FILE');
  process.exit(1);
}
const out = repoPath(arg('out') ?? `data/mvp-load/zero-ads/${new Date().toISOString().slice(0, 10)}`);

const stack = await connectOrg({ dataDir: join(ROOT, 'data'), org: ORG });
try {
  const m = openModules(stack.db, orgScope(stack.orgId), { publishingDir: join(ROOT, 'data', 'tmp-unused'), zeroPromo: null });
  const z = await stack.db.snapshot(() => zeroAdsData(cfg, m));
  const [main, index] = await stack.db.snapshot(() => Promise.all([m.ads.list({ active: true }), m.owners.artistIndex()]));
  const nick = (id: string | null) => (id ? (index.get(id)?.pseudonym ?? id) : '(лейбл)');
  const canon = (id: string | null) => (id ? (index.get(id)?.id ?? id) : null);

  type Cell = { zero: Decimal; recovered: Decimal; main: Decimal; mainCharged: Decimal };
  const cells = new Map<string, Cell>();
  const cell = (artist: string | null, month: string) => {
    const k = `${artist ?? ''}|${month}`;
    const c = cells.get(k) ?? { zero: new Decimal(0), recovered: new Decimal(0), main: new Decimal(0), mainCharged: new Decimal(0) };
    cells.set(k, c);
    return c;
  };
  for (const r of z.rows) {
    const c = cell(r.artistId, r.month.slice(0, 7));
    const usd = new Decimal(r.amountCents).div(100);
    c.zero = c.zero.add(usd);
    c.recovered = c.recovered.add(usd.mul(r.recoveryPercent).div(100));
  }
  let hidden = 0;
  for (const a of main) {
    const row = { source: a.source, comment: a.comment, month: `${a.month}-01` };
    if (!(a.labelId && z.labels.has(a.labelId) && isMainInWindow(row, cfg.from))) continue;
    hidden++;
    const spend = /spend (\d{4}-\d{2})/.exec(a.comment)?.[1];
    const video = spend ? shiftMonth(spend, -1) : shiftMonth(a.month, 1);
    const c = cell(canon(a.artistId), video);
    const usd = new Decimal(a.amountCents).div(100);
    c.main = c.main.add(usd);
    c.mainCharged = c.mainCharged.add(usd.mul(a.recoveryPercent).div(100));
  }
  mkdirSync(out, { recursive: true });
  const f2 = (d: Decimal) => d.toFixed(2);
  const lines = [...cells].map(([k, c]) => ({ artist: k.split('|')[0] || null, month: k.split('|')[1] as string, ...c }));
  lines.sort((a, b) => nick(a.artist).localeCompare(nick(b.artist)) || a.month.localeCompare(b.month));
  writeFileSync(
    join(out, 'по_артистам.csv'),
    '﻿' + ['ник;artist_id;месяц_ролика;zero_реклама;zero_возвращается;main_реклама;main_возвращается;разница_zero_минус_main']
      .concat(lines.map((l) => [nick(l.artist), l.artist ?? '', l.month, f2(l.zero), f2(l.recovered), f2(l.main), f2(l.mainCharged), f2(l.zero.sub(l.main))].join(';')))
      .join('\n') + '\n',
  );
  const tot = new Map<string, Cell>();
  for (const l of lines) {
    const k = l.artist ?? '';
    const t = tot.get(k) ?? { zero: new Decimal(0), recovered: new Decimal(0), main: new Decimal(0), mainCharged: new Decimal(0) };
    t.zero = t.zero.add(l.zero);
    t.recovered = t.recovered.add(l.recovered);
    t.main = t.main.add(l.main);
    t.mainCharged = t.mainCharged.add(l.mainCharged);
    tot.set(k, t);
  }
  const totals = [...tot].sort((a, b) => Decimal.max(b[1].zero, b[1].main).comparedTo(Decimal.max(a[1].zero, a[1].main)));
  writeFileSync(
    join(out, 'итог_по_артистам.csv'),
    '﻿' + ['ник;artist_id;zero_реклама;zero_возвращается;main_реклама;main_возвращается;разница_zero_минус_main']
      .concat(totals.map(([a, t]) => [nick(a || null), a, f2(t.zero), f2(t.recovered), f2(t.main), f2(t.mainCharged), f2(t.zero.sub(t.main))].join(';')))
      .join('\n') + '\n',
  );
  writeFileSync(
    join(out, 'не_разнесено.csv'),
    '﻿' + ['причина;лейбл;месяц;артист_в_ролике;трек_в_ролике;роликов;usd']
      .concat(z.misses.map((x) => [x.reason, x.label, x.month, x.artist.replace(/;/g, ','), x.title.replace(/;/g, ','), x.videos, f2(x.usd)].join(';')))
      .join('\n') + '\n',
  );
  const sum = (k: keyof Cell) => lines.reduce((a, l) => a.add(l[k]), new Decimal(0));
  const within = totals.filter(([a, t]) => a && t.main.gt(0) && t.zero.gt(0) && t.zero.sub(t.main).abs().lte(t.main.mul('0.1'))).length;
  const summary = {
    files: cfg,
    stats: { ...z.stats, hiddenMain: hidden },
    zeroUsd: f2(sum('zero')),
    zeroRecoveredUsd: f2(sum('recovered')),
    mainHiddenUsd: f2(sum('main')),
    mainHiddenChargedUsd: f2(sum('mainCharged')),
    artists: totals.filter(([a]) => a).length,
    artistsWithin10pctOfMain: within,
  };
  writeFileSync(join(out, 'summary.json'), JSON.stringify(summary, null, 1) + '\n');
  console.log(JSON.stringify(summary, null, 1));
  console.log(`→ ${out}`);
} finally {
  await stack.close();
}
