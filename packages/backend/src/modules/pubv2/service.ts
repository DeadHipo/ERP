import { copyFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { nowIso } from '../../shared/dates';
import { ConflictError, NotFoundError } from '../../shared/errors';
import { sha256File } from '../../shared/files';
import { newId, normalizeName } from '../../shared/identifiers';
import { picoToString } from '../../shared/money';
import type { Db } from '../../shared/pg-db';
import type { OrgScope } from '../../shared/org-scope';
import { createPubV2Repository, type FileRow } from './repository';
import { readB17Summary, type Summary, type SummaryRow } from './summary-format';

export interface PubV2File {
  id: string;
  labelId: string;
  /** The book the report was loaded into (D-425). */
  bookId: string;
  fileName: string;
  sha256: string;
  source: 'b17';
  format: string;
  periods: string[];
  status: 'loaded' | 'superseded';
  replacedBy: string | null;
  rowCount: number;
  /** Σ of the rows, decimal USD. */
  payable: string;
  /** The total the file names itself, decimal USD; null when it names none. */
  declaredPayable: string | null;
  /** payable − declaredPayable; null without a declared total. */
  difference: string | null;
  uploadedAt: string;
}

const view = (f: FileRow): PubV2File => ({
  id: f.id,
  labelId: f.labelId,
  bookId: f.bookId,
  fileName: f.fileName,
  sha256: f.sha256,
  source: f.source,
  format: f.format,
  periods: f.periods,
  status: f.status,
  replacedBy: f.replacedBy,
  rowCount: f.rowCount,
  payable: picoToString(f.payablePico),
  declaredPayable: f.declaredPayablePico === null ? null : picoToString(f.declaredPayablePico),
  difference: f.declaredPayablePico === null ? null : picoToString(f.payablePico - f.declaredPayablePico),
  uploadedAt: f.uploadedAt,
});

/** A row of a summary matched to its songwriter and song (D-312); `new*` = not known before this file. */
export interface RowMatch {
  songwriterId: string;
  songId: string;
  newWriter: boolean;
  newSong: boolean;
}

/** What a load of a file would do (D-312), before the facade adds the owners. */
export interface PubV2Preview {
  fileName: string;
  sha256: string;
  summary: Summary;
  /** One per row of `summary.rows`, same order. */
  matches: RowMatch[];
  /** The loaded file of the same bytes: the load would be `duplicate_file`. */
  duplicateOf: PubV2File | null;
  /** The loaded files of the label holding a quarter of the file: the load replaces them (`replace=1`). */
  replaces: PubV2File[];
}

const money = (v: string | null): string | null => (v === null ? null : picoToString(BigInt(v)));

/** Publishing v2 (D-182): the files, songwriters, songs and accruals of the report summaries. It computes no share. */
export function createPubV2Service(db: Db, org: OrgScope, storageDir: string) {
  const repo = createPubV2Repository(db, org);

  /**
   * The songwriters and songs of the rows against the indexes, new ones given fresh ids; a spelling with the same normal
   * form is the same one. Writes nothing: the preview (D-312) and the load share it.
   */
  function match(rows: SummaryRow[], writers: Map<string, string>, songIds: Map<string, string>) {
    const newWriters: { id: string; name: string; createdAt: string }[] = [];
    const newWriterAliases: { id: string; songwriterId: string; name: string; nameNorm: string }[] = [];
    const newSongs: { id: string; songwriterId: string; title: string; titleNorm: string }[] = [];
    const newSongAliases: { id: string; songId: string; title: string; titleNorm: string }[] = [];
    const fresh = new Set<string>();
    const ids = rows.map((r): RowMatch => {
      const nameNorm = normalizeName(r.writerName);
      let songwriterId = writers.get(nameNorm);
      if (!songwriterId) {
        songwriterId = newId();
        writers.set(nameNorm, songwriterId);
        newWriters.push({ id: songwriterId, name: r.writerName, createdAt: nowIso() });
        newWriterAliases.push({ id: newId(), songwriterId, name: r.writerName, nameNorm });
        fresh.add(songwriterId);
      }
      const titleNorm = normalizeName(r.title);
      const key = `${songwriterId}\0${titleNorm}`;
      let songId = songIds.get(key);
      if (!songId) {
        songId = newId();
        songIds.set(key, songId);
        newSongs.push({ id: songId, songwriterId, title: r.title, titleNorm });
        newSongAliases.push({ id: newId(), songId, title: r.title, titleNorm });
        fresh.add(songId);
      }
      return { songwriterId, songId, newWriter: fresh.has(songwriterId), newSong: fresh.has(songId) };
    });
    return { ids, newWriters, newWriterAliases, newSongs, newSongAliases };
  }

  /** The songwriters and songs of the rows, created when new. */
  async function resolve(rows: SummaryRow[]) {
    const m = match(rows, await repo.writerIndex(), await repo.songIndex());
    await repo.insertSongwriters(m.newWriters);
    await repo.insertSongwriterAliases(m.newWriterAliases);
    await repo.insertSongs(m.newSongs);
    await repo.insertSongAliases(m.newSongAliases);
    return m.ids;
  }

  /** The loaded files of the label holding a quarter of the summary. */
  const takenBy = async (labelId: string, periods: string[]) =>
    (await repo.loadedOfLabel(labelId)).filter((f) => f.periods.some((p) => periods.includes(p)));

  return {
    /**
     * Loads one report as a partition of its own. The same bytes are `duplicate_file`; a quarter that a loaded file of
     * the label holds is `period_loaded` unless `replace`: then those files become `superseded` and stop counting.
     */
    async ingest(input: {
      path: string;
      fileName: string;
      labelId: string;
      /** The book of the label the report goes into (D-425). */
      bookId: string;
      replace?: boolean;
      /** D-312: the files the preview said this load replaces; another set is `preview_stale` and nothing is written. */
      expectReplaces?: string[];
    }): Promise<PubV2File> {
      const sha256 = await sha256File(input.path);
      const summary = await readB17Summary(input.path, input.fileName);
      await mkdir(storageDir, { recursive: true });
      const storedPath = join(storageDir, `${sha256}-${input.fileName.replace(/[^\w.() -]/g, '_')}`);
      await copyFile(input.path, storedPath);
      return repo.transaction(async () => {
        const same = await repo.fileBySha(sha256);
        if (same) throw new ConflictError(`This file was already loaded as ${same.fileName}`, 'duplicate_file');
        const taken = await takenBy(input.labelId, summary.periods);
        if (input.expectReplaces) {
          const expected = [...new Set(input.expectReplaces)].sort();
          const actual = taken.map((f) => f.id).sort();
          if (expected.join() !== actual.join())
            throw new ConflictError('The loaded files of the quarter changed since the preview: preview again', 'preview_stale', {
              files: actual,
            });
        }
        // D-425: a quarter lives in one book of the label; a file of another book is never replaced from here
        const elsewhere = taken.filter((f) => f.bookId !== input.bookId);
        if (elsewhere.length > 0 || (taken.length > 0 && !input.replace))
          throw new ConflictError(`The quarters are already loaded from ${taken.map((f) => f.fileName).join(', ')}`, 'period_loaded', {
            files: taken.map((f) => f.id),
            ...(elsewhere.length > 0 ? { otherBook: true } : {}),
          });
        const id = newId();
        const ids = await resolve(summary.rows);
        await repo.insertFile({
          id,
          labelId: input.labelId,
          bookId: input.bookId,
          fileName: input.fileName,
          sha256,
          source: 'b17',
          format: summary.format,
          periods: summary.periods,
          status: 'loaded',
          replacedBy: null,
          rowCount: summary.rows.length,
          payablePico: summary.rows.reduce((s, r) => s + r.payablePico, 0n),
          declaredPayablePico: summary.declaredPayablePico,
          storedPath,
          uploadedAt: nowIso(),
        });
        await repo.insertAccruals(
          summary.rows.map((r, i) => ({
            id: newId(),
            fileId: id,
            songwriterId: (ids[i] as { songwriterId: string }).songwriterId,
            songId: (ids[i] as { songId: string }).songId,
            period: r.period,
            grossPico: r.grossPico,
            withholdingPico: r.withholdingPico,
            payablePico: r.payablePico,
          })),
        );
        if (taken.length > 0) await repo.supersede(taken.map((f) => f.id), id);
        return view((await repo.file(id)) as FileRow);
      });
    },

    /**
     * D-312: what `ingest` would do with the file, nothing written (no copy, no row): the summary, the matching of its
     * rows to the songwriters and songs (new or known), the file of the same bytes and the files of the quarter.
     */
    async preview(input: { path: string; fileName: string; labelId: string }): Promise<PubV2Preview> {
      const sha256 = await sha256File(input.path);
      const summary = await readB17Summary(input.path, input.fileName);
      const same = await repo.fileBySha(sha256);
      const replaces = await takenBy(input.labelId, summary.periods);
      const { ids } = match(summary.rows, await repo.writerIndex(), await repo.songIndex());
      return {
        fileName: input.fileName,
        sha256,
        summary,
        matches: ids,
        duplicateOf: same ? view(same) : null,
        replaces: replaces.map(view),
      };
    },

    /** Removes the partition of a file; the files it had replaced count again. Songwriters and songs stay. */
    async removeFile(id: string): Promise<{ id: string }> {
      return repo.transaction(async () => {
        if (!(await repo.file(id))) throw new NotFoundError('File', id);
        await repo.restoreReplacedBy(id);
        await repo.deleteFile(id);
        return { id };
      });
    },

    async getFile(id: string): Promise<PubV2File> {
      const f = await repo.file(id);
      if (!f) throw new NotFoundError('File', id);
      return view(f);
    },

    listFiles: async (labelId?: string): Promise<PubV2File[]> => (await repo.files(labelId)).map(view),

    async listSongwriters(labelId?: string) {
      const rows = await repo.songwriterSums(labelId);
      const aliases = new Map<string, string[]>();
      for (const a of await repo.aliasesOf()) aliases.set(a.songwriterId, [...(aliases.get(a.songwriterId) ?? []), a.name]);
      return rows.map((r) => ({
        id: r.id,
        name: r.name,
        aliases: aliases.get(r.id) ?? [],
        songs: r.songs,
        periods: r.periods ?? [],
        payable: money(r.payable) ?? '0',
      }));
    },

    /** What the calculation needs from the summaries (D-185): one row per label, quarter, songwriter and song. */
    async linesForCalculation() {
      return (await repo.linesForCalculation()).map((r) => ({
        labelId: r.label_id,
        bookId: r.book_id,
        period: r.period,
        songwriterId: r.songwriter_id,
        songwriter: r.name,
        songId: r.song_id,
        title: r.title,
        payablePico: BigInt(r.payable),
      }));
    },

    async listSongs(labelId?: string) {
      return (await repo.songSums(labelId)).map((r) => ({
        id: r.id,
        title: r.title,
        songwriterId: r.songwriter_id,
        songwriter: r.songwriter,
        payable: money(r.payable) ?? '0',
      }));
    },

    async getSong(id: string) {
      const s = await repo.song(id);
      if (!s) throw new NotFoundError('Song', id);
      return { id: s.id, title: s.title, songwriterId: s.songwriterId };
    },

    async songwriter(id: string, labelId?: string) {
      const w = await repo.songwriter(id);
      if (!w) throw new NotFoundError('Songwriter', id);
      const rows = await repo.accrualsOf(id, labelId);
      const byPeriod = new Map<string, { gross: bigint | null; withholding: bigint | null; payable: bigint }>();
      const bySong = new Map<string, { id: string; title: string; payable: bigint; periods: { period: string; payable: string }[] }>();
      const plus = (a: bigint | null, b: string | null) => (b === null ? a : (a ?? 0n) + BigInt(b));
      for (const r of rows) {
        const p = byPeriod.get(r.period) ?? { gross: null, withholding: null, payable: 0n };
        byPeriod.set(r.period, {
          gross: plus(p.gross, r.gross),
          withholding: plus(p.withholding, r.withholding),
          payable: p.payable + BigInt(r.payable),
        });
        const s = bySong.get(r.song_id) ?? { id: r.song_id, title: r.title, payable: 0n, periods: [] };
        s.payable += BigInt(r.payable);
        s.periods.push({ period: r.period, payable: picoToString(BigInt(r.payable)) });
        bySong.set(r.song_id, s);
      }
      return {
        id: w.id,
        name: w.name,
        aliases: (await repo.aliasesOf([id])).map((a) => a.name),
        periods: [...byPeriod.entries()].map(([period, v]) => ({
          period,
          gross: v.gross === null ? null : picoToString(v.gross),
          withholding: v.withholding === null ? null : picoToString(v.withholding),
          payable: picoToString(v.payable),
        })),
        songs: [...bySong.values()]
          .sort((a, b) => (a.payable === b.payable ? a.title.localeCompare(b.title) : a.payable > b.payable ? -1 : 1))
          .map((s) => ({ id: s.id, title: s.title, payable: picoToString(s.payable), periods: s.periods })),
      };
    },
  };
}

export type PubV2Service = ReturnType<typeof createPubV2Service>;
