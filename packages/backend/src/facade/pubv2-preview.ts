import type { z } from 'zod';
import type { pubV2PreviewSchema } from '@erp/shared/api-responses';
import { monthStart, quarterEndMonth } from '../shared/dates';
import { picoToString } from '../shared/money';
import type { LinksService } from '../modules/links';
import type { PubV2Service } from '../modules/pubv2';
import type { FacadeContext } from './context';
import { boughtAtOf, songSourceOf } from './pubv2-song-source';
import { readBuyoutsAt } from './publishing-source';

export type PubV2PreviewView = z.output<typeof pubV2PreviewSchema>;

/**
 * D-312: the preview of a B17 file before its load. The module matches the rows to its songwriters and songs; here the
 * owners are added by the rule of `publishing-source.ts` (`songSourceOf`, D-313): a song split in force at the quarter
 * (D-287), the song's own owner (D-279), the track or the label for a registrar's song, else the songwriter's link
 * (D-183). A row of a songwriter without a link and without any of them waits (C). Nothing is written, one snapshot,
 * no calculation.
 */
export function pubV2PreviewApi(ctx: FacadeContext, m: { pubv2: PubV2Service; links: LinksService }) {
  return {
    async previewPubV2File(input: { path: string; fileName: string; labelId: string }): Promise<PubV2PreviewView> {
      return ctx.db.snapshot(async () => {
        const p = await m.pubv2.preview(input);
        const writerLinks = await m.links.songwriterOwners();
        const decided = new Map(writerLinks.map((l) => [l.songwriterId, l.ownerId]));
        const registrars = new Set(writerLinks.filter((l) => l.registrar).map((l) => l.songwriterId));
        const isrcsOf = new Map<string, string[]>();
        for (const l of await m.links.songIsrcs()) isrcsOf.set(l.songId, [...(isrcsOf.get(l.songId) ?? []), l.isrc]);
        // the signed master split and the buyout registry, as the money reads them (the rule of 17.12.2026)
        const masters = registrars.size > 0 ? await ctx.splits.listSplits() : [];
        const buyoutsAt = registrars.size > 0 ? await readBuyoutsAt({ buyouts: ctx.modules.buyouts, owners: ctx.owners }) : () => [];
        const index = await ctx.owners.artistIndex();
        const songOwner = new Map((await m.links.songOwners()).map((s) => [s.songId, s.ownerId]));
        const splitsOf = new Map<string, Awaited<ReturnType<LinksService['songSplits']>>>();
        for (const v of await m.links.songSplits()) splitsOf.set(v.songId, [...(splitsOf.get(v.songId) ?? []), v]);
        const resolve = await ctx.owners.ownerResolver();
        const names = new Map((await ctx.owners.listOwners()).map((o) => [o.id, o.name]));

        const owned = (songId: string, songwriterId: string, period: string): boolean => {
          const date = monthStart(quarterEndMonth(period));
          const source = songSourceOf({
            version: splitsOf.get(songId)?.find((v) => v.validFrom <= date && (v.validTo === null || date < v.validTo)),
            hasOwnOwner: songOwner.has(songId),
            registrar: registrars.has(songwriterId),
            isrcs: isrcsOf.get(songId) ?? [],
            masterAt: (isrc) => {
              const v = masters.find((x) => x.isrc === isrc && x.validFrom <= date && (x.validTo === null || date < x.validTo));
              return v ? { splitId: v.id, shares: v.shares } : undefined;
            },
            survivor: (id) => index.get(id)?.id ?? id,
            boughtAt: boughtAtOf(buyoutsAt, date, (id) => index.get(id)?.id ?? id),
          });
          // a buyout of a songwriter without a link still waits; the rest has a holder or its pseudonyms
          if (source.kind === 'buyout') return songOwner.has(songId) || decided.has(songwriterId);
          return source.kind === 'author' ? decided.has(songwriterId) : true;
        };

        type Acc = { name: string; songwriterId: string; known: boolean; rows: number; songs: Set<string>; newSongs: Set<string>; payable: bigint; waiting: bigint };
        const byWriter = new Map<string, Acc>();
        const songs = new Set<string>();
        const newSongs = new Set<string>();
        let waiting = 0n;
        p.summary.rows.forEach((r, i) => {
          const x = p.matches[i];
          if (!x) return;
          let a = byWriter.get(x.songwriterId);
          if (!a) {
            a = { name: r.writerName, songwriterId: x.songwriterId, known: !x.newWriter, rows: 0, songs: new Set(), newSongs: new Set(), payable: 0n, waiting: 0n };
            byWriter.set(x.songwriterId, a);
          }
          a.rows += 1;
          a.songs.add(x.songId);
          songs.add(x.songId);
          if (x.newSong) {
            a.newSongs.add(x.songId);
            newSongs.add(x.songId);
          }
          a.payable += r.payablePico;
          if (!(x.newSong ? decided.has(x.songwriterId) : owned(x.songId, x.songwriterId, r.period))) {
            a.waiting += r.payablePico;
            waiting += r.payablePico;
          }
        });

        const writers = [...byWriter.values()]
          .sort((a, b) => (b.payable > a.payable ? 1 : b.payable < a.payable ? -1 : a.name.localeCompare(b.name)))
          .map((a) => {
            const link = a.known ? decided.get(a.songwriterId) : undefined;
            const ownerId = link === undefined ? null : resolve(link);
            return {
              name: a.name,
              songwriterId: a.known ? a.songwriterId : null,
              ownerId,
              ownerName: ownerId === null ? null : (names.get(ownerId) ?? null),
              rows: a.rows,
              songs: a.songs.size,
              newSongs: a.newSongs.size,
              payable: picoToString(a.payable),
              waiting: picoToString(a.waiting),
            };
          });
        const payable = p.summary.rows.reduce((s, r) => s + r.payablePico, 0n);
        const declared = p.summary.declaredPayablePico;
        return {
          fileName: p.fileName,
          sha256: p.sha256,
          format: p.summary.format,
          periods: p.summary.periods,
          rowCount: p.summary.rows.length,
          payable: picoToString(payable),
          declaredPayable: declared === null ? null : picoToString(declared),
          difference: declared === null ? null : picoToString(payable - declared),
          duplicateOf: p.duplicateOf,
          replaces: p.replaces,
          songwriters: {
            total: writers.length,
            new: writers.filter((w) => w.songwriterId === null).length,
            unlinked: writers.filter((w) => w.ownerId === null).length,
          },
          songs: { total: songs.size, new: newSongs.size },
          waiting: picoToString(waiting),
          writers,
        };
      });
    },
  };
}
