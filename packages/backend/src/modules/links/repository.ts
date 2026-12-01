import { and, asc, eq, inArray, isNull, type SQL } from 'drizzle-orm';
import type { Db } from '../../shared/pg-db';
import { orgFree, orgQuery, orgRows, orgWhere, type OrgFree, type OrgScope } from '../../shared/org-scope';
import { publishingTerms, songIsrc, songOwner, songSplitRows, songSplits, songwriterOwner, sublabelTerms, zeroParticipant } from './schema';

export type SongwriterOwnerRow = OrgFree<typeof songwriterOwner.$inferSelect>;
export type SongIsrcRow = OrgFree<typeof songIsrc.$inferSelect>;
export type SongOwnerRow = OrgFree<typeof songOwner.$inferSelect>;
export type SongSplitVersionRow = OrgFree<typeof songSplits.$inferSelect>;
export type SongSplitShareRow = OrgFree<typeof songSplitRows.$inferSelect>;
export type PublishingTermRow = OrgFree<typeof publishingTerms.$inferSelect>;
export type SublabelTermRow = OrgFree<typeof sublabelTerms.$inferSelect>;
export type ZeroParticipantRow = OrgFree<typeof zeroParticipant.$inferSelect>;

/** Which sublabel terms to read (D-217); the cancelled ones only on request. */
export interface SublabelTermFilter {
  sublabelId?: string;
  isrcs?: readonly string[];
  withCancelled?: boolean;
}

