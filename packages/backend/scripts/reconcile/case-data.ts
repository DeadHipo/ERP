/**
 * The inputs of one pseudonym as the ERP holds them, for the managers' case books (`case_books.py`). Read-only: one
 * `calculate()` on the store of the run, then per pseudonym a json with its balance, the master by month and by track,
 * what the other participants got on its tracks, the split versions and participations of those tracks, the buyout
 * items, the publishing lines, the advertising and every active operation. Pseudonyms and ISRCs only: no legal name
 * (the writer of a publishing line and the title of a contract are left out).
 *
 *   npx tsx packages/backend/scripts/reconcile/case-data.ts --ids <file with pseudonym ids> --out <dir>
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { ownerBalance, ownerIndex } from '../../src/facade/balance';
import { arg, bootstrap, calculateAll, D, ZERO, type Decimal } from '../mvp/compare-common';

const idsFile = arg('ids');
const outArg = arg('out');
if (!idsFile || !outArg) {
  console.error('usage: case-data.ts --ids <file> --out <dir>');
  process.exit(2);
}
const ids = readFileSync(resolve(idsFile), 'utf8').split('\n').map((s) => s.trim()).filter(Boolean);
const out = resolve(outArg);
mkdirSync(out, { recursive: true });
const m2 = (v: Decimal.Value) => D(v).toFixed(2);
const m6 = (v: Decimal.Value) => D(v).toFixed(6);
/** Titles that name no person: decisions and bases. A contract or an appendix is shown by its kind only. */
const OPEN_TITLES = new Set(['label_decision', 'adjustment_basis', 'advance_basis', 'assumption', 'buyout']);

