/**
 * D-323: the transfer of the master buyouts into the registry (D-321) as a pure plan. `migrate.ts` reads the inputs
 * (the ERP's own split versions, the documents, the buyout operations, the owner's registry workbook, the buyout list
 * of the report processor), this file decides the deals, the items and the report, and `applyPlan` writes them (schema
 * `buyouts` only, `source = 'migration'`, idempotent by the key of an item). Nothing here reads a store but
 * `applyPlan`.
 *
 * Three sources (SPEC B6, plan §4 and §9.4):
 *  1. the buyouts written into the ERP's split versions: the share of a pseudonym falls in a version confirmed by a
 *     document of kind `buyout` against the previous non-empty version of the ISRC (`erp_full` / `erp_partial`); plus a
 *     fall in another version whose row of the seller carries a `buyout` document (`erp_row_document`: an empty buyout
 *     version replaced the same month) and a second fall of the same pair (`erp_second_step`, its own tranche);
 *  2. the owner's registry «сплиты после выкупа»: checked against (1); a pair of it the versions do not show becomes an
 *     item (`registry_only`; `registry_zero_from_start` where the seller's row is 0 in every version from the contract);
 *  3. the processor's list: a pair in neither (1) nor (2) becomes «the whole share, from the start» in a deal without
 *     a document of the seller's owner (`processor_from_start`), except a track released in or after the seller's
 *     earliest buyout month (plan §9.3: report only).
 * Every item of every source acts from the start (D-324, the owner's answer to question 1): `start_date` =
 * `BUYOUT_FROM_START` (1970-01-01), the seller's share bought is off every month, as D-320 does. `buyout_date` stays
 * the month of the version (the contract date of the registry when not earlier) or, for the processor's list, the
 * month of the file. The month the buyout was read from stays in `readFrom` for the rules that are about that month
 * (the earliest buyout month of a seller of plan §9.3, the coverage of a continuing version, the zero-erp base of a
 * part) and for the report.
 * The legacy twin of a buyout document (19 «Legacy buyout #N») is one deal with the new document: the deal is on the new
 * one, the legacy one is named in the note. Everything left out is a class of the report.
 *
 * A part becomes the whole share (the owner's answers 3, 4 and 10 of 2026-12-03; `wholeBy`, the points read stay in
 * `boughtRead`), in this order:
 *  - `registry_covers_share`: the registry names the pair with a percent ≥ the seller's share in the split. The share
 *    is compared in both splits a pair can be read by: the ERP version before the first fall of the pair
 *    (`erpShareFirst`, for a pair of source 1; a second step is compared with it too, as the registry names the
 *    pair's whole sale) and the zero-erp version in force at the month read from (`zeroShare`, when the ISRC is
 *    in the download of `ZERO_SPLITS_FILE`, read without `ZERO_BUYOUTS_FILE`). Either is enough: after `--apply` the
 *    buyout layer takes the points off the zero-erp share where zero-erp holds the ISRC and off the ERP share elsewhere,
 *    and the owner's answers name both (answer 4: registry 25, ERP split 20; answer 3: DJ Ikeraus, registry 17.5 =
 *    zero-erp 17.5 < ERP 25). A share of 0 (the seller not in that split) is not compared. A pair covered only in
 *    the split the buyout layer will not act on after `--apply` is listed (`registry_covers_inactive_split`).
 *  - `processor_takes_whole`: a part read from a fall of the ERP's versions (source 1) on a pair the processor's list
 *    takes whole (answer 10: the parts of DJ ZENITE and Habazane are mismatches of the numbers, not real parts; the
 *    eight DJ Ikeraus parts of answer 3 fall here too). A part of the registry alone (`registry_only`) is not touched by
 *    this rule.
 *  - `registry_only_whole`: a part of the registry alone (`registry_only`: no fall in the ERP's versions) — the owner's
 *    answer 11 (DJ TUUV, qaraqshy, DJ FZ DA ZN, prodbydxm, DJ FRIZER: the 42 parts left after the rules above).
 * Every part left is listed (`partial_items_left`, a question to the owner); a part stays possible in the model.
 */
import { Decimal } from '../../src/shared/money';
import { normalizeName } from '../../src/shared/identifiers';
import { BUYOUT_FROM_START, type ActiveBuyoutItem, type BuyoutDealView, type BuyoutsService } from '../../src/modules/buyouts';
import type { Db } from '../../src/shared/pg-db';

export interface VersionIn {
  id: string;
  isrc: string;
  validFrom: string;
  validTo: string | null;
  documentId: string | null;
  origin: string;
  shares: { artistId: string; percent: string; documentId: string | null; isMc: boolean }[];
}
export interface DocumentIn {
  id: string;
  kind: string;
  title: string;
  ownerId: string | null;
  labelId: string | null;
  migration: boolean;
}
export interface OperationIn {
  id: string;
  documentId: string | null;
  artistId: string | null;
  ownerId: string | null;
  amountCents: number;
  date: string;
}
export interface ArtistIn {
  id: string;
  pseudonym: string;
  ownerId: string | null;
}
/** One «nick NN% (contract)» of the registry's column «Что выкуплено и у кого». `pct` null = not parsed. */
export interface RegistrySale {
  isrc: string;
  nick: string;
  pct: string | null;
  contract: string;
  sheet: number;
}
/** A row of the registry's list of contracts: the contract, its seller (a pseudonym) and the date it took effect. */
export interface RegistryContract {
  contract: string;
  seller: string;
  date: string;
}
export interface ProcessorPair {
  isrc: string;
  artistId: string;
  scope: string;
}
export interface PublishingTermIn {
  id: string;
  ownerId: string;
  percent: string;
  validFrom: string;
  validTo: string | null;
  documentId: string | null;
  isrc: string | null;
}
export interface SongSplitIn {
  id: string;
  songId: string;
  songwriterId: string;
  validFrom: string;
  source: string;
  note: string | null;
  rows: number;
}

export interface PlanInputs {
  /** The ERP's own split versions (no zero-erp download, no registry), every one of them (empty periods too). */
  versions: VersionIn[];
  /** Every document (the kinds of row documents are read too). */
  documents: DocumentIn[];
  /** The live operations of kind `buyout`. */
  operations: OperationIn[];
  /** `owners.artistIndex()`: every artist id (merged ones too) → the live pseudonym. */
  artists: ReadonlyMap<string, ArtistIn>;
  sales: RegistrySale[];
  /** Registry entries that are not «nick NN% (contract)» (report only). */
  unparsed?: { isrc: string; text: string }[];
  contracts: RegistryContract[];
  processor: ProcessorPair[];
  /** The buyout date of a processor-only item (the list has none: the first day of the month of the file). */
  processorDate: string;
  /** The first month of an ISRC (`YYYY-MM-01`: the release date of `track_meta`, else the first month of `track_labels`). */
  releaseMonth: ReadonlyMap<string, string>;
  publishingTerms: PublishingTermIn[];
  songSplits: SongSplitIn[];
  /**
   * The versions of zero-erp (`origin = 'zero'`, `ZERO_SPLITS_FILE` read without `ZERO_BUYOUTS_FILE`) of the ISRCs in
   * the download: the seller's share a part is compared with (the owner's answers 3 and 4). Absent = none.
   */
  zeroVersions?: VersionIn[];
}

