/**
 * D-323 (SPEC B6): the transfer of the master buyouts into the registry `buyouts` (D-321) from three sources: the
 * buyouts written into the ERP's split versions, the owner's registry «Выкупленные записи — сплиты после выкупа.xlsx»
 * and the buyout list of the report processor (`zero-sync/buyouts-from-rp.ts`, the file of `ZERO_BUYOUTS_FILE`). The
 * rules are in `migrate-plan.ts`.
 *
 *   npx tsx packages/backend/scripts/buyouts/migrate.ts <registry.xlsx> <rp_buyouts.csv> [--apply] [--org <id>]
 *       [--out <dir>] [--operator <login>] [--rp-date YYYY-MM-DD] [--no-money]
 *
 * Dry run by default: nothing is written to the store. The report goes to `data/mvp-load/buyouts/<date>/` (a csv per
 * class + `summary.json`), with the money compared: `calculate()` with the items of the transfer laid over the splits
 * in memory and WITHOUT `ZERO_BUYOUTS_FILE`, against the current one (with `ZERO_BUYOUTS_FILE`): Σ per pseudonym and
 * month, the largest differences. Every item starts at 1970-01-01 (D-324); the per class money is split at the month the
 * buyout was read from (`readFrom`). The items are handed to `calculate()` as data (`modules.buyoutItems`: the layer
 * `buyout` and the advertising read them, section C of the buyouts SPEC), so the dry run
 * needs no schema `buyouts` in the store. `--apply` writes the deals and items (schema `buyouts` only,
 * `source = 'migration'`, one transaction, idempotent by the key of an item) and refuses a store without the schema.
 * `ZERO_SPLITS_FILE` / `ZERO_BUYOUTS_FILE` are read from the environment (`.env`); a relative path is of the repo root.
 * The money difference is attributed per pair (pseudonym × ISRC) to a cause (`money_by_cause.csv`) and per pseudonym to
 * the kind of allocation it is in (`money_by_pseudonym_kind.csv`: row, top, artist_pool, artist_share); the advertising
 * charged per pseudonym today against after the transfer is `ads_diff_by_pseudonym.csv` and `summary.ads` (C3).
 * `--publishing` (dry run only) compares the publishing money of the facade's source with a source built over the
 * module's splits: since section C of the buyouts SPEC both read the signed splits (the overlay of D-321 is gone), so
 * the difference is 0 by construction, a check that a master buyout never moves publishing (the owner's answer 7):
 * (a) in today's settings (with `ZERO_BUYOUTS_FILE`, no item in the store) and (b) in the world after `--apply` (the
 * items in memory, no `ZERO_BUYOUTS_FILE`); `publishing_diff_{today,after_apply}.csv`.
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { openFacade } from '../../src/facade';
import { calculate } from '../../src/facade/calculation';
import { pubV2Source } from '../../src/facade/publishing-source';
import { connectOrg, takeOrgArgument } from '../../src/connect-sources';
import { Decimal } from '../../src/shared/money';
import type { ActiveBuyoutItem } from '../../src/modules/buyouts';
import { applyPlan, buildPlan, planActiveItems, type Plan } from './migrate-plan';
import { readProcessor, readRegistry, readStoreInputs, readZeroVersions } from './migrate-inputs';

const args = process.argv.slice(2);
const ORG = takeOrgArgument(args);
const flag = (name: string) => args.includes(name);
const opt = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? (args[i + 1] as string) : undefined;
};
const VALUED = ['--out', '--operator', '--rp-date'];
const [registryPath, rpPath] = args.filter((a, i) => !a.startsWith('--') && !VALUED.includes(args[i - 1] ?? ''));
if (!registryPath || !rpPath) {
  console.error('usage: migrate.ts <registry.xlsx> <rp_buyouts.csv> [--apply] [--org <id>] [--out <dir>] [--operator <login>] [--rp-date YYYY-MM-DD] [--no-money]');
  process.exit(1);
}
const apply = flag('--apply');
const operator = opt('--operator') ?? 'buyouts-migrate';
const root = resolve(import.meta.dirname, '..', '..', '..', '..');
const dataDir = join(root, 'data');
const today = new Date().toISOString().slice(0, 10);
const out = resolve(opt('--out') ?? join(dataDir, 'mvp-load', 'buyouts', today));
// the processor's list has no dates: its items are bought on the first day of the month of the file
const fileDate = opt('--rp-date') ?? /(\d{4}-\d{2}-\d{2})/.exec(resolve(rpPath))?.[1] ?? today;
const processorDate = `${fileDate.slice(0, 7)}-01`;

const envPath = (name: string): string => {
  const raw = process.env[name] ?? '';
  if (!raw) return '';
  const p = isAbsolute(raw) ? raw : resolve(root, raw);
  if (!existsSync(p)) {
    console.error(`${name}=${raw}: no such file (${p}); pass an absolute path`);
    process.exit(1);
  }
  return p;
};

const q = (v: unknown) => {
  const s = v === null || v === undefined ? '' : String(v);
  return /[;"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
function writeCsv(name: string, rows: Record<string, unknown>[]) {
  const cols = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  writeFileSync(join(out, `${name}.csv`), '\uFEFF' + [cols.join(';'), ...rows.map((r) => cols.map((c) => q(r[c])).join(';'))].join('\n') + '\n');
}

/** The advertising difference of the money comparison (`compareMoney` fills it; `summary.ads`). */
let adsBlock: Record<string, unknown> | null = null;

