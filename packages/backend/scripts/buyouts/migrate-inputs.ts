/**
 * D-323: the reads of the transfer of buyouts (`migrate.ts`): the owner's registry workbook, the processor's list and
 * the store (through a facade). Read-only everywhere.
 */
import { readFileSync } from 'node:fs';
import type { openFacade } from '../../src/facade';
import { normalizeIsrc } from '../../src/shared/identifiers';
import { cellText, readRows } from '../../src/shared/xlsx-rows';
import { parseSales, type ArtistIn, type PlanInputs, type ProcessorPair, type RegistryContract, type RegistrySale, type VersionIn } from './migrate-plan';

type Facade = ReturnType<typeof openFacade>;
const ISRC = /^[A-Z]{2}[A-Z0-9]{3}\d{7}$/;

/**
 * «Выкупленные записи — сплиты после выкупа.xlsx»: sheets 1–2 (a row per ISRC: «Что выкуплено и у кого» = `nick NN%
 * (contract)`, `;`-separated) and sheet 3 (the contracts: «Договор», «Продавец», «Дата вступления»).
 */
export async function readRegistry(path: string): Promise<{ sales: RegistrySale[]; unparsed: { isrc: string; text: string }[]; contracts: RegistryContract[] }> {
  const sales: RegistrySale[] = [];
  const unparsed: { isrc: string; text: string }[] = [];
  const contracts: RegistryContract[] = [];
  let header: Map<string, number> | undefined;
  let sheet = 0;
  for await (const row of readRows(path)) {
    if (row.sheet !== sheet) {
      sheet = row.sheet;
      header = undefined;
    }
    const cells = Array.from(row.values, (v) => cellText(v));
    if (!header) {
      if (cells.includes('ISRC') || cells.includes('Договор')) header = new Map(cells.map((c, i) => [c.trim(), i]));
      continue;
    }
    const get = (name: string) => (cells[header?.get(name) ?? -1] ?? '').trim();
    if (header.has('Договор')) {
      const date = get('Дата вступления');
      if (/^\d{4}-\d{2}-\d{2}$/.test(date) && get('Продавец')) contracts.push({ contract: get('Договор'), seller: get('Продавец'), date });
      continue;
    }
    const isrc = normalizeIsrc(get('ISRC'));
    if (!ISRC.test(isrc)) continue;
    const parsed = parseSales(isrc, get('Что выкуплено и у кого'), row.sheet);
    sales.push(...parsed.sales);
    for (const u of parsed.unparsed) unparsed.push({ isrc, text: u });
  }
  return { sales, unparsed, contracts };
}

/** The processor's list converted by `zero-sync/buyouts-from-rp.ts`: `isrc;artist_id;pseudonym;rp_artist;scope`. */
export function readProcessor(path: string): ProcessorPair[] {
  const [head, ...lines] = readFileSync(path, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim());
  const cols = (head ?? '').split(';').map((c) => c.trim());
  const [i, a, s] = [cols.indexOf('isrc'), cols.indexOf('artist_id'), cols.indexOf('scope')];
  if (i < 0 || a < 0) throw new Error(`${path}: the columns isrc;artist_id are required`);
  return lines
    .map((l) => l.split(';'))
    .map((c) => ({ isrc: normalizeIsrc(c[i] ?? ''), artistId: (c[a] ?? '').trim(), scope: s >= 0 ? (c[s] ?? '').trim() : '' }))
    .filter((p) => p.isrc && p.artistId);
}

/**
 * The store's part of the inputs, read through a facade whose splits are the ERP's own (open it with
 * `modules: { zeroSplitsFile: '', zeroBuyoutsFile: '', buyoutItems: async () => [] }`).
 */
