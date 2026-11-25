/**
 * Phase 2 of the zero-erp integration (§14.3.1, I-009, I-152): the vitest setup file of `dump-engine.ts`. It wraps
 * the pure functions of the facade so that every call a test makes is recorded with what the ERP answered
 * (`dump-engine.recorder.ts`). The wrapped functions return the very value of the original: the tests run as always.
 *
 * Used only through `dump-engine.vitest.config.ts`; the normal test run never loads it.
 */
import { basename } from 'node:path';
import { afterAll, expect, vi } from 'vitest';

vi.mock('../../src/facade/calculation', async (original) => {
  const real = await original<typeof import('../../src/facade/calculation')>();
  const rec = await import('./dump-engine.recorder');
  const calculate: typeof real.calculate = (m, extra, opts) => rec.recordCalculate(real, m, extra, opts);
  return { ...real, calculate };
});

vi.mock('../../src/facade/as-of', async (original) => {
  const real = await original<typeof import('../../src/facade/as-of')>();
  const rec = await import('./dump-engine.recorder');
  const cutCalculation: typeof real.cutCalculation = (calc, asOf) => {
    const out = real.cutCalculation(calc, asOf);
    if (asOf !== undefined) rec.derived(calc, out, { fn: 'cutCalculation', asOf });
    return out;
  };
  const cutCalculationBy: typeof real.cutCalculationBy = (calc, b) => {
    const out = real.cutCalculationBy(calc, b);
    rec.derived(calc, out, { fn: 'cutCalculationBy', masterTo: b.masterTo, publishingTo: b.publishingTo, adsTo: b.adsTo });
    return out;
  };
  return { ...real, cutCalculation, cutCalculationBy };
});

vi.mock('../../src/facade/label-scope', async (original) => {
  const real = await original<typeof import('../../src/facade/label-scope')>();
  const rec = await import('./dump-engine.recorder');
  const underLabel: typeof real.underLabel = (calc, labelId) => {
    const out = real.underLabel(calc, labelId);
    rec.derived(calc, out, { fn: 'underLabel', labelId });
    return out;
  };
  return { ...real, underLabel };
});

vi.mock('../../src/facade/balance', async (original) => {
  const real = await original<typeof import('../../src/facade/balance')>();
  const rec = await import('./dump-engine.recorder');
  const ownerBalance: typeof real.ownerBalance = (calc, ownerId, ops, f, index, view, onConsumed) => {
    const out = real.ownerBalance(calc, ownerId, ops, f, index, view, onConsumed);
    rec.recordBalance('owner', calc, ownerId, ops, f, index, view, out);
    return out;
  };
  const artistBalance: typeof real.artistBalance = (calc, artistId, ops, f, index, view) => {
    const out = real.artistBalance(calc, artistId, ops, f, index, view);
    rec.recordBalance('artist', calc, artistId, ops, f, index, view, out);
    return out;
  };
  return { ...real, ownerBalance, artistBalance };
});

vi.mock('../../src/facade/payout-gate', async (original) => {
  const real = await original<typeof import('../../src/facade/payout-gate')>();
  const rec = await import('./dump-engine.recorder');
  const payoutGate: typeof real.payoutGate = (input) => {
    const out = real.payoutGate(input);
    rec.recordGate('payoutGate', input, out);
    return out;
  };
  return { ...real, payoutGate };
});

vi.mock('../../src/facade/admission', async (original) => {
  const real = await original<typeof import('../../src/facade/admission')>();
  const rec = await import('./dump-engine.recorder');
  const admissionOf: typeof real.admissionOf = (rows, o) => {
    const out = real.admissionOf(rows, o);
    // `canon` is a function: what it answers for the pseudonyms of the holds is recorded instead
    const { canon, ...rest } = o;
    const holds = rows?.holds ?? [];
    const canonOf = canon ? Object.fromEntries(holds.flatMap((h) => (h.artistId === null ? [] : [[h.artistId, canon(h.artistId)]]))) : null;
    rec.recordGate('admissionOf', { rows: rows ?? null, o: rest, canonOf }, out);
    return out;
  };
  const contractThresholds: typeof real.contractThresholds = (contracts, labelId) => {
    const out = real.contractThresholds(contracts, labelId);
    rec.recordGate('contractThresholds', { contracts, labelId: labelId ?? null }, out);
    return out;
  };
  return { ...real, admissionOf, contractThresholds };
});

vi.mock('../../src/facade/context', async (original) => {
  const real = await original<typeof import('../../src/facade/context')>();
  const rec = await import('./dump-engine.recorder');
  const createFacadeContext: typeof real.createFacadeContext = (config, modules) => {
    const ctx = real.createFacadeContext(config, modules);
    const gateOf: typeof ctx.gateOf = (b, area, admission, pseudonym) => {
      const out = ctx.gateOf(b, area, admission, pseudonym);
      const balance = { confirmed: b.confirmed, confirmedAny: b.confirmedAny, blockingPayouts: b.blockingPayouts, total: b.total, artists: b.artists };
      rec.recordGate('gateOf', { b: balance, defaultThresholdCents: config.payoutThresholdCents, area: area ?? null, admission: admission ?? null, pseudonym: pseudonym ?? null }, out);
      return out;
    };
    return { ...ctx, gateOf };
  };
  return { ...real, createFacadeContext };
});

vi.mock('../../src/facade/publishing-source', async (original) => {
  const real = await original<typeof import('../../src/facade/publishing-source')>();
  const rec = await import('./dump-engine.recorder');
  const pubV2Source: typeof real.pubV2Source = (db, m) => {
    const source = real.pubV2Source(db, m);
    const snapshotForCalculation: typeof source.snapshotForCalculation = async (o) => {
      const out = await source.snapshotForCalculation(o);
      await rec.recordLayout(db, m, o, out);
      return out;
    };
    return { ...source, snapshotForCalculation, listWriters: async () => (await snapshotForCalculation({ lines: false })).writers };
  };
  return { ...real, pubV2Source };
});

vi.mock('../../src/facade/owner-scope', async (original) => {
  const real = await original<typeof import('../../src/facade/owner-scope')>();
  const rec = await import('./dump-engine.recorder');
  const ownerReach: typeof real.ownerReach = async (modules, id) => {
    const out = await real.ownerReach(modules, id);
    await rec.recordReach('ownerReach', modules, id, out);
    return out;
  };
  const ownersReach: typeof real.ownersReach = async (modules, ids) => {
    const out = await real.ownersReach(modules, ids);
    await rec.recordReach('ownersReach', modules, ids, out);
    return out;
  };
  const artistReach: typeof real.artistReach = async (modules, id) => {
    const out = await real.artistReach(modules, id);
    await rec.recordReach('artistReach', modules, id, out);
    return out;
  };
  const artistsReach: typeof real.artistsReach = async (modules, ids) => {
    const out = await real.artistsReach(modules, ids);
    await rec.recordReach('artistsReach', modules, ids, out);
    return out;
  };
  return { ...real, ownerReach, ownersReach, artistReach, artistsReach };
});

const { setCurrentTest, writeRecord } = await import('./dump-engine.recorder');
setCurrentTest(() => expect.getState().currentTestName ?? '(outside a test)');

afterAll(() => {
  const dir = process.env.ENGINE_DUMP_DIR;
  const path = expect.getState().testPath;
  if (!dir || !path) throw new Error('dump-engine: ENGINE_DUMP_DIR is not set');
  const name = basename(path).replace(/\.test\.ts$/, '');
  writeRecord(dir, name, `packages/backend/tests/${basename(path)}`);
});
