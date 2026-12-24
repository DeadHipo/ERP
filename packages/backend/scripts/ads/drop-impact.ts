/**
 * SPEC §6 of `docs/идеи/реклама_рекуп/` (after D-341): what deleting every advertising record of the organization does to the
 * money, before the owner's step 2 of §5. Read only: two calculations over the store of `.env`, one as it is and one
 * with the ads module answering no record; nothing is written to the database.
 *
 *   npx tsx packages/backend/scripts/ads/drop-impact.ts [dataDir] [--org <id>] [--out <dir>]
 *
 * Per pseudonym and book (the label its money is in): the advertising charged now (Σ recovered of its parts by the
 * payer), its position now and its position without the advertising. Pseudonyms without an owner are listed with the
 * charge only (no balance: their charge reaches no book until they have an owner). Writes `drop-impact.json` and
 * `drop-impact.csv` into `--out` (default `data/mvp-load/ads/<today>/`) and prints the totals.
 *
 * The live store keeps the old shape of `ads.expenses` until migration 0048 (§5 step 3): run this script on the code of
 * that shape (the commit before D-340) when the live store is not yet migrated. It reads only `calculate()`,
 * `ownerBalance()` and the modules' lists, which both shapes have.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { openFacade } from '../../src/facade';
import { calculate, type Modules } from '../../src/facade/calculation';
import { ownerBalance, ownerIndex } from '../../src/facade/balance';
import { connectOrg, takeOrgArgument } from '../../src/connect-sources';
import { Decimal, ZERO } from '../../src/shared/money';

const ORG = takeOrgArgument();
const args = process.argv.slice(2);
const outAt = args.indexOf('--out');
const root = resolve(import.meta.dirname, '..', '..', '..', '..');
const dataDir = resolve(args.find((a, i) => !a.startsWith('--') && (outAt < 0 || i !== outAt + 1)) ?? join(root, 'data'));
const today = new Date().toISOString().slice(0, 10);
const outDir = resolve(outAt >= 0 ? (args[outAt + 1] as string) : join(root, 'data', 'mvp-load', 'ads', today));

const stack = await connectOrg({ dataDir, org: ORG });
const f = openFacade({ db: stack.db, orgId: stack.orgId, dataDir, payoutThresholdCents: 10000, sources: stack.sources, defaultBook: stack.book });

interface Row {
  ownerId: string | null;
  artistId: string;
  pseudonym: string;
  book: string;
  adsCharged: string;
  positionNow: string | null;
  positionWithoutAds: string | null;
}

try {
  const m = { ...f.modules, db: f.db } as unknown as Modules;
  const { owners, settlements } = f.modules;
  const ops = await settlements.listOperations({});
  const docs = ops.flatMap((o) => [o.documentId, o.paymentProofId].filter((x): x is string => !!x));
  const now = await calculate(m, docs);
  const noAds = { ...m, ads: { ...m.ads, list: async () => [] } } as Modules;
  const without = await calculate(noAds, docs);

  const list = await owners.listOwners();
  const opsOf = new Map<string, typeof ops>();
  for (const o of ops) if (o.ownerId) (opsOf.get(o.ownerId) ?? opsOf.set(o.ownerId, []).get(o.ownerId))?.push(o);
  const idxNow = ownerIndex(now);
  const idxWithout = ownerIndex(without);
  const labelName = (id: string | null | undefined) => (id ? (now.labelName?.(id) ?? id) : '?');

  // the charge per pseudonym and payer book (the recovered parts of the expenses)
  const charged = new Map<string, Decimal>();
  const ownerOf = new Map<string, string | null>();
  for (const r of now.ads as { ourLabelId: string | null; parts: { artistId: string; ownerId: string | null; recovered: Decimal }[] }[])
    for (const p of r.parts) {
      const k = `${p.artistId}|${labelName(r.ourLabelId)}`;
      charged.set(k, (charged.get(k) ?? ZERO).add(p.recovered));
      ownerOf.set(p.artistId, p.ownerId);
    }

  const rows = new Map<string, Row>();
  const pseudonymOf = (id: string) => now.artistIndex.get(id)?.pseudonym ?? id;
  let ownersShownNow = ZERO;
  let ownersShownWithout = ZERO;
  for (const o of list) {
    const a = ownerBalance(now, o.id, opsOf.get(o.id) ?? [], {}, idxNow.get(o.id) ?? {});
    const b = ownerBalance(without, o.id, opsOf.get(o.id) ?? [], {}, idxWithout.get(o.id) ?? {});
    ownersShownNow = ownersShownNow.add(a.total.payableShown);
    ownersShownWithout = ownersShownWithout.add(b.total.payableShown);
    const before = new Map(b.artists.map((x) => [x.artistId, x]));
    for (const x of a.artists)
      for (const [book, v] of Object.entries(x.byLabel)) {
        const k = `${x.artistId}|${book}`;
        rows.set(k, {
          ownerId: o.id,
          artistId: x.artistId,
          pseudonym: x.pseudonym,
          book,
          adsCharged: (charged.get(k) ?? ZERO).toFixed(),
          positionNow: v.position.toFixed(),
          positionWithoutAds: (before.get(x.artistId)?.byLabel[book]?.position ?? ZERO).toFixed(),
        });
      }
  }
  // a charge on a pseudonym without an owner (or in a book its owner's balance has no row of)
  for (const [k, v] of charged) {
    if (rows.has(k)) continue;
    const [artistId, book] = k.split('|') as [string, string];
    rows.set(k, { ownerId: ownerOf.get(artistId) ?? null, artistId, pseudonym: pseudonymOf(artistId), book, adsCharged: v.toFixed(), positionNow: null, positionWithoutAds: null });
  }

  const all = [...rows.values()].filter((r) => r.adsCharged !== '0' || r.positionNow !== r.positionWithoutAds);
  all.sort((x, y) => new Decimal(y.adsCharged).cmp(new Decimal(x.adsCharged)) || x.pseudonym.localeCompare(y.pseudonym) || x.book.localeCompare(y.book));
  const sum = (xs: Row[], k: 'adsCharged') => xs.reduce((s, r) => s.add(new Decimal(r[k])), ZERO);
  const withOwner = all.filter((r) => r.positionNow !== null);
  const noOwner = all.filter((r) => r.positionNow === null);
  const turnsPositive = withOwner.filter((r) => new Decimal(r.positionNow as string).lt(0) && new Decimal(r.positionWithoutAds as string).gte(0));
  const spend = (now.ads as { amount: Decimal }[]).reduce((s, r) => s.add(r.amount), ZERO);
  const unrecovered = (now.ads as { unrecovered: Decimal }[]).reduce((s, r) => s.add(r.unrecovered), ZERO);
  const totals = {
    records: now.ads.length,
    spend: spend.toFixed(),
    chargedToPseudonyms: sum(all, 'adsCharged').toFixed(),
    unrecovered: unrecovered.toFixed(),
    pseudonymBooks: all.length,
    pseudonyms: new Set(all.map((r) => r.artistId)).size,
    chargedWithOwner: sum(withOwner, 'adsCharged').toFixed(),
    chargedWithoutOwner: sum(noOwner, 'adsCharged').toFixed(),
    pseudonymsWithoutOwner: new Set(noOwner.map((r) => r.artistId)).size,
    positionsNegativeNowNotWithout: turnsPositive.length,
    payableShownNow: ownersShownNow.toFixed(),
    payableShownWithoutAds: ownersShownWithout.toFixed(),
    payableShownChange: ownersShownWithout.sub(ownersShownNow).toFixed(),
  };
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'drop-impact.json'), JSON.stringify({ calculatedAt: new Date().toISOString(), org: stack.orgId, totals, rows: all }, null, 1));
  const q = (v: string | null) => `"${(v ?? '').replace(/"/g, '""')}"`;
  writeFileSync(
    join(outDir, 'drop-impact.csv'),
    '﻿' +
      ['owner_id;artist_id;pseudonym;book;ads_charged;position_now;position_without_ads']
        .concat(all.map((r) => [r.ownerId, r.artistId, r.pseudonym, r.book, r.adsCharged, r.positionNow, r.positionWithoutAds].map(q).join(';')))
        .join('\r\n'),
  );
  console.log(JSON.stringify(totals, null, 1));
  console.log(`written: ${outDir}`);
} finally {
  await stack.close();
}
