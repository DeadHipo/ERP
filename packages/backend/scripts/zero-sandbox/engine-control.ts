/**
 * Phase 2 of the zero-erp integration (§14.3.1, I-153): the control run of the engine PACKAGE of zero-erp.
 *
 * `compare.ts --engine <packages/royalty-engine>` gives the rows of the ERP (`erp-input.ts`) and the units of the
 * loaded Believe files to the built package (`dist/index.js`, CommonJS) instead of `core.ts`, and compares what it
 * answers with `calculate()` and the balances of the ERP services, byte for byte, by the same `outcomeOf`.
 *
 * The package is loaded from its folder with `require`: it brings its own copy of decimal.js (10.6.0, pinned), so the
 * numbers cross to the comparison as text only (`outcomeOf` reads a Decimal of any copy through `toFixed()`).
 * Nothing is written and no database is opened here: the caller reads the rows and the units.
 */
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import type { ArtistMoney, OwnerBalance } from '../../src/facade/balance';
import type { Calculation, Reconciliation } from '../../src/facade/calculation';
import type { PayoutGate } from '../../src/facade/payout-gate';
import type { ActiveFile, SourceUnit } from '../../src/modules/sources';
import { outcomeOf, type Outcome } from './core';
import type { CoreInput } from './input';

/** The functions of `@zero-erp/royalty-engine` this control calls; the shapes are those of the ERP they were moved from. */
interface EnginePackage {
  calculateFromRows(rows: Omit<CoreInput, 'files' | 'operations' | 'payees' | 'holds' | 'answers'> & { units: SourceUnit[]; believeFiles: ActiveFile[] }, opts: { extraDocumentIds: string[] }): Calculation;
  operationDocumentIds(operations: { documentId: string | null; paymentProofId: string | null }[]): string[];
  reconcile(calc: Calculation): Reconciliation[];
  evaluate(
    calc: Calculation,
    ref: Pick<CoreInput, 'owners' | 'contracts' | 'documents'>,
    rows: Pick<CoreInput, 'operations' | 'payees' | 'holds' | 'answers'>,
    cfg: { defaultThresholdCents: number },
  ): { owners: Map<string, { balance: OwnerBalance; gate: PayoutGate }>; artists: Map<string, { money: ArtistMoney; gate: PayoutGate }> };
}

export interface EngineInfo {
  version: string;
  /** The commit of the ERP the package files were taken at (`MANIFEST.json`). */
  erpCommit: string;
  files: number;
}

/** Loads the built package from its folder; refuses a folder that is not it or is not built. */
export function loadEngine(folder: string): { engine: EnginePackage; info: EngineInfo } {
  const root = resolve(folder);
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { name: string; version: string; main: string };
  if (pkg.name !== '@zero-erp/royalty-engine') throw new Error(`engine-control: ${root} is the package ${pkg.name}, not @zero-erp/royalty-engine`);
  const main = join(root, pkg.main);
  if (!existsSync(main)) throw new Error(`engine-control: ${main} is missing: build the package first (pnpm --filter @zero-erp/royalty-engine build)`);
  const manifest = JSON.parse(readFileSync(join(root, 'MANIFEST.json'), 'utf8')) as { erpCommit: string; files: unknown[] };
  const engine = createRequire(import.meta.url)(main) as EnginePackage;
  for (const name of ['calculateFromRows', 'operationDocumentIds', 'reconcile', 'evaluate'] as const)
    if (typeof engine[name] !== 'function') throw new Error(`engine-control: the package does not export ${name}`);
  return { engine, info: { version: pkg.version, erpCommit: manifest.erpCommit, files: manifest.files.length } };
}

/**
 * The evaluation of `core.ts` (`evaluate`), computed by the package: the calculation over the rows, the balance and
 * the gate of every living owner and pseudonym.
 */
export function engineOutcome(engine: EnginePackage, input: CoreInput, units: SourceUnit[], files: ActiveFile[], thresholdCents: number): Outcome {
  const { operations, payees, holds, answers } = input;
  const reference = {
    labels: input.labels, labelAliases: input.labelAliases, artists: input.artists, owners: input.owners, documents: input.documents, contracts: input.contracts,
    knownPairs: input.knownPairs, splits: input.splits, splitShares: input.splitShares, participations: input.participations, publishing: input.publishing, ads: input.ads,
  };
  const calc = engine.calculateFromRows({ ...reference, units, believeFiles: files }, { extraDocumentIds: engine.operationDocumentIds(operations) });
  const { owners, artists } = engine.evaluate(calc, input, { operations, payees, holds, answers }, { defaultThresholdCents: thresholdCents });
  return outcomeOf({ calc, reconciliation: engine.reconcile(calc), owners, artists });
}
