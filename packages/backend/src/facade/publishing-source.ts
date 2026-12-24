import type { Db } from '../shared/pg-db';
import { monthStart, quarterEndMonth } from '../shared/dates';
import { Decimal } from '../shared/money';
import type { LinksService } from '../modules/links';
import type { OwnersService } from '../modules/owners';
import type { SplitsService } from '../modules/splits';
import { songArtistOf } from './pubv2-song-artist';
import { boughtAtOf, songSourceOf } from './pubv2-song-source';
import { buyoutIndex, type BuyoutRegistryItem } from './layers/buyout';
import { q } from './layers/exact';
import { isrcTermOf, ownerTermAt } from './pubv2-isrc-terms';
import { DEFAULT_AUTHOR_PERCENT } from './layers/writer-parts';
import type { PubV2Service } from '../modules/pubv2';

/** A songwriter of v2 as the publishing layers read it: its owner by the operator's link, or none (it waits). */
export interface PublishingWriterRow {
  writerNorm: string;
  displayName: string;
  ownerId: string | null;
  resolution: string;
  role: string;
}

/** A term of the layers: the owner's percent from a date; `operationType` is only the slot of an ISRC term (D-192). */
export interface PublishingTermRow {
  id: string;
  ownerId: string;
  percent: string;
  validFrom: string;
  validTo: string | null;
  documentId: string | null;
  operationType: string | null;
  createdAt: string;
}

/** One accrual of a report summary: a songwriter and a song in a quarter, under the label of its file. */
export interface PublishingLineRow {
  period: string;
  writerNorm: string;
  writerName: string;
  workTitle: string;
  operationType: string | null;
  labelId: string | null;
  /** The book of the file of the line (D-425); null = without a label. */
  bookId?: string | null;
  payablePico: bigint;
  /** D-280: the pseudonym of the owner the line lands on (through the song's confirmed ISRCs); null = the owner's own position. */
  artistId: string | null;
}

/** A loaded report file of v2 in the shape the payout snapshot, the sources and the overview list (D-189). */
export interface StatementView {
  id: string;
  source: string;
  periods: string[];
  fileName: string;
  sha256: string;
  generatedAt: string;
  generatedAtSource: string;
  uploadedAt: string;
  status: string;
  lineCount: number;
  totalPayable: string;
  warnings: string[];
  labelId: string | null;
  /** The book the report was loaded into (D-425). */
  bookId: string | null;
  replacedBy: string | null;
}

/** D-279: the writer key of a song with an owner of its own. */
export const SONG_WRITER_PREFIX = 'song:';

/** What the publishing reads of the buyout registry (`Modules.buyouts` of `calculate()`). */
export type BuyoutsRead = { activeItems(): Promise<readonly BuyoutRegistryItem[]> };

/**
 * The acting items of the buyout registry by ISRC and date, exactly as `calculate()` builds them for the master layer
 * (`buyoutIndex`: an item acts when its deal has no document or one that confirms, from the month of its start date).
 */
export async function readBuyoutsAt(m: { buyouts: BuyoutsRead; owners: Pick<OwnersService, 'documentInfo'> }) {
  const items = await m.buyouts.activeItems();
  const ids = [...new Set(items.flatMap((i) => (i.documentId ? [i.documentId] : [])))];
  const docs = ids.length > 0 ? await m.owners.documentInfo(ids) : new Map<string, { status: string; kind: string }>();
  return buyoutIndex(items, (id) => docs.get(id));
}

type Snapshot = { writers: PublishingWriterRow[]; terms: PublishingTermRow[]; lines: PublishingLineRow[] };

