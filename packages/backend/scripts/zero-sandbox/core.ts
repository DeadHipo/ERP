/**
 * Stage 4.3 of the zero-erp integration: the core of the ERP run over an input of plain rows (`input.ts`).
 *
 * Nothing of the money is written here. `calculate()`, the layers, `reconcile()`, `ownerBalance()`, `artistBalance()`,
 * the gate, the advertising and the publishing layout are the functions of `src/facade`, imported as they are. What
 * this file adds is the seam the contract names (`engine_contract.md` §3, I-002, I-003): the reads of `calculate()`
 * answered from rows in memory instead of the repositories. The pure rules that today live inside the module services
 * (the split index, the label index, the pseudonym index, the confirmed owners) are restated over rows below, each
 * with the place of its original; `compare.ts --control` proves on the live data that they give the result of the
 * ERP byte for byte (the same rows through this file against `calculate()` over the real services).
 *
 * `evaluate()` is the one evaluation both sides of a comparison run: the list of the payables (`aggregates.ts`
 * `ownerPayables`), the balances of the pseudonyms (`artist-view.ts` `artistBalances`) and the gate of a pseudonym
 * (`context.ts` `artistBalanceWithReach`), step for step.
 */
import { Decimal, floorToCents, sum } from '../../src/shared/money';
import type { Db } from '../../src/shared/pg-db';
import { documentStatus, type OwnersService } from '../../src/modules/owners';
import { normalizeLabelString, type LabelOfRecord, type LabelsService } from '../../src/modules/labels';
import type { FundedFrom, ParticipationAtDate, ParticipationBase, SplitAtDate, SplitsService } from '../../src/modules/splits';
import { createSourcesService, type BelieveColumnar, type SourceFilesRegistry, type SourcesService } from '../../src/modules/sources';
import type { AdsService } from '../../src/modules/ads';
import type { LinksService } from '../../src/modules/links';
import type { PubV2Service } from '../../src/modules/pubv2';
import type { SettlementsService } from '../../src/modules/settlements';
import type { AuditService } from '../../src/modules/audit';
import { calculate, reconcile, type Calculation, type Modules } from '../../src/facade/calculation';
import { artistBalance, artistUnitIndex, ownerBalance, ownerIndex, type ArtistMoney, type OwnerBalance } from '../../src/facade/balance';
import { admissionIndex, admissionOf, contractThresholds } from '../../src/facade/admission';
import { payoutGate, type PayoutGate } from '../../src/facade/payout-gate';
import { createFacadeContext } from '../../src/facade/context';
import { pubV2Source } from '../../src/facade/publishing-source';
import type { CoreInput } from './input';

// ───────────────────────────── the reads of the core, answered from rows ─────────────────────────────

/** What `evaluate()` reads besides `calculate()`: the operations and the admission rows (`context.ts:258–272`). */
export type BalanceReads = Pick<SettlementsService, 'listOperations' | 'allOperations' | 'listPayees' | 'listHolds' | 'listAnswers'>;

export interface Runtime {
  modules: Modules;
  settlements: BalanceReads;
}

/** Follows `mergedInto` to the surviving row (`owners/service.ts:200–208`; the same limit of 50). */
function resolve(id: string, get: (id: string) => { mergedInto: string | null } | undefined): string {
  let current = id;
  for (let i = 0; i < 50; i++) {
    const row = get(current);
    if (!row || !row.mergedInto) return current;
    current = row.mergedInto;
  }
  throw new Error(`Merge chain too long for ${id}`);
}

type OwnersReads = Pick<
  OwnersService,
  'artistIndex' | 'confirmedOwnerIds' | 'confirmedContracts' | 'listOwners' | 'knownPairs' | 'documentInfo' | 'documentStatuses' | 'ownerResolver' | 'approvedContracts'
>;

