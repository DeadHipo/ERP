/**
 * D-295: the reconciliation of every pseudonym with the Main workbook, the base table (stage 1 of
 * `docs/идеи/сверка_с_main/spec_оркестратора.md`). Read-only: one `calculate()`, the operations, and the rows of Main
 * (`<MVP_LOAD_DIR>/main/cash_rows.json`, `nicknames.json`) with the totals of its sheet FINANCE (`finance.json`).
 *
 * Per pseudonym, by component (the sign of a difference is ERP − Main, as it moves the balance of the pseudonym):
 * - royalties: ERP master (confirmed + waiting) by report month, against Main Income other than Publishing, less the
 *   carve rows of Main whose participation exists in the ERP (the ERP nets them in the split);
 * - publishing: ERP publishing on the pseudonym (confirmed + waiting) + its credits, against Main Income / Publishing;
 * - expense: the Main Expense rows against the operations loaded from them (`mvp:main:<row>`), row by row;
 * - ads: ERP advertising charged, against Σ Ads (posted) of FINANCE.
 *
 *   MVP_LOAD_DIR=data/mvp-load-2026-11-24 npx tsx packages/backend/scripts/reconcile/main-by-nick.ts --out data/mvp-load/reconcile-main/<date>
 *
 * Writes `<out>/base.json` (everything) and `<out>/base.csv` (one line per pseudonym). Pseudonyms and ids only.
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { ownerBalance, ownerIndex } from '../../src/facade/balance';
import { normalizeName } from '../../src/shared/identifiers';
import { addTo, arg, bootstrap, calculateAll, D, money, MVP, readJson, ROOT, ZERO, type Decimal } from '../mvp/compare-common';

interface Nick { nickname: string; status: string; artistId?: string }
interface Row {
  rowNo: number; comment: string; reportMonth: string | null; date: string; nickname: string; category: string;
  amount: string; side: 'income' | 'expense'; load: string; why?: string; role?: string; nicknameStatus?: string;
}
const out = resolve(ROOT, arg('out') ?? 'data/mvp-load/reconcile-main/latest');
const nicks = readJson<Record<string, Nick>>(join(MVP, 'main', 'nicknames.json'));
const rows = readJson<Row[]>(join(MVP, 'main', 'cash_rows.json'));
const overridesPath = join(MVP, 'main', 'nick_overrides.json');
const overrides: Record<string, { artistId: string; why: string }> = existsSync(overridesPath) ? readJson(overridesPath) : {};
const finance = readJson<Record<string, { income: number; expense: number; ads: number; balance: number }>>(join(out, 'finance.json'));

const b = await bootstrap();
try {
  const { calc, ops } = await calculateAll(b);
  const canon = (id: string) => calc.artistIndex.get(id)?.id ?? id;
  const T = D('1');
  // Main is the workbook of one label: only the book of that label is compared (`--label`, default 0to8)
  const labelName = arg('label') ?? '0to8';
  const label = (await b.f.modules.labels.listLabels()).find((l) => l.name === labelName);
  if (!label) throw new Error(`No label ${labelName}`);
  const inBook = (labelId: string | null | undefined) => labelId === label.id;

  // ---- the ERP side, per pseudonym
  interface Erp {
    master: Map<string, { B: Decimal; C: Decimal; net: Decimal }>; pubB: Decimal; pubC: Decimal; byKind: Map<string, Decimal>; ads: Decimal;
    position: Decimal | null; waitingReasons: Map<string, Decimal>;
  }
  const erp = new Map<string, Erp>();
  const erpOf = (id: string) => {
    let e = erp.get(id);
    if (!e) erp.set(id, (e = { master: new Map(), pubB: ZERO, pubC: ZERO, byKind: new Map(), ads: ZERO, position: null, waitingReasons: new Map() }));
    return e;
  };
  for (const u of calc.units) {
    if (!inBook(u.bookLabelId)) continue;
    const seen = new Set<string>();
    for (const a of u.allocations) {
      if (!a.artistId) continue;
      const e = erpOf(canon(a.artistId));
      const m = e.master.get(u.reportingMonth) ?? { B: ZERO, C: ZERO, net: ZERO };
      // the net of the units the pseudonym has a part of: the base of its implied share
      if (!seen.has(canon(a.artistId))) {
        seen.add(canon(a.artistId));
        m.net = m.net.add(u.net);
      }
      if (a.category === 'B') m.B = m.B.add(a.amount);
      else {
        m.C = m.C.add(a.amount);
        addTo(e.waitingReasons, String(a.reason), a.amount);
      }
      e.master.set(u.reportingMonth, m);
    }
  }
  for (const p of calc.publishing) {
    if (!p.ownerId || !p.artistId || !inBook(p.labelId)) continue;
    const e = erpOf(canon(p.artistId));
    if (p.category === 'B') e.pubB = e.pubB.add(p.authorAmount);
    else e.pubC = e.pubC.add(p.authorAmount);
  }
  // D-345: a row of Main may carry several operations (its parts `mvp:main:<row>:<n>`) and a review row is marked
  // `mvp:main:review:<row>`: every one counts for its row
  const opByRow = new Map<number, (typeof ops)[number][]>();
  const opsOfOwner = new Map<string, typeof ops>();
  for (const o of ops) {
    if (!o.active) continue;
    if (o.ownerId) opsOfOwner.set(o.ownerId, [...(opsOfOwner.get(o.ownerId) ?? []), o]);
    const m = /^mvp:main:(?:review:)?(\d+)/.exec(o.comment ?? '');
    if (m) opByRow.set(Number(m[1]), [...(opByRow.get(Number(m[1])) ?? []), o]);
    // the closing of a buyout (D-335, D-350) is the seller's master money of the closed history: its own bucket
    const closing = o.kind === 'adjustment' && (o.externalRef ?? '').startsWith('buyout-closing:');
    // advertising of Main loaded as deductions (D-351) and the levelling with Main (D-406, credits too) belongs to the ads column; a credit of the master book is not
    // publishing; a signed ASCAP adjustment is publishing
    const ref = o.externalRef ?? '';
    const kind = closing ? 'buyoutClosing' : !inBook(o.labelId) ? 'otherBook'
      : (o.kind === 'deduction' || o.kind === 'credit') && ref.startsWith('main-ads:') ? 'adsDeduction'
      // a debt moved to the publishing (`move-debt-to-publishing.ts`): Main enters it as an Income / Royalties row, the
      // ERP as an adjustment of the master (counted with the royalties) and a non-cash advance (no expense of Main)
      : ref.startsWith('main-row:') && ref.endsWith(':publishing') ? 'debtMoved'
      : o.kind === 'credit' && o.area === 'master' || (ref.startsWith('main-row:') && ref.endsWith(':master')) ? 'creditMaster'
      : o.kind === 'adjustment' && ref.startsWith('ascap-') ? 'pubAdjustment' : o.kind;
    if (o.artistId) addTo(erpOf(canon(o.artistId)).byKind, kind, D(o.amountCents).div(100));
  }
  // the advertising and the position of each pseudonym, from the balance of its owner (one per owner)
  const oIndex = ownerIndex(calc);
  const owners = new Set([...calc.artistIndex.values()].flatMap((a) => (a.ownerId ? [a.ownerId] : [])));
  for (const ownerId of owners) {
    const bal = ownerBalance(calc, ownerId, opsOfOwner.get(ownerId) ?? [], {}, oIndex.get(ownerId) ?? {}, { labelId: label.id });
    for (const a of bal.artists) erpOf(a.artistId).position = a.position;
    for (const ad of bal.ads) if (ad.artistId) erpOf(canon(ad.artistId)).ads = erpOf(canon(ad.artistId)).ads.add(ad.amount);
  }

  // ---- the Main side, per nickname, then per pseudonym
  interface Main {
    nicknames: Set<string>; income: Map<string, Decimal>; publishing: Decimal; carveNetted: Map<string, Decimal>;
    expenseLoaded: Decimal; expenseNotLoaded: { rowNo: number; category: string; amount: string; why: string }[];
    expenseAmountDiffers: { rowNo: number; main: string; erp: string }[]; wrongNick: { rowNo: number; amount: string; erpArtist: string | null }[];
    financeIncome: Decimal; financeExpense: Decimal; ads: Decimal; financeBalance: Decimal; rowsIncome: Decimal; rowsExpense: Decimal;
  }
  const newMain = (): Main => ({
    nicknames: new Set(), income: new Map(), publishing: ZERO, carveNetted: new Map(), expenseLoaded: ZERO, expenseNotLoaded: [],
    expenseAmountDiffers: [], wrongNick: [], financeIncome: ZERO, financeExpense: ZERO, ads: ZERO, financeBalance: ZERO, rowsIncome: ZERO, rowsExpense: ZERO,
  });
  const main = new Map<string, Main>(); // key: pseudonym id, or `nick:<nickname>` for a nickname without one
  const keyOf = (nickname: string) => {
    // the reconciliation's decision «this nickname is this pseudonym» (`nick_overrides.json`) comes first
    const forced = overrides[nickname];
    if (forced) return canon(forced.artistId);
    const n = nicks[nickname];
    return n?.status === 'matched' && n.artistId ? canon(n.artistId) : `nick:${nickname}`;
  };
  const mainOf = (nickname: string) => {
    const k = keyOf(nickname);
    let m = main.get(k);
    if (!m) main.set(k, (m = newMain()));
    m.nicknames.add(nickname);
    return m;
  };
  for (const r of rows) {
    const m = mainOf(r.nickname);
    const amount = D(r.amount);
    if (r.side === 'income') {
      m.rowsIncome = m.rowsIncome.add(amount);
      if (r.category === 'Publishing') m.publishing = m.publishing.add(amount);
      else addTo(m.income, r.reportMonth ?? 'none', amount);
      continue;
    }
    m.rowsExpense = m.rowsExpense.add(amount);
    if (r.category === 'Advertising') continue; // the ads of Main are the column of FINANCE, not these rows
    const rowOps = opByRow.get(r.rowNo);
    const op = rowOps?.[0];
    if (rowOps && op) {
      m.expenseLoaded = m.expenseLoaded.add(amount);
      const loaded = rowOps.reduce((t, x) => t.add(D(x.amountCents).div(100)), ZERO);
      if (loaded.sub(amount).abs().gt('0.005')) m.expenseAmountDiffers.push({ rowNo: r.rowNo, main: money(amount), erp: money(loaded) });
      const k = keyOf(r.nickname);
      if (!k.startsWith('nick:') && (op.artistId ? canon(op.artistId) : null) !== k) m.wrongNick.push({ rowNo: r.rowNo, amount: money(amount), erpArtist: op.artistId ?? null });
    } else if (r.load === 'carve_pair') {
      // the participation exists in the ERP: the split already gives the artist the net of this row
      addTo(m.carveNetted, r.reportMonth ?? 'none', amount);
    } else if (!amount.isZero()) {
      m.expenseNotLoaded.push({ rowNo: r.rowNo, category: r.category, amount: money(amount), why: r.nicknameStatus === 'ambiguous' ? 'ambiguous nickname' : r.nicknameStatus === 'unmatched' ? 'nickname not in the registry' : `${r.load}${r.why ? `: ${r.why}` : ''}` });
    }
  }
  const financeSeen = new Set<string>();
  // the FINANCE sheet writes ß as SS («SSINO» is the nickname ßino)
  const financeKey = (n: string) => normalizeName(n).replace(/ß/g, 'ss');
  const financeByNorm = new Map(Object.entries(finance).map(([k, v]) => [financeKey(k), { name: k, ...v }]));
  for (const [key, m] of main)
    for (const n of m.nicknames) {
      const f = financeByNorm.get(financeKey(n));
      if (!f || financeSeen.has(`${key}|${f.name}`)) continue;
      financeSeen.add(`${key}|${f.name}`);
      m.financeIncome = m.financeIncome.add(f.income);
      m.financeExpense = m.financeExpense.add(f.expense);
      m.ads = m.ads.add(f.ads);
      m.financeBalance = m.financeBalance.add(f.balance);
    }

  // ---- the table
  const sumMap = (m: Map<string, Decimal>) => [...m.values()].reduce((a, x) => a.add(x), ZERO);
  const keys = new Set([...main.keys(), ...[...erp.keys()].filter((k) => !main.has(k))]);
  const monthRows: string[] = [];
  const lines = [...keys].map((key) => {
    const m = main.get(key) ?? newMain();
    const e = key.startsWith('nick:') ? undefined : erp.get(key);
    const a = key.startsWith('nick:') ? undefined : calc.artistIndex.get(key);
    const months = new Set([...(e ? e.master.keys() : []), ...m.income.keys(), ...m.carveNetted.keys()]);
    const byMonth = [...months].sort().map((month) => {
      const em = e?.master.get(month) ?? { B: ZERO, C: ZERO, net: ZERO };
      const mainNet = (m.income.get(month) ?? ZERO).sub(m.carveNetted.get(month) ?? ZERO);
      return { month, main: mainNet, erpB: em.B, erpC: em.C, net: em.net, diff: em.B.add(em.C).sub(mainNet) };
    });
    for (const x of byMonth)
      monthRows.push([key, a?.pseudonym ?? [...m.nicknames].sort().join(' / '), x.month, money(x.main), money(x.erpB), money(x.erpC), money(x.diff)].join(';'));
    const erpMaster = byMonth.reduce((s, x) => s.add(x.erpB).add(x.erpC), ZERO);
    const mainRoyalties = sumMap(m.income).sub(sumMap(m.carveNetted));
    const credits = (e?.byKind.get('credit') ?? ZERO).neg(); // a credit is stored with a negative amount
    const erpPublishing = (e?.pubB ?? ZERO).add(e?.pubC ?? ZERO).add(credits).sub(e?.byKind.get('pubAdjustment') ?? ZERO); // stored negated, like a credit: a negative amount raises the position
    const creditMaster = (e?.byKind.get('creditMaster') ?? ZERO).neg();
    const adsDeduction = e?.byKind.get('adsDeduction') ?? ZERO;
    const erpOut = ['payout', 'advance', 'deduction', 'buyout'].reduce((s, k) => s.add(e?.byKind.get(k) ?? ZERO), ZERO);
    const notLoaded = m.expenseNotLoaded.reduce((s, x) => s.add(x.amount), ZERO);
    const buyoutClosing = (e?.byKind.get('buyoutClosing') ?? ZERO).neg(); // stored negated: the seller's gain
    const dRoyalties = erpMaster.add(buyoutClosing).add(creditMaster).sub(mainRoyalties);
    const dPublishing = erpPublishing.sub(m.publishing);
    // the expense of Main lowers the balance: ERP out less than Main = the ERP balance is higher by the difference
    const dExpense = m.expenseLoaded.add(notLoaded).sub(erpOut);
    const dAds = m.ads.sub(e?.ads ?? ZERO).sub(adsDeduction);
    const total = dRoyalties.add(dPublishing).add(dExpense).add(dAds);
    return {
      key,
      artistId: a?.id ?? null,
      pseudonym: a?.pseudonym ?? null,
      ownerId: a?.ownerId ?? null,
      nicknames: [...m.nicknames].sort(),
      nicknameStatus: key.startsWith('nick:') ? (nicks[key.slice(5)]?.status ?? 'unmatched') : 'matched',
      nicknameForced: [...m.nicknames].filter((n) => overrides[n]).map((n) => ({ nickname: n, why: overrides[n]?.why ?? '' })),
      main: {
        royalties: money(mainRoyalties), carveNetted: money(sumMap(m.carveNetted)), publishing: money(m.publishing), expenseLoaded: money(m.expenseLoaded),
        expenseNotLoaded: money(notLoaded), ads: money(m.ads), financeIncome: money(m.financeIncome), financeExpense: money(m.financeExpense),
        financeBalance: money(m.financeBalance), rowsIncome: money(m.rowsIncome), rowsExpense: money(m.rowsExpense),
      },
      erp: {
        masterB: money(byMonth.reduce((s, x) => s.add(x.erpB), ZERO)), masterC: money(byMonth.reduce((s, x) => s.add(x.erpC), ZERO)),
        publishingB: money(e?.pubB ?? ZERO), publishingC: money(e?.pubC ?? ZERO), credits: money(credits), buyoutClosing: money(buyoutClosing),
        payouts: money(e?.byKind.get('payout') ?? ZERO), advances: money(e?.byKind.get('advance') ?? ZERO), deductions: money(e?.byKind.get('deduction') ?? ZERO),
        buyouts: money(e?.byKind.get('buyout') ?? ZERO), otherBook: money(e?.byKind.get('otherBook') ?? ZERO), ads: money((e?.ads ?? ZERO).add(adsDeduction)), creditMaster: money(creditMaster), position: e?.position ? money(e.position) : null,
        waitingReasons: Object.fromEntries([...(e?.waitingReasons ?? [])].map(([k, v]) => [k, money(v)])),
      },
      diff: { royalties: money(dRoyalties), publishing: money(dPublishing), expense: money(dExpense), ads: money(dAds), total: money(total) },
      absTotal: money(dRoyalties.abs().add(dPublishing.abs()).add(dExpense.abs()).add(dAds.abs())),
      months: byMonth.filter((x) => x.diff.abs().gt(T)).map((x) => ({ month: x.month, main: money(x.main), erpB: money(x.erpB), erpC: money(x.erpC), net: money(x.net), diff: money(x.diff) })),
      monthsAll: byMonth.length,
      expenseNotLoaded: m.expenseNotLoaded,
      expenseAmountDiffers: m.expenseAmountDiffers,
      wrongNick: m.wrongNick,
      financeControl: { income: money(m.rowsIncome.sub(m.financeIncome)), expense: money(m.rowsExpense.sub(m.financeExpense)) },
    };
  });
  lines.sort((x, y) => D(y.absTotal).cmp(D(x.absTotal)));
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'base.json'), JSON.stringify(lines, null, 1));
  const cols = ['key', 'pseudonym', 'nicknameStatus', 'd_royalties', 'd_publishing', 'd_expense', 'd_ads', 'd_total', 'abs_total', 'months_off', 'main_balance', 'erp_position'];
  writeFileSync(
    join(out, 'base.csv'),
    [cols.join(';'), ...lines.map((l) => [l.key, l.pseudonym ?? l.nicknames.join(' / '), l.nicknameStatus, l.diff.royalties, l.diff.publishing, l.diff.expense, l.diff.ads, l.diff.total, l.absTotal, l.months.length, l.main.financeBalance, l.erp.position ?? ''].join(';'))].join('\n'),
  );
  // every month of every pseudonym, also the equal ones (the base table keeps only the months that differ)
  writeFileSync(join(out, 'royalties_by_month.csv'), ['key;pseudonym;month;main;erp_B;erp_C;diff', ...monthRows].join('\n'));
  const over = lines.filter((l) => D(l.diff.total).abs().gt(T) || D(l.absTotal).gt(T));
  const s = (f: (l: (typeof lines)[number]) => string) => money(lines.reduce((a, l) => a.add(D(f(l)).abs()), ZERO));
  console.log(`pseudonyms and nicknames: ${lines.length}; with a difference above 1: ${over.length}`);
  console.log(`Σ|diff|: royalties ${s((l) => l.diff.royalties)}, publishing ${s((l) => l.diff.publishing)}, expense ${s((l) => l.diff.expense)}, ads ${s((l) => l.diff.ads)}; Σ|total| ${s((l) => l.diff.total)}`);
  const fc = lines.filter((l) => l.nicknames.length > 0 && (D(l.financeControl.income).abs().gt(T) || D(l.financeControl.expense).abs().gt(T)));
  console.log(`FINANCE control: rows of the sheet against its own totals differ for ${fc.length} of ${lines.filter((l) => l.nicknames.length > 0).length}`);
  console.log(`written ${join(out, 'base.json')}`);
} finally {
  await b.close();
}
