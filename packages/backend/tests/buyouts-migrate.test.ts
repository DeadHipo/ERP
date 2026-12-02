import { describe, expect, it } from 'vitest';
import { approvedAppendix, confirmedOwner, newFacade, type TestFacade } from './helpers/fixtures';
import { testSources, testStack } from './helpers/test-sources';
import { openFacade } from '../src/facade';
import { applyPlan, assertBuyoutsSchema, buildPlan, ITEM_CLASSES, parseSales, planActiveItems, WAITING_NOTE, type PlanInputs } from '../scripts/buyouts/migrate-plan';
import { BUYOUT_FROM_START } from '../src/modules/buyouts';
import { readStoreInputs } from '../scripts/buyouts/migrate-inputs';

// D-323 (SPEC B6): the transfer of the buyouts into the registry — the classes of the plan, the deals of a legacy pair,
// the coverage, the idempotent apply and the dry run without the schema (the overlay fed in memory). Synthetic names
// and ISRCs only.

const I = (n: number) => `QZTST26${String(n).padStart(5, '0')}`;

/**
 * A (25 on I1, 20 on I2) sells to the label by the new buyout document N from 2026-01 (I1 whole, I2 down to 5); the
 * legacy twin L (owner A) continues I1 from 2026-02. C sold by NC (no version: registry only). P has 30 on I5 and is
 * only in the processor's list; A's I6 is released after his buyout (report only).
 */
async function world() {
  const f = await newFacade();
  const o = f.modules.owners;
  const a = await confirmedOwner(f, 'Owner QZA', ['QZSELLA']);
  const b = await confirmedOwner(f, 'Owner QZB', ['QZCOB']);
  const c = await confirmedOwner(f, 'Owner QZC', ['QZSELLC']);
  const p = await confirmedOwner(f, 'Owner QZP', ['QZPROCP']);
  const [A, B, C, P] = [a.artists[0], b.artists[0], c.artists[0], p.artists[0]].map((x) => (x as { id: string }).id) as [string, string, string, string];
  const appendix = await approvedAppendix(f);
  const doc = async (title: string, ownerId: string | null, migration = false) => {
    const d = await o.createDocument({ kind: 'buyout', title, fileRef: 'dummy://buyout.pdf', ownerId, requiresApproval: true, migration, labelId: f.testLabels['0to8'] });
    return o.approveDocument(d.id, 'manager');
  };
  const N = await doc('Выкуп 010126QZA (QZSELLA)', null);
  const L = await doc('Legacy buyout #1', a.owner.id, true);
  const NC = await doc('Выкуп 010326QZC (QZSELLC)', null);
  await f.createSplit({ isrc: I(1), validFrom: '2025-01-01', shares: [{ artistId: A, percent: '25' }, { artistId: B, percent: '25' }], documentId: appendix.id });
  await f.changeSplit({ isrc: I(1), from: '2026-01-01', shares: [{ artistId: A, percent: '0' }, { artistId: B, percent: '25' }], documentId: N.id });
  await f.changeSplit({ isrc: I(1), from: '2026-02-01', shares: [{ artistId: A, percent: '0' }, { artistId: B, percent: '25' }], documentId: L.id });
  await f.createSplit({ isrc: I(2), validFrom: '2025-01-01', shares: [{ artistId: A, percent: '20' }], documentId: appendix.id });
  await f.changeSplit({ isrc: I(2), from: '2026-01-01', shares: [{ artistId: A, percent: '5' }], documentId: N.id });
  await f.createSplit({ isrc: I(5), validFrom: '2025-01-01', shares: [{ artistId: P, percent: '30' }], documentId: appendix.id });
  await o.trackMeta.set(I(5), { releaseDate: '2024-05-01' }, 'tester');
  await o.trackMeta.set(I(6), { releaseDate: '2026-06-05' }, 'tester');
  return { f, A, B, C, P, N, L, NC, owners: { A: a.owner.id, C: c.owner.id, P: p.owner.id } };
}