/**
 * The publishing of the calculation, read from the report summaries and the links (D-185; the only source since D-234,
 * the old module of the B17 lines is gone). The money goes to the owner of the songwriter (the rights-holder of the
 * summary row, D-186); a line carries no operation type and the terms of v2 none (D-188). A songwriter without a link
 * waits as `writer_unmapped`. D-279: a song with an owner of its own (`links.song_owner`) goes to that owner instead,
 * through a writer key of its own; the other songs of its songwriter keep the songwriter's link.
 *
 * D-192: a term of an ISRC wins over the owner's own percent on the songs linked to that ISRC. It rides the typed-term
 * slot of the layer (`operationType`, D-128) without a layer change: the line gets the key `isrc:<termId>` and the term
 * is copied with that key. A song whose ISRCs disagree gets a term of its own without a document, so the line waits as
 * `publishing_terms_unconfirmed`, at the highest percent in question (the owner's or one of the ISRCs').
 *
 * D-287: a song with a split in force at the report date (`links.song_splits`) is read by its rows instead: one line
 * per pseudonym, the payable divided by the shares in whole pico (the remainder to the largest share), each under a
 * writer key of its own (`split:<version>:<pseudonym>`) whose owner is the pseudonym's, landing on that pseudonym.
 * The author percent stays the owner's own (or the ISRC term's). Shares that sum to less than 100 leave the rest to
 * the label through the percent of a term of the line (owner's percent × the sum / 100, the owner's document); a
 * version without rows keeps the line with its holder at 0 %. The layers are not changed.
 *
 * A registrar's song whose source is its track (the rule of 17.12.2026, SPEC `docs/идеи/паблишинг_деление_строк/` §3;
 * it replaces the stretch of D-313, D-348 and answer 7 of D-326): `m.splits` are the signed splits, and the buyout
 * registry is read here in the same snapshot by the very index of the master layer (`readBuyoutsAt`): a seller with an
 * acting item on the ISRC at the line's date gets nothing of the line. Each artist gets its percent of the whole line
 * (`songSourceOf`): a part of payable × share / 100 in whole pico under a term of its own at 100 % (0 % when the owner's
 * term is 0 %); the rest of the line is one line of the label on the registrar holder at 0 % (`track-label:`), built
 * like the `registrar-label` line. The owner's percent (or an ISRC term's) is not applied. D-387: a track that gives
 * nobody anything is still `track` for the screens; its line is the `registrar-label` line itself (same key).
 */