function ownersOver(input: CoreInput): OwnersReads {
  const docs = new Map(input.documents.map((d) => [d.id, d]));
  const ownersById = new Map(input.owners.map((o) => [o.id, o]));
  const artistsById = new Map(input.artists.map((a) => [a.id, a]));
  /** `approvedContractLabel` (`owners/service.ts:164–173`): the label of the document of a confirming contract. */
  const approvedLabel = (c: { documentId: string }): string | null | undefined => {
    const d = docs.get(c.documentId);
    if (!d || documentStatus(d) !== 'approved') return undefined;
    return d.labelId;
  };
  /** `computeConfirmedOwners` without a label (`owners/service.ts:149–158`). */
  const confirmed = () => new Set(input.contracts.filter((c) => approvedLabel(c) !== undefined).map((c) => c.ownerId));
  return {
    /** `owners/service.ts:653–681`; `status` is not read by the money (the contract leaves it out): owner or none. */
    artistIndex: () => {
      const result: Awaited<ReturnType<OwnersService['artistIndex']>> = new Map();
      for (const a of input.artists) {
        const rid = resolve(a.id, (id) => artistsById.get(id));
        const r = artistsById.get(rid) ?? a;
        const ownerId = r.ownerId ? resolve(r.ownerId, (id) => ownersById.get(id)) : null;
        result.set(a.id, { id: rid, pseudonym: r.pseudonym, ownerId, status: ownerId ? 'unconfirmed' : 'no_owner' });
      }
      return Promise.resolve(result);
    },
    confirmedOwnerIds: () => Promise.resolve(confirmed()),
    /** `owners/service.ts:541–558`. */
    confirmedContracts: () => {
      const seen = new Set<string>();
      const out: { ownerId: string; labelId: string | null }[] = [];
      for (const c of input.contracts) {
        const labelId = approvedLabel(c);
        if (labelId === undefined) continue;
        const key = `${c.ownerId}|${labelId ?? ''}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ ownerId: c.ownerId, labelId });
      }
      return Promise.resolve(out);
    },
    /** `owners/service.ts:512–519`: the living owners. The name is not part of the input. */
    listOwners: () => {
      const ok = confirmed();
      return Promise.resolve(
        input.owners
          .filter((o) => o.mergedInto === null)
          .map((o) => ({ id: o.id, name: '', kind: o.kind, ipi: null, status: ok.has(o.id) ? ('confirmed' as const) : ('waiting_documents' as const), origin: '', aliases: [], createdAt: '' })),
      );
    },
    /** `owners/service.ts:754–756`. */
    knownPairs: (filter = {}) => {
      const only = filter.isrcs ? new Set(filter.isrcs) : undefined;
      return Promise.resolve(new Set(input.knownPairs.filter((p) => !only || only.has(p.isrc)).map((p) => `${p.isrc}|${p.upc}`)));
    },
    /** `owners/service.ts:871–878`: only the documents asked for. */
    documentInfo: (ids) => {
      const out = new Map<string, { status: ReturnType<typeof documentStatus>; kind: string }>();
      for (const id of new Set(ids)) {
        const d = docs.get(id);
        if (d) out.set(id, { status: documentStatus(d), kind: d.kind });
      }
      return Promise.resolve(out);
    },
    documentStatuses: (ids) => {
      const out = new Map<string, ReturnType<typeof documentStatus>>();
      for (const id of new Set(ids)) {
        const d = docs.get(id);
        if (d) out.set(id, documentStatus(d));
      }
      return Promise.resolve(out);
    },
    /** `owners/service.ts:570–574`. */
    ownerResolver: () => Promise.resolve((id: string) => resolve(id, (x) => ownersById.get(x))),
    /** `owners/service.ts:1003–1035`: the confirming contracts with the label and the approval of their document. */
    approvedContracts: () =>
      Promise.resolve(
        input.contracts.flatMap((c) => {
          const d = docs.get(c.documentId);
          if (approvedLabel(c) === undefined || !d) return [];
          return [{ id: c.id, ownerId: c.ownerId, number: null, documentId: c.documentId, title: '', documentKind: d.kind, labelId: d.labelId, approvedAt: d.approvedAt, approvedBy: null, payoutThresholdCents: c.payoutThresholdCents }];
        }),
      ),
  };
}

const HUNDRED = new Decimal(100);
/** `splits/service.ts:29`. */
const FUNDED_ORDER: FundedFrom[] = ['top', 'artist_pool', 'artist_share', 'label_share'];
/** `splits/service.ts:123–124`: `validTo` is exclusive (D-025). */
const covers = (s: { validFrom: string; validTo: string | null }, date: string) => s.validFrom <= date && (s.validTo === null || date < s.validTo);

type SplitsReads = Pick<SplitsService, 'index' | 'listSplits' | 'listParticipations'>;

function splitsOver(input: CoreInput): SplitsReads {
  return {
    /** `splits/service.ts:580–658`, the part after the reads. */
    index: (filter = {}) => {
      const only = filter.isrcs ? new Set(filter.isrcs) : undefined;
      const allSplits = only ? input.splits.filter((s) => only.has(s.isrc)) : input.splits;
      const ids = only ? new Set(allSplits.map((s) => s.id)) : undefined;
      const allShares = ids ? input.splitShares.filter((s) => ids.has(s.splitId)) : input.splitShares;
      const allParts = only ? input.participations.filter((p) => only.has(p.isrc)) : input.participations;
      const partsByIsrc = new Map<string, typeof allParts>();
      for (const p of allParts) {
        const list = partsByIsrc.get(p.isrc) ?? [];
        list.push(p);
        partsByIsrc.set(p.isrc, list);
      }
      const byIsrc = new Map<string, typeof allSplits>();
      for (const s of allSplits) {
        const list = byIsrc.get(s.isrc) ?? [];
        list.push(s);
        byIsrc.set(s.isrc, list);
      }
      const sharesBySplit = new Map<string, SplitAtDate['shares']>();
      for (const sh of allShares) {
        const list = sharesBySplit.get(sh.splitId) ?? [];
        list.push({ artistId: sh.artistId, percent: new Decimal(sh.percent), documentId: sh.documentId, isMc: sh.isMc });
        sharesBySplit.set(sh.splitId, list);
      }
      const cache = new Map<string, SplitAtDate | undefined>();
      return Promise.resolve({
        isrcs: () => [...byIsrc.keys()],
        documentIds: () => [
          ...new Set(
            [...[...byIsrc.values()].flat().map((s) => s.documentId), ...allShares.map((s) => s.documentId), ...allParts.map((p) => p.documentId)].filter(
              (d): d is string => !!d,
            ),
          ),
        ],
        participationsAt(isrc: string, date: string): ParticipationAtDate[] {
          return (partsByIsrc.get(isrc) ?? [])
            .filter((p) => covers(p, date))
            .sort((a, b) => FUNDED_ORDER.indexOf(a.fundedFrom) - FUNDED_ORDER.indexOf(b.fundedFrom) || a.validFrom.localeCompare(b.validFrom) || a.id.localeCompare(b.id))
            .map((p) => ({ id: p.id, artistId: p.artistId, percent: new Decimal(p.percent), base: p.base, fundedFrom: p.fundedFrom, fromArtistId: p.fromArtistId, documentId: p.documentId }));
        },
        at(isrc: string, date: string): SplitAtDate | undefined {
          const key = `${isrc}|${date}`;
          if (cache.has(key)) return cache.get(key);
          const s = (byIsrc.get(isrc) ?? []).find((x) => covers(x, date));
          const shares = s ? (sharesBySplit.get(s.id) ?? []) : [];
          const result = s ? { splitId: s.id, documentId: s.documentId, shares, ourShare: HUNDRED.sub(sum(shares.map((x) => x.percent))) } : undefined;
          cache.set(key, result);
          return result;
        },
      });
    },
    /** `splits/service.ts:134–147, 549–566`: every version with its rows (the publishing layout reads the pseudonyms). */
    listSplits: () => {
      const sharesOf = new Map<string, typeof input.splitShares>();
      for (const sh of input.splitShares) {
        const list = sharesOf.get(sh.splitId) ?? [];
        list.push(sh);
        sharesOf.set(sh.splitId, list);
      }
      return Promise.resolve(
        input.splits.map((s) => {
          const own = sharesOf.get(s.id) ?? [];
          return {
            id: s.id, isrc: s.isrc, validFrom: s.validFrom, validTo: s.validTo, documentId: s.documentId, origin: '', note: null,
            shares: own.map((x) => ({ artistId: x.artistId, percent: x.percent, documentId: x.documentId, isMc: x.isMc })),
            ourShare: HUNDRED.sub(sum(own.map((x) => new Decimal(x.percent)))).toFixed(),
          };
        }),
      );
    },
    listParticipations: () =>
      Promise.resolve(
        input.participations.map((p) => ({
          id: p.id, isrc: p.isrc, artistId: p.artistId, percent: p.percent, base: p.base as ParticipationBase, fundedFrom: p.fundedFrom, fromArtistId: p.fromArtistId,
          validFrom: p.validFrom, validTo: p.validTo, documentId: p.documentId, origin: '', note: null,
        })),
      ),
  };
}

type LabelsReads = Pick<LabelsService, 'index'>;

function labelsOver(input: CoreInput): LabelsReads {
  return {
    /** `labels/service.ts:128–145`; the accounts of a label are read at load only, never by the calculation. */
    index: () => {
      const rows = input.labels;
      const byId = new Map(rows.map((l) => [l.id, l]));
      const byAlias = new Map(input.labelAliases.map((a) => [a.aliasNorm, a.labelId]));
      return Promise.resolve({
        normalize: normalizeLabelString,
        labelName: (id: string): string | undefined => byId.get(id)?.name,
        labelOfAccount: (_account: string): string | undefined => undefined,
        // zero-erp has no books (D-425): the book of a label is the label
        bookName: (id: string): string | undefined => byId.get(id)?.name,
        labelOfBook: (id: string): string | undefined => (byId.has(id) ? id : undefined),
        booksOf: (labelId: string): { id: string; name: string; isMain: boolean }[] => (byId.has(labelId) ? [{ id: labelId, name: byId.get(labelId)?.name ?? labelId, isMain: true }] : []),
        ownLabels: (): { id: string; name: string }[] => rows.map((l) => ({ id: l.id, name: l.name })),
        labelOf(labelString: string): LabelOfRecord | undefined {
          const l = byId.get(byAlias.get(normalizeLabelString(labelString)) ?? '');
          return l ? { id: l.id, name: l.name } : undefined;
        },
      });
    },
  };
}

function settlementsOver(input: CoreInput): BalanceReads {
  return {
    /** `settlements/repository.ts:96–130`: the rows as read; the evaluation asks for all of them. */
    listOperations: (f = {}) => Promise.resolve(input.operations.filter((o) => !f.ownerId || o.ownerId === f.ownerId)),
    allOperations: () => Promise.resolve(input.operations),
    listPayees: (f = {}) => Promise.resolve(input.payees.filter((p) => (!f.ownerId || p.ownerId === f.ownerId) && (f.active === undefined || p.active === f.active))),
    listHolds: (f = {}) => Promise.resolve(input.holds.filter((h) => (!f.ownerId || h.ownerId === f.ownerId) && (!f.status || h.status === f.status))),
    listAnswers: (f = {}) => Promise.resolve(input.answers.filter((a) => (!f.ownerId || a.ownerId === f.ownerId) && (f.active === undefined || a.active === f.active))),
  };
}

/** A `Db` of rows in memory: one consistent version by construction, nothing to write. */
const memoryDb = {
  snapshot: <T>(fn: () => Promise<T>) => fn(),
  transaction: () => Promise.reject(new Error('zero-sandbox: the core writes nothing')),
  orm: () => {
    throw new Error('zero-sandbox: the core over rows has no SQL');
  },
} as unknown as Db;

/**
 * The modules `calculate()` reads, answered from the rows of `input`. The Believe units come through the real sources
 * service (the album lines of D-209 included) from `columnar`, for the files of the input.
 */
export function runtimeOver(input: CoreInput, columnar: BelieveColumnar, orgId: string): Runtime {
  const owners = ownersOver(input) as OwnersService;
  const splits = splitsOver(input) as SplitsService;
  const labels = labelsOver(input) as LabelsService;
  const registry = {
    orgId,
    /** `sources/registry.ts:208–213`: the loaded files by report month and account. */
    loaded: () =>
      Promise.resolve(
        [...input.files]
          .sort((a, b) => a.reportingMonth.localeCompare(b.reportingMonth) || a.account.localeCompare(b.account))
          .map((f) => ({
            id: f.id, source: 'believe', account: f.account, reportingMonth: f.reportingMonth, reportId: null, fileName: f.fileName, storedPath: '', sha256: f.sha256,
            status: 'loaded' as const, lineCount: null, netTotal: null, grossTotal: null, uploadedBy: '', labelId: f.labelId, createdAt: '', updatedAt: '',
          })),
      ),
  } as unknown as SourceFilesRegistry;
  const sources: SourcesService = createSourcesService({ registry, columnar, storageDir: '' });
  const p = input.publishing;
  const links = {
    songwriterOwners: () => Promise.resolve(p.songwriterOwners),
    ownerTerms: () => Promise.resolve(p.ownerTerms),
    isrcTerms: () => Promise.resolve(p.isrcTerms),
    songIsrcs: () => Promise.resolve(p.songIsrcs),
    songOwners: () => Promise.resolve(p.songOwners),
    songSplits: () => Promise.resolve(p.songSplits),
  } as unknown as LinksService;
  const pubv2 = {
    listSongwriters: () => Promise.resolve(p.songwriters.map((w) => ({ id: w.id, name: w.name, aliases: [], songs: 0, periods: [], payable: '0' }))),
    linesForCalculation: () => Promise.resolve(p.accruals),
  } as unknown as PubV2Service;
  const ads = { list: () => Promise.resolve(input.ads.filter((a) => a.active)) } as unknown as AdsService;
  // the sandbox has no buyout registry: the master layer and the publishing read none
  const buyouts = { activeItems: () => Promise.resolve([]) };
  const publishing = pubV2Source(memoryDb, { pubv2, links, owners, splits, buyouts });
  return { modules: { db: memoryDb, owners, splits, labels, sources, publishing, ads, buyouts, adTerms: { activeTerms: () => Promise.resolve([]) } }, settlements: settlementsOver(input) };
}

/** A columnar whose `units` reads are remembered: the two sides of a comparison read the same files once. */
export function rememberUnits(columnar: BelieveColumnar): BelieveColumnar {
  const seen = new Map<string, ReturnType<BelieveColumnar['units']>>();
  const units: BelieveColumnar['units'] = (fileIds, filter = {}) => {
    const key = JSON.stringify([fileIds, filter]);
    let answer = seen.get(key);
    if (!answer) seen.set(key, (answer = columnar.units(fileIds, filter)));
    return answer;
  };
  return Object.assign(Object.create(columnar) as BelieveColumnar, { units });
}

// ───────────────────────────── the evaluation, the same for both sides ─────────────────────────────

/** A flat record of exact strings: the fields compared byte for byte, by name. */
export type Flat = Record<string, string>;

export interface Outcome {
  /** A / B / C (per reason) / ours per source, account and month, and per book inside it. Key `source|account|month`. */
  recon: Map<string, Flat>;
  /** The key of every unit: `account|isrc|upc|reportingMonth|salesMonth|labelName`, in calculation order. */
  unitKeys: string[];
  /** The whole result of every unit as one JSON text (status, label share, every allocation), same order. */
  unitSigs: string[];
  /** The publishing results summed by `reportMonth|label|owner|pseudonym|category|reason`. */
  publishing: Map<string, Flat>;
  /** Every living pseudonym: its whole `ArtistMoney` (every field, every list element by its key), its gate. */
  artists: Map<string, Flat>;
  /** Every living owner: its whole `OwnerBalance` (every field, every list element by its key), its gate. */
  owners: Map<string, Flat>;
  /** The advertising results by expense id. */
  ads: Map<string, Flat>;
  totals: { units: number; A: Decimal; publishingA: Decimal };
}

const dec = (d: Decimal) => d.toFixed();
export const gateText = (g: PayoutGate) => ({ 'gate.allowed': String(g.allowed), 'gate.reason': g.reason ?? '', 'gate.amountCents': String(g.amountCents) });

/**
 * The fields that name an element of an array, by the name of the array (I-130). An array is compared element by
 * element under this key, never by position and never by length alone; an array of objects without a line here stops
 * the run, so that no list is skipped unnoticed.
 */
const ARRAY_KEYS: Record<string, readonly string[]> = {
  /** `OwnerBalance.artists`: one row per pseudonym. */
  artists: ['artistId'],
  /** `ArtistBalance.tracks`: one row per ISRC. */
  tracks: ['isrc'],
  /** `PositionView`: the position of an advance, per operation and pseudonym. */
  positions: ['operationId', 'artistId'],
  /** `AdChargeView`: a charge of an expense on a pseudonym in a role. */
  ads: ['adId', 'artistId', 'role'],
  pendingOperations: ['operationId'],
  /** `PeriodMonth`. */
  byMonth: ['month'],
  paidByYear: ['year'],
  /** A publishing line has no id: the period, the work, the category and the reason; equal keys are numbered below. */
  publishing: ['period', 'workTitle', 'category', 'reason'],
};

// `Decimal.isDecimal`, not `instanceof`: the engine package of zero-erp has its own copy of decimal.js (`--engine`).
const leafText = (value: unknown): string | undefined =>
  Decimal.isDecimal(value) ? dec(value) : typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint' ? String(value) : undefined;

/**
 * Every Decimal, string, number and boolean leaf of a value as `path → text`. An object is walked by field name. An
 * array is walked in full: the path of an element is `name[key]`, the key from `ARRAY_KEYS` (a string or a number is
 * its own key). Elements with one key are told apart by their whole content, sorted, as `key#2`, `key#3`: the order
 * of the array never decides. `null` and `undefined` give no path.
 */
export function flatten(value: unknown, prefix: string, into: Flat, name = ''): void {
  if (value === null || value === undefined) return;
  const leaf = leafText(value);
  if (leaf !== undefined) into[prefix] = leaf;
  else if (Array.isArray(value)) {
    const fields = ARRAY_KEYS[name];
    const groups = new Map<string, { flat: Flat; text: string }[]>();
    for (const element of value as unknown[]) {
      const own = leafText(element);
      let key: string;
      if (own !== undefined) key = own;
      else if (!fields || typeof element !== 'object' || element === null || Array.isArray(element)) throw new Error(`zero-sandbox: the array "${name}" at "${prefix}" has no key in ARRAY_KEYS`);
      else key = fields.map((f) => leafText((element as Record<string, unknown>)[f]) ?? '').join('|');
      const flat: Flat = {};
      flatten(element, '', flat);
      const text = JSON.stringify(Object.entries(flat).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
      const list = groups.get(key);
      if (list) list.push({ flat, text });
      else groups.set(key, [{ flat, text }]);
    }
    for (const [key, list] of groups) {
      list.sort((a, b) => (a.text < b.text ? -1 : a.text > b.text ? 1 : 0));
      for (const [i, e] of list.entries()) {
        const at = `${prefix}[${key}${i === 0 ? '' : `#${i + 1}`}]`;
        for (const [k, v] of Object.entries(e.flat)) into[k === '' ? at : `${at}.${k}`] = v;
      }
    }
  } else if (typeof value === 'object') for (const [k, v] of Object.entries(value)) flatten(v, prefix ? `${prefix}.${k}` : k, into, k);
}

/** The result of one unit as text: equal texts = equal results, byte for byte; the allocations in a fixed order. */
export function unitSignature(u: Calculation['units'][number]): string {
  const rows = u.allocations
    .map((a) => [a.artistId, a.ownerId ?? '', a.layer, a.kind, a.ruleId, a.documentId ?? '', dec(a.percent), dec(a.amount), a.category, a.reason ?? '', a.assumption ?? ''])
    .sort((x, y) => (x.join('|') < y.join('|') ? -1 : x.join('|') > y.join('|') ? 1 : 0));
  const shortfalls = u.shortfalls.map((s) => [s.ruleId, dec(s.missing), s.why]).sort((x, y) => (x.join('|') < y.join('|') ? -1 : 1));
  return JSON.stringify({ n: dec(u.net), st: u.status, ol: u.ourLabelId ?? '', bl: u.bookLabelId ?? '', ls: dec(u.labelShare), lc: u.labelShareCategory, a: rows, sf: shortfalls });
}

export interface EvaluateOptions {
  /** `PAYOUT_THRESHOLD_CENTS` of the ERP (`main.ts:14`): the default threshold of the gate. */
  thresholdCents: number;
}

/**
 * One full calculation and every balance over it. The steps are those of `ownerPayables` (`aggregates.ts:211–262`),
 * `artistBalances` (`artist-view.ts:99–140`) and the gate of a pseudonym (`context.ts:316–349`).
 */
export async function evaluate(rt: Runtime, opts: EvaluateOptions): Promise<Outcome> {
  const { modules: m, settlements } = rt;
  // `gateOf` is the function of the facade context; of the context it reads only the default threshold.
  const { gateOf } = createFacadeContext(
    { db: m.db, orgId: '', dataDir: '', sources: m.sources, payoutThresholdCents: opts.thresholdCents },
    { db: m.db, owners: m.owners, splits: m.splits, labels: m.labels, sources: m.sources, settlements: settlements as SettlementsService, publishing: m.publishing, buyouts: m.buyouts, audit: {} as AuditService, ads: m.ads, adTerms: m.adTerms },
  );
  // context.ts:138–142: the documents of the operations are documents of the calculation
  const docIds = (await settlements.allOperations()).flatMap((o) => [o.documentId, o.paymentProofId].filter((x): x is string => !!x));
  const { list, ops, admission } = await m.db.snapshot(async () => ({
    list: await m.owners.listOwners(),
    ops: await settlements.listOperations({}),
    admission: await admissionIndex(settlements, contractThresholds(await m.owners.approvedContracts(), undefined)),
  }));
  const calc = await calculate(m, docIds);

  // aggregates.ts:232–262: one ownerBalance per living owner, its admission, its gate
  const index = ownerIndex(calc);
  const opsOf = new Map<string, typeof ops>();
  for (const o of ops) if (o.ownerId) opsOf.set(o.ownerId, [...(opsOf.get(o.ownerId) ?? []), o]);
  const canon = (a: string) => calc.artistIndex.get(a)?.id ?? a;
  const admissionFor = (ownerId: string) =>
    admissionOf(admission.byOwner.get(ownerId), { active: admission.active, thresholdCents: admission.thresholdOf(ownerId), labelId: undefined, operations: opsOf.get(ownerId) ?? [], canon });
  const owners = new Map<string, { balance: OwnerBalance; gate: PayoutGate }>();
  for (const o of list) {
    const b = ownerBalance(calc, o.id, opsOf.get(o.id) ?? [], {}, index.get(o.id) ?? { units: [], publishing: [] });
    owners.set(o.id, { balance: b, gate: gateOf(b, undefined, admissionFor(o.id)) });
  }

  // artist-view.ts:112–124 and context.ts:316–349: the money and the gate of every living pseudonym
  const unitsOf = artistUnitIndex(calc);
  const artists = new Map<string, { money: ArtistMoney; gate: PayoutGate }>();
  for (const [id, e] of calc.artistIndex) {
    if (id !== e.id) continue;
    const money = artistBalance(calc, e.id, e.ownerId ? (opsOf.get(e.ownerId) ?? []) : [], {}, {
      units: unitsOf.get(e.id) ?? [],
      owner: e.ownerId ? (index.get(e.ownerId) ?? { units: [], publishing: [] }) : undefined,
    });
    const adm = e.ownerId ? admissionFor(e.ownerId) : undefined;
    const heldHere = adm?.heldArtistIds?.includes(e.id) ?? false;
    const gate = payoutGate({
      confirmed: money.ownerGate.confirmed,
      confirmedAny: money.ownerGate.confirmedAny,
      blocking: money.ownerGate.blockingPayouts,
      payableCents: floorToCents(money.total.position),
      thresholdCents: opts.thresholdCents,
      ...(adm ? { admission: heldHere ? { ...adm, held: true } : adm } : {}),
    });
    artists.set(e.id, { money, gate });
  }
  return outcomeOf({ calc, reconciliation: reconcile(calc), owners, artists });
}

/** A calculation with every balance and gate over it: what an evaluation computes, before it is made text. */
export interface Evaluated {
  calc: Pick<Calculation, 'units' | 'publishing' | 'ads' | 'artistIndex'>;
  reconciliation: ReturnType<typeof reconcile>;
  owners: Map<string, { balance: OwnerBalance; gate: PayoutGate }>;
  artists: Map<string, { money: ArtistMoney; gate: PayoutGate }>;
}

/**
 * The outcome of an evaluation as flat records of exact strings. One function for the evaluation of this file and for
 * the one the engine package of zero-erp computes (`compare.ts --engine`): both are made text the same way.
 */
export function outcomeOf({ calc, reconciliation, owners, artists }: Evaluated): Outcome {
  const out: Outcome = { recon: new Map(), unitKeys: [], unitSigs: [], publishing: new Map(), artists: new Map(), owners: new Map(), ads: new Map(), totals: { units: calc.units.length, A: new Decimal(0), publishingA: new Decimal(0) } };

  for (const r of reconciliation) {
    const flat: Flat = {};
    flatten({ A: r.A_received, B: r.B_notOurs, C: r.C_waiting, ours: r.ourShare, oursNoSplit: r.ourShareNoSplit, discrepancy: r.discrepancy, C_by: r.C_breakdown, oursByLabel: r.ourShareByLabel, book: r.byLabel }, '', flat);
    out.recon.set(`${r.source}|${r.account}|${r.month}`, flat);
  }
  for (const u of calc.units) {
    out.unitKeys.push(`${u.account}|${u.isrc}|${u.upc}|${u.reportingMonth}|${u.salesMonth}|${u.labelName}`);
    out.unitSigs.push(unitSignature(u));
    out.totals.A = out.totals.A.add(u.net);
  }
  const pubSums = new Map<string, { payable: Decimal; authorAmount: Decimal; labelAmount: Decimal; lines: number }>();
  for (const p of calc.publishing) {
    const key = `${p.reportMonth}|${p.labelId ?? ''}|${p.ownerId ?? ''}|${p.artistId ? (calc.artistIndex.get(p.artistId)?.id ?? p.artistId) : ''}|${p.category}|${p.reason ?? ''}`;
    const s = pubSums.get(key) ?? { payable: new Decimal(0), authorAmount: new Decimal(0), labelAmount: new Decimal(0), lines: 0 };
    pubSums.set(key, { payable: s.payable.add(p.payable), authorAmount: s.authorAmount.add(p.authorAmount), labelAmount: s.labelAmount.add(p.labelAmount), lines: s.lines + 1 });
    out.totals.publishingA = out.totals.publishingA.add(p.payable);
  }
  for (const [key, s] of pubSums) out.publishing.set(key, { payable: dec(s.payable), authorAmount: dec(s.authorAmount), labelAmount: dec(s.labelAmount), lines: String(s.lines) });
  for (const a of calc.ads) {
    const flat: Flat = { isrc: a.isrc, month: a.month, amount: dec(a.amount), status: a.status, ourLabelId: a.ourLabelId, incomeBookLabelId: a.incomeBookLabelId ?? '', unrecovered: dec(a.unrecovered) };
    for (const part of a.parts) flatten({ ownerId: part.ownerId ?? '', weight: part.weight, amount: part.amount, recovered: part.recovered }, `part.${part.artistId}`, flat);
    out.ads.set(a.adId, flat);
  }


  for (const [id, { balance, gate }] of owners) {
    // the whole balance, every list in full: the artist rows with their tracks, the publishing lines, the advance
    // positions, the advertising charges, the pending operations, the blocking payouts, the months (I-130)
    const flat: Flat = {};
    flatten(balance, '', flat);
    Object.assign(flat, gateText(gate));
    out.owners.set(id, flat);
  }
  for (const [id, { money, gate }] of artists) {
    // the whole money of the pseudonym, every list in full (I-130)
    const flat: Flat = {};
    flatten(money, '', flat);
    // the row of the owner's balance: the position by area and book (D-181)
    const ownerId = calc.artistIndex.get(id)?.ownerId;
    const row = ownerId ? owners.get(ownerId)?.balance.artists.find((a) => a.artistId === id) : undefined;
    if (row) for (const [name, book] of Object.entries(row.byLabel)) flatten({ forgiven: book.forgiven, positionByArea: book.positionByArea }, `row.${name}`, flat);
    Object.assign(flat, gateText(gate));
    out.artists.set(id, flat);
  }
  return out;
}