async function inputsOf(f: TestFacade, A: string, C: string, P: string): Promise<PlanInputs> {
  const store = await readStoreInputs(f, [I(1), I(2), I(3), I(5), I(6)]);
  return {
    ...store,
    sales: [
      ...parseSales(I(1), 'QZSELLA 25% (010126QZA)', 1).sales,
      ...parseSales(I(2), 'QZSELLA 20% (010126QZA)', 1).sales,
      ...parseSales(I(3), 'QZSELLC 25% (010326QZC)', 2).sales,
    ],
    unparsed: [],
    contracts: [
      { contract: '010126QZA', seller: 'QZSELLA', date: '2026-01-15' },
      { contract: '010326QZC', seller: 'QZSELLC', date: '2026-03-10' },
    ],
    processor: [
      { isrc: I(1), artistId: A, scope: 'трек' },
      { isrc: I(5), artistId: P, scope: 'трек' },
      { isrc: I(6), artistId: A, scope: 'весь каталог' },
      { isrc: I(3), artistId: C, scope: 'трек' },
    ],
    processorDate: '2026-12-01',
  };
}

describe('the transfer of buyouts into the registry (D-323)', () => {
  it('parses the registry «nick NN% (contract)» entries', () => {
    expect(parseSales(I(1), 'QZ ONE 16,6% (CAA 01.01.2025 (QZ ONE)); QZ TWO 25% (010126QZ); QZ THREE доля не установлена (без номера)', 1)).toEqual({
      sales: [
        { isrc: I(1), nick: 'QZ ONE', pct: '16.6', contract: 'CAA 01.01.2025 (QZ ONE)', sheet: 1 },
        { isrc: I(1), nick: 'QZ TWO', pct: '25', contract: '010126QZ', sheet: 1 },
      ],
      unparsed: ['QZ THREE доля не установлена (без номера)'],
    });
  });

  it('builds the classes, the deal of a legacy pair, the waiting deal and the coverage', async () => {
    const w = await world();
    const plan = buildPlan(await inputsOf(w.f, w.A, w.C, w.P));
    const items = plan.items.map((i) => [i.isrc, i.cls, i.boughtPoints, i.startDate, i.buyoutDate, i.dealKey]).sort();
    expect(items).toEqual(
      [
        [I(1), 'erp_full', null, '1970-01-01', '2026-01-15', `doc:${w.N.id}`],
        [I(2), 'erp_partial', '15', '1970-01-01', '2026-01-15', `doc:${w.N.id}`],
        [I(3), 'registry_only', '25', '1970-01-01', '2026-03-10', `doc:${w.NC.id}`],
        [I(5), 'processor_from_start', null, '1970-01-01', '2026-12-01', `waiting:${w.owners.P}`],
      ].sort(),
    );
    // the legacy twin by the chain of versions: one deal on the new document, the legacy one in the note
    expect(plan.report.legacy_pairs?.map((r) => [r.new_document, r.legacy_document, r.via])).toEqual([[w.N.id, w.L.id, 'chain(1)']]);
    const deal = plan.deals.find((d) => d.key === `doc:${w.N.id}`);
    expect(deal?.ownerId).toBe(w.owners.A);
    expect(deal?.note).toContain(w.L.id);
    expect(plan.deals.find((d) => d.key === `doc:${w.NC.id}`)?.ownerId).toBe(w.owners.C);
    expect(plan.deals.find((d) => d.key === `waiting:${w.owners.P}`)?.documentId).toBeNull();
    expect(plan.deals.some((d) => d.documentId === w.L.id)).toBe(false);
    // report only: the registry percent against the fall, a track released after the seller's buyout month
    expect(plan.report.percent_mismatch?.map((r) => [r.isrc, r.registry_pct, r.erp_bought])).toEqual([[I(2), '20', '15']]);
    expect(plan.report.processor_release_after_buyout?.map((r) => [r.isrc, r.release_month, r.earliest_buyout_month])).toEqual([[I(6), '2026-06', '2026-01']]);
    expect(plan.report.processor_in_erp_or_registry?.map((r) => r.isrc).sort()).toEqual([I(1), I(3)]);
    // every version with a buyout document is the source of an item or continues one
    expect(plan.report.coverage_versions?.map((r) => r.status).sort()).toEqual(['item_continuation', 'item_source', 'item_source']);
    // an operation on the legacy twin belongs to the deal; one on another document does not
    const withOps = buildPlan({
      ...(await inputsOf(w.f, w.A, w.C, w.P)),
      operations: [
        { id: 'op-legacy', documentId: w.L.id, artistId: w.A, ownerId: w.owners.A, amountCents: 100, date: '2026-01-15' },
        { id: 'op-other', documentId: 'no-such-document', artistId: null, ownerId: null, amountCents: 100, date: '2026-01-15' },
      ],
    });
    expect(withOps.report.coverage_operations?.map((r) => [r.operation, r.status])).toEqual([
      ['op-legacy', 'legacy_of_deal'],
      ['op-other', 'orphan'],
    ]);
  });

  it('the dry run lays the items over the splits in memory (no row written); --apply writes once, a second run nothing', async () => {
    const w = await world();
    const plan = buildPlan(await inputsOf(w.f, w.A, w.C, w.P));
    const stack = await testStack();
    // the injection of `openModules` (D-323): the overlay reads the items given, not the module
    const dry = openFacade({ db: stack.db, orgId: stack.orgId, dataDir: '/nonexistent', payoutThresholdCents: 0, sources: testSources(), modules: { buyoutItems: () => Promise.resolve(planActiveItems(plan)) } });
    const shareOf = async (ff: { modules: { splits: TestFacade['modules']['splits'] } }, isrc: string, date: string) =>
      (await ff.modules.splits.listSplits({ isrc })).find((v) => v.validFrom <= date && (v.validTo === null || v.validTo > date))?.shares.map((s) => s.percent);
    expect(await shareOf(dry, I(5), '2025-06-01')).toEqual(['0']);
    expect(await shareOf(w.f, I(5), '2025-06-01')).toEqual(['30']);
    // D-324: an item of the ERP versions acts from the start too — the whole share of I1 and the part of I2 (15 of 20)
    // are off the seller before the month of the buyout version (2026-01), the split in the database unchanged
    expect(await shareOf(dry, I(1), '2025-06-01')).toEqual(['0', '25']);
    expect(await shareOf(w.f, I(1), '2025-06-01')).toEqual(['25', '25']);
    expect(await shareOf(dry, I(2), '2025-06-01')).toEqual(['5']);
    expect(await shareOf(w.f, I(2), '2025-06-01')).toEqual(['20']);
    expect(await w.f.modules.buyouts.listDeals()).toEqual([]);

    const first = await applyPlan(stack.db, w.f.modules.buyouts, plan, 'tester');
    expect(first).toEqual({ dealsCreated: 3, dealsFound: 0, dealsCancelled: 0, itemsAdded: 4, itemsSkipped: 0 });
    const deals = await w.f.modules.buyouts.listDeals();
    expect(deals.flatMap((d) => d.items.map((i) => i.source))).toEqual(['migration', 'migration', 'migration', 'migration']);
    expect(deals.find((d) => !d.documentId)?.note).toBe(`${WAITING_NOTE}: список обработчика 2026-12-01`);
    expect(await shareOf(w.f, I(5), '2025-06-01')).toEqual(['0']);

    const again = await applyPlan(stack.db, w.f.modules.buyouts, buildPlan(await inputsOf(w.f, w.A, w.C, w.P)), 'tester');
    expect(again).toEqual({ dealsCreated: 0, dealsFound: 3, dealsCancelled: 0, itemsAdded: 0, itemsSkipped: 4 });
    expect((await w.f.modules.buyouts.listDeals()).flatMap((d) => d.items)).toHaveLength(4);
  });

  it('refuses to apply to a store without the schema buyouts', async () => {
    await expect(assertBuyoutsSchema({ query: () => Promise.resolve({ rows: [{ deals: null, items: null }] }) } as never)).rejects.toThrow(/no schema `buyouts`/);
    await expect(assertBuyoutsSchema((await testStack()).db)).resolves.toBeUndefined();
  });

  it('a rerun after the owner cancelled an item and a document deal writes nothing and does not throw', async () => {
    const w = await world();
    const stack = await testStack();
    const b = w.f.modules.buyouts;
    await applyPlan(stack.db, b, buildPlan(await inputsOf(w.f, w.A, w.C, w.P)), 'tester');
    const deals = await b.listDeals();
    const n = deals.find((d) => d.documentId === w.N.id);
    const nc = deals.find((d) => d.documentId === w.NC.id);
    await b.cancelItem(n?.items.find((i) => i.isrc === I(2))?.id as string, { by: 'owner', reason: 'not a buyout' });
    await b.cancelDeal(nc?.id as string, { by: 'owner', reason: 'wrong deal' });
    // a waiting deal that got its document later is found again by its note, not made anew
    const waiting = deals.find((d) => !d.documentId);
    const later = await w.f.modules.owners.createDocument({ kind: 'buyout', title: 'Выкуп 011226QZP (QZPROCP)', fileRef: 'dummy://p.pdf', ownerId: null, requiresApproval: false });
    await b.updateDeal(waiting?.id as string, { documentId: later.id });
    const again = await applyPlan(stack.db, b, buildPlan(await inputsOf(w.f, w.A, w.C, w.P)), 'tester');
    // found: N, the waiting deal (by its note) and the same deal again as the deal of its new document; NC cancelled
    expect(again).toEqual({ dealsCreated: 0, dealsFound: 3, dealsCancelled: 1, itemsAdded: 0, itemsSkipped: 4 });
    const after = await b.listDeals();
    expect(after).toHaveLength(3);
    expect(after.flatMap((d) => d.items).filter((i) => i.active)).toHaveLength(2);
  });

  it('a failing apply rolls back the deals it created', async () => {
    const w = await world();
    const stack = await testStack();
    const plan = buildPlan(await inputsOf(w.f, w.A, w.C, w.P));
    const broken = { ...plan, items: [...plan.items, { ...(plan.items[0] as (typeof plan.items)[number]), isrc: I(9), startDate: '2027-01-01' }] };
    await expect(applyPlan(stack.db, w.f.modules.buyouts, broken, 'tester')).rejects.toThrow(/after the buyout date/);
    expect(await w.f.modules.buyouts.listDeals()).toEqual([]);
  });

  it('in the dry run the items of a deal whose document is not approved do not act', async () => {
    const w = await world();
    const stack = await testStack();
    const plan = buildPlan(await inputsOf(w.f, w.A, w.C, w.P));
    const unapproved = await w.f.modules.owners.createDocument({ kind: 'buyout', title: 'Выкуп 020226QZP (QZPROCP)', fileRef: 'dummy://p.pdf', ownerId: null, requiresApproval: true });
    const withDoc = { ...plan, deals: plan.deals.map((d) => (d.key === `waiting:${w.owners.P}` ? { ...d, documentId: unapproved.id } : d)) };
    const dry = (p: typeof plan) => openFacade({ db: stack.db, orgId: stack.orgId, dataDir: '/nonexistent', payoutThresholdCents: 0, sources: testSources(), modules: { buyoutItems: () => Promise.resolve(planActiveItems(p)) } });
    const shareOn = async (p: typeof plan) => (await dry(p).modules.splits.listSplits({ isrc: I(5) })).flatMap((v) => v.shares.map((s) => s.percent));
    expect(await shareOn(plan)).toEqual(['0']);
    expect(await shareOn(withDoc)).toEqual(['30']);
    await w.f.modules.owners.approveDocument(unapproved.id, 'manager');
    expect(await shareOn(withDoc)).toEqual(['0']);
  });

  it('every item of every class starts at 1970-01-01; the buyout date stays the month read from or the contract (D-324)', () => {
    // pure inputs: A sells by N (contract 010126QZA, 2026-01-15), C by NC (010326QZC, 2026-03-10), P only in the list
    const art = (id: string, pseudonym: string, ownerId: string) => [id, { id, pseudonym, ownerId }] as const;
    const v = (id: string, isrc: string, validFrom: string, validTo: string | null, documentId: string, shares: [string, string, string?][]) => ({
      id,
      isrc,
      validFrom,
      validTo,
      documentId,
      origin: 'erp',
      shares: shares.map(([artistId, percent, doc]) => ({ artistId, percent, documentId: doc ?? null, isMc: false })),
    });
    const docOf = (id: string, kind: string, title: string) => ({ id, kind, title, ownerId: null, labelId: 'lbl', migration: false });
    const plan = buildPlan({
      versions: [
        // erp_full: A 25 → 0 in N's version of 2026-01
        v('v1a', I(1), '2025-01-01', '2026-01-01', 'app', [['a', '25'], ['b', '25']]),
        v('v1b', I(1), '2026-01-01', null, 'N', [['a', '0'], ['b', '25']]),
        // erp_partial 20 → 10 (2026-01), then erp_second_step 10 → 0 (2026-04)
        v('v2a', I(2), '2025-01-01', '2026-01-01', 'app', [['a', '20']]),
        v('v2b', I(2), '2026-01-01', '2026-04-01', 'N', [['a', '10']]),
        v('v2c', I(2), '2026-04-01', null, 'N', [['a', '0']]),
        // erp_row_document: the fall in an appendix version whose row of A carries N (2026-02)
        v('v3a', I(3), '2025-01-01', '2026-02-01', 'app', [['a', '25'], ['b', '25']]),
        v('v3b', I(3), '2026-02-01', null, 'app', [['a', '0', 'N'], ['b', '25']]),
        // registry_zero_from_start: C's row is 0 from the first version on
        v('v4a', I(4), '2025-01-01', null, 'app', [['c', '0'], ['b', '25']]),
        // processor_from_start: P has 30, only in the list
        v('v6a', I(6), '2025-01-01', null, 'app', [['p', '30']]),
      ],
      documents: [docOf('N', 'buyout', 'Выкуп 010126QZA (QZSELLA)'), docOf('NC', 'buyout', 'Выкуп 010326QZC (QZSELLC)'), docOf('app', 'appendix', 'Приложение')],
      operations: [],
      artists: new Map([art('a', 'QZSELLA', 'oa'), art('b', 'QZCOB', 'ob'), art('c', 'QZSELLC', 'oc'), art('p', 'QZPROCP', 'op')]),
      sales: [
        ...parseSales(I(4), 'QZSELLC 25% (010326QZC)', 1).sales,
        // registry_only: no split at all
        ...parseSales(I(5), 'QZSELLC 25% (010326QZC)', 1).sales,
      ],
      unparsed: [],
      contracts: [
        { contract: '010126QZA', seller: 'QZSELLA', date: '2026-01-15' },
        { contract: '010326QZC', seller: 'QZSELLC', date: '2026-03-10' },
      ],
      processor: [{ isrc: I(6), artistId: 'p', scope: 'весь каталог' }],
      processorDate: '2026-12-01',
      releaseMonth: new Map(),
      publishingTerms: [],
      songSplits: [],
    });
    const rows = plan.items.map((i) => [i.cls, i.isrc, i.boughtPoints, i.startDate, i.buyoutDate, i.readFrom]).sort();
    expect(rows).toEqual(
      [
        ['erp_full', I(1), null, '1970-01-01', '2026-01-15', '2026-01-01'],
        ['erp_partial', I(2), '10', '1970-01-01', '2026-01-15', '2026-01-01'],
        ['erp_second_step', I(2), null, '1970-01-01', '2026-04-01', '2026-04-01'],
        // the contract is earlier than the month of the version: the buyout date is the month of the version
        ['erp_row_document', I(3), null, '1970-01-01', '2026-02-01', '2026-02-01'],
        ['registry_zero_from_start', I(4), null, '1970-01-01', '2026-03-10', '2025-01-01'],
        ['registry_only', I(5), '25', '1970-01-01', '2026-03-10', '2026-03-10'],
        ['processor_from_start', I(6), null, '1970-01-01', '2026-12-01', '1970-01-01'],
      ].sort(),
    );
    expect(new Set(plan.items.map((i) => i.cls))).toEqual(new Set(ITEM_CLASSES));
    // what the overlay and `--apply` read: the start of every item is 1970-01-01, the buyout date is the plan's
    expect(planActiveItems(plan).every((i) => i.startDate === BUYOUT_FROM_START)).toBe(true);
    expect(planActiveItems(plan).map((i) => i.buyoutDate).sort()).toEqual(plan.items.map((i) => i.buyoutDate).sort());
    // every version with N is still the source of an item or continues one (the month read from, not 1970)
    expect(plan.report.coverage_versions?.map((r) => [r.version, r.status]).sort()).toEqual([
      ['v1b', 'item_source'],
      ['v2b', 'item_source'],
      ['v2c', 'item_source'],
    ]);
  });
});
