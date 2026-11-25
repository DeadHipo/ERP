/**
 * Phase 2 of the zero-erp integration (§14.3.1, I-009, I-152): the recorder behind `dump-engine.ts`.
 *
 * It runs inside the ERP tests (`dump-engine.setup.ts` wraps the functions of the facade with it) and writes, for
 * every test, what the core was given and what the real facade of the ERP answered:
 *  - every `calculate()`: the input as plain rows (read from the test database in the SQL of the repositories, narrowed
 *    to what the call read under its unit scope; the units and the publishing as `calculate()` read them) and its
 *    whole result;
 *  - every `ownerBalance()` / `artistBalance()` over such a calculation (or a cut of it), with its arguments;
 *  - every `payoutGate()`, `admissionOf()`, `contractThresholds()` and `gateOf()`;
 *  - every layout of the publishing (`snapshotForCalculation`) and every reach of an owner or a pseudonym.
 * Nothing is expected by hand: an expectation is the value the ERP function returned. Equal records are stored once.
 *
 * The worlds are the synthetic ones of the tests (`tests/helpers`): invented ISRCs, names and amounts.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { join } from 'node:path';
import { Decimal } from '../../src/shared/money';
import type { Db } from '../../src/shared/pg-db';
import type { CalculateOptions, Calculation, Modules, Reconciliation } from '../../src/facade/calculation';
import type { PublishingSource } from '../../src/facade/publishing-source';
import type { LinksService } from '../../src/modules/links';
import type { OwnersService } from '../../src/modules/owners';
import type { PubV2Service } from '../../src/modules/pubv2';
import type { SplitsService } from '../../src/modules/splits';

/** The format of a recorded file; the replay of the package refuses another one. */
export const FORMAT = 1;

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

/**
 * A value as JSON, exactly: a Decimal as `{ $d: text }`, a bigint as `{ $n: text }`, a Map as `{ $m: entries }`, a Set
 * as `{ $s: values }`; functions and undefined fields are left out. The replay applies the very same function to the
 * answer of the package and compares the two texts.
 */
export function plain(value: unknown): Json {
  if (value === null || value === undefined) return null;
  if (Decimal.isDecimal(value)) return { $d: value.toFixed() };
  if (typeof value === 'bigint') return { $n: value.toString() };
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value;
  if (value instanceof Map) return { $m: [...(value as Map<unknown, unknown>)].map(([k, v]) => [plain(k), plain(v)]) };
  if (value instanceof Set) return { $s: [...(value as Set<unknown>)].map(plain) };
  if (Array.isArray(value)) return value.map(plain);
  if (typeof value === 'object') {
    const out: { [key: string]: Json } = {};
    for (const [k, v] of Object.entries(value)) if (v !== undefined && typeof v !== 'function') out[k] = plain(v);
    return out;
  }
  return null;
}

const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 24);

/** A service with some methods replaced (the way of `scope.ts`). */
const over = <T extends object>(service: T, methods: Partial<T>): T => Object.assign(Object.create(service) as T, methods);

// ───────────────────────────── the rows, in the SQL of the repositories ─────────────────────────────

/** A percent as the repositories hand it: without the zeros PostgreSQL pads numeric(9,6) with. */
const canonical = (percent: string) => new Decimal(percent).toFixed();
const ISO = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;

async function orgOf(db: Db): Promise<string> {
  const orgs = (await db.query<{ org_id: string }>(`SELECT DISTINCT org_id FROM labels.labels`)).rows;
  if (orgs.length !== 1) throw new Error(`dump-engine: the test world has ${orgs.length} organizations with labels, one expected`);
  return (orgs[0] as { org_id: string }).org_id;
}