export type ItemClass =
  | 'erp_full'
  | 'erp_partial'
  | 'erp_row_document'
  | 'erp_second_step'
  | 'registry_zero_from_start'
  | 'registry_only'
  | 'processor_from_start';

export const ITEM_CLASSES: ItemClass[] = ['erp_full', 'erp_partial', 'erp_row_document', 'erp_second_step', 'registry_zero_from_start', 'registry_only', 'processor_from_start'];

export interface PlanItem {
  dealKey: string;
  isrc: string;
  artistId: string;
  boughtPoints: string | null;
  buyoutDate: string;
  /** Always `BUYOUT_FROM_START` (D-324). */
  startDate: string;
  /**
   * The month the buyout was read from (D-324): the `valid_from` of the version of the fall (source 1), the first zero
   * version or the contract date (source 2), 1970-01-01 for the processor's list (source 3). Not written; the rules of
   * that month and the report read it.
   */
  readFrom: string;
  cls: ItemClass;
  /** The version the fall was read from (source 1, and the first zero version of a registry pair), else null. */
  sourceVersionId: string | null;
  /** The seller's share in the ERP version before the fall (what a part was measured against), else null. */
  erpShareBefore?: string | null;
  /** The seller's share before the FIRST fall of the pair (source 1; a second step compares with it, not its own). */
  erpShareFirst?: string | null;
  /**
   * The seller's share in the split the buyout layer acts on after `--apply`: the zero-erp share where zero-erp holds the
   * ISRC, else the ERP share before the first fall; `нет в сплите` when the seller has no row there (or no split).
   */
  activeShare?: string;
  /** Rule A held only by the split the buyout layer will not act on after `--apply` (listed for the owner). */
  coversInactiveOnly?: boolean;
  /** The seller's share in the zero-erp version in force at `readFrom` (null = the ISRC is not in the download). */
  zeroShare?: string | null;
  /** The percent the registry names for the pair (null = the registry does not name it). */
  registryPct?: string | null;
  /** The points read before a rule made the item whole (null = read whole). */
  boughtRead?: string | null;
  /** The rule that made a part the whole share (the owner's answers 3, 4, 10). */
  wholeBy?: WholeRule | null;
  note: string;
}

export type WholeRule = 'registry_covers_share' | 'processor_takes_whole' | 'registry_only_whole';

export interface PlanDeal {
  /** `doc:<documentId>` or `waiting:<ownerId>`. */
  key: string;
  ownerId: string;
  labelId: string | null;
  documentId: string | null;
  note: string;
}

export type ReportRow = Record<string, string | number | boolean | null>;

export interface Plan {
  deals: PlanDeal[];
  items: PlanItem[];
  /** Report classes: rows per class (a csv per class in `migrate.ts`). */
  report: Record<string, ReportRow[]>;
  summary: Record<string, unknown>;
}

/** The note a deal without a document of the transfer starts with (found again by a second `--apply`). */
export const WAITING_NOTE = 'D-323 перенос: ждёт договора';