const stack = await connectOrg({ dataDir, org: ORG });
const facadeWith = (modules: Parameters<typeof openFacade>[0]['modules']) =>
  openFacade({ db: stack.db, orgId: stack.orgId, dataDir, payoutThresholdCents: 0, sources: stack.sources, modules });

try {
  // the ERP's own versions: no download of zero-erp, no registry items
  const own = facadeWith({ zeroSplitsFile: '', zeroBuyoutsFile: '', buyoutItems: () => Promise.resolve([]) });
  const registry = await readRegistry(resolve(registryPath));
  const processor = readProcessor(resolve(rpPath));
  const store = await readStoreInputs(own, processor.map((p) => p.isrc));
  // the versions of zero-erp (without the buyout list of D-320): the seller's share a part is compared with
  const zeroFile = envPath('ZERO_SPLITS_FILE');
  const zeroVersions = zeroFile
    ? await readZeroVersions(facadeWith({ zeroSplitsFile: zeroFile, zeroBuyoutsFile: '', buyoutItems: () => Promise.resolve([]) }), [
        ...store.versions.map((v) => v.isrc),
        ...registry.sales.map((x) => x.isrc),
        ...processor.map((p) => p.isrc),
      ])
    : [];
  if (!zeroFile) console.warn('ZERO_SPLITS_FILE is not set: a part is compared with the ERP share only');
  const plan = buildPlan({ ...store, ...registry, processor, processorDate, zeroVersions });
  mkdirSync(out, { recursive: true });
  for (const [name, rows] of Object.entries(plan.report)) writeCsv(name, rows);
  const summary: Record<string, unknown> = { date: today, org: stack.orgId, registryFile: registryPath, processorFile: rpPath, processorDate, apply, ...plan.summary };
  console.log(JSON.stringify(plan.summary, null, 2));

  if (apply) {
    const res = await applyPlan(stack.db, own.modules.buyouts, plan, operator);
    summary.applied = res;
    console.log(`applied: ${JSON.stringify(res)}`);
  } else if (!flag('--no-money')) {
    summary.money = await compareMoney(plan, processor, new Set(zeroVersions.map((v) => v.isrc)));
    summary.ads = adsBlock;
    if (flag('--publishing')) summary.publishing = await comparePublishing(plan);
  }
  writeFileSync(join(out, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
  console.log(`report: ${out}`);
} finally {
  await stack.close();
}

/** Σ per pseudonym and month (B, C) and per month (the label's share) of one `calculate()`. */
async function moneyOf(f: ReturnType<typeof facadeWith>) {
  const m = f.modules;
  const ops = await m.settlements.allOperations();
  const calc = await calculate({ db: stack.db, owners: m.owners, splits: m.splits, labels: m.labels, sources: m.sources, publishing: m.publishing, ads: m.ads, buyouts: m.buyouts }, ops.flatMap((o) => [o.documentId, o.paymentProofId].filter((x): x is string => !!x)));
  const byArtistMonth = new Map<string, { b: Decimal; c: Decimal }>();
  const byArtistIsrc = new Map<string, Decimal>();
  const label = new Map<string, { ours: Decimal; c: Decimal; a: Decimal }>();
  const nick = new Map<string, string>();
  for (const u of calc.units) {
    const month = u.reportingMonth.slice(0, 7);
    const l = label.get(month) ?? { ours: new Decimal(0), c: new Decimal(0), a: new Decimal(0) };
    l.a = l.a.add(u.net);
    if (u.labelShareCategory === 'ours') l.ours = l.ours.add(u.labelShare);
    else l.c = l.c.add(u.labelShare);
    label.set(month, l);
    for (const x of u.allocations) {
      const art = calc.artistIndex.get(x.artistId);
      const id = art?.id ?? x.artistId;
      nick.set(id, art?.pseudonym ?? id);
      const k = `${id}|${month}`;
      const r = byArtistMonth.get(k) ?? { b: new Decimal(0), c: new Decimal(0) };
      if (x.category === 'B') r.b = r.b.add(x.amount);
      else r.c = r.c.add(x.amount);
      byArtistMonth.set(k, r);
      const ki = `${id}|${u.isrc}|${month}`;
      byArtistIsrc.set(ki, (byArtistIsrc.get(ki) ?? new Decimal(0)).add(x.amount));
    }
  }
  // per pseudonym × allocation kind (row, top, artist_pool, artist_share, label_share): where a difference comes from
  const byArtistKind = new Map<string, Decimal>();
  for (const u of calc.units)
    for (const x of u.allocations) {
      const k = `${calc.artistIndex.get(x.artistId)?.id ?? x.artistId}|${x.kind}`;
      byArtistKind.set(k, (byArtistKind.get(k) ?? new Decimal(0)).add(x.amount));
    }
  // the advertising (D-155…D-157, C3 of the buyouts SPEC): per pseudonym its parts and what is charged (the positions
  // the balance takes off payable, `calc.adPositions`), and the totals of the expenses
  const ads = { amount: new Decimal(0), recovered: new Decimal(0), unrecovered: new Decimal(0), byArtist: new Map<string, { part: Decimal; charged: Decimal }>() };
  for (const r of calc.ads) {
    ads.amount = ads.amount.add(r.amount);
    ads.unrecovered = ads.unrecovered.add(r.unrecovered);
    for (const p of r.parts) {
      const a = ads.byArtist.get(p.artistId) ?? { part: new Decimal(0), charged: new Decimal(0) };
      a.part = a.part.add(p.amount);
      ads.byArtist.set(p.artistId, a);
      nick.set(p.artistId, calc.artistIndex.get(p.artistId)?.pseudonym ?? nick.get(p.artistId) ?? p.artistId);
    }
  }
  for (const list of calc.adPositions.values())
    for (const p of list) {
      const id = p.artistId ?? '';
      const a = ads.byArtist.get(id) ?? { part: new Decimal(0), charged: new Decimal(0) };
      a.charged = a.charged.add(p.amount);
      ads.byArtist.set(id, a);
      ads.recovered = ads.recovered.add(p.amount);
    }
  return { byArtistMonth, byArtistIsrc, byArtistKind, label, nick, ads };
}

async function compareMoney(plan: Plan, processor: { isrc: string; artistId: string }[], zeroIsrcs: ReadonlySet<string>) {
  const zeroSplits = envPath('ZERO_SPLITS_FILE');
  const zeroBuyouts = envPath('ZERO_BUYOUTS_FILE');
  if (!zeroSplits) console.warn('ZERO_SPLITS_FILE is not set: both worlds read the ERP versions, and ZERO_BUYOUTS_FILE does not act (D-320)');
  const items: ActiveBuyoutItem[] = planActiveItems(plan);
  const t0 = Date.now();
  const cur = await moneyOf(facadeWith({ zeroSplitsFile: zeroSplits, zeroBuyoutsFile: zeroBuyouts, buyoutItems: () => Promise.resolve([]) }));
  console.log(`current calculate(): ${Math.round((Date.now() - t0) / 1000)} s`);
  const t1 = Date.now();
  const nwFacade = facadeWith({ zeroSplitsFile: zeroSplits, zeroBuyoutsFile: '', buyoutItems: () => Promise.resolve(items) });
  const nw = await moneyOf(nwFacade);
  console.log(`transfer calculate(): ${Math.round((Date.now() - t1) / 1000)} s`);

  const ZERO = new Decimal(0);
  const nick = (id: string) => nw.nick.get(id) ?? cur.nick.get(id) ?? id;
  const rows: Record<string, unknown>[] = [];
  const perArtist = new Map<string, { before: Decimal; after: Decimal }>();
  const perMonth = new Map<string, { before: Decimal; after: Decimal; abs: Decimal }>();
  // the totals from the unrounded amounts (the csv rows are rounded to cents)
  let sumDiff = ZERO;
  let sumAbs = ZERO;
  for (const k of new Set([...cur.byArtistMonth.keys(), ...nw.byArtistMonth.keys()])) {
    const a = cur.byArtistMonth.get(k) ?? { b: ZERO, c: ZERO };
    const b = nw.byArtistMonth.get(k) ?? { b: ZERO, c: ZERO };
    const before = a.b.add(a.c);
    const after = b.b.add(b.c);
    const [id, month] = k.split('|') as [string, string];
    const pa = perArtist.get(id) ?? { before: ZERO, after: ZERO };
    perArtist.set(id, { before: pa.before.add(before), after: pa.after.add(after) });
    const pm = perMonth.get(month) ?? { before: ZERO, after: ZERO, abs: ZERO };
    perMonth.set(month, { before: pm.before.add(before), after: pm.after.add(after), abs: pm.abs.add(after.sub(before).abs()) });
    sumDiff = sumDiff.add(after.sub(before));
    sumAbs = sumAbs.add(after.sub(before).abs());
    if (!before.eq(after) || !a.b.eq(b.b))
      rows.push({ pseudonym: nick(id), artist_id: id, month, before_B: a.b.toFixed(2), before_C: a.c.toFixed(2), after_B: b.b.toFixed(2), after_C: b.c.toFixed(2), diff: after.sub(before).toFixed(2) });
  }
  rows.sort((x, y) => new Decimal(String(y.diff)).abs().cmp(new Decimal(String(x.diff)).abs()));
  writeCsv('money_by_pseudonym_month', rows);
  const artists = [...perArtist]
    .map(([id, v]) => ({ pseudonym: nick(id), artist_id: id, before: v.before.toFixed(2), after: v.after.toFixed(2), diff: v.after.sub(v.before).toFixed(2) }))
    .filter((r) => r.diff !== '0.00')
    .sort((x, y) => new Decimal(y.diff).abs().cmp(new Decimal(x.diff).abs()));
  writeCsv('money_by_pseudonym', artists);
  // per pseudonym × allocation kind: which step of the layers the difference is in
  const kinds = [...new Set([...cur.byArtistKind.keys(), ...nw.byArtistKind.keys()])]
    .map((k) => {
      const [id, kind] = k.split('|') as [string, string];
      const before = cur.byArtistKind.get(k) ?? ZERO;
      const after = nw.byArtistKind.get(k) ?? ZERO;
      return { pseudonym: nick(id), artist_id: id, kind, before: before.toFixed(2), after: after.toFixed(2), diff: after.sub(before) };
    })
    .filter((r) => !r.diff.isZero())
    .sort((x, y) => y.diff.abs().cmp(x.diff.abs()));
  writeCsv('money_by_pseudonym_kind', kinds.map((r) => ({ ...r, diff: r.diff.toFixed(2) })));
  const kindTotals = new Map<string, Decimal>();
  for (const r of kinds) kindTotals.set(r.kind, (kindTotals.get(r.kind) ?? ZERO).add(r.diff));
  // the advertising: what an expense charges per pseudonym today against after the transfer (C3: a bought part falls
  // to the unrecovered part the label bears)
  const adRows = [...new Set([...cur.ads.byArtist.keys(), ...nw.ads.byArtist.keys()])]
    .map((id) => {
      const a = cur.ads.byArtist.get(id) ?? { part: ZERO, charged: ZERO };
      const b = nw.ads.byArtist.get(id) ?? { part: ZERO, charged: ZERO };
      return { pseudonym: id === '' ? '(no pseudonym)' : nick(id), artist_id: id, part_before: a.part.toFixed(2), part_after: b.part.toFixed(2), charged_before: a.charged.toFixed(2), charged_after: b.charged.toFixed(2), part_diff: b.part.sub(a.part), charged_diff: b.charged.sub(a.charged) };
    })
    .filter((r) => !r.part_diff.isZero() || !r.charged_diff.isZero())
    .sort((x, y) => y.charged_diff.abs().cmp(x.charged_diff.abs()) || y.part_diff.abs().cmp(x.part_diff.abs()));
  writeCsv('ads_diff_by_pseudonym', adRows.map((r) => ({ ...r, part_diff: r.part_diff.toFixed(2), charged_diff: r.charged_diff.toFixed(2) })));
  adsBlock = {
    note: 'charged = the positions an expense takes off payable (calc.adPositions); unrecovered = the label bears it; part = the share of the expense by the split read',
    expenses_before: cur.ads.amount.toFixed(2),
    expenses_after: nw.ads.amount.toFixed(2),
    charged_before: cur.ads.recovered.toFixed(2),
    charged_after: nw.ads.recovered.toFixed(2),
    charged_diff: nw.ads.recovered.sub(cur.ads.recovered).toFixed(2),
    unrecovered_before: cur.ads.unrecovered.toFixed(2),
    unrecovered_after: nw.ads.unrecovered.toFixed(2),
    unrecovered_diff: nw.ads.unrecovered.sub(cur.ads.unrecovered).toFixed(2),
    pseudonyms_changed: adRows.length,
    top: adRows.slice(0, 20).map((r) => `${r.pseudonym} charged ${r.charged_diff.toFixed(2)} (part ${r.part_diff.toFixed(2)})`),
  };
  const months = [...new Set([...perMonth.keys(), ...cur.label.keys(), ...nw.label.keys()])].sort().map((m) => {
    const p = perMonth.get(m) ?? { before: ZERO, after: ZERO, abs: ZERO };
    const lb = cur.label.get(m) ?? { ours: ZERO, c: ZERO, a: ZERO };
    const la = nw.label.get(m) ?? { ours: ZERO, c: ZERO, a: ZERO };
    return {
      month: m,
      A_before: lb.a.toFixed(2),
      A_after: la.a.toFixed(2),
      artists_before: p.before.toFixed(2),
      artists_after: p.after.toFixed(2),
      artists_diff: p.after.sub(p.before).toFixed(2),
      artists_abs_diff: p.abs.toFixed(2),
      ours_before: lb.ours.toFixed(2),
      ours_after: la.ours.toFixed(2),
      ours_diff: la.ours.sub(lb.ours).toFixed(2),
      label_c_diff: la.c.sub(lb.c).toFixed(2),
    };
  });
  writeCsv('money_by_month', months);
  // per pseudonym × ISRC, and per item class split at the month the buyout was read from (D-324: every item starts in
  // 1970, so the split shows what the months before the buyout month give and what the later ones give)
  const itemOf = new Map<string, Plan['items'][number]>();
  for (const i of plan.items) if (!itemOf.has(`${i.artistId}|${i.isrc}`) || i.readFrom < (itemOf.get(`${i.artistId}|${i.isrc}`) as Plan['items'][number]).readFrom) itemOf.set(`${i.artistId}|${i.isrc}`, i);
  const pairDiff = new Map<string, Decimal>();
  const byClass = new Map<string, { beforeStart: Decimal; fromStart: Decimal; pairs: Set<string> }>();
  for (const k of new Set([...cur.byArtistIsrc.keys(), ...nw.byArtistIsrc.keys()])) {
    const d = (nw.byArtistIsrc.get(k) ?? ZERO).sub(cur.byArtistIsrc.get(k) ?? ZERO);
    if (d.isZero()) continue;
    const [id, isrc, month] = k.split('|') as [string, string, string];
    pairDiff.set(`${id}|${isrc}`, (pairDiff.get(`${id}|${isrc}`) ?? ZERO).add(d));
    const it = itemOf.get(`${id}|${isrc}`);
    const cls = it?.cls ?? '(no item of this pseudonym on the ISRC)';
    const c = byClass.get(cls) ?? { beforeStart: ZERO, fromStart: ZERO, pairs: new Set<string>() };
    if (it && month < it.readFrom.slice(0, 7)) c.beforeStart = c.beforeStart.add(d);
    else c.fromStart = c.fromStart.add(d);
    c.pairs.add(`${id}|${isrc}`);
    byClass.set(cls, c);
  }
  const pairs = [...pairDiff]
    .map(([k, diff]) => {
      const [id, isrc] = k.split('|') as [string, string];
      return { pseudonym: nick(id), artist_id: id, isrc, diff };
    })
    .sort((x, y) => y.diff.abs().cmp(x.diff.abs()));
  writeCsv(
    'money_by_pseudonym_isrc',
    pairs.map((r) => ({ ...r, diff: r.diff.toFixed(2), item_class: itemOf.get(`${r.artist_id}|${r.isrc}`)?.cls ?? '', item_start: itemOf.get(`${r.artist_id}|${r.isrc}`)?.startDate ?? '', item_read_from: itemOf.get(`${r.artist_id}|${r.isrc}`)?.readFrom ?? '' })),
  );
  const classes = [...byClass].map(([cls, v]) => ({ class: cls, pairs: v.pairs.size, before_buyout_month: v.beforeStart.toFixed(2), from_buyout_month: v.fromStart.toFixed(2) }));
  writeCsv('money_by_item_class', classes);
  // the cause of each pair's difference against today (today = ZERO_BUYOUTS_FILE: the processor's list drops the
  // seller's row on the ISRCs of the zero-erp download only)
  const index0 = await nwFacade.modules.owners.artistIndex();
  const inList = new Set(processor.map((p) => `${index0.get(p.artistId)?.id ?? p.artistId}|${p.isrc}`));
  const itemsOfPair = new Map<string, Plan['items']>();
  for (const i of plan.items) itemsOfPair.set(`${i.artistId}|${i.isrc}`, [...(itemsOfPair.get(`${i.artistId}|${i.isrc}`) ?? []), i]);
  const causeOf = (id: string, isrc: string): string => {
    const its = itemsOfPair.get(`${id}|${isrc}`) ?? [];
    const listed = inList.has(`${id}|${isrc}`);
    const where = zeroIsrcs.has(isrc) ? 'zero-erp ISRC' : 'ERP-own ISRC';
    if (its.length === 0) return listed ? `list pair without an item (report only), ${where}` : 'no item of this pseudonym on the ISRC (co-authors, pools)';
    if (its.some((i) => i.cls === 'processor_from_start')) return `processor item, ${where}`;
    if (its.some((i) => i.boughtPoints !== null)) return `part left (${listed ? 'in the list' : 'not in the list'}), ${where}`;
    const ruled = its.some((i) => i.wholeBy) ? ' (a part made whole)' : '';
    return `whole item${ruled}, pair ${listed ? 'in the list' : 'not in the list'}, ${where}`;
  };
  const byCause = new Map<string, { diff: Decimal; pairs: number; nicks: Map<string, Decimal> }>();
  for (const r of pairs) {
    const k = causeOf(r.artist_id, r.isrc);
    const c = byCause.get(k) ?? { diff: ZERO, pairs: 0, nicks: new Map<string, Decimal>() };
    c.diff = c.diff.add(r.diff);
    c.pairs++;
    c.nicks.set(r.pseudonym, (c.nicks.get(r.pseudonym) ?? ZERO).add(r.diff));
    byCause.set(k, c);
  }
  const causes = [...byCause]
    .map(([cause, c]) => ({
      cause,
      diff: c.diff.toFixed(2),
      pairs: c.pairs,
      top: [...c.nicks].sort((x, y) => y[1].abs().cmp(x[1].abs())).slice(0, 8).map(([n, d]) => `${n} ${d.toFixed(2)}`).join('; '),
    }))
    .sort((x, y) => new Decimal(y.diff).abs().cmp(new Decimal(x.diff).abs()));
  writeCsv('money_by_cause', causes);
  // a part bought on an ISRC whose versions are the ERP's own: those versions hold the share after the fall already
  const partial = plan.items.filter((i) => i.boughtPoints !== null);
  const partialIsrcs = [...new Set(partial.map((i) => i.isrc))];
  const listed = partialIsrcs.length > 0 ? await nwFacade.modules.splits.listSplits({ isrcs: partialIsrcs }) : [];
  const ownIsrcs = new Set(listed.filter((v) => v.origin !== 'zero').map((v) => v.isrc));
  const onOwn = partial.filter((i) => ownIsrcs.has(i.isrc));
  writeCsv('partial_items_on_erp_versions', onOwn.map((i) => ({ isrc: i.isrc, artist_id: i.artistId, bought_points: i.boughtPoints, start_date: i.startDate, read_from: i.readFrom, class: i.cls })));
  const oursDiff = [...new Set([...cur.label.keys(), ...nw.label.keys()])].reduce((s, m) => s.add((nw.label.get(m)?.ours ?? ZERO).sub(cur.label.get(m)?.ours ?? ZERO)), ZERO);
  // a part was measured against the ERP share before the fall (at the month it was read from), but the buyout layer takes it
  // off the zero-erp share
  const index = await nwFacade.modules.owners.artistIndex();
  const canon = (id: string) => index.get(id)?.id ?? id;
  const baseDiffers = partial.flatMap((i) => {
    if (i.erpShareBefore === null || i.erpShareBefore === undefined) return [];
    const start = `${i.readFrom.slice(0, 7)}-01`;
    const v = listed.find((x) => x.isrc === i.isrc && x.origin === 'zero' && x.validFrom <= start && (x.validTo === null || x.validTo > start));
    if (!v) return [];
    const zeroShare = v.shares.filter((x) => canon(x.artistId) === i.artistId).reduce((t, x) => t.add(new Decimal(x.percent)), ZERO);
    if (zeroShare.eq(i.erpShareBefore)) return [];
    const bought = new Decimal(i.boughtPoints as string);
    return [{
      isrc: i.isrc,
      pseudonym: nick(i.artistId),
      artist_id: i.artistId,
      start_date: i.startDate,
      read_from: i.readFrom,
      bought_points: i.boughtPoints,
      erp_share_before: i.erpShareBefore,
      zero_share_at_start: zeroShare.toFixed(),
      left_in_erp: new Decimal(i.erpShareBefore).sub(bought).toFixed(),
      left_by_overlay: Decimal.max(ZERO, zeroShare.sub(bought)).toFixed(),
      money_diff_of_pair: (pairDiff.get(`${i.artistId}|${i.isrc}`) ?? ZERO).toFixed(2),
    }];
  });
  writeCsv('partial_base_differs', baseDiffers);
  const res = {
    note: 'by_cause: the causes sum to artists_total_diff up to the cent rounding of the pair rows',
    zeroSplitsFile: zeroSplits || null,
    zeroBuyoutsFile: zeroBuyouts || null,
    items: items.length,
    artists_total_diff: sumDiff.toFixed(2),
    artists_abs_diff: sumAbs.toFixed(2),
    ours_total_diff: oursDiff.toFixed(2),
    pseudonyms_changed: artists.length,
    pseudonym_months_changed: rows.length,
    by_kind: Object.fromEntries([...kindTotals].map(([k, v]) => [k, v.toFixed(2)])),
    by_item_class: classes,
    by_cause: causes,
    top10: artists.slice(0, 10),
    months_changed: months.filter((m) => m.artists_abs_diff !== '0.00').map((m) => ({ month: m.month, artists_diff: m.artists_diff, abs: m.artists_abs_diff, ours_diff: m.ours_diff })),
    partial_items_on_erp_versions: onOwn.length,
    partial_base_differs: baseDiffers.length,
  };
  console.log(JSON.stringify(res, null, 2));
  return res;
}

/** Σ of the publishing per pseudonym (`owner:<id>` for the owner's own lines) and the label's part. */
function publishingOf(calc: Awaited<ReturnType<typeof calculate>>) {
  const by = new Map<string, Decimal>();
  let label = new Decimal(0);
  for (const p of calc.publishing) {
    const k = p.artistId ?? `owner:${p.ownerId ?? '-'}`;
    by.set(k, (by.get(k) ?? new Decimal(0)).add(p.authorAmount));
    label = label.add(p.labelAmount);
  }
  return { by, label };
}

/**
 * The publishing money: the facade's source against one built over the module's splits (both signed since section C), in one
 * world (one facade): only `m.publishing` differs. `world`: today (`ZERO_BUYOUTS_FILE`, the store's items) or after
 * `--apply` (the items in memory, no `ZERO_BUYOUTS_FILE`).
 */
async function comparePublishing(plan: Plan) {
  const zeroSplits = envPath('ZERO_SPLITS_FILE');
  const zeroBuyouts = envPath('ZERO_BUYOUTS_FILE');
  const ZERO = new Decimal(0);
  let index: Awaited<ReturnType<ReturnType<typeof facadeWith>['modules']['owners']['artistIndex']>> = new Map();
  const nick = (k: string) => (k.startsWith('owner:') ? k : (index.get(k)?.pseudonym ?? k));
  const after = new Map<string, ReturnType<typeof publishingOf>>();
  const one = async (name: string, f: ReturnType<typeof facadeWith>) => {
    const m = f.modules;
    const run = async (publishing: typeof m.publishing) =>
      publishingOf(await calculate({ db: stack.db, owners: m.owners, splits: m.splits, labels: m.labels, sources: m.sources, publishing, ads: m.ads, buyouts: m.buyouts }));
    const t0 = Date.now();
    const nw = await run(m.publishing);
    const old = await run(pubV2Source(stack.db, { pubv2: m.pubv2, links: m.links, owners: m.owners, splits: m.splits }));
    console.log(`publishing ${name}: ${Math.round((Date.now() - t0) / 1000)} s`);
    index = await m.owners.artistIndex();
    after.set(name, nw);
    const rows = [...new Set([...nw.by.keys(), ...old.by.keys()])]
      .map((k) => ({ pseudonym: nick(k), key: k, old: (old.by.get(k) ?? ZERO).toFixed(2), new: (nw.by.get(k) ?? ZERO).toFixed(2), diff: (nw.by.get(k) ?? ZERO).sub(old.by.get(k) ?? ZERO) }))
      .filter((r) => !r.diff.isZero())
      .sort((x, y) => y.diff.abs().cmp(x.diff.abs()));
    writeCsv(`publishing_diff_${name}`, rows.map((r) => ({ ...r, diff: r.diff.toFixed(2) })));
    const total = rows.reduce((t, r) => t.add(r.diff), ZERO);
    return {
      pseudonyms_changed: rows.length,
      artists_total_diff: total.toFixed(2),
      artists_abs_diff: rows.reduce((t, r) => t.add(r.diff.abs()), ZERO).toFixed(2),
      label_diff: nw.label.sub(old.label).toFixed(2),
      top: rows.slice(0, 15).map((r) => `${r.pseudonym} ${r.diff.toFixed(2)}`),
    };
  };
  const res = {
    note: 'today: by construction 0 (both sources read the signed splits since section C of the buyouts SPEC); after_apply: the old source against the new one with the items of the transfer',
    // the live store has no items (and no schema `buyouts` before the owner's migration): none, as the store would give
    today: await one('today', facadeWith({ zeroSplitsFile: zeroSplits, zeroBuyoutsFile: zeroBuyouts, buyoutItems: () => Promise.resolve([]) })),
    after_apply: await one('after_apply', facadeWith({ zeroSplitsFile: zeroSplits, zeroBuyoutsFile: '', buyoutItems: () => Promise.resolve(planActiveItems(plan)) })),
  };
  // what the owner sees at --apply: today's publishing (the new code) against the new code after --apply
  const t = after.get('today') as ReturnType<typeof publishingOf>;
  const a = after.get('after_apply') as ReturnType<typeof publishingOf>;
  const cross = [...new Set([...t.by.keys(), ...a.by.keys()])]
    .map((k) => ({ pseudonym: nick(k), key: k, today: (t.by.get(k) ?? ZERO).toFixed(2), after_apply: (a.by.get(k) ?? ZERO).toFixed(2), diff: (a.by.get(k) ?? ZERO).sub(t.by.get(k) ?? ZERO) }))
    .filter((r) => !r.diff.isZero())
    .sort((x, y) => y.diff.abs().cmp(x.diff.abs()));
  writeCsv('publishing_diff_today_to_after_apply', cross.map((r) => ({ ...r, diff: r.diff.toFixed(2) })));
  const out = {
    ...res,
    today_to_after_apply: {
      pseudonyms_changed: cross.length,
      artists_total_diff: cross.reduce((x, r) => x.add(r.diff), ZERO).toFixed(2),
      label_diff: a.label.sub(t.label).toFixed(2),
      top: cross.slice(0, 15).map((r) => `${r.pseudonym} ${r.diff.toFixed(2)}`),
    },
  };
  console.log(JSON.stringify(out, null, 2));
  return out;
}