async function referenceRows(db: Db) {
  const org = await orgOf(db);
  const rows = async <R extends Record<string, unknown>>(sql: string) => (await db.query<R>(sql, [org])).rows;
  return {
    labels: await rows<{ id: string; name: string }>(`SELECT id, name FROM labels.labels WHERE org_id = $1 ORDER BY name`),
    labelAliases: (await rows<{ alias_norm: string; label_id: string }>(`SELECT alias_norm, label_id FROM labels.label_aliases WHERE org_id = $1 ORDER BY alias_norm`)).map((a) => ({
      aliasNorm: a.alias_norm,
      labelId: a.label_id,
    })),
    owners: (await rows<{ id: string; kind: 'label' | 'person'; merged_into: string | null }>(`SELECT id, kind, merged_into FROM owners.owners WHERE org_id = $1`)).map((o) => ({
      id: o.id,
      kind: o.kind,
      mergedInto: o.merged_into,
    })),
    artists: (await rows<{ id: string; pseudonym: string; owner_id: string | null; merged_into: string | null }>(`SELECT id, pseudonym, owner_id, merged_into FROM owners.artists WHERE org_id = $1`)).map(
      (a) => ({ id: a.id, pseudonym: a.pseudonym, ownerId: a.owner_id, mergedInto: a.merged_into }),
    ),
    documents: (
      await rows<{ id: string; kind: string; file_ref: string | null; requires_approval: boolean; approved_at: string | null; label_id: string | null }>(
        `SELECT id, kind, CASE WHEN file_ref IS NULL OR file_ref = '' THEN NULL ELSE 'file' END AS file_ref, requires_approval,
                to_char(approved_at AT TIME ZONE 'UTC', ${ISO}) AS approved_at, label_id
           FROM owners.documents WHERE org_id = $1`,
      )
    ).map((d) => ({ id: d.id, kind: d.kind, fileRef: d.file_ref, requiresApproval: d.requires_approval, approvedAt: d.approved_at, labelId: d.label_id })),
    contracts: (await rows<{ id: string; owner_id: string; document_id: string; threshold: string | null }>(`SELECT id, owner_id, document_id, payout_threshold_cents::text AS threshold FROM owners.contracts WHERE org_id = $1`)).map(
      (c) => ({ id: c.id, ownerId: c.owner_id, documentId: c.document_id, payoutThresholdCents: c.threshold === null ? null : Number(c.threshold) }),
    ),
    knownPairs: await rows<{ isrc: string; upc: string }>(`SELECT DISTINCT isrc, upc FROM owners.tracks WHERE org_id = $1 AND isrc IS NOT NULL AND upc IS NOT NULL`),
    splits: (await rows<{ id: string; isrc: string; valid_from: string; valid_to: string | null; document_id: string | null }>(
      `SELECT id, isrc, valid_from::text AS valid_from, valid_to::text AS valid_to, document_id FROM splits.splits WHERE org_id = $1 ORDER BY isrc, valid_from`,
    )).map((s) => ({ id: s.id, isrc: s.isrc, validFrom: s.valid_from, validTo: s.valid_to, documentId: s.document_id })),
    // no ORDER BY, as `repo.allShares()`: the rows come in the order of the table
    splitShares: (await rows<{ split_id: string; artist_id: string; percent: string; document_id: string | null; is_mc: boolean }>(
      `SELECT split_id, artist_id, percent::text AS percent, document_id, is_mc FROM splits.split_shares WHERE org_id = $1`,
    )).map((s) => ({ splitId: s.split_id, artistId: s.artist_id, percent: canonical(s.percent), documentId: s.document_id, isMc: s.is_mc })),
    participations: (
      await rows<{ id: string; isrc: string; artist_id: string; percent: string; base: string; funded_from: string; from_artist_id: string | null; valid_from: string; valid_to: string | null; document_id: string | null }>(
        `SELECT id, isrc, artist_id, percent::text AS percent, base, funded_from, from_artist_id, valid_from::text AS valid_from, valid_to::text AS valid_to, document_id
           FROM splits.participations WHERE org_id = $1 ORDER BY isrc, valid_from, id`,
      )
    ).map((p) => ({
      id: p.id, isrc: p.isrc, artistId: p.artist_id, percent: canonical(p.percent), base: p.base, fundedFrom: p.funded_from, fromArtistId: p.from_artist_id,
      validFrom: p.valid_from, validTo: p.valid_to, documentId: p.document_id,
    })),
  };
}

/** Every version with its rows and every participation, in the order of the splits service (`listSplits`). */
async function splitRows(splits: Pick<SplitsService, 'listSplits' | 'listParticipations'>) {
  const versions = await splits.listSplits();
  return {
    splits: versions.map((s) => ({ id: s.id, isrc: s.isrc, validFrom: s.validFrom, validTo: s.validTo, documentId: s.documentId })),
    splitShares: versions.flatMap((s) => s.shares.map((x) => ({ splitId: s.id, artistId: x.artistId, percent: x.percent, documentId: x.documentId, isMc: x.isMc }))),
    participations: (await splits.listParticipations()).map((p) => ({
      id: p.id, isrc: p.isrc, artistId: p.artistId, percent: p.percent, base: p.base, fundedFrom: p.fundedFrom, fromArtistId: p.fromArtistId,
      validFrom: p.validFrom, validTo: p.validTo, documentId: p.documentId,
    })),
  };
}