export async function readStoreInputs(f: Facade, isrcsOfInterest: string[]): Promise<Omit<PlanInputs, 'sales' | 'unparsed' | 'contracts' | 'processor' | 'processorDate'>> {
  const { owners, splitsRaw, settlements, links } = f.modules;
  const versions = (await splitsRaw.listSplits()).map((v) => ({
    id: v.id,
    isrc: v.isrc,
    validFrom: v.validFrom,
    validTo: v.validTo,
    documentId: v.documentId,
    origin: v.origin,
    shares: v.shares.map((s) => ({ artistId: s.artistId, percent: s.percent, documentId: s.documentId, isMc: s.isMc })),
  }));
  const documents = (await owners.listDocuments()).map((d) => ({ id: d.id, kind: d.kind, title: d.title, ownerId: d.ownerId, labelId: d.labelId, migration: d.migration }));
  const operations = (await settlements.allOperations())
    .filter((o) => o.kind === 'buyout' && o.active)
    .map((o) => ({ id: o.id, documentId: o.documentId, artistId: o.artistId, ownerId: o.ownerId, amountCents: o.amountCents, date: o.date }));
  const index = await owners.artistIndex();
  const artists = new Map<string, ArtistIn>([...index].map(([k, v]) => [k, { id: v.id, pseudonym: v.pseudonym, ownerId: v.ownerId }]));
  const isrcs = [...new Set(isrcsOfInterest)].filter((x) => ISRC.test(x));
  // the release date of the recording, else the first month of its label history (plan §9.3)
  const released = new Map<string, string>();
  const firstLabel = new Map<string, string>();
  for (let i = 0; i < isrcs.length; i += 1000) {
    const chunk = isrcs.slice(i, i + 1000);
    for (const m of await owners.trackMeta.of(chunk)) if (m.releaseDate) released.set(m.isrc, `${m.releaseDate.slice(0, 7)}-01`);
    for (const t of await owners.trackLabels.list({ isrcs: chunk })) {
      const first = `${t.validFrom.slice(0, 7)}-01`;
      if (!firstLabel.has(t.isrc) || (firstLabel.get(t.isrc) as string) > first) firstLabel.set(t.isrc, first);
    }
  }
  const releaseMonth = new Map<string, string>();
  for (const isrc of isrcs) {
    const m = released.get(isrc) ?? firstLabel.get(isrc);
    if (m) releaseMonth.set(isrc, m);
  }
  const publishingTerms = (await links.publishingTerms()).map((t) => ({ id: t.id, ownerId: t.ownerId, percent: t.percent, validFrom: t.validFrom, validTo: t.validTo, documentId: t.documentId, isrc: t.isrc }));
  const songSplits = (await links.songSplits()).map((s) => ({ id: s.id, songId: s.songId, songwriterId: s.songwriterId, validFrom: s.validFrom, source: s.source, note: s.note, rows: s.rows.length }));
  return { versions, documents, operations, artists, releaseMonth, publishingTerms, songSplits };
}

/**
 * The versions of zero-erp of these ISRCs (`origin = 'zero'`), read through a facade opened with `ZERO_SPLITS_FILE` and
 * WITHOUT `ZERO_BUYOUTS_FILE` and items (`modules: { zeroSplitsFile, zeroBuyoutsFile: '', buyoutItems: async () => [] }`):
 * the seller's row is still there.
 */
export async function readZeroVersions(f: Facade, isrcs: string[]): Promise<VersionIn[]> {
  const wanted = [...new Set(isrcs)].filter((x) => ISRC.test(x));
  const out: VersionIn[] = [];
  for (let i = 0; i < wanted.length; i += 1000) {
    for (const v of await f.modules.splitsRaw.listSplits({ isrcs: wanted.slice(i, i + 1000) })) {
      if (v.origin !== 'zero') continue;
      out.push({
        id: v.id,
        isrc: v.isrc,
        validFrom: v.validFrom,
        validTo: v.validTo,
        documentId: v.documentId,
        origin: v.origin,
        shares: v.shares.map((s) => ({ artistId: s.artistId, percent: s.percent, documentId: s.documentId, isMc: s.isMc })),
      });
    }
  }
  return out;
}