const b = await bootstrap();
try {
  const { calc, ops } = await calculateAll(b);
  const org = b.stack.orgId;
  const q = async <T extends Record<string, unknown>>(sql: string, params: unknown[]) => (await b.stack.db.query<T>(sql, params)).rows;
  const labels = new Map((await b.f.modules.labels.listLabels()).map((l) => [l.id, l.name]));
  const name = (id: string | null | undefined) => (id ? (calc.artistIndex.get(id)?.pseudonym ?? id) : '');
  const docs = new Map((await q<{ id: string; kind: string; title: string; approved: boolean }>('select id, kind, title, approved_at is not null as approved from owners.documents where org_id = $1', [org])).map((d) => [d.id, d]));
  const docText = (id: string | null | undefined) => {
    const d = id ? docs.get(id) : undefined;
    if (!d) return { kind: '', title: '', approved: false };
    return { kind: d.kind, title: OPEN_TITLES.has(d.kind) ? d.title : '', approved: d.approved };
  };
  const oIndex = ownerIndex(calc);
  const wanted = new Set(ids);
  // one pass over the units for every wanted pseudonym
  interface Acc { byMonth: Map<string, { net: Decimal; own: Decimal; waiting: Decimal }>; byTrack: Map<string, { upc: string; net: Decimal; own: Decimal; first: string; last: string }>; others: Map<string, Decimal>; isrcs: Set<string> }
  const acc = new Map<string, Acc>();
  for (const id of ids) acc.set(id, { byMonth: new Map(), byTrack: new Map(), others: new Map(), isrcs: new Set() });
  for (const u of calc.units) {
    const mine = new Map<string, { own: Decimal; waiting: Decimal }>();
    for (const a of u.allocations) {
      if (!wanted.has(a.artistId)) continue;
      const x = mine.get(a.artistId) ?? { own: ZERO, waiting: ZERO };
      x.own = x.own.add(a.amount);
      if (a.category === 'C') x.waiting = x.waiting.add(a.amount);
      mine.set(a.artistId, x);
    }
    for (const [id, x] of mine) {
      const A = acc.get(id) as Acc;
      const book = u.bookLabelName ?? '?';
      const mk = `${u.reportingMonth}|${book}`;
      const bm = A.byMonth.get(mk) ?? { net: ZERO, own: ZERO, waiting: ZERO };
      A.byMonth.set(mk, { net: bm.net.add(u.net), own: bm.own.add(x.own), waiting: bm.waiting.add(x.waiting) });
      const tk = `${u.isrc}|${book}`;
      const bt = A.byTrack.get(tk) ?? { upc: u.upc, net: ZERO, own: ZERO, first: u.reportingMonth, last: u.reportingMonth };
      A.byTrack.set(tk, { upc: bt.upc || u.upc, net: bt.net.add(u.net), own: bt.own.add(x.own), first: u.reportingMonth < bt.first ? u.reportingMonth : bt.first, last: u.reportingMonth > bt.last ? u.reportingMonth : bt.last });
      A.isrcs.add(u.isrc);
      if (book !== '0to8') continue; // the other participants are compared with Main, which holds the book 0to8 only
      let allocated = ZERO;
      for (const a of u.allocations) {
        allocated = allocated.add(a.amount);
        if (a.artistId === id) continue;
        const k = `${u.upc}|${a.artistId}|${a.layer === 'split' ? 'строка сплита' : 'участие'}`;
        A.others.set(k, (A.others.get(k) ?? ZERO).add(a.amount));
      }
      const k = `${u.upc}||лейбл`;
      A.others.set(k, (A.others.get(k) ?? ZERO).add(u.net.sub(allocated)));
    }
  }
  let n = 0;
  for (const id of ids) {
    const a = calc.artistIndex.get(id);
    if (!a) {
      console.log(`no pseudonym ${id}`);
      continue;
    }
    const A = acc.get(id) as Acc;
    const isrcs = [...A.isrcs];
    // every ISRC the pseudonym ever stood on, with or without money
    const stood = await q<{ isrc: string }>(
      `select distinct s.isrc from splits.split_shares sh join splits.splits s on s.id = sh.split_id and s.org_id = sh.org_id where sh.org_id = $1 and sh.artist_id = $2
       union select isrc from splits.participations where org_id = $1 and artist_id = $2
       union select isrc from buyouts.items where org_id = $1 and artist_id = $2 and cancelled_at is null`,
      [org, id],
    );
    for (const r of stood) if (!A.isrcs.has(r.isrc)) isrcs.push(r.isrc);
    const meta = new Map((await q<{ isrc: string; title: string | null; version: string | null }>('select isrc, title, version from owners.track_meta where org_id = $1 and isrc = any($2)', [org, isrcs])).map((r) => [r.isrc, [r.title, r.version].filter(Boolean).join(' — ')]));
    const upcs = [...new Set([...A.byTrack.values()].map((t) => t.upc).filter(Boolean))];
    const releases = new Map((await q<{ upc: string; title: string | null }>('select upc, max(release_title) as title from owners.releases where org_id = $1 and upc = any($2) group by upc', [org, upcs])).map((r) => [r.upc, r.title ?? '']));
    const splitRows = await q<{ isrc: string; from: string; to: string | null; origin: string | null; note: string | null; sdoc: string | null; artist: string | null; percent: string | null; mc: boolean | null; rdoc: string | null }>(
      `select s.isrc, to_char(s.valid_from, 'YYYY-MM') as "from", to_char(s.valid_to, 'YYYY-MM') as "to", s.origin, s.note, s.document_id as sdoc,
              sh.artist_id as artist, sh.percent::text as percent, sh.is_mc as mc, sh.document_id as rdoc
         from splits.splits s left join splits.split_shares sh on sh.split_id = s.id and sh.org_id = s.org_id
        where s.org_id = $1 and s.isrc = any($2) order by s.isrc, s.valid_from, sh.percent desc`,
      [org, isrcs],
    );
    const parts = await q<{ isrc: string; artist: string; percent: string; base: string; funded: string; from: string; to: string | null; doc: string | null; note: string | null }>(
      `select isrc, artist_id as artist, percent::text as percent, base, funded_from as funded, to_char(valid_from, 'YYYY-MM') as "from", to_char(valid_to, 'YYYY-MM') as "to", document_id as doc, note
         from splits.participations where org_id = $1 and isrc = any($2) order by isrc, valid_from`,
      [org, isrcs],
    );
    const buyouts = await q<{ isrc: string; artist: string; points: string; date: string; start: string; deal: string; doc: string | null }>(
      `select i.isrc, i.artist_id as artist, i.bought_points::text as points, i.buyout_date::text as date, i.start_date::text as start, i.deal_id as deal, d.document_id as doc
         from buyouts.items i join buyouts.deals d on d.id = i.deal_id and d.org_id = i.org_id where i.org_id = $1 and i.isrc = any($2) and i.cancelled_at is null order by i.isrc`,
      [org, isrcs],
    );
    const ownerOps = a.ownerId ? ops.filter((o) => o.active && o.ownerId === a.ownerId) : [];
    const bal = a.ownerId ? ownerBalance(calc, a.ownerId, ownerOps, {}, oIndex.get(a.ownerId) ?? {}) : null;
    const row = bal?.artists.find((x) => x.artistId === id) as Record<string, unknown> | undefined;
    const dec = (o: Record<string, unknown> | undefined) => Object.fromEntries(Object.entries(o ?? {}).filter(([, v]) => v && typeof v === 'object' && typeof (v as Decimal).toFixed === 'function').map(([k, v]) => [k, (v as Decimal).toFixed(2)]));
    const byLabel = Object.fromEntries(Object.entries((row?.byLabel ?? {}) as Record<string, Record<string, unknown>>).map(([k, v]) => [k, { ...dec(v), byArea: { master: dec((v.positionByArea ? { position: (v.positionByArea as Record<string, unknown>).master } : {}) as Record<string, unknown>), publishing: dec((v.positionByArea ? { position: (v.positionByArea as Record<string, unknown>).publishing } : {}) as Record<string, unknown>) } }]));
    const json = {
      id,
      pseudonym: a.pseudonym,
      hasOwner: Boolean(a.ownerId),
      siblings: [...calc.artistIndex.values()].filter((x) => x.ownerId && x.ownerId === a.ownerId && x.id !== id).map((x) => x.pseudonym),
      balance: { ...dec(row), byLabel },
      masterByMonth: [...A.byMonth.entries()].sort().map(([k, v]) => ({ month: k.split('|')[0], book: k.split('|')[1], net: m2(v.net), own: m2(v.own), waiting: m2(v.waiting) })),
      masterByTrack: [...A.byTrack.entries()].sort((x, y) => y[1].own.cmp(x[1].own)).map(([k, v]) => [k.split('|')[0] as string, k.split('|')[1] as string, v] as const).map(([isrc, book, v]) => ({ isrc, book, title: meta.get(isrc) ?? '', upc: v.upc, release: releases.get(v.upc) ?? '', net: m2(v.net), own: m2(v.own), first: v.first, last: v.last })),
      others: [...A.others.entries()].filter(([, v]) => !v.abs().lt('0.005')).map(([k, v]) => ({ upc: k.split('|')[0], release: releases.get(k.split('|')[0] as string) ?? '', who: k.split('|')[1] ? name(k.split('|')[1]) : 'лейбл', how: k.split('|')[2], amount: m2(v) })),
      tracks: isrcs.map((isrc) => ({ isrc, title: meta.get(isrc) ?? '' })),
      splits: splitRows.map((r) => ({ isrc: r.isrc, from: r.from, to: r.to ?? '', origin: r.origin ?? '', note: r.note ?? '', who: r.artist ? name(r.artist) : '(100 % лейбл)', isSelf: r.artist === id, percent: r.percent ?? '', mc: Boolean(r.mc), doc: docText(r.rdoc ?? r.sdoc) })),
      participations: parts.map((r) => ({ isrc: r.isrc, who: name(r.artist), isSelf: r.artist === id, percent: r.percent, base: r.base, funded: r.funded, from: r.from, to: r.to ?? '', note: r.note ?? '', doc: docText(r.doc) })),
      buyouts: buyouts.map((r) => ({ isrc: r.isrc, seller: name(r.artist), isSelf: r.artist === id, points: r.points, date: r.date, start: r.start, deal: r.deal.slice(0, 8), doc: docText(r.doc) })),
      publishing: calc.publishing.filter((p) => p.artistId === id).map((p) => ({ period: p.period, reportMonth: p.reportMonth, work: p.workTitle, payable: m6(p.payable), percent: p.percent.toFixed(2), amount: m6(p.authorAmount), category: p.category, reason: p.reason ?? '', book: labels.get(p.labelId ?? '') ?? '' })),
      ads: (bal?.ads ?? []).filter((x) => x.artistId === id).map((x) => ({ ...Object.fromEntries(Object.entries(x).filter(([, v]) => typeof v === 'string')), amount: m2((x as unknown as { amount: Decimal }).amount), book: labels.get(x.labelId ?? '') ?? '' })),
      operations: ownerOps.filter((o) => o.artistId === id).sort((x, y) => x.date.localeCompare(y.date)).map((o) => ({ kind: o.kind, direction: o.direction, date: o.date, amount: m2(D(o.amountCents).div(100)), area: o.area, book: labels.get(o.labelId ?? '') ?? '', scope: (o.scope as { kind?: string } | null)?.kind ?? '', ref: o.externalRef ?? '', comment: o.comment ?? '', doc: docText(o.documentId) })),
    };
    writeFileSync(join(out, `${id}.json`), JSON.stringify(json));
    n++;
  }
  console.log(`written ${n} pseudonyms to ${out}`);
} finally {
  await b.close();
}