// ───────────────────────────── the record of one test file ─────────────────────────────

interface TestRecord {
  calcs: string[];
  balances: string[];
  gates: string[];
  layouts: string[];
  reaches: string[];
}
type CalcStep = { fn: 'cutCalculation'; asOf: string } | { fn: 'cutCalculationBy'; masterTo: string; publishingTo: string; adsTo: string } | { fn: 'underLabel'; labelId: string };

const tables = { inputs: new Map<string, Json>(), calcs: new Map<string, Json>(), balances: new Map<string, Json>(), gates: new Map<string, Json>(), layouts: new Map<string, Json>(), reaches: new Map<string, Json>() };
const tests = new Map<string, TestRecord>();
const counters = { calculate: 0, calculateWithLayers: 0, balance: 0, balanceUntracked: 0, gate: 0, layout: 0, reach: 0 };

/** A calculation object of the ERP → the recorded calculation it is, or was cut from. */
const calcRefs = new WeakMap<Calculation, { calc: string; steps: CalcStep[] }>();
const positions = new WeakMap<object, Map<unknown, number>>();

let currentTest = () => '(outside a test)';
export function setCurrentTest(fn: () => string): void {
  currentTest = fn;
}
/**
 * The name a test is recorded under. The title of a golden case tells its business story after the case code
 * (`G17 (M28, E25): …`) and may name a counterparty; only the code goes into the other repository.
 */
const recordedName = (title: string) =>
  title
    .split(' > ')
    .map((part) => (/^G\d/.test(part) ? (part.split(':')[0] as string) : part))
    .join(' > ');

function testRecord(): TestRecord {
  const name = recordedName(currentTest());
  let t = tests.get(name);
  if (!t) tests.set(name, (t = { calcs: [], balances: [], gates: [], layouts: [], reaches: [] }));
  return t;
}
function put(table: Map<string, Json>, list: string[], record: Json): string {
  const key = hash(record);
  if (!table.has(key)) table.set(key, record);
  if (!list.includes(key)) list.push(key);
  return key;
}

// ───────────────────────────── the wrappers ─────────────────────────────

/** What the replay compares of a calculation: the result without functions, and what its functions answer. */
function projection(calc: Calculation, reconciliation: Reconciliation[], documentIds: string[]) {
  return {
    units: calc.units,
    publishing: calc.publishing,
    ads: calc.ads,
    adPositions: Object.fromEntries(calc.adPositions),
    believeFiles: calc.believeFiles,
    reconciliation,
    artistIndex: [...calc.artistIndex].map(([id, a]) => [id, { id: a.id, pseudonym: a.pseudonym, ownerId: a.ownerId }]),
    confirmedOwners: [...calc.confirmedOwners].sort(),
    ownLabels: calc.ownLabels,
    confirmedOwnersUnder: Object.fromEntries(calc.ownLabels.map((l) => [l.id, [...calc.confirmedOwnersUnder(l.id)].sort()])),
    documents: Object.fromEntries([...new Set(documentIds)].sort().map((id) => [id, { status: calc.documentStatus(id), kind: calc.documentKind(id) ?? null }])),
  };
}