export function pubV2Source(
  db: Db,
  m: { pubv2: PubV2Service; links: LinksService; owners: OwnersService; splits: SplitsService; buyouts: BuyoutsRead },
) {
  const snapshotForCalculation = (o: { lines?: boolean } = {}): Promise<Snapshot> =>
    db.snapshot(async () => {
      const writerLinks = await m.links.songwriterOwners();
      const decided = new Map(writerLinks.map((l) => [l.songwriterId, l.ownerId]));
      // D-313: the registrars and the pseudonym a songwriter's own lines land on
      const registrars = new Set(writerLinks.filter((l) => l.registrar).map((l) => l.songwriterId));
      const defaultArtist = new Map(writerLinks.flatMap((l) => (l.artistId ? [[l.songwriterId, l.artistId] as const] : [])));
      const writers = (await m.pubv2.listSongwriters()).map((w) => ({
        writerNorm: w.id,
        displayName: w.name,
        ownerId: decided.get(w.id) ?? null,
        resolution: decided.has(w.id) ? 'manual' : 'unmapped',
        role: 'holder',
      }));
      type Term = Snapshot['terms'][number];
      const termOf = ({ decidedBy: _b, cancelledAt: _c, cancelledBy: _cb, cancelReason: _r, isrc: _i, basis: _s, ...t }: Awaited<
        ReturnType<LinksService['publishingTerms']>
      >[number]): Term => ({ ...t, operationType: null });
      const ownerTerms = await m.links.ownerTerms();
      const isrcTerms = await m.links.isrcTerms();
      const terms: Term[] = ownerTerms.map(termOf);
      if (o.lines === false) return { writers, terms, lines: [] };
      const resolve = await m.owners.ownerResolver();
      const isrcsOf = new Map<string, string[]>();
      for (const l of await m.links.songIsrcs()) isrcsOf.set(l.songId, [...(isrcsOf.get(l.songId) ?? []), l.isrc]);
      // D-280: the pseudonyms on each ISRC (every split row and participation, any period), read once
      const artistIndex = await m.owners.artistIndex();
      const onIsrc = new Map<string, string[]>();
      const put = (isrc: string, artistId: string) => onIsrc.set(isrc, [...(onIsrc.get(isrc) ?? []), artistId]);
      // D-313: the versions of the master split of each ISRC (the track of a registrar's song)
      const mastersOf = new Map<string, Awaited<ReturnType<SplitsService['listSplits']>>>();
      for (const sp of await m.splits.listSplits()) {
        for (const sh of sp.shares) put(sp.isrc, sh.artistId);
        mastersOf.set(sp.isrc, [...(mastersOf.get(sp.isrc) ?? []), sp]);
      }
      const masterAt = (isrc: string, date: string) => {
        const v = mastersOf.get(isrc)?.find((x) => x.validFrom <= date && (x.validTo === null || date < x.validTo));
        return v ? { splitId: v.id, shares: v.shares } : undefined;
      };
      for (const pa of await m.splits.listParticipations()) put(pa.isrc, pa.artistId);
      // the rule of 17.12.2026: a seller bought on the track of a registrar's song gets nothing of its line
      const buyoutsAt = await readBuyoutsAt(m);
      const artistOfSong = new Map<string, string | null>();
      const songArtist = (songId: string, ownerId: string) => {
        const k = `${songId}|${ownerId}`;
        if (!artistOfSong.has(k)) {
          const st = songArtistOf(isrcsOf.get(songId) ?? [], ownerId, (i) => onIsrc.get(i) ?? [], (id) => artistIndex.get(id), resolve);
          artistOfSong.set(k, st.kind === 'artist' ? st.artistId : null);
        }
        return artistOfSong.get(k) ?? null;
      };
      /** D-313: the songwriter's own pseudonym, when it is a pseudonym of the owner the line goes to. */
      const authorArtist = (songwriterId: string, ownerId: string) => {
        const a = artistIndex.get(defaultArtist.get(songwriterId) ?? '');
        return a?.ownerId && resolve(a.ownerId) === ownerId ? a.id : null;
      };
      const typed = new Map<string, Term>();
      // D-279: a song with an owner of its own is a writer of its own (`song:<id>`) with that owner; the link of its
      // songwriter stays for the other songs. The layers are not changed: they read the owner of the writer key.
      const songOwner = new Map((await m.links.songOwners()).map((s) => [s.songId, s.ownerId]));
      const songWriters = new Map<string, PublishingWriterRow>();
      // D-192: the term slot of a line of this owner on this song at this date (null = the owner's own percent).
      const termSlot = (linked: string, songId: string, period: string): { operationType: string | null; percent: string; documentId: string | null } => {
        const owner = resolve(linked);
        const date = monthStart(quarterEndMonth(period));
        const own = ownerTermAt(ownerTerms, owner, date, resolve);
        const plain = { operationType: null, percent: own?.percent ?? DEFAULT_AUTHOR_PERCENT, documentId: own?.documentId ?? null };
        if (isrcTerms.length === 0) return plain;
        const state = isrcTermOf(isrcsOf.get(songId) ?? [], owner, date, isrcTerms, resolve);
        if (state.kind === 'term') {
          const operationType = `isrc:${state.term.id}`;
          typed.set(operationType, { ...termOf(state.term), operationType });
          return { operationType, percent: state.term.percent, documentId: state.term.documentId };
        }
        if (state.kind === 'conflict') {
          const operationType = `isrc-conflict:${songId}:${period}`;
          const percents = [...state.byIsrc.flatMap((x) => (x.term ? [x.term.percent] : [])), plain.percent];
          const top = percents.reduce((a, b) => (new Decimal(b).gt(a) ? b : a));
          typed.set(operationType, { id: operationType, ownerId: linked, percent: String(top), validFrom: date, validTo: null, documentId: null, operationType, createdAt: date });
          return { operationType, percent: String(top), documentId: null };
        }
        return plain;
      };
      // D-287: the versions of the song splits, by song (oldest first).
      const splitsOf = new Map<string, Awaited<ReturnType<LinksService['songSplits']>>>();
      for (const v of await m.links.songSplits()) splitsOf.set(v.songId, [...(splitsOf.get(v.songId) ?? []), v]);
      type Line = Snapshot['lines'][number];
      const lines = (await m.pubv2.linesForCalculation()).flatMap((l): Line[] => {
        const own = songOwner.get(l.songId);
        const writerNorm = own === undefined ? l.songwriterId : `${SONG_WRITER_PREFIX}${l.songId}`;
        const linked = own ?? decided.get(l.songwriterId);
        const base = { period: l.period, writerName: l.songwriter, workTitle: l.title, labelId: l.labelId, bookId: l.bookId };
        const date = monthStart(quarterEndMonth(l.period));
        const version = splitsOf.get(l.songId)?.find((v) => v.validFrom <= date && (v.validTo === null || date < v.validTo));
        const source = songSourceOf({
          version,
          hasOwnOwner: own !== undefined,
          registrar: registrars.has(l.songwriterId),
          isrcs: isrcsOf.get(l.songId) ?? [],
          masterAt: (isrc) => masterAt(isrc, date),
          survivor: (id) => artistIndex.get(id)?.id ?? id,
          boughtAt: boughtAtOf(buyoutsAt, date, (id) => artistIndex.get(id)?.id ?? id),
        });
        /** The whole of a payable is the label's: a line on its holder at 0 % (a holder without an owner waits). */
        const labelLine = (operationType: string, payablePico: bigint): Line => {
          if (!linked) return { ...base, writerNorm, operationType: null, payablePico, artistId: null };
          const slot = termSlot(linked, l.songId, l.period);
          typed.set(operationType, { id: operationType, ownerId: linked, percent: '0', validFrom: date, validTo: null, documentId: slot.documentId, operationType, createdAt: date });
          if (own !== undefined && !songWriters.has(writerNorm))
            songWriters.set(writerNorm, { writerNorm, displayName: l.songwriter, ownerId: own, resolution: 'manual', role: 'holder' });
          return { ...base, writerNorm, operationType, payablePico, artistId: null };
        };
        if (source.kind === 'buyout' || source.kind === 'label') {
          // the whole song is the label's: the line stays with its holder at 0 % (a holder without an owner waits)
          return [labelLine(source.kind === 'buyout' ? `split-label:${source.versionId}:${l.period}` : `registrar-label:${l.songId}:${l.period}`, l.payablePico)];
        }
        if (source.kind === 'track' && source.rows.length === 0) {
          // D-387: a track that gives nobody anything (no split, only MC / zero rows, every artist bought) is the very
          // line of a registrar's song without a track: the same key, so the money is byte for byte the label branch's
          return [labelLine(`registrar-label:${l.songId}:${l.period}`, l.payablePico)];
        }
        if (source.kind === 'track') {
          const prefix = `track:${l.songId}`;
          // the rule of 17.12.2026: a row's share is its percent of the whole line. Each artist's part is
          // payable × share / 100 in whole pico under a term of 100 % (0 % when its owner's term is 0 %: the part goes to
          // the label through the percent); the rest of the line (the label's share and the pico residue) is one line of
          // the label on the registrar holder, like `registrar-label`, so a waiting part never takes the label's with it.
          const scale = 10n ** 12n;
          const artistLines = source.rows.map((r): Line => {
            const share = BigInt(q(r.share).mul(new Decimal(10).pow(12)).toFixed(0));
            const payablePico = (l.payablePico * share) / (100n * scale);
            const ownerId = artistIndex.get(r.artistId)?.ownerId ?? null;
            const key = `${prefix}:${r.artistId}`;
            if (!songWriters.has(key))
              songWriters.set(key, { writerNorm: key, displayName: l.songwriter, ownerId, resolution: ownerId ? 'manual' : 'unmapped', role: 'holder' });
            let operationType: string | null = null;
            if (ownerId) {
              // the owner's percent (or an ISRC term's) is not applied; only a term of 0 % keeps the part at 0 %
              const slot = termSlot(ownerId, l.songId, l.period);
              operationType = `${prefix}:${r.artistId}:${l.period}`;
              const percent = new Decimal(slot.percent).isZero() ? '0' : '100';
              typed.set(operationType, { id: operationType, ownerId, percent, validFrom: date, validTo: null, documentId: slot.documentId, operationType, createdAt: date });
            }
            return { ...base, writerNorm: key, operationType, payablePico, artistId: ownerId ? r.artistId : null };
          });
          const rest = l.payablePico - artistLines.reduce((a, x) => a + x.payablePico, 0n);
          return rest === 0n ? artistLines : [...artistLines, labelLine(`track-label:${l.songId}:${l.period}`, rest)];
        }
        if (source.kind === 'manual') {
          const { rows } = source;
          // a manual split may leave a part of the song to the label
          const total = rows.reduce((a, r) => a.add(r.share), new Decimal(0));
          const prefix = `split:${source.versionId}`;
          // The payable of the line is divided by the shares in whole pico, the remainder to the largest share; the
          // part of the song without a row (the shares sum to less than 100) stays the label's through the percent:
          // a row's percent is its owner's percent × the sum of the shares / 100.
          const micro = (d: Decimal) => BigInt(d.mul(1_000_000).toFixed(0));
          const totalMicro = rows.reduce((a, r) => a + micro(r.share), 0n);
          const parts = rows.map((r) => (l.payablePico * micro(r.share)) / totalMicro);
          parts[0] = (parts[0] as bigint) + (l.payablePico - parts.reduce((a, x) => a + x, 0n));
          return rows.map((r, i): Line => {
            const ownerId = artistIndex.get(r.artistId)?.ownerId ?? null;
            const key = `${prefix}:${r.artistId}`;
            if (!songWriters.has(key))
              songWriters.set(key, { writerNorm: key, displayName: l.songwriter, ownerId, resolution: ownerId ? 'manual' : 'unmapped', role: 'holder' });
            let operationType: string | null = null;
            if (ownerId) {
              const slot = termSlot(ownerId, l.songId, l.period);
              operationType = slot.operationType;
              if (!total.eq(100)) {
                operationType = `${prefix}:${r.artistId}:${l.period}`;
                const percent = new Decimal(slot.percent).mul(total).div(100).toFixed();
                typed.set(operationType, { id: operationType, ownerId, percent, validFrom: date, validTo: null, documentId: slot.documentId, operationType, createdAt: date });
              }
            }
            return { ...base, writerNorm: key, operationType, payablePico: parts[i] as bigint, artistId: ownerId ? r.artistId : null };
          });
        }
        if (own !== undefined && !songWriters.has(writerNorm))
          songWriters.set(writerNorm, { writerNorm, displayName: l.songwriter, ownerId: own, resolution: 'manual', role: 'holder' });
        return [
          {
            ...base,
            writerNorm,
            operationType: linked ? termSlot(linked, l.songId, l.period).operationType : null,
            payablePico: l.payablePico,
            artistId: linked ? (songArtist(l.songId, resolve(linked)) ?? (own === undefined ? authorArtist(l.songwriterId, resolve(linked)) : null)) : null,
          },
        ];
      });
      return { writers: [...writers, ...songWriters.values()], terms: [...terms, ...typed.values()], lines };
    });
  type Statement = StatementView;
  /** A file of v2 in the shape of an old statement (D-189): the payout snapshot, the sources and the overview list it. */
  const statementOf = (f: Awaited<ReturnType<PubV2Service['listFiles']>>[number]): Statement => ({
    id: f.id,
    source: 'b17',
    periods: f.periods,
    fileName: f.fileName,
    sha256: f.sha256,
    generatedAt: f.uploadedAt,
    generatedAtSource: 'upload',
    uploadedAt: f.uploadedAt,
    status: f.status,
    lineCount: f.rowCount,
    totalPayable: f.payable,
    warnings: f.difference && f.difference !== '0' ? [`the total the file names differs by ${f.difference}`] : [],
    labelId: f.labelId,
    bookId: f.bookId,
    replacedBy: f.replacedBy,
  });
  const listStatements = async () => (await m.pubv2.listFiles()).map(statementOf);
  const activeStatements = async () => (await listStatements()).filter((s) => s.status === 'loaded');
  /** The terms of `links` (D-185, D-188) for the owner card. */
  const termsOf = async (ownerIds: string[]) =>
    (await m.links.ownerTerms())
      .filter((t) => ownerIds.includes(t.ownerId))
      .map(({ decidedBy: _b, cancelledAt: _c, cancelledBy: _cb, cancelReason: _r, isrc: _i, basis: _s, ...t }) => ({ ...t, operationType: null }));
  /** The songwriters of v2 with their links: nothing is ambiguous, a songwriter without a link waits. */
  const listWriters = async () => (await snapshotForCalculation({ lines: false })).writers;
  return {
    snapshotForCalculation,
    listStatements,
    activeStatements,
    termsOf,
    listWriters,

  };
}

/** The publishing of a facade (D-234: the report summaries of v2 and the links). */
export type PublishingSource = ReturnType<typeof pubV2Source>;