const ZERO = new Decimal(0);
const D = (v: string | number) => new Decimal(v);
const monthOf = (d: string) => `${d.slice(0, 7)}-01`;
const nonEmpty = (v: { validFrom: string; validTo: string | null }) => v.validTo === null || v.validTo > v.validFrom;
const short = (id: string | null | undefined) => (id ?? '').slice(0, 8);
const titlePrefix = (t: string) => t.replace(/\s*\(.*$/, '');

/** The parts of the registry's «Что выкуплено и у кого»: `nick NN% (contract)` separated by `;`. */
export function parseSales(isrc: string, text: string, sheet: number): { sales: RegistrySale[]; unparsed: string[] } {
  const sales: RegistrySale[] = [];
  const unparsed: string[] = [];
  for (const part of text.split(';').map((p) => p.trim()).filter(Boolean)) {
    const m = /^(.+?)\s+(\d+(?:[.,]\d+)?)\s*%\s*\((.*)\)$/.exec(part);
    if (m) sales.push({ isrc, nick: (m[1] as string).trim(), pct: (m[2] as string).replace(',', '.'), contract: (m[3] as string).trim(), sheet });
    else unparsed.push(part);
  }
  return { sales, unparsed };
}

interface Fall {
  versionId: string;
  isrc: string;
  artistId: string;
  prevP: Decimal;
  newP: Decimal;
  documentId: string;
  start: string;
  via: 'version' | 'row';
}

export function buildPlan(inp: PlanInputs): Plan {
  const report: Record<string, ReportRow[]> = {};
  const put = (cls: string, row: ReportRow) => (report[cls] ??= []).push(row);
  const canon = (id: string) => inp.artists.get(id)?.id ?? id;
  const nickOf = (id: string) => inp.artists.get(id)?.pseudonym ?? id;
  const ownerOf = (id: string) => inp.artists.get(id)?.ownerId ?? null;
  const docs = new Map(inp.documents.map((d) => [d.id, d]));
  const kindOf = (id: string | null | undefined) => (id ? docs.get(id)?.kind : undefined);
  const isBuyout = (id: string | null | undefined): id is string => kindOf(id) === 'buyout';
  const isLegacy = (id: string | null | undefined) => isBuyout(id) && (docs.get(id)?.migration ?? false);
  const legacyOwners = new Set(inp.documents.filter((d) => d.kind === 'buyout' && d.migration && d.ownerId).map((d) => d.ownerId as string));

  // live pseudonyms by their normal form; a name of two pseudonyms is resolved by the owner of a legacy buyout document
  const byName = new Map<string, Set<string>>();
  for (const [k, a] of inp.artists) if (k === a.id) byName.set(normalizeName(a.pseudonym), (byName.get(normalizeName(a.pseudonym)) ?? new Set()).add(a.id));
  const resolveNick = (nick: string): { id: string } | { problem: string } => {
    const ids = [...(byName.get(normalizeName(nick)) ?? [])];
    if (ids.length === 1) return { id: ids[0] as string };
    if (ids.length === 0) return { problem: 'pseudonym_not_found' };
    const byLegacy = ids.filter((id) => legacyOwners.has(ownerOf(id) ?? ''));
    return byLegacy.length === 1 ? { id: byLegacy[0] as string } : { problem: 'pseudonym_ambiguous' };
  };

  // the versions per ISRC, the non-empty ones in order
  const byIsrc = new Map<string, VersionIn[]>();
  for (const v of inp.versions) byIsrc.set(v.isrc, [...(byIsrc.get(v.isrc) ?? []), v]);
  const ordered = new Map<string, VersionIn[]>();
  for (const [isrc, vs] of byIsrc) ordered.set(isrc, vs.filter(nonEmpty).sort((a, b) => a.validFrom.localeCompare(b.validFrom)));
  const sums = new Map<string, Map<string, Decimal>>();
  const sumOf = (v: VersionIn) => {
    let m = sums.get(v.id);
    if (!m) {
      m = new Map();
      for (const s of v.shares) m.set(canon(s.artistId), (m.get(canon(s.artistId)) ?? ZERO).add(D(s.percent)));
      sums.set(v.id, m);
    }
    return m;
  };
  const rowDocsOf = (v: VersionIn, artist: string) => v.shares.filter((s) => canon(s.artistId) === artist && s.documentId).map((s) => s.documentId as string);

  // the «Уступка на компанию» documents (D-175): buyout documents whose versions carry no row and no price
  const versionsOfDoc = new Map<string, VersionIn[]>();
  for (const v of inp.versions) if (v.documentId) versionsOfDoc.set(v.documentId, [...(versionsOfDoc.get(v.documentId) ?? []), v]);
  const opsOfDoc = new Map<string, OperationIn[]>();
  for (const o of inp.operations) if (o.documentId) opsOfDoc.set(o.documentId, [...(opsOfDoc.get(o.documentId) ?? []), o]);
  const company = new Set(
    inp.documents
      .filter((d) => d.kind === 'buyout' && !d.migration && (versionsOfDoc.get(d.id) ?? []).length > 0)
      .filter((d) => (versionsOfDoc.get(d.id) ?? []).every((v) => v.shares.length === 0) && !opsOfDoc.has(d.id))
      .map((d) => d.id),
  );

  // --- source 1, pass 1: the falls in versions confirmed by a buyout document
  const falls: Fall[] = [];
  for (const [isrc, ne] of ordered) {
    for (let i = 1; i < ne.length; i++) {
      const cur = ne[i] as VersionIn;
      const prev = ne[i - 1] as VersionIn;
      if (!isBuyout(cur.documentId)) continue;
      const now = sumOf(cur);
      for (const [a, p] of sumOf(prev)) {
        const c = now.get(a) ?? ZERO;
        if (c.lt(p)) falls.push({ versionId: cur.id, isrc, artistId: a, prevP: p, newP: c, documentId: cur.documentId, start: cur.validFrom, via: 'version' });
      }
    }
  }
  const sellersOf = new Map<string, Set<string>>();
  const addSeller = (doc: string, a: string) => sellersOf.set(doc, (sellersOf.get(doc) ?? new Set()).add(a));
  for (const f of falls) addSeller(f.documentId, f.artistId);
  for (const o of inp.operations) if (o.documentId && o.artistId) addSeller(o.documentId, canon(o.artistId));

  // the registry's contracts: the seller (a pseudonym) → the contract and its date; the document by the contract
  const contractOfSeller = new Map<string, RegistryContract>();
  for (const c of inp.contracts) {
    const r = resolveNick(c.seller);
    if (!('id' in r)) {
      put('registry_contract_unresolved', { contract: c.contract, seller: c.seller, date: c.date, problem: r.problem });
      continue;
    }
    const had = contractOfSeller.get(r.id);
    if (had) {
      // two contracts of one seller: the earliest is kept for the dates, both are reported
      put('registry_seller_two_contracts', { seller: c.seller, artist_id: r.id, kept: had.date <= c.date ? had.contract : c.contract, kept_date: had.date <= c.date ? had.date : c.date, other: had.date <= c.date ? c.contract : had.contract, other_date: had.date <= c.date ? c.date : had.date });
      if (c.date < had.date) contractOfSeller.set(r.id, c);
    } else contractOfSeller.set(r.id, c);
  }
  const newDocs = inp.documents.filter((d) => d.kind === 'buyout' && !d.migration && !company.has(d.id));
  // a seller named in the title «… (pseudonym) …» (the title the D-181 loader gave the new documents)
  for (const d of newDocs) {
    for (const [name, ids] of byName) {
      const hit = [...ids].some((id) => d.title.includes(`(${(inp.artists.get(id) as ArtistIn).pseudonym})`));
      if (!hit) continue;
      const r = resolveNick(name);
      if ('id' in r) addSeller(d.id, r.id);
    }
  }
  const docOfContract = (c: RegistryContract | undefined, seller: string): string | undefined => {
    if (c) {
      const code = c.contract.replace(/\s*\(.*\)\s*$/, '').trim();
      const hit = newDocs.filter((d) => d.title === `Выкуп ${code}` || d.title.startsWith(`Выкуп ${code} `) || d.title.startsWith(`Выкуп ${code}(`));
      if (hit.length === 1) return (hit[0] as DocumentIn).id;
    }
    const bySeller = newDocs.filter((d) => sellersOf.get(d.id)?.has(seller));
    return bySeller.length === 1 ? (bySeller[0] as DocumentIn).id : undefined;
  };
  for (const [seller, c] of contractOfSeller) {
    const d = docOfContract(c, seller);
    if (d) addSeller(d, seller);
  }

  // --- the legacy twins: by the chain of versions (the legacy version right after the new one), then by the owner
  const votes = new Map<string, Map<string, number>>();
  for (const ne of ordered.values()) {
    for (let i = 1; i < ne.length; i++) {
      const a = (ne[i - 1] as VersionIn).documentId;
      const b = (ne[i] as VersionIn).documentId;
      if (isBuyout(a) && !isLegacy(a) && !company.has(a) && isLegacy(b)) {
        const m = votes.get(b as string) ?? new Map<string, number>();
        m.set(a, (m.get(a) ?? 0) + 1);
        votes.set(b as string, m);
      }
    }
  }
  const twinOfLegacy = new Map<string, { doc: string; via: string }>();
  const legacyOfNew = new Map<string, string>();
  for (const [legacy, m] of votes) {
    const best = [...m].sort((x, y) => y[1] - x[1]);
    const top = best[0] as [string, number];
    if (best.length > 1) put('legacy_pair_conflict', { legacy, candidates: best.map(([d, n]) => `${d}:${n}`).join(' ') });
    if (legacyOfNew.has(top[0])) {
      put('legacy_pair_conflict', { legacy, candidates: `${top[0]} already paired with ${legacyOfNew.get(top[0]) ?? ''}` });
      continue;
    }
    twinOfLegacy.set(legacy, { doc: top[0], via: `chain(${top[1]})` });
    legacyOfNew.set(top[0], legacy);
  }
  const ownersOfDoc = (doc: string) => new Set([...(sellersOf.get(doc) ?? [])].map((a) => ownerOf(a)).filter((o): o is string => !!o));
  for (const l of inp.documents.filter((d) => d.kind === 'buyout' && d.migration && !twinOfLegacy.has(d.id))) {
    if (!l.ownerId) continue;
    const cand = newDocs.filter((d) => !legacyOfNew.has(d.id) && !d.ownerId && ownersOfDoc(d.id).size === 1 && ownersOfDoc(d.id).has(l.ownerId as string));
    if (cand.length === 1) {
      const d = cand[0] as DocumentIn;
      twinOfLegacy.set(l.id, { doc: d.id, via: 'owner' });
      legacyOfNew.set(d.id, l.id);
    } else put('legacy_unpaired', { legacy: l.id, title: l.title, owner_id: l.ownerId, candidates: cand.length });
  }
  for (const [legacy, t] of twinOfLegacy)
    put('legacy_pairs', { new_document: t.doc, new_title_prefix: titlePrefix(docs.get(t.doc)?.title ?? ''), legacy_document: legacy, legacy_title: docs.get(legacy)?.title ?? '', via: t.via });
  /** The document a deal stands on: the new one of a legacy twin. */
  const dealDocOf = (doc: string) => twinOfLegacy.get(doc)?.doc ?? doc;
  const groupOf = (doc: string) => {
    const main = dealDocOf(doc);
    const legacy = legacyOfNew.get(main);
    return new Set([main, ...(legacy ? [legacy] : [])]);
  };
  const sellersOfGroup = (doc: string) => new Set([...groupOf(doc)].flatMap((d) => [...(sellersOf.get(d) ?? [])]));
  const ownersOfGroup = (doc: string) =>
    new Set([...groupOf(doc)].flatMap((d) => [docs.get(d)?.ownerId ?? null, ...[...(sellersOf.get(d) ?? [])].map(ownerOf)]).filter((o): o is string => !!o));

  // --- source 1, pass 2: a fall in another version whose row of the seller carries a buyout document
  for (const [isrc, ne] of ordered) {
    for (let i = 1; i < ne.length; i++) {
      const cur = ne[i] as VersionIn;
      const prev = ne[i - 1] as VersionIn;
      if (isBuyout(cur.documentId)) continue;
      const now = sumOf(cur);
      for (const [a, p] of sumOf(prev)) {
        const c = now.get(a) ?? ZERO;
        if (!c.lt(p)) continue;
        const rowDoc = rowDocsOf(cur, a).find((d) => isBuyout(d));
        if (!rowDoc) continue;
        const own = docs.get(rowDoc)?.ownerId ?? null;
        if (sellersOfGroup(rowDoc).has(a) || (own !== null && own === ownerOf(a)))
          falls.push({ versionId: cur.id, isrc, artistId: a, prevP: p, newP: c, documentId: rowDoc, start: cur.validFrom, via: 'row' });
        else put('row_document_fall_not_seller', { isrc, version: cur.id, valid_from: cur.validFrom, pseudonym: nickOf(a), artist_id: a, from: p.toFixed(), to: c.toFixed(), row_document: rowDoc });
      }
    }
  }
  // rows of other pseudonyms that carry a buyout document (data errors: report only)
  for (const v of inp.versions) {
    for (const s of v.shares) {
      if (!isBuyout(s.documentId) || company.has(s.documentId)) continue;
      const a = canon(s.artistId);
      if (sellersOfGroup(s.documentId).has(a) || ownersOfGroup(s.documentId).has(ownerOf(a) ?? '')) continue;
      put('row_document_not_seller', { isrc: v.isrc, version: v.id, valid_from: v.validFrom, pseudonym: nickOf(a), artist_id: a, percent: s.percent, row_document: s.documentId });
    }
  }

  // --- items of source 1
  const items: PlanItem[] = [];
  const contractDate = (artist: string): string | undefined => contractOfSeller.get(artist)?.date;
  const fallsByPair = new Map<string, Fall[]>();
  for (const f of falls) fallsByPair.set(`${f.isrc}|${f.artistId}`, [...(fallsByPair.get(`${f.isrc}|${f.artistId}`) ?? []), f]);
  for (const list of fallsByPair.values()) {
    list.sort((a, b) => a.start.localeCompare(b.start));
    list.forEach((f, n) => {
      const cls: ItemClass = n > 0 ? 'erp_second_step' : f.via === 'row' ? 'erp_row_document' : f.newP.isZero() ? 'erp_full' : 'erp_partial';
      const signed = contractDate(f.artistId);
      const notes: string[] = [];
      let buyoutDate = f.start;
      if (n === 0 && signed) {
        if (signed >= f.start) buyoutDate = signed;
        else notes.push(`договор ${signed} раньше месяца версии ${f.start}`);
        if (monthOf(signed) !== f.start) notes.push(`месяц договора ${signed.slice(0, 7)}, версия ${f.start.slice(0, 7)}`);
      }
      if (n > 0) notes.push(`второй шаг: ${f.prevP.toFixed()} → ${f.newP.toFixed()}`);
      if (f.via === 'row') notes.push(`строка с документом ${short(f.documentId)} в версии ${short(f.versionId)}`);
      items.push({
        dealKey: `doc:${dealDocOf(f.documentId)}`,
        isrc: f.isrc,
        artistId: f.artistId,
        boughtPoints: f.newP.isZero() ? null : f.prevP.sub(f.newP).toFixed(),
        erpShareBefore: f.prevP.toFixed(),
        buyoutDate,
        startDate: BUYOUT_FROM_START,
        readFrom: f.start,
        cls,
        sourceVersionId: f.versionId,
        note: notes.join('; '),
      });
    });
  }

  // --- source 2: the registry
  for (const u of inp.unparsed ?? []) put('registry_unparsed', { isrc: u.isrc, text: u.text });
  const salePairs = new Set<string>();
  const registryPct = new Map<string, Decimal>();
  const saleRows: ReportRow[] = [];
  for (const s of inp.sales) {
    const r = resolveNick(s.nick);
    if (!('id' in r)) {
      put('registry_unresolved', { isrc: s.isrc, nick: s.nick, pct: s.pct, contract: s.contract, problem: r.problem });
      continue;
    }
    const a = r.id;
    salePairs.add(`${s.isrc}|${a}`);
    if (s.pct !== null) registryPct.set(`${s.isrc}|${a}`, (registryPct.get(`${s.isrc}|${a}`) ?? ZERO).add(D(s.pct)));
    const c = contractOfSeller.get(a);
    const doc = docOfContract(c, a);
    const fs = fallsByPair.get(`${s.isrc}|${a}`);
    const base = { isrc: s.isrc, pseudonym: nickOf(a), artist_id: a, registry_pct: s.pct, contract: s.contract, contract_date: c?.date ?? null, document: doc ?? null };
    if (fs) {
      const first = fs[0] as Fall;
      const last = fs[fs.length - 1] as Fall;
      const bought = first.prevP.sub(last.newP);
      saleRows.push({ ...base, status: 'matched', erp_bought: bought.toFixed(), erp_start: first.start });
      if (s.pct !== null && !D(s.pct).eq(bought)) put('percent_mismatch', { ...base, erp_from: first.prevP.toFixed(), erp_to: last.newP.toFixed(), erp_bought: bought.toFixed(), erp_start: first.start });
      if (doc && !groupOf(doc).has(first.documentId)) put('document_mismatch', { ...base, erp_document: first.documentId });
      continue;
    }
    if (s.pct === null) {
      put('registry_unparsed', { isrc: s.isrc, text: `${s.nick} (${s.contract})` });
      continue;
    }
    if (!c) {
      saleRows.push({ ...base, status: 'no_contract_date' });
      put('registry_no_contract_date', { ...base });
      continue;
    }
    if (!doc) put('registry_no_document', { ...base });
    const m = monthOf(c.date);
    const ne = ordered.get(s.isrc) ?? [];
    const atM = ne.find((v) => v.validFrom <= m && (v.validTo === null || v.validTo > m));
    const has = (v: VersionIn) => v.shares.some((x) => canon(x.artistId) === a);
    let status: string;
    let item: PlanItem | undefined;
    const dealKey = doc ? `doc:${dealDocOf(doc)}` : `waiting:${ownerOf(a) ?? ''}`;
    if (ne.length === 0) status = 'no_split';
    else if (!atM) status = 'no_split_at_date';
    // the seller had a row before and the version at the contract gives the track to others (e.g. a third party 100 %)
    else if (!has(atM)) status = ne.some((v) => v.validFrom < atM.validFrom && (sumOf(v).get(a) ?? ZERO).gt(0)) ? 'third_party_owns' : 'seller_not_in_split';
    else if ((sumOf(atM).get(a) ?? ZERO).isZero()) {
      // the seller's row is 0 from some version on (the old ERP wrote the buyout as 0 at once): the whole share from there
      let k = ne.length - 1;
      while (k >= 0 && has(ne[k] as VersionIn) && (sumOf(ne[k] as VersionIn).get(a) ?? ZERO).isZero()) k--;
      const from = ne[k + 1];
      if (from && from.validFrom <= m) {
        status = 'zero_from_start';
        item = {
          dealKey,
          isrc: s.isrc,
          artistId: a,
          boughtPoints: null,
          buyoutDate: c.date >= from.validFrom ? c.date : from.validFrom,
          startDate: BUYOUT_FROM_START,
          readFrom: from.validFrom,
          cls: 'registry_zero_from_start',
          sourceVersionId: from.id,
          note: `строка продавца 0 с ${from.validFrom}`,
        };
      } else status = 'zero_later';
    } else {
      const lastV = ne[ne.length - 1] as VersionIn;
      status = has(lastV) && (sumOf(lastV).get(a) ?? ZERO).gt(0) ? 'seller_in_split_no_fall' : 'third_party_owns';
    }
    if (!item && ['no_split', 'no_split_at_date', 'seller_not_in_split'].includes(status))
      item = {
        dealKey,
        isrc: s.isrc,
        artistId: a,
        boughtPoints: D(s.pct).gte(100) ? null : D(s.pct).toFixed(),
        buyoutDate: c.date,
        startDate: BUYOUT_FROM_START,
        readFrom: c.date,
        cls: 'registry_only',
        sourceVersionId: null,
        note: `реестр: ${status}`,
      };
    saleRows.push({ ...base, status });
    if (item) items.push(item);
    else put(`registry_${status}`, { ...base, versions: ne.length });
  }
  report.registry_pairs = saleRows;

  // --- source 3: the processor's list
  const itemPairs = new Set(items.map((i) => `${i.isrc}|${i.artistId}`));
  const earliest = new Map<string, string>();
  for (const i of items) {
    if (i.cls === 'registry_zero_from_start' || i.cls === 'registry_only') continue;
    if (!earliest.has(i.artistId) || i.readFrom < (earliest.get(i.artistId) as string)) earliest.set(i.artistId, i.readFrom);
  }
  for (const [a, c] of contractOfSeller) if (!earliest.has(a)) earliest.set(a, monthOf(c.date));
  const seenRp = new Set<string>();
  let releaseUnknown = 0;
  for (const p of inp.processor) {
    const a = canon(p.artistId);
    const key = `${p.isrc}|${a}`;
    if (seenRp.has(key)) continue;
    seenRp.add(key);
    const base = { isrc: p.isrc, pseudonym: nickOf(a), artist_id: a, scope: p.scope };
    if (itemPairs.has(key)) {
      const its = items.filter((i) => i.isrc === p.isrc && i.artistId === a);
      put('processor_in_erp_or_registry', { ...base, classes: its.map((i) => i.cls).join(','), start: its[0]?.readFrom ?? null, bought: its.map((i) => i.boughtPoints ?? 'whole').join(',') });
      continue;
    }
    if (salePairs.has(key)) {
      put('processor_in_registry_report_only', { ...base });
      continue;
    }
    const first = earliest.get(a);
    const release = inp.releaseMonth.get(p.isrc);
    if (!release) releaseUnknown++;
    if (first && release && release >= first) {
      put('processor_release_after_buyout', { ...base, release_month: release.slice(0, 7), earliest_buyout_month: first.slice(0, 7) });
      continue;
    }
    const owner = ownerOf(a);
    if (!owner) {
      put('processor_no_owner', { ...base });
      continue;
    }
    items.push({
      dealKey: `waiting:${owner}`,
      isrc: p.isrc,
      artistId: a,
      boughtPoints: null,
      buyoutDate: inp.processorDate,
      startDate: BUYOUT_FROM_START,
      readFrom: BUYOUT_FROM_START,
      cls: 'processor_from_start',
      sourceVersionId: null,
      note: `список обработчика (${p.scope})${release ? '' : '; дата релиза неизвестна'}`,
    });
  }

  // --- the parts that are the whole share (the owner's answers 3, 4, 10; the rules in the header)
  const zeroByIsrc = new Map<string, VersionIn[]>();
  for (const v of inp.zeroVersions ?? []) if (nonEmpty(v)) zeroByIsrc.set(v.isrc, [...(zeroByIsrc.get(v.isrc) ?? []), v]);
  const zeroShareOf = (isrc: string, artist: string, at: string): Decimal | null => {
    const vs = zeroByIsrc.get(isrc);
    if (!vs) return null;
    const m = monthOf(at);
    const v = vs.find((x) => x.validFrom <= m && (x.validTo === null || x.validTo > m));
    return v ? (sumOf(v).get(artist) ?? ZERO) : ZERO;
  };
  const processorPairs = new Set(inp.processor.map((p) => `${p.isrc}|${canon(p.artistId)}`));
  const SOURCE_1: ItemClass[] = ['erp_full', 'erp_partial', 'erp_row_document', 'erp_second_step'];
  const NOT_IN_SPLIT = 'нет в сплите';
  for (const i of items) {
    const key = `${i.isrc}|${i.artistId}`;
    const zero = zeroShareOf(i.isrc, i.artistId, i.readFrom);
    const pct = registryPct.get(key);
    // the registry names the pair's whole sale: a second step is compared with the share before the first fall
    const first = SOURCE_1.includes(i.cls) ? fallsByPair.get(key)?.[0]?.prevP : undefined;
    const erpShare = first ?? (i.erpShareBefore ? D(i.erpShareBefore) : null);
    i.erpShareFirst = erpShare ? erpShare.toFixed() : null;
    i.zeroShare = zero === null ? null : zero.toFixed();
    i.registryPct = pct ? pct.toFixed() : null;
    i.boughtRead = i.boughtPoints;
    i.wholeBy = null;
    const onZero = zeroByIsrc.has(i.isrc);
    const active = onZero ? zero : erpShare;
    const inactive = onZero ? erpShare : zero;
    i.activeShare = active && active.gt(0) ? active.toFixed() : NOT_IN_SPLIT;
    i.coversInactiveOnly = false;
    if (i.boughtPoints === null) continue;
    const covers = (x: Decimal | null) => !!pct && x !== null && x.gt(0) && pct.gte(x);
    if (covers(erpShare) || covers(zero)) {
      i.wholeBy = 'registry_covers_share';
      // the owner's «either split is enough» stays; listed when only the split the buyout layer will not act on is covered
      i.coversInactiveOnly = !covers(active) && covers(inactive);
    }
    else if (SOURCE_1.includes(i.cls) && processorPairs.has(key)) i.wholeBy = 'processor_takes_whole';
    // the owner's answer 11: a part of the registry alone (no fall in the ERP's versions) is the whole share
    else if (i.cls === 'registry_only') i.wholeBy = 'registry_only_whole';
    if (i.wholeBy) {
      i.boughtPoints = null;
      i.note = [i.note, `вся доля (${i.wholeBy}): прочитано ${i.boughtRead ?? ''}`].filter(Boolean).join('; ');
    }
  }

  // --- deals
  const deals = new Map<string, PlanDeal>();
  const dealProblems = new Set<string>();
  const docDeal = (doc: string): PlanDeal | undefined => {
    const key = `doc:${doc}`;
    if (deals.has(key)) return deals.get(key);
    if (dealProblems.has(key)) return undefined;
    const d = docs.get(doc) as DocumentIn;
    const legacy = legacyOfNew.get(doc);
    const owners = ownersOfGroup(doc);
    const ownerId = d.ownerId ?? (legacy ? docs.get(legacy)?.ownerId : null) ?? (owners.size === 1 ? [...owners][0] : null) ?? null;
    if (!ownerId || owners.size > 1) {
      dealProblems.add(key);
      put('deal_owner_unknown', { document: doc, title_prefix: titlePrefix(d.title), owners: [...owners].join(' ') });
      return undefined;
    }
    const notes = ['D-323 перенос'];
    if (legacy) notes.push(`legacy-двойник ${legacy} «${docs.get(legacy)?.title ?? ''}»`);
    const signed = [...sellersOfGroup(doc)].map((s) => contractOfSeller.get(s)?.date).find(Boolean);
    if (signed) notes.push(`договор от ${signed}`);
    const deal: PlanDeal = { key, ownerId, labelId: d.labelId, documentId: doc, note: notes.join('; ') };
    deals.set(key, deal);
    return deal;
  };
  // every seller document of a buyout (the new ones and an unpaired legacy one), with items or not
  for (const d of inp.documents.filter((x) => x.kind === 'buyout' && !company.has(x.id) && !twinOfLegacy.has(x.id))) docDeal(d.id);
  const kept: PlanItem[] = [];
  for (const i of items) {
    let deal: PlanDeal | undefined;
    if (i.dealKey.startsWith('doc:')) deal = docDeal(i.dealKey.slice(4));
    else {
      const owner = i.dealKey.slice('waiting:'.length);
      if (owner) {
        deal = deals.get(i.dealKey) ?? { key: i.dealKey, ownerId: owner, labelId: null, documentId: null, note: WAITING_NOTE };
        deals.set(i.dealKey, deal);
        const from = i.cls === 'processor_from_start' ? `список обработчика ${inp.processorDate}` : 'реестр «сплиты после выкупа» без документа';
        if (!deal.note.includes(from)) deal.note = deal.note === WAITING_NOTE ? `${WAITING_NOTE}: ${from}` : `${deal.note}; ${from}`;
      }
    }
    if (!deal) {
      put('item_without_deal', itemRow(i, nickOf));
      continue;
    }
    if (ownerOf(i.artistId) !== deal.ownerId) put('seller_owner_mismatch', { ...itemRow(i, nickOf), seller_owner: ownerOf(i.artistId), deal_owner: deal.ownerId });
    kept.push(i);
  }
  // the key of a live item is (ISRC, pseudonym, buyout date): a second one is a plan error
  const keys = new Map<string, PlanItem>();
  const final: PlanItem[] = [];
  for (const i of kept) {
    const k = `${i.isrc}|${i.artistId}|${i.buyoutDate}`;
    if (keys.has(k)) {
      put('item_key_collision', { ...itemRow(i, nickOf), other_class: (keys.get(k) as PlanItem).cls });
      continue;
    }
    keys.set(k, i);
    final.push(i);
  }
  for (const c of ITEM_CLASSES) report[`items_${c}`] = final.filter((i) => i.cls === c).map((i) => itemRow(i, nickOf));
  // the parts: every one read, what a rule made of it; the parts left (a question to the owner); the registry below the share
  const partRow = (i: PlanItem): ReportRow => ({
    isrc: i.isrc,
    pseudonym: nickOf(i.artistId),
    artist_id: i.artistId,
    class: i.cls,
    bought_read: i.boughtRead ?? null,
    bought_points: i.boughtPoints,
    registry_pct: i.registryPct ?? null,
    erp_share_before: i.erpShareBefore ?? null,
    erp_share_first: i.erpShareFirst ?? null,
    active_share: i.activeShare ?? null,
    zero_share: i.zeroShare ?? null,
    in_processor_list: processorPairs.has(`${i.isrc}|${i.artistId}`),
    whole_by: i.wholeBy ?? null,
    read_from: i.readFrom,
  });
  report.partial_items_read = final.filter((i) => i.boughtRead !== null && i.boughtRead !== undefined).map(partRow);
  const left = final.filter((i) => i.boughtPoints !== null);
  report.partial_items_left = left.map((i) => ({
    ...partRow(i),
    // the share the buyout layer takes the points off after --apply: zero-erp where it holds the ISRC, else the ERP's
    seller_share_in_split: i.activeShare ?? NOT_IN_SPLIT,
  }));
  report.registry_covers_inactive_split = final.filter((i) => i.coversInactiveOnly).map((i) => ({ ...partRow(i), on_zero_erp: zeroByIsrc.has(i.isrc) }));
  report.registry_less_than_share = final
    .filter((i) => i.registryPct !== null && i.registryPct !== undefined)
    .filter((i) => {
      const shares = [i.erpShareFirst, i.zeroShare].filter((x): x is string => !!x && D(x).gt(0));
      return shares.length > 0 && shares.every((x) => D(i.registryPct as string).lt(x));
    })
    .map((i) => ({ ...partRow(i), result: i.boughtPoints === null ? 'whole' : 'part' }));

  // --- report-only lists
  for (const doc of company)
    for (const v of versionsOfDoc.get(doc) ?? []) put('company_assignment', { document: doc, title: docs.get(doc)?.title ?? '', isrc: v.isrc, valid_from: v.validFrom, valid_to: v.validTo });
  for (const t of inp.publishingTerms)
    if (isBuyout(t.documentId) && D(t.percent).isZero())
      put('publishing_term_zero', { term: t.id, owner_id: t.ownerId, isrc: t.isrc, valid_from: t.validFrom, valid_to: t.validTo, document: t.documentId });
  for (const s of inp.songSplits) if (s.rows === 0) put('song_split_empty', { split: s.id, song: s.songId, songwriter: s.songwriterId, valid_from: s.validFrom, source: s.source, note: s.note });
  const dealDocs = new Set([...deals.values()].flatMap((d) => (d.documentId ? [...groupOf(d.documentId)] : [])));
  const itemsOfDeal = new Map<string, number>();
  for (const i of final) itemsOfDeal.set(i.dealKey, (itemsOfDeal.get(i.dealKey) ?? 0) + 1);
  for (const d of deals.values())
    put('deals', { deal: d.key, document: d.documentId, title_prefix: d.documentId ? titlePrefix(docs.get(d.documentId)?.title ?? '') : null, owner_id: d.ownerId, label_id: d.labelId, items: itemsOfDeal.get(d.key) ?? 0, note: d.note });

  // --- coverage: every buyout operation, every version with a buyout document
  const opCoverage: ReportRow[] = inp.operations.map((o) => {
    const doc = o.documentId;
    const status = !doc ? 'no_document' : deals.has(`doc:${doc}`) ? 'deal' : dealDocs.has(doc) ? 'legacy_of_deal' : 'orphan';
    return { operation: o.id, document: doc, status, amount_cents: o.amountCents, date: o.date, pseudonym: o.artistId ? nickOf(canon(o.artistId)) : null, deal_items: itemsOfDeal.get(`doc:${doc ? dealDocOf(doc) : ''}`) ?? 0 };
  });
  report.coverage_operations = opCoverage;
  const sourceIds = new Set(final.flatMap((i) => (i.sourceVersionId ? [i.sourceVersionId] : [])));
  const itemsByIsrc = new Map<string, PlanItem[]>();
  for (const i of final) itemsByIsrc.set(i.isrc, [...(itemsByIsrc.get(i.isrc) ?? []), i]);
  const remainingOf = (i: PlanItem): Decimal => {
    const fs = fallsByPair.get(`${i.isrc}|${i.artistId}`);
    return fs ? (fs[fs.length - 1] as Fall).newP : ZERO;
  };
  const versionCoverage: ReportRow[] = [];
  for (const v of inp.versions) {
    if (!isBuyout(v.documentId)) continue;
    let status: string;
    if (!nonEmpty(v)) status = 'empty_period';
    else if (company.has(v.documentId)) status = 'company_assignment';
    else if (sourceIds.has(v.id)) status = 'item_source';
    else {
      const main = dealDocOf(v.documentId);
      const cont = (itemsByIsrc.get(v.isrc) ?? []).some((i) => {
        const deal = deals.get(i.dealKey);
        if (!deal?.documentId || deal.documentId !== main) return false;
        if (v.validFrom < monthOf(i.readFrom)) return false;
        return (sumOf(v).get(i.artistId) ?? ZERO).lte(remainingOf(i));
      });
      status = cont ? 'item_continuation' : 'uncovered';
    }
    versionCoverage.push({ version: v.id, isrc: v.isrc, valid_from: v.validFrom, valid_to: v.validTo, document: v.documentId, origin: v.origin, status });
  }
  report.coverage_versions = versionCoverage;
  for (const d of inp.documents.filter((x) => x.kind === 'buyout' && !company.has(x.id) && !(versionsOfDoc.get(x.id) ?? []).length && !opsOfDoc.has(x.id)))
    put('document_without_versions_or_price', {
      document: d.id,
      title_prefix: titlePrefix(d.title),
      legacy: d.migration,
      twin: d.migration ? (twinOfLegacy.get(d.id)?.doc ?? null) : (legacyOfNew.get(d.id) ?? null),
      deal: deals.has(`doc:${dealDocOf(d.id)}`) ? `doc:${dealDocOf(d.id)}` : null,
      items: itemsOfDeal.get(`doc:${dealDocOf(d.id)}`) ?? 0,
    });

  const count = (xs: ReportRow[], key = 'status') => {
    const m: Record<string, number> = {};
    for (const x of xs) m[String(x[key])] = (m[String(x[key])] ?? 0) + 1;
    return m;
  };
  const versionFalls = falls.filter((f) => f.via === 'version');
  const summary: Record<string, unknown> = {
    falls_in_buyout_versions: {
      pairs: versionFalls.length,
      full: versionFalls.filter((f) => f.newP.isZero()).length,
      partial: versionFalls.filter((f) => !f.newP.isZero()).length,
      isrcs: new Set(versionFalls.map((f) => f.isrc)).size,
      pseudonyms: new Set(versionFalls.map((f) => f.artistId)).size,
      documents: new Set(versionFalls.map((f) => f.documentId)).size,
    },
    falls_by_row_document: falls.filter((f) => f.via === 'row').length,
    versions_with_buyout_document: versionCoverage.length,
    buyout_documents: inp.documents.filter((d) => d.kind === 'buyout').length,
    company_assignment_documents: company.size,
    legacy_pairs: {
      total: twinOfLegacy.size,
      by_chain: [...twinOfLegacy.values()].filter((t) => t.via.startsWith('chain')).length,
      by_owner: [...twinOfLegacy.values()].filter((t) => t.via === 'owner').length,
    },
    registry: { sales: inp.sales.length, isrcs: new Set(inp.sales.map((s) => s.isrc)).size, contracts: inp.contracts.length, by_status: count(saleRows) },
    processor: { pairs: seenRp.size, release_unknown: releaseUnknown },
    items: {
      total: final.length,
      by_class: Object.fromEntries(ITEM_CLASSES.map((c) => [c, final.filter((i) => i.cls === c).length])),
      whole: final.filter((i) => i.boughtPoints === null).length,
      partial: final.filter((i) => i.boughtPoints !== null).length,
      made_whole: Object.fromEntries(
        (['registry_covers_share', 'processor_takes_whole', 'registry_only_whole'] as WholeRule[]).map((r) => {
          const hit = final.filter((i) => i.wholeBy === r);
          const by: Record<string, number> = {};
          for (const i of hit) by[nickOf(i.artistId)] = (by[nickOf(i.artistId)] ?? 0) + 1;
          return [r, { total: hit.length, by_pseudonym: by }];
        }),
      ),
      registry_covers_inactive_split: final.filter((i) => i.coversInactiveOnly).length,
      partial_left_by_pseudonym: (() => {
        const by: Record<string, { isrcs: number; bought_vs_share: Record<string, number> }> = {};
        for (const i of final.filter((x) => x.boughtPoints !== null)) {
          const n = nickOf(i.artistId);
          const g = (by[n] ??= { isrcs: 0, bought_vs_share: {} });
          g.isrcs++;
          const k = `${i.boughtPoints ?? ''} of ${i.activeShare ?? NOT_IN_SPLIT}`;
          g.bought_vs_share[k] = (g.bought_vs_share[k] ?? 0) + 1;
        }
        return by;
      })(),
    },
    deals: {
      total: deals.size,
      with_document: [...deals.values()].filter((d) => d.documentId).length,
      waiting_for_contract: [...deals.values()].filter((d) => !d.documentId).length,
      without_items: [...deals.values()].filter((d) => !itemsOfDeal.get(d.key)).length,
    },
    coverage: { operations: count(opCoverage), versions: count(versionCoverage) },
    report_counts: Object.fromEntries(Object.entries(report).map(([k, v]) => [k, v.length])),
  };
  return { deals: [...deals.values()], items: final, report, summary };
}

function itemRow(i: PlanItem, nickOf: (id: string) => string): ReportRow {
  return { isrc: i.isrc, pseudonym: nickOf(i.artistId), artist_id: i.artistId, deal: i.dealKey, bought_points: i.boughtPoints, bought_read: i.boughtRead ?? null, whole_by: i.wholeBy ?? null, buyout_date: i.buyoutDate, start_date: i.startDate, read_from: i.readFrom, class: i.cls, source_version: i.sourceVersionId, note: i.note };
}

/** The items of the plan as the money reads them (a dry run without the schema `buyouts`). */
export function planActiveItems(plan: Plan): ActiveBuyoutItem[] {
  const deals = new Map(plan.deals.map((d) => [d.key, d]));
  return plan.items.flatMap((i, n) => {
    const d = deals.get(i.dealKey);
    if (!d) return [];
    return [{ itemId: `plan-${n + 1}`, dealId: d.key, isrc: i.isrc, artistId: i.artistId, boughtPoints: i.boughtPoints, buyoutDate: i.buyoutDate, startDate: i.startDate, ownerId: d.ownerId, labelId: d.labelId, documentId: d.documentId }];
  });
}

/** Refuses a store without the schema `buyouts` (migration 0046 not applied). */
export async function assertBuyoutsSchema(db: Pick<Db, 'query'>): Promise<void> {
  const r = await db.query<{ deals: string | null; items: string | null }>("SELECT to_regclass('buyouts.deals')::text AS deals, to_regclass('buyouts.items')::text AS items");
  const row = r.rows[0];
  if (!row?.deals || !row.items) throw new Error('The store has no schema `buyouts` (migration 0046_buyouts.sql): apply the migrations first; nothing written');
}

/**
 * Writes the plan (schema `buyouts` only, one transaction, all or nothing). Found again on a rerun, never undone:
 * a deal of a document by its document (a cancelled one too: it is skipped with its items and counted, never made
 * again); a deal without one by its owner and the note `WAITING_NOTE` (also after it got a document, or was cancelled);
 * an item by its key (ISRC, pseudonym, buyout date) among the live items and the cancelled items of the transfer (an
 * item the owner cancelled stays cancelled). A second run writes nothing.
 */
export async function applyPlan(
  db: Db,
  buyouts: BuyoutsService,
  plan: Plan,
  operator: string,
): Promise<{ dealsCreated: number; dealsFound: number; dealsCancelled: number; itemsAdded: number; itemsSkipped: number }> {
  await assertBuyoutsSchema(db);
  return db.transaction(async () => {
    const all: BuyoutDealView[] = await buyouts.listDeals();
    // a live deal wins over a cancelled one of the same document / owner
    const pick = (list: BuyoutDealView[]) => list.find((d) => d.active) ?? list[0];
    const byDoc = new Map<string, BuyoutDealView[]>();
    for (const d of all) if (d.documentId) byDoc.set(d.documentId, [...(byDoc.get(d.documentId) ?? []), d]);
    const waiting = new Map<string, BuyoutDealView[]>();
    for (const d of all) if ((d.note ?? '').startsWith(WAITING_NOTE)) waiting.set(d.ownerId, [...(waiting.get(d.ownerId) ?? []), d]);
    const keyOf = (i: { isrc: string; artistId: string; buyoutDate: string }) => `${i.isrc}|${i.artistId}|${i.buyoutDate}`;
    const taken = new Set(all.flatMap((d) => d.items.filter((i) => i.active || i.source === 'migration').map(keyOf)));
    const res = { dealsCreated: 0, dealsFound: 0, dealsCancelled: 0, itemsAdded: 0, itemsSkipped: 0 };
    const idOf = new Map<string, string>();
    for (const d of plan.deals) {
      const found = pick((d.documentId ? byDoc.get(d.documentId) : waiting.get(d.ownerId)) ?? []);
      if (found && !found.active) {
        res.dealsCancelled++;
        continue;
      }
      if (found) {
        res.dealsFound++;
        idOf.set(d.key, found.id);
        continue;
      }
      const made = await buyouts.createDeal({ ownerId: d.ownerId, labelId: d.labelId, documentId: d.documentId, note: d.note, createdBy: operator });
      res.dealsCreated++;
      idOf.set(d.key, made.id);
    }
    const byDeal = new Map<string, PlanItem[]>();
    for (const i of plan.items) {
      if (taken.has(keyOf(i)) || !idOf.has(i.dealKey)) {
        res.itemsSkipped++;
        continue;
      }
      byDeal.set(i.dealKey, [...(byDeal.get(i.dealKey) ?? []), i]);
    }
    for (const [key, list] of byDeal) {
      await buyouts.addItems(
        idOf.get(key) as string,
        list.map((i) => ({ isrc: i.isrc, artistId: i.artistId, boughtPoints: i.boughtPoints, buyoutDate: i.buyoutDate, startDate: i.startDate, source: 'migration' as const })),
        operator,
      );
      res.itemsAdded += list.length;
    }
    return res;
  });
}