export async function recordCalculate(
  real: { calculate: (m: Modules, extra?: string[], opts?: CalculateOptions) => Promise<Calculation>; reconcile: (calc: Calculation) => Reconciliation[] },
  m: Modules,
  extraDocumentIds: string[] = [],
  opts: CalculateOptions = {},
): Promise<Calculation> {
  if (opts.layers) {
    // a list of layers is functions: such a call (the broken-layer test) cannot be a recorded case
    counters.calculateWithLayers++;
    return real.calculate(m, extraDocumentIds, opts);
  }
  const ref = await referenceRows(m.db);
  const cap: {
    snapshot?: Awaited<ReturnType<Modules['sources']['snapshot']>>;
    publishing?: Awaited<ReturnType<PublishingSource['snapshotForCalculation']>>;
    ads?: Awaited<ReturnType<Modules['ads']['list']>>;
    index?: Awaited<ReturnType<SplitsService['index']>>;
    pairs?: Set<string>;
  } = {};
  const wrapped: Modules = {
    ...m,
    sources: over(m.sources, { snapshot: async (f) => (cap.snapshot = await m.sources.snapshot(f)) }),
    publishing: over(m.publishing, { snapshotForCalculation: async (o) => (cap.publishing = await m.publishing.snapshotForCalculation(o)) }),
    ads: over(m.ads, { list: async (f) => (cap.ads = await m.ads.list(f)) }),
    splits: over(m.splits, { index: async (f) => (cap.index = await m.splits.index(f)) }),
    owners: over(m.owners, { knownPairs: async (f) => (cap.pairs = await m.owners.knownPairs(f)) }),
  };
  const calc = await real.calculate(wrapped, extraDocumentIds, opts);
  const { index, pairs } = cap;
  if (!cap.snapshot || !cap.publishing || !index || !pairs) throw new Error('dump-engine: calculate() did not read the sources, the publishing, the splits or the known pairs');
  // The unit scope of the call (D-161) narrows what calculate() reads. What it did read is asked of the very index
  // and set it was given: a version, a participation or a pair the index does not have is not part of the input.
  const splits = ref.splits.filter((s) => index.at(s.isrc, s.validFrom)?.splitId === s.id);
  const splitIds = new Set(splits.map((s) => s.id));
  const participations = ref.participations.filter((p) => index.participationsAt(p.isrc, p.validFrom).some((x) => x.id === p.id));
  const input = {
    units: cap.snapshot.units.map((u) => ({ ...u, netPico: u.netPico.toString() })),
    believeFiles: cap.snapshot.files,
    labels: ref.labels,
    labelAliases: ref.labelAliases,
    artists: ref.artists,
    owners: ref.owners,
    documents: ref.documents,
    contracts: ref.contracts,
    knownPairs: ref.knownPairs.filter((p) => pairs.has(`${p.isrc}|${p.upc}`)),
    splits,
    splitShares: ref.splitShares.filter((s) => splitIds.has(s.splitId)),
    participations,
    publishing: { ...cap.publishing, lines: cap.publishing.lines.map((l) => ({ ...l, payablePico: l.payablePico.toString() })) },
    ads: cap.ads ?? [],
  };
  const options = { extraDocumentIds, ...(opts.traceIsrc !== undefined ? { traceIsrc: opts.traceIsrc } : {}) };
  const t = testRecord();
  const inputKey = hash([input, options]);
  if (!tables.inputs.has(inputKey)) tables.inputs.set(inputKey, plain({ input, options }));
  const documentIds = [...ref.documents.map((d) => d.id), ...extraDocumentIds];
  const key = put(tables.calcs, t.calcs, { input: inputKey, documentIds, expected: plain(projection(calc, real.reconcile(calc), documentIds)) });
  calcRefs.set(calc, { calc: key, steps: [] });
  counters.calculate++;
  return calc;
}

export function derived(from: Calculation, to: Calculation, step: CalcStep): void {
  const ref = calcRefs.get(from);
  if (ref && to !== from) calcRefs.set(to, { calc: ref.calc, steps: [...ref.steps, step] });
}

/** The places of the given objects in a list, by identity; undefined when one of them is not of the list. */
function placesIn(list: object[], items: object[] | undefined): number[] | null | undefined {
  if (items === undefined) return undefined;
  let at = positions.get(list);
  if (!at) positions.set(list, (at = new Map(list.map((x, i) => [x, i]))));
  const out: number[] = [];
  for (const x of items) {
    const i = at.get(x);
    if (i === undefined) return null;
    out.push(i);
  }
  return out;
}

export function recordBalance(
  kind: 'owner' | 'artist',
  calc: Calculation,
  id: string,
  ops: unknown,
  f: unknown,
  index: { units?: object[]; publishing?: object[]; owner?: { units?: object[]; publishing?: object[] } } | undefined,
  view: unknown,
  result: unknown,
): void {
  counters.balance++;
  const ref = calcRefs.get(calc);
  const units = placesIn(calc.units, index?.units);
  const publishing = placesIn(calc.publishing, index?.publishing);
  const ownerUnits = placesIn(calc.units, index?.owner?.units);
  const ownerPublishing = placesIn(calc.publishing, index?.owner?.publishing);
  if (!ref || units === null || publishing === null || ownerUnits === null || ownerPublishing === null) {
    // a calculation not recorded (made by hand in a test, or with a layer list), or an index of another calculation
    counters.balanceUntracked++;
    return;
  }
  const places =
    index === undefined
      ? null
      : { ...(units ? { units } : {}), ...(publishing ? { publishing } : {}), ...(index.owner ? { owner: { ...(ownerUnits ? { units: ownerUnits } : {}), ...(ownerPublishing ? { publishing: ownerPublishing } : {}) } } : {}) };
  put(tables.balances, testRecord().balances, { kind, calc: ref.calc, steps: plain(ref.steps), id, ops: plain(ops), f: plain(f ?? {}), index: places, view: plain(view), expected: plain(result) });
}