/** All SQL of the links module lives here (schema `links`); every statement is of the organization `org` (D-170). */
export function createLinksRepository(db: Db, org: OrgScope) {
  const q = orgQuery(db, org);
  return {
    transaction: <T>(fn: () => Promise<T>): Promise<T> => db.transaction(fn),
    songwriterOwners: (): Promise<SongwriterOwnerRow[]> =>
      db.orm().select(orgFree(songwriterOwner)).from(songwriterOwner).where(orgWhere(org, songwriterOwner)),
    songwriterOwner: async (songwriterId: string): Promise<SongwriterOwnerRow | undefined> =>
      (
        await db
          .orm()
          .select(orgFree(songwriterOwner))
          .from(songwriterOwner)
          .where(orgWhere(org, songwriterOwner, eq(songwriterOwner.songwriterId, songwriterId)))
      )[0],
    /** The terms that count: never the cancelled ones. */
    publishingTerms: (): Promise<PublishingTermRow[]> =>
      db
        .orm()
        .select(orgFree(publishingTerms))
        .from(publishingTerms)
        .where(orgWhere(org, publishingTerms, isNull(publishingTerms.cancelledAt)))
        .orderBy(publishingTerms.validFrom),
    /** The live terms of one owner and one ISRC (null = the owner's own percent, D-192). */
    termsOfOwner: (ownerId: string, isrc: string | null): Promise<PublishingTermRow[]> =>
      db
        .orm()
        .select(orgFree(publishingTerms))
        .from(publishingTerms)
        .where(
          orgWhere(
            org,
            publishingTerms,
            and(
              eq(publishingTerms.ownerId, ownerId),
              isrc === null ? isNull(publishingTerms.isrc) : eq(publishingTerms.isrc, isrc),
              isNull(publishingTerms.cancelledAt),
            ),
          ),
        ),
    term: async (id: string): Promise<PublishingTermRow | undefined> =>
      (await db.orm().select(orgFree(publishingTerms)).from(publishingTerms).where(orgWhere(org, publishingTerms, eq(publishingTerms.id, id))))[0],
    cancelTerm: async (id: string, by: string, reason: string, at: string) => {
      await db
        .orm()
        .update(publishingTerms)
        .set({ cancelledAt: at, cancelledBy: by, cancelReason: reason })
        .where(orgWhere(org, publishingTerms, eq(publishingTerms.id, id)));
    },
    reopenTerm: async (id: string) => {
      await db.orm().update(publishingTerms).set({ validTo: null }).where(orgWhere(org, publishingTerms, eq(publishingTerms.id, id)));
    },
    closeTerm: async (id: string, validTo: string) => {
      await db.orm().update(publishingTerms).set({ validTo }).where(orgWhere(org, publishingTerms, eq(publishingTerms.id, id)));
    },
    insertTerm: async (row: PublishingTermRow) => {
      await db.orm().insert(publishingTerms).values(orgRows(org, [row]));
    },
    songIsrcs: (): Promise<SongIsrcRow[]> => db.orm().select(orgFree(songIsrc)).from(songIsrc).where(orgWhere(org, songIsrc)),
    isrcsOfSong: (songId: string): Promise<SongIsrcRow[]> =>
      db.orm().select(orgFree(songIsrc)).from(songIsrc).where(orgWhere(org, songIsrc, eq(songIsrc.songId, songId))),
    /** The whole set of a song: the rows go and the given ones come. */
    replaceSongIsrcs: async (songId: string, rows: SongIsrcRow[]) => {
      await db.orm().delete(songIsrc).where(orgWhere(org, songIsrc, eq(songIsrc.songId, songId)));
      if (rows.length > 0) await db.orm().insert(songIsrc).values(orgRows(org, rows));
    },
    /** One link per songwriter: a new decision takes the place of the old one; the audit keeps the history. */
    setSongwriterOwner: async (r: SongwriterOwnerRow) => {
      await q(
        `INSERT INTO links.songwriter_owner (org_id, songwriter_id, owner_id, source, decided_by, decided_at, registrar, artist_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (org_id, songwriter_id)
         DO UPDATE SET owner_id = $3, source = $4, decided_by = $5, decided_at = $6, registrar = $7, artist_id = $8`,
        [r.songwriterId, r.ownerId, r.source, r.decidedBy, r.decidedAt, r.registrar, r.artistId],
      );
    },
    /** D-302: the participants of zero-erp and their pseudonyms. */
    zeroParticipants: (): Promise<ZeroParticipantRow[]> =>
      db.orm().select(orgFree(zeroParticipant)).from(zeroParticipant).where(orgWhere(org, zeroParticipant)),
    /** One pseudonym per participant: a new decision takes the place of the old one. */
    setZeroParticipant: async (r: ZeroParticipantRow) => {
      await q(
        `INSERT INTO links.zero_participant (org_id, zero_participant_id, zero_name, artist_id, source, decided_by, decided_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (org_id, zero_participant_id)
         DO UPDATE SET zero_name = $3, artist_id = $4, source = $5, decided_by = $6, decided_at = $7`,
        [r.zeroParticipantId, r.zeroName, r.artistId, r.source, r.decidedBy, r.decidedAt],
      );
    },
    clearZeroParticipant: async (zeroParticipantId: string) => {
      await db.orm().delete(zeroParticipant).where(orgWhere(org, zeroParticipant, eq(zeroParticipant.zeroParticipantId, zeroParticipantId)));
    },
    /** D-279: the owners of single songs. */
    songOwners: (): Promise<SongOwnerRow[]> => db.orm().select(orgFree(songOwner)).from(songOwner).where(orgWhere(org, songOwner)),
    songOwner: async (songId: string): Promise<SongOwnerRow | undefined> =>
      (await db.orm().select(orgFree(songOwner)).from(songOwner).where(orgWhere(org, songOwner, eq(songOwner.songId, songId))))[0],
    /** One owner per song: a new decision takes the place of the old one; the audit keeps the history. */
    setSongOwner: async (r: SongOwnerRow) => {
      await q(
        `INSERT INTO links.song_owner (org_id, song_id, songwriter_id, owner_id, source, decided_by, decided_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (org_id, song_id)
         DO UPDATE SET owner_id = $4, source = $5, decided_by = $6, decided_at = $7`,
        [r.songId, r.songwriterId, r.ownerId, r.source, r.decidedBy, r.decidedAt],
      );
    },
    clearSongOwner: async (songId: string) => {
      await db.orm().delete(songOwner).where(orgWhere(org, songOwner, eq(songOwner.songId, songId)));
    },
    /** D-287: the versions of the song splits, by song then start. */
    songSplits: (songId?: string): Promise<SongSplitVersionRow[]> =>
      db
        .orm()
        .select(orgFree(songSplits))
        .from(songSplits)
        .where(orgWhere(org, songSplits, ...(songId === undefined ? [] : [eq(songSplits.songId, songId)])))
        .orderBy(asc(songSplits.songId), asc(songSplits.validFrom)),
    /** D-287: the rows of the versions of every song, or of some versions. */
    songSplitRows: (splitIds?: readonly string[]): Promise<SongSplitShareRow[]> => {
      if (splitIds !== undefined && splitIds.length === 0) return Promise.resolve([]);
      return db
        .orm()
        .select(orgFree(songSplitRows))
        .from(songSplitRows)
        .where(orgWhere(org, songSplitRows, ...(splitIds === undefined ? [] : [inArray(songSplitRows.splitId, [...splitIds])])))
        .orderBy(asc(songSplitRows.splitId), asc(songSplitRows.artistId));
    },
    insertSongSplit: async (version: SongSplitVersionRow, rows: SongSplitShareRow[]) => {
      await db.orm().insert(songSplits).values(orgRows(org, [version]));
      if (rows.length > 0) await db.orm().insert(songSplitRows).values(orgRows(org, rows));
    },
    setSongSplitValidTo: async (id: string, validTo: string | null) => {
      await db.orm().update(songSplits).set({ validTo }).where(orgWhere(org, songSplits, eq(songSplits.id, id)));
    },
    deleteSongSplits: async (ids: readonly string[]) => {
      if (ids.length === 0) return;
      await db.orm().delete(songSplitRows).where(orgWhere(org, songSplitRows, inArray(songSplitRows.splitId, [...ids])));
      await db.orm().delete(songSplits).where(orgWhere(org, songSplits, inArray(songSplits.id, [...ids])));
    },
    /** The sublabel terms (D-217), by ISRC then start. */
    sublabelTerms: (f: SublabelTermFilter = {}): Promise<SublabelTermRow[]> => {
      const conds: SQL[] = [];
      if (!f.withCancelled) conds.push(isNull(sublabelTerms.cancelledAt));
      if (f.sublabelId !== undefined) conds.push(eq(sublabelTerms.sublabelId, f.sublabelId));
      if (f.isrcs !== undefined) {
        if (f.isrcs.length === 0) return Promise.resolve([]);
        conds.push(inArray(sublabelTerms.isrc, [...f.isrcs]));
      }
      return db
        .orm()
        .select(orgFree(sublabelTerms))
        .from(sublabelTerms)
        .where(orgWhere(org, sublabelTerms, ...conds))
        .orderBy(asc(sublabelTerms.isrc), asc(sublabelTerms.validFrom));
    },
    sublabelTerm: async (id: string): Promise<SublabelTermRow | undefined> =>
      (await db.orm().select(orgFree(sublabelTerms)).from(sublabelTerms).where(orgWhere(org, sublabelTerms, eq(sublabelTerms.id, id))))[0],
    insertSublabelTerms: async (rows: SublabelTermRow[]) => {
      if (rows.length > 0) await db.orm().insert(sublabelTerms).values(orgRows(org, rows));
    },
    setSublabelTermValidTo: async (id: string, validTo: string | null) => {
      await db.orm().update(sublabelTerms).set({ validTo }).where(orgWhere(org, sublabelTerms, eq(sublabelTerms.id, id)));
    },
    cancelSublabelTerm: async (id: string, by: string, reason: string, at: string) => {
      await db
        .orm()
        .update(sublabelTerms)
        .set({ cancelledAt: at, cancelledBy: by, cancelReason: reason })
        .where(orgWhere(org, sublabelTerms, eq(sublabelTerms.id, id)));
    },
    attachSublabelTermDocument: async (ids: readonly string[], documentId: string, by: string, at: string) => {
      await db
        .orm()
        .update(sublabelTerms)
        .set({ documentId, documentBy: by, documentAt: at })
        .where(orgWhere(org, sublabelTerms, inArray(sublabelTerms.id, [...ids]), isNull(sublabelTerms.documentId)));
    },
    /** D-194: a merge of owners moves the songwriters of the merged owner to the survivor. */
    reassignSongwriters: async (fromOwnerId: string, intoOwnerId: string) => {
      await q(`UPDATE links.songwriter_owner SET owner_id = $3 WHERE org_id = $1 AND owner_id = $2`, [fromOwnerId, intoOwnerId]);
      await q(`UPDATE links.song_owner SET owner_id = $3 WHERE org_id = $1 AND owner_id = $2`, [fromOwnerId, intoOwnerId]);
    },
  };
}