export function recordGate(fn: 'payoutGate' | 'admissionOf' | 'contractThresholds' | 'gateOf', args: unknown, result: unknown): void {
  counters.gate++;
  put(tables.gates, testRecord().gates, { fn, args: plain(args), expected: plain(result) });
}

export async function recordLayout(
  db: Db,
  m: { pubv2: PubV2Service; links: LinksService; owners: OwnersService; splits: SplitsService },
  o: { lines?: boolean } | undefined,
  result: Awaited<ReturnType<PublishingSource['snapshotForCalculation']>>,
): Promise<void> {
  const ref = await referenceRows(db);
  const term = (t: Awaited<ReturnType<LinksService['ownerTerms']>>[number]) => ({
    id: t.id, ownerId: t.ownerId, percent: t.percent, validFrom: t.validFrom, validTo: t.validTo, documentId: t.documentId, isrc: t.isrc, createdAt: t.createdAt,
  });
  const rows = {
    songwriters: (await m.pubv2.listSongwriters()).map((w) => ({ id: w.id, name: w.name })),
    songwriterOwners: (await m.links.songwriterOwners()).map((l) => ({ songwriterId: l.songwriterId, ownerId: l.ownerId })),
    songOwners: (await m.links.songOwners()).map((l) => ({ songId: l.songId, ownerId: l.ownerId })),
    songIsrcs: (await m.links.songIsrcs()).map((l) => ({ songId: l.songId, isrc: l.isrc })),
    ownerTerms: (await m.links.ownerTerms()).map(term),
    isrcTerms: (await m.links.isrcTerms()).map(term),
    songSplits: (await m.links.songSplits()).map((v) => ({ id: v.id, songId: v.songId, validFrom: v.validFrom, validTo: v.validTo, rows: v.rows.map((r) => ({ artistId: r.artistId, share: r.share })) })),
    accruals: (await m.pubv2.linesForCalculation()).map((l) => ({ ...l, payablePico: l.payablePico.toString() })),
  };
  counters.layout++;
  put(tables.layouts, testRecord().layouts, {
    rows: plain(rows),
    ref: plain({ artists: ref.artists, owners: ref.owners, ...(await splitRows(m.splits)) }),
    opts: plain(o ?? {}),
    expected: plain(result),
  });
}

export async function recordReach(fn: 'ownerReach' | 'ownersReach' | 'artistReach' | 'artistsReach', modules: Modules, ids: unknown, result: unknown): Promise<void> {
  const ref = await referenceRows(modules.db);
  const ads = (await modules.ads.list({})).map((a) => ({ isrc: a.isrc, artistId: a.artistId, active: a.active }));
  counters.reach++;
  put(tables.reaches, testRecord().reaches, { fn, rows: plain({ artists: ref.artists, owners: ref.owners, ...(await splitRows(modules.splits)), ads }), ids: plain(ids), expected: plain(result) });
}

/** Writes `<dir>/<name>.json.gz`: the tables of the unique records and, per test, the records it made. */
export function writeRecord(dir: string, name: string, source: string): void {
  if (tests.size === 0) return;
  mkdirSync(dir, { recursive: true });
  const table = (m: Map<string, Json>) => Object.fromEntries(m);
  const body = {
    format: FORMAT,
    source,
    counters,
    inputs: table(tables.inputs),
    calcs: table(tables.calcs),
    balances: table(tables.balances),
    gates: table(tables.gates),
    layouts: table(tables.layouts),
    reaches: table(tables.reaches),
    tests: [...tests].map(([test, t]) => ({ test, ...t })),
  };
  // gzip: the records of one test file are megabytes of JSON whose ids change with every run
  writeFileSync(join(dir, `${name}.json.gz`), gzipSync(JSON.stringify(body), { level: 9 }));
}
