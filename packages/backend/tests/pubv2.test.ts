import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import ExcelJS from 'exceljs';
import { quarterOfFileName, readB17Summary } from '../src/modules/pubv2';
import { statementSchema } from '@erp/shared/api-responses';
import { calculate } from '../src/facade/calculation';
import { pubV2Source } from '../src/facade/publishing-source';
import { ownerTermAt } from '../src/facade/pubv2-isrc-terms';
import { songArtistOf } from '../src/facade/pubv2-song-artist';
import { songSourceOf } from '../src/facade/pubv2-song-source';
import { approvedDoc, confirmedOwner, newFacade, tmpPath } from './helpers/fixtures';

// Publishing v2 (D-182): the summaries of the reports, read by the shape of a sheet. Synthetic names and amounts only.

type Cell = string | number | null;

async function workbook(name: string, sheets: Record<string, Cell[][]>): Promise<string> {
  const wb = new ExcelJS.Workbook();
  for (const [sheet, rows] of Object.entries(sheets)) {
    const ws = wb.addWorksheet(sheet);
    for (const r of rows) ws.addRow(r);
  }
  const path = tmpPath(name);
  await wb.xlsx.writeFile(path);
  return path;
}

const cover: Cell[][] = [['Name', 'Total Gross', 'Total Withholding', 'Total Net']];
const breakdown = (a: number, b: number): Cell[][] => [
  ['SONG', 'GROSS', 'WITHHOLDING', 'TOTAL PAYABLE'],
  ['SONGWRITER: Writer One', a + b + 2, 2, a + b],
  ['  Song A', a + 1, 1, a],
  ['  Song', b + 1, 1, b],
  [],
  ['SONGWRITER: writer  one', 5, 0, 5],
  ['  SONG A!', 5, 0, 5],
];

describe('the shapes of the summaries (D-182)', () => {
  it('blocks of the Songwriter Breakdown: the writer heads its songs, the block total is the declared one', async () => {
    const path = await workbook('Q22026.xlsx', { Cover: cover, 'Songwriter Breakdown': breakdown(10, 2.5) });
    const s = await readB17Summary(path, '0to8_Q22026_Publishing_Statement.xlsx');
    expect([s.format, s.periods, s.rows.length]).toEqual(['blocks', ['2026-Q2'], 3]);
    expect(s.rows[0]).toMatchObject({ writerName: 'Writer One', title: 'Song A', grossPico: 11_000_000_000_000n, withholdingPico: 1_000_000_000_000n, payablePico: 10_000_000_000_000n });
  });

  it('blocks of a Cover: text amounts, TOTAL: in the writer row, a header per block, the top list ignored', async () => {
    const rows: Cell[][] = [
      ['TOTAL  ROYALTIES: $12.50', 'TOTAL WITHHOLDING: $1.00'],
      ['SONGWRITER TOTALS'],
      ['Writer One', 12.5],
      [],
      ['SONGWRITER: Writer One', 'TOTAL: $12.50'],
      [],
      ['SONGS', 'TOTAL PAYABLE', 'WITHHOLDING'],
      ['  Song A', '$10.00', 0.5],
      ['  Song B', 2.5, '$0.50'],
    ];
    const s = await readB17Summary(await workbook('Q22025.xlsx', { Cover: rows }), '0to8_Q22025_Statement.xlsx');
    expect([s.format, s.rows.length, s.declaredPayablePico]).toEqual(['blocks', 2, 12_500_000_000_000n]);
    expect(s.rows[0]).toMatchObject({ grossPico: null, withholdingPico: 500_000_000_000n, payablePico: 10_000_000_000_000n });
  });

  it('flat: a writer on every row, Net is the payable, the file declares no total', async () => {
    const rows: Cell[][] = [
      ['Songwriter', 'Song Title', 'Gross', 'Withholding', 'Net'],
      ['Writer One', 'Song A', 3, 1, 2],
      ['Writer Two', 'Song B', 1, 0, 1],
    ];
    const s = await readB17Summary(await workbook('Q42025.xlsx', { Cover: cover, 'Songwriter Breakdown': rows }), '0to8_Q42025_Publishing_Statement.xlsx');
    expect([s.format, s.rows.length, s.declaredPayablePico]).toEqual(['flat', 2, null]);
    expect(s.rows[1]).toMatchObject({ writerName: 'Writer Two', period: '2025-Q4', payablePico: 1_000_000_000_000n });
  });

  it('periods: two lists, the writer is the one rights-holder of the lines', async () => {
    const list: Cell[][] = [
      ['Period', 'Amount', null, null, 'Period', 'Amount'],
      ['1Q25', 3, null, null, '4Q24', 1],
      ['Song A', 3, null, null, 'Song B', 1],
    ];
    const detail: Cell[][] = [
      ['Period', 'rights-holder name', 'asset title'],
      ['1Q25', 'Writer One', 'Song A'],
    ];
    const s = await readB17Summary(await workbook('Q4Q1.xlsx', { Cover: list, Lines: detail }), '0to8_Q42024_Q12025_Publishing_Breakdown.xlsx');
    expect([s.format, s.periods, s.declaredPayablePico]).toEqual(['periods', ['2024-Q4', '2025-Q1'], 4_000_000_000_000n]);
    expect(s.rows.map((r) => [r.writerName, r.title, r.period])).toEqual([
      ['Writer One', 'Song A', '2025-Q1'],
      ['Writer One', 'Song B', '2024-Q4'],
    ]);
  });

  it('a file without a summary is refused, and so is a quarter that the name does not give', async () => {
    await expect(readB17Summary(await workbook('none.xlsx', { Cover: cover }), 'x.xlsx')).rejects.toThrow('No B17 summary');
    await expect(readB17Summary(await workbook('noq.xlsx', { B: breakdown(1, 1) }), 'statement.xlsx')).rejects.toThrow('quarter');
    expect(['Q22026', '2Q2026 - Updated', '2Q26', 'Q12026_Q22026'].map(quarterOfFileName)).toEqual(['2026-Q2', '2026-Q2', '2026-Q2', undefined]);
  });
});

describe('the partition of a file (D-182)', () => {
  const load = async (f: Awaited<ReturnType<typeof newFacade>>, a: number, replace = false) => {
    const label = (await f.modules.labels.listLabels()).find((l) => l.name === '0to8');
    return f.modules.pubv2.ingest({
      path: await workbook(`p${a}.xlsx`, { 'Songwriter Breakdown': breakdown(a, 1) }),
      fileName: '0to8_Q22026_Publishing_Statement.xlsx',
      labelId: (label as { id: string }).id,
      replace,
    });
  };

  it('merges spellings by the normal form, keeps a declared total, and lists the sums', async () => {
    const f = await newFacade();
    const file = await load(f, 10);
    expect([file.status, file.rowCount, file.payable, file.declaredPayable, file.difference]).toEqual(['loaded', 3, '16', '16', '0']);
    const writers = await f.modules.pubv2.listSongwriters();
    expect(writers.map((w) => [w.name, w.songs, w.payable, w.aliases])).toEqual([['Writer One', 2, '16', ['Writer One']]]);
    const detail = await f.modules.pubv2.songwriter((writers[0] as { id: string }).id);
    expect(detail.periods).toEqual([{ period: '2026-Q2', gross: '18', withholding: '2', payable: '16' }]);
    expect(detail.songs.map((s) => [s.title, s.payable])).toEqual([['Song A', '15'], ['Song', '1']]);
  });

  it('refuses the same bytes and a loaded quarter; replace supersedes, remove restores', async () => {
    const f = await newFacade();
    const first = await load(f, 10);
    await expect(load(f, 20)).rejects.toMatchObject({ code: 'period_loaded' });
    const second = await load(f, 20, true);
    expect((await f.modules.pubv2.getFile(first.id)).status).toBe('superseded');
    expect((await f.modules.pubv2.listSongwriters())[0]?.payable).toBe('26');
    await f.modules.pubv2.removeFile(second.id);
    expect((await f.modules.pubv2.getFile(first.id))).toMatchObject({ status: 'loaded', replacedBy: null });
    expect((await f.modules.pubv2.listSongwriters())[0]?.payable).toBe('16');
    await expect(f.modules.pubv2.removeFile('missing')).rejects.toMatchObject({ code: 'not_found' });
  });
});

describe('the preview of a file (D-312)', () => {
  const label = async (f: Awaited<ReturnType<typeof newFacade>>) =>
    ((await f.modules.labels.listLabels()).find((l) => l.name === '0to8') as { id: string }).id;
  const two = (a: number, name: string): Cell[][] => [
    ['SONG', 'GROSS', 'WITHHOLDING', 'TOTAL PAYABLE'],
    ['SONGWRITER: Writer One', a, 0, a],
    ['  Song A', a, 0, a],
    ['SONGWRITER: Writer Two', 4, 0, 4],
    ['  Song C', 3, 0, 3],
    [`  ${name}`, 1, 0, 1],
  ];
  const fileName = '0to8_Q22026_Publishing_Statement.xlsx';

  it('reads, matches and writes nothing; after a load it names the known writers, their links and what waits', async () => {
    const f = await newFacade();
    const labelId = await label(f);
    const path = await workbook('pv1.xlsx', { 'Songwriter Breakdown': two(10, 'Song D') });
    const first = await f.previewPubV2File({ path, fileName, labelId });
    expect([first.periods, first.rowCount, first.payable, first.declaredPayable, first.difference]).toEqual([['2026-Q2'], 3, '14', '14', '0']);
    expect([first.duplicateOf, first.replaces, first.songwriters, first.songs, first.waiting]).toEqual([
      null,
      [],
      { total: 2, new: 2, unlinked: 2 },
      { total: 3, new: 3 },
      '14',
    ]);
    expect(first.writers.map((w) => [w.name, w.songwriterId, w.rows, w.songs, w.newSongs, w.payable, w.waiting])).toEqual([
      ['Writer One', null, 1, 1, 1, '10', '10'],
      ['Writer Two', null, 2, 2, 2, '4', '4'],
    ]);
    expect([await f.modules.pubv2.listFiles(), await f.modules.pubv2.listSongwriters()]).toEqual([[], []]);

    const loaded = await f.modules.pubv2.ingest({ path, fileName, labelId });
    expect((await f.previewPubV2File({ path, fileName, labelId })).duplicateOf?.id).toBe(loaded.id);
    const owner = await f.modules.owners.createOwner({ name: 'Writer Synth One', kind: 'person', origin: 'test' });
    const songOwner = await f.modules.owners.createOwner({ name: 'Song Synth Owner', kind: 'person', origin: 'test' });
    const writers = await f.modules.pubv2.listSongwriters();
    const one = writers.find((w) => w.name === 'Writer One') as { id: string };
    await f.linkSongwriter({ songwriterId: one.id, ownerId: owner.id }, 'tester');
    const songC = (await f.pubV2Songs()).find((s) => s.title === 'Song C') as { songId: string };
    await f.setPubV2SongOwner(songC.songId, songOwner.id, 'tester');

    const next = await f.previewPubV2File({ path: await workbook('pv2.xlsx', { 'Songwriter Breakdown': two(20, 'Song E') }), fileName, labelId });
    expect([next.duplicateOf, next.replaces.map((x) => x.id), next.songwriters, next.songs, next.waiting]).toEqual([
      null,
      [loaded.id],
      { total: 2, new: 0, unlinked: 1 },
      { total: 3, new: 1 },
      '1',
    ]);
    expect(next.writers.map((w) => [w.name, w.songwriterId, w.ownerId, w.ownerName, w.newSongs, w.payable, w.waiting])).toEqual([
      ['Writer One', one.id, owner.id, 'Writer Synth One', 0, '20', '0'],
      ['Writer Two', expect.any(String), null, null, 1, '4', '1'],
    ]);
  });

  it('a load names the files it expects to replace: another set is preview_stale and writes nothing', async () => {
    const f = await newFacade();
    const labelId = await label(f);
    const first = await f.modules.pubv2.ingest({ path: await workbook('pe1.xlsx', { 'Songwriter Breakdown': two(10, 'Song D') }), fileName, labelId });
    const path = await workbook('pe2.xlsx', { 'Songwriter Breakdown': two(20, 'Song E') });
    await expect(f.modules.pubv2.ingest({ path, fileName, labelId, replace: true, expectReplaces: [] })).rejects.toMatchObject({
      code: 'preview_stale',
      details: { files: [first.id] },
    });
    expect((await f.modules.pubv2.listFiles()).map((x) => x.id)).toEqual([first.id]);
    expect((await f.pubV2Songs()).some((s) => s.title === 'Song E')).toBe(false);
    const second = await f.modules.pubv2.ingest({ path, fileName, labelId, replace: true, expectReplaces: [first.id] });
    expect((await f.modules.pubv2.getFile(first.id)).replacedBy).toBe(second.id);
  });
});

describe('the links of songwriters to owners (D-183)', () => {
  const upload = async (f: Awaited<ReturnType<typeof newFacade>>, writer: string) => {
    const label = (await f.modules.labels.listLabels()).find((l) => l.name === '0to8') as { id: string };
    await f.modules.pubv2.ingest({
      path: await workbook(`l-${writer.replace(/\W/g, '')}.xlsx`, {
        'Songwriter Breakdown': [['SONG', 'GROSS', 'WITHHOLDING', 'TOTAL PAYABLE'], [`SONGWRITER: ${writer}`, 1, 0, 1], ['  Song', 1, 0, 1]],
      }),
      fileName: '0to8_Q22026_Publishing_Statement.xlsx',
      labelId: label.id,
      replace: true,
    });
    return (await f.pubV2Links())[0] as Awaited<ReturnType<typeof f.pubV2Links>>[number];
  };

  it('suggests by the name, then by the same words, and sets nothing on its own', async () => {
    const f = await newFacade();
    const owner = await f.modules.owners.createOwner({ name: 'Writer Synth One', kind: 'person', origin: 'test' });
    const exact = await upload(f, 'Writer Synth One');
    expect([exact.link, exact.recommendation?.ownerId, exact.recommendation?.reason]).toEqual([null, owner.id, 'exact_name']);
    const words = (await f.pubV2Links()).length;
    expect(words).toBe(1);
    const other = await newFacade();
    const person = await other.modules.owners.createOwner({ name: 'Writer Synth Two', kind: 'person', origin: 'test' });
    const swapped = await upload(other, 'Two Synth Writer');
    expect([swapped.recommendation?.ownerId, swapped.recommendation?.reason]).toEqual([person.id, 'same_words']);
    const none = await newFacade();
    expect((await upload(none, 'Nobody Known')).recommendation).toBeNull();
  });

  it('the operator confirms or chooses another; a new decision replaces the old one; a label is refused', async () => {
    const f = await newFacade();
    const owner = await f.modules.owners.createOwner({ name: 'Writer Synth One', kind: 'person', origin: 'test' });
    const other = await f.modules.owners.createOwner({ name: 'Somebody Else', kind: 'person', origin: 'test' });
    const label = await f.modules.owners.createOwner({ name: 'A Company', kind: 'label', origin: 'test' });
    const row = await upload(f, 'Writer Synth One');
    const confirmed = await f.linkSongwriter({ songwriterId: row.songwriterId, ownerId: owner.id }, 'tester');
    expect([confirmed.source, confirmed.decidedBy, confirmed.ownerName]).toEqual(['recommended', 'tester', 'Writer Synth One']);
    await f.linkSongwriter({ songwriterId: row.songwriterId, ownerId: other.id }, 'tester');
    expect((await f.pubV2Links())[0]?.link).toMatchObject({ ownerId: other.id, source: 'manual' });
    await expect(f.linkSongwriter({ songwriterId: row.songwriterId, ownerId: label.id }, 'tester')).rejects.toMatchObject({ code: 'owner_is_label' });
    await expect(f.linkSongwriter({ songwriterId: 'missing', ownerId: owner.id }, 'tester')).rejects.toMatchObject({ code: 'not_found' });
  });
});

describe('the links of songs to ISRCs (D-184)', () => {
  const isrcs = ['QZTST2600101', 'QZTST2600102', 'QZTST2600103'];
  const world = async () => {
    const f = await newFacade();
    const label = (await f.modules.labels.listLabels()).find((l) => l.name === '0to8') as { id: string };
    const owner = await f.modules.owners.createOwner({ name: 'Writer Synth One', kind: 'person', origin: 'test' });
    const stranger = await f.modules.owners.createOwner({ name: 'Somebody Else', kind: 'person', origin: 'test' });
    const artist = await f.modules.owners.createArtist({ pseudonym: 'SYNTH ONE', ownerId: owner.id });
    const other = await f.modules.owners.createArtist({ pseudonym: 'SOMEBODY', ownerId: stranger.id });
    await f.modules.owners.createTrack({ isrc: isrcs[0] as string, title: 'Song A (Slowed)' });
    await f.modules.owners.createTrack({ isrc: isrcs[1] as string, title: 'Song A - SYNTH ONE' });
    await f.modules.owners.createTrack({ isrc: isrcs[2] as string, title: 'Another' });
    await f.createSplit({ isrc: isrcs[0] as string, validFrom: '2026-01-01', shares: [{ artistId: artist.id, percent: '50' }] });
    await f.createSplit({ isrc: isrcs[1] as string, validFrom: '2026-01-01', shares: [{ artistId: other.id, percent: '50' }] });
    await f.modules.pubv2.ingest({
      path: await workbook('isrc.xlsx', {
        'Songwriter Breakdown': [['SONG', 'GROSS', 'WITHHOLDING', 'TOTAL PAYABLE'], ['SONGWRITER: Writer Synth One', 1, 0, 1], ['  Song A', 1, 0, 1]],
      }),
      fileName: '0to8_Q22026_Publishing_Statement.xlsx',
      labelId: label.id,
    });
    return { f, owner };
  };

  it('finds the tracks by the title without its version, those of the linked owner first, and sets nothing', async () => {
    const { f, owner } = await world();
    const before = (await f.pubV2Songs())[0];
    expect([before?.ownerId, before?.candidates, before?.ownerCandidates]).toEqual([null, 2, 0]);
    await f.linkSongwriter({ songwriterId: before?.songwriterId as string, ownerId: owner.id }, 'tester');
    const song = (await f.pubV2Songs())[0];
    expect([song?.ownerName, song?.candidates, song?.ownerCandidates, song?.isrcs]).toEqual(['Writer Synth One', 2, 1, []]);
    const found = await f.pubV2SongCandidates(song?.songId as string);
    expect(found.candidates.map((c) => [c.isrc, c.reason, c.artists])).toEqual([
      [isrcs[0], 'owner', ['SYNTH ONE']],
      [isrcs[1], 'title', ['SOMEBODY']],
    ]);
  });

  it('the operator sets the whole set; a track out of the candidates is manual; an unknown ISRC is refused', async () => {
    const { f } = await world();
    const id = (await f.pubV2Songs())[0]?.songId as string;
    expect((await f.setPubV2SongIsrcs(id, [isrcs[0] as string, isrcs[2] as string], 'tester')).isrcs).toEqual([isrcs[0], isrcs[2]]);
    expect((await f.pubV2SongCandidates(id)).isrcs.map((x) => [x.isrc, x.source])).toEqual([[isrcs[0], 'recommended'], [isrcs[2], 'manual']]);
    await f.setPubV2SongIsrcs(id, [isrcs[1] as string], 'tester');
    expect((await f.pubV2Songs())[0]?.isrcs).toEqual([isrcs[1]]);
    // P33 (D-236): the songwriter page lists the linked ISRCs of each song
    const sw = (await f.pubV2Songs())[0]?.songwriterId as string;
    const page = await f.pubV2Songwriter(sw);
    expect(page.songs.find((x) => x.id === id)?.isrcs).toEqual([isrcs[1]]);
    await expect(f.setPubV2SongIsrcs(id, ['QZTST2699999'], 'tester')).rejects.toMatchObject({ code: 'not_found' });
    await expect(f.setPubV2SongIsrcs(id, ['nonsense'], 'tester')).rejects.toMatchObject({ code: 'validation_error' });
    await expect(f.setPubV2SongIsrcs('missing', [], 'tester')).rejects.toMatchObject({ code: 'not_found' });
  });

  it('refuses one ISRC under two songs of one songwriter and allows it under two songwriters (D-190)', async () => {
    const { f } = await world();
    const label = (await f.modules.labels.listLabels()).find((l) => l.name === '0to8') as { id: string };
    await f.modules.pubv2.ingest({
      path: await workbook('isrc-2.xlsx', {
        'Songwriter Breakdown': [
          ['SONG', 'GROSS', 'WITHHOLDING', 'TOTAL PAYABLE'],
          ['SONGWRITER: Writer Synth One', 2, 0, 2],
          ['  Song A Twice', 2, 0, 2],
          ['SONGWRITER: Co Writer', 1, 0, 1],
          ['  Song A', 1, 0, 1],
        ],
      }),
      fileName: '0to8_Q12026_Publishing_Statement.xlsx',
      labelId: label.id,
    });
    const songs = await f.pubV2Songs();
    const idOf = (writer: string, title: string) =>
      songs.find((s) => s.songwriter === writer && s.title === title)?.songId as string;
    await f.setPubV2SongIsrcs(idOf('Writer Synth One', 'Song A'), [isrcs[0] as string], 'tester');
    await expect(f.setPubV2SongIsrcs(idOf('Writer Synth One', 'Song A Twice'), [isrcs[0] as string, isrcs[2] as string], 'tester')).rejects.toMatchObject({
      code: 'isrc_on_songwriter_song',
    });
    expect((await f.pubV2SongCandidates(idOf('Writer Synth One', 'Song A Twice'))).isrcs).toEqual([]);
    const hint = await f.pubV2SongCandidates(idOf('Co Writer', 'Song A'));
    expect(hint.candidates.map((c) => [c.isrc, c.coAuthors])).toEqual([
      [isrcs[0], ['Writer Synth One']],
      [isrcs[1], []],
    ]);
    expect((await f.setPubV2SongIsrcs(idOf('Co Writer', 'Song A'), [isrcs[0] as string], 'tester')).isrcs).toEqual([isrcs[0]]);
    // the database keeps it too, past the facade (D-191)
    const twice = { songId: idOf('Writer Synth One', 'Song A Twice'), songwriterId: songs.find((s) => s.title === 'Song A Twice')?.songwriterId as string };
    await expect(f.modules.links.setSongIsrcs(twice, [{ isrc: isrcs[0] as string, source: 'manual' }], 'tester')).rejects.toThrow();
    await f.setPubV2SongIsrcs(idOf('Writer Synth One', 'Song A'), [isrcs[0] as string], 'tester');
  });
});

describe('the owners behind the songs (D-187)', () => {
  it('suggests the owner of the pseudonym in the splits of the songs before the name', async () => {
    const f = await newFacade();
    const label = (await f.modules.labels.listLabels()).find((l) => l.name === '0to8') as { id: string };
    const byName = await f.modules.owners.createOwner({ name: 'Writer Synth One', kind: 'person', origin: 'test' });
    const real = await f.modules.owners.createOwner({ name: 'Owner of SYNTH', kind: 'person', origin: 'test' });
    const artist = await f.modules.owners.createArtist({ pseudonym: 'SYNTH', ownerId: real.id });
    await f.setPublishingTerm({ ownerId: real.id, percent: '50', validFrom: '2025-01-01' }, 'tester');
    for (const [i, title] of ['Song A (Slowed)', 'Song B'].entries()) {
      const isrc = `QZTST260020${i}`;
      await f.modules.owners.createTrack({ isrc, title });
      await f.createSplit({ isrc, validFrom: '2026-01-01', shares: [{ artistId: artist.id, percent: '50' }] });
    }
    await f.modules.pubv2.ingest({
      path: await workbook('songs.xlsx', {
        'Songwriter Breakdown': [
          ['SONG', 'GROSS', 'WITHHOLDING', 'TOTAL PAYABLE'],
          ['SONGWRITER: Writer Synth One', 2, 0, 2],
          ['  Song A', 1, 0, 1],
          ['  Song B', 1, 0, 1],
        ],
      }),
      fileName: '0to8_Q22026_Publishing_Statement.xlsx',
      labelId: label.id,
    });
    const row = (await f.pubV2Links())[0];
    expect([row?.recommendation?.ownerId, row?.recommendation?.reason, row?.recommendation?.hasTerms, row?.songs]).toEqual([real.id, 'songs', true, 2]);
    expect(row?.songCandidates).toEqual([{ ownerId: real.id, ownerName: 'Owner of SYNTH', songs: 2, hasTerms: true }]);
    expect(byName.id).not.toBe(real.id);
  });
});

describe('the source of the calculation (D-185)', () => {
  const summary = async (f: Awaited<ReturnType<typeof newFacade>>, labelId: string) =>
    f.modules.pubv2.ingest({
      path: await workbook('source.xlsx', {
        'Songwriter Breakdown': [
          ['SONG', 'GROSS', 'WITHHOLDING', 'TOTAL PAYABLE'],
          ['SONGWRITER: Writer Synth One', 100, 0, 100],
          ['  Song A', 100, 0, 100],
          ['SONGWRITER: Nobody Linked', 40, 0, 40],
          ['  Song B', 40, 0, 40],
        ],
      }),
      fileName: '0to8_Q22026_Publishing_Statement.xlsx',
      labelId,
    });

  it('a new term closes the open one and is never edited; an earlier date is refused', async () => {
    const f = await newFacade();
    const owner = await f.modules.owners.createOwner({ name: 'Writer Synth One', kind: 'person', origin: 'test' });
    await f.setPublishingTerm({ ownerId: owner.id, percent: '50', validFrom: '2025-01-01' }, 'tester');
    await f.setPublishingTerm({ ownerId: owner.id, percent: '0', validFrom: '2026-04-01' }, 'tester');
    const terms = await f.modules.links.publishingTerms();
    expect(terms.map((t) => [t.percent, t.validFrom, t.validTo, t.decidedBy])).toEqual([
      ['50', '2025-01-01', '2026-04-01', 'tester'],
      ['0', '2026-04-01', null, 'tester'],
    ]);
    await expect(f.setPublishingTerm({ ownerId: owner.id, percent: '10', validFrom: '2026-04-01' }, 'tester')).rejects.toMatchObject({ code: 'terms_overlap' });
    await expect(f.setPublishingTerm({ ownerId: owner.id, percent: '101', validFrom: '2026-06-01' }, 'tester')).rejects.toMatchObject({ code: 'validation_error' });
  });

  it('a mistaken term is cancelled, not deleted: only the latest, and the term it closed is open again (D-188)', async () => {
    const f = await newFacade();
    const owner = await f.modules.owners.createOwner({ name: 'Writer Synth One', kind: 'person', origin: 'test' });
    const first = await f.setPublishingTerm({ ownerId: owner.id, percent: '50', validFrom: '2025-01-01' }, 'tester');
    const wrong = await f.setPublishingTerm({ ownerId: owner.id, percent: '90', validFrom: '2026-01-01' }, 'tester');
    await expect(f.cancelPublishingTerm(first.id, 'tester', 'not the latest')).rejects.toMatchObject({ code: 'term_not_last' });
    expect(await f.cancelPublishingTerm(wrong.id, 'tester', 'the date of the contract')).toEqual({ id: wrong.id, reopened: first.id });
    expect((await f.modules.links.publishingTerms()).map((t) => [t.percent, t.validFrom, t.validTo])).toEqual([['50', '2025-01-01', null]]);
    await expect(f.cancelPublishingTerm(wrong.id, 'tester', 'twice')).rejects.toMatchObject({ code: 'not_found' });
    const again = await f.setPublishingTerm({ ownerId: owner.id, percent: '90', validFrom: '2025-12-01' }, 'tester');
    expect((await f.modules.links.publishingTerms()).map((t) => [t.percent, t.validFrom, t.validTo])).toEqual([
      ['50', '2025-01-01', '2025-12-01'],
      ['90', '2025-12-01', null],
    ]);
    expect(again.cancelledAt).toBeNull();
  });

  it('v2: the whole line goes to the linked owner with the percent of links; without a link it waits', async () => {
    const f = await newFacade();
    const label = (await f.modules.labels.listLabels()).find((l) => l.name === '0to8') as { id: string };
    const owner = await f.modules.owners.createOwner({ name: 'Writer Synth One', kind: 'person', origin: 'test' });
    await summary(f, label.id);
    await f.setPublishingTerm({ ownerId: owner.id, percent: '90', validFrom: '2026-01-01' }, 'tester');
    const row = (await f.pubV2Links()).find((l) => l.name === 'Writer Synth One') as { songwriterId: string };
    await f.linkSongwriter({ songwriterId: row.songwriterId, ownerId: owner.id }, 'tester');

    const { owners, splits, labels, sources, publishing, ads, pubv2, links, buyouts } = f.modules;
    const base = { db: f.db, owners, splits, labels, sources, ads, buyouts };
    const v2 = await calculate({ ...base, publishing: pubV2Source(f.db, { pubv2, links, owners, splits }) });
    const parts = v2.publishing
      .map((p) => [p.writerName, p.ownerId, p.payable.toFixed(), p.authorAmount.toFixed(), p.reason])
      .sort((a, b) => String(a[0]).localeCompare(String(b[0])));
    expect(parts).toEqual([
      ['Nobody Linked', null, '40', '0', 'writer_unmapped'],
      ['Writer Synth One', owner.id, '100', '90', 'owner_unconfirmed'],
    ]);
    // D-234: the facade's own publishing is this very source
    expect((await calculate({ ...base, publishing })).publishing.length).toBe(2);
  });
});

describe('the source v2 around the calculation (D-189)', () => {
  it('the statements, the terms of the owner card and the writers come from v2', async () => {
    const f = await newFacade(0);
    const label = (await f.modules.labels.listLabels()).find((l) => l.name === '0to8') as { id: string };
    const owner = await f.modules.owners.createOwner({ name: 'Writer Synth One', kind: 'person', origin: 'test' });
    const file = await f.modules.pubv2.ingest({
      path: await workbook('around.xlsx', {
        'Songwriter Breakdown': [['SONG', 'GROSS', 'WITHHOLDING', 'TOTAL PAYABLE'], ['SONGWRITER: Writer Synth One', 2, 0, 2], ['  Song', 2, 0, 2]],
      }),
      fileName: '0to8_Q22026_Publishing_Statement.xlsx',
      labelId: label.id,
    });
    await f.setPublishingTerm({ ownerId: owner.id, percent: '50', validFrom: '2025-01-01' }, 'tester');
    const b17 = (await f.sourceFiles()).b17;
    expect(b17.map((s) => [s.id, s.status, s.totalPayable, s.labelId])).toEqual([[file.id, 'loaded', '2', label.id]]);
    expect(statementSchema.safeParse(b17[0]).success).toBe(true);
    expect((await f.ownerDetail(owner.id)).publishingTerms.map((t) => [t.percent, t.operationType])).toEqual([['50', null]]);
  });
});

describe('the owner of one song (D-279)', () => {
  const isrcs = ['QZTST2600201', 'QZTST2600202', 'QZTST2600203'];
  // one songwriter registered «for the artists» with two songs: Song A of the artist, Song B of the songwriter's owner
  const world = async () => {
    const f = await newFacade();
    const label = (await f.modules.labels.listLabels()).find((l) => l.name === '0to8') as { id: string };
    const registrar = await f.modules.owners.createOwner({ name: 'Registrar Synth', kind: 'person', origin: 'test' });
    const artistOwner = await f.modules.owners.createOwner({ name: 'Artist Synth Owner', kind: 'person', origin: 'test' });
    const guestOwner = await f.modules.owners.createOwner({ name: 'Guest Synth Owner', kind: 'person', origin: 'test' });
    const artist = await f.modules.owners.createArtist({ pseudonym: 'SYNTH ARTIST', ownerId: artistOwner.id });
    const guest = await f.modules.owners.createArtist({ pseudonym: 'SYNTH GUEST', ownerId: guestOwner.id });
    await f.modules.owners.createTrack({ isrc: isrcs[0] as string, title: 'Song A' });
    await f.modules.owners.createTrack({ isrc: isrcs[1] as string, title: 'Song A (Slowed)' });
    await f.modules.owners.createTrack({ isrc: isrcs[2] as string, title: 'Song A (Remix)' });
    await f.createSplit({ isrc: isrcs[0] as string, validFrom: '2026-01-01', shares: [{ artistId: artist.id, percent: '50' }] });
    await f.createSplit({ isrc: isrcs[1] as string, validFrom: '2026-01-01', shares: [{ artistId: artist.id, percent: '50' }] });
    await f.createSplit({ isrc: isrcs[2] as string, validFrom: '2026-01-01', shares: [{ artistId: artist.id, percent: '30' }, { artistId: guest.id, percent: '20' }] });
    await f.modules.pubv2.ingest({
      path: await workbook('song-owner.xlsx', {
        'Songwriter Breakdown': [
          ['SONG', 'GROSS', 'WITHHOLDING', 'TOTAL PAYABLE'],
          ['SONGWRITER: Registrar Synth', 140, 0, 140],
          ['  Song A', 100, 0, 100],
          ['  Song B', 40, 0, 40],
        ],
      }),
      fileName: '0to8_Q22026_Publishing_Statement.xlsx',
      labelId: label.id,
    });
    const writer = (await f.pubV2Links()).find((l) => l.name === 'Registrar Synth') as { songwriterId: string };
    await f.linkSongwriter({ songwriterId: writer.songwriterId, ownerId: registrar.id }, 'tester');
    await f.setPublishingTerm({ ownerId: registrar.id, percent: '90', validFrom: '2025-01-01' }, 'tester');
    await f.setPublishingTerm({ ownerId: artistOwner.id, percent: '50', validFrom: '2025-01-01' }, 'tester');
    const songs = await f.pubV2Songs();
    const songA = songs.find((s) => s.title === 'Song A') as { songId: string };
    return { f, registrar, artistOwner, guestOwner, writer, songA };
  };
  const parts = async (f: Awaited<ReturnType<typeof newFacade>>) => {
    const { owners, splits, labels, sources, publishing, ads, buyouts } = f.modules;
    return (await calculate({ db: f.db, owners, splits, labels, sources, ads, publishing, buyouts })).publishing
      .map((p) => [p.workTitle, p.ownerId, p.payable.toFixed(), p.percent?.toFixed() ?? null, p.authorAmount.toFixed()])
      .sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  };

  it('takes the place of the songwriter\'s link for this song only, at the percent of its own owner', async () => {
    const { f, registrar, artistOwner, songA } = await world();
    expect(await parts(f)).toEqual([
      ['Song A', registrar.id, '100', '90', '90'],
      ['Song B', registrar.id, '40', '90', '36'],
    ]);
    const set = await f.setPubV2SongOwner(songA.songId, artistOwner.id, 'tester');
    expect([set.ownerId, set.source]).toEqual([artistOwner.id, 'recommended']);
    expect(await parts(f)).toEqual([
      ['Song A', artistOwner.id, '100', '50', '50'],
      ['Song B', registrar.id, '40', '90', '36'],
    ]);
    const row = (await f.pubV2Songs()).find((s) => s.songId === songA.songId);
    expect([row?.ownerId, row?.ownerVia, row?.songwriterOwner?.ownerId, row?.songOwner?.decidedBy]).toEqual([artistOwner.id, 'song', registrar.id, 'tester']);
    expect((await f.ownerBalance(artistOwner.id)).publishing.map((p) => [p.workTitle, String(p.amount)])).toEqual([['Song A', '50']]);
    // taken away: the songwriter's link decides again
    expect((await f.setPubV2SongOwner(songA.songId, null, 'tester')).ownerId).toBeNull();
    expect((await parts(f)).map((p) => p[1])).toEqual([registrar.id, registrar.id]);
    expect(await f.modules.links.songOwners()).toEqual([]);
  });

  it('suggests the owners its ISRCs lead to, the most ISRCs first, and sets nothing on its own', async () => {
    const { f, artistOwner, guestOwner, songA } = await world();
    const byTitle = (await f.pubV2SongCandidates(songA.songId)).ownerSuggestions;
    expect(byTitle.basis).toBe('title');
    expect(byTitle.owners.map((o) => [o.ownerId, o.isrcs.length, o.hasTerms])).toEqual([
      [artistOwner.id, 3, true],
      [guestOwner.id, 1, false],
    ]);
    await f.setPubV2SongIsrcs(songA.songId, [isrcs[2] as string], 'tester');
    const byIsrcs = await f.pubV2SongCandidates(songA.songId);
    expect(byIsrcs.ownerSuggestions.basis).toBe('isrcs');
    expect(byIsrcs.ownerSuggestions.isrcs).toEqual([{ isrc: isrcs[2], title: 'Song A (Remix)', owners: [artistOwner.id, guestOwner.id].sort() }]);
    expect(byIsrcs.ownerVia).toBe('songwriter');
    expect(await f.modules.links.songOwners()).toEqual([]);
    // an owner outside the suggestions is the operator's own choice; a label is refused
    const other = await f.modules.owners.createOwner({ name: 'Other Synth', kind: 'person', origin: 'test' });
    expect((await f.setPubV2SongOwner(songA.songId, other.id, 'tester')).source).toBe('manual');
    const company = await f.modules.owners.createOwner({ name: 'Company Synth', kind: 'label', origin: 'test' });
    await expect(f.setPubV2SongOwner(songA.songId, company.id, 'tester')).rejects.toMatchObject({ code: 'owner_is_label' });
    await expect(f.setPubV2SongOwner('no-such-song', other.id, 'tester')).rejects.toMatchObject({ code: 'not_found' });
  });

  it('follows a merge of owners; the songwriter page names the song\'s own owner', async () => {
    const { f, writer, songA } = await world();
    const into = await confirmedOwner(f, 'Artist Synth Into', ['Synth Into']);
    const stub = await f.modules.owners.createOwner({ name: 'Artist Synth Stub', kind: 'person', origin: 'test' });
    await f.setPubV2SongOwner(songA.songId, stub.id, 'tester');
    await f.mergeOwners(stub.id, into.owner.id, 'same person');
    expect((await f.modules.links.songOwners()).map((l) => l.ownerId)).toEqual([into.owner.id]);
    const page = await f.pubV2Songwriter(writer.songwriterId);
    expect(page.songs.map((s) => [s.title, s.owner?.ownerId ?? null])).toEqual([
      ['Song A', into.owner.id],
      ['Song B', null],
    ]);
  });
});

describe('the pseudonym of a song (D-280)', () => {
  it('the pure choice: one pseudonym of the owner on the ISRCs; none; several; other owners ignored', () => {
    const artists = new Map([
      ['a1', { id: 'a1', ownerId: 'o1' }],
      ['a1old', { id: 'a1', ownerId: 'o1' }],
      ['a2', { id: 'a2', ownerId: 'o1' }],
      ['b1', { id: 'b1', ownerId: 'o2' }],
    ]);
    const on = new Map([
      ['I1', ['a1', 'b1']],
      ['I2', ['a1old']],
      ['I3', ['a2']],
    ]);
    const of = (isrcs: string[]) => songArtistOf(isrcs, 'o1', (i) => on.get(i) ?? [], (id) => artists.get(id), (id) => id);
    expect(of(['I1', 'I2'])).toEqual({ kind: 'artist', artistId: 'a1' });
    expect(of([])).toEqual({ kind: 'none' });
    expect(of(['I1', 'I3'])).toEqual({ kind: 'several', artistIds: ['a1', 'a2'] });
    expect(songArtistOf(['I3'], 'o2', (i) => on.get(i) ?? [], (id) => artists.get(id), (id) => id)).toEqual({ kind: 'none' });
  });

  const world = async () => {
    const f = await newFacade();
    const label = (await f.modules.labels.listLabels()).find((l) => l.name === '0to8') as { id: string };
    const registrar = await f.modules.owners.createOwner({ name: 'Registrar Synth', kind: 'person', origin: 'test' });
    const confirmed = await confirmedOwner(f, 'Artist Synth Owner', ['SYNTH MAIN', 'SYNTH SECOND']);
    const owner = confirmed.owner;
    const [main, second] = confirmed.artists;
    if (!main || !second) throw new Error('two pseudonyms expected');
    const isrcs = ['QZTST2600301', 'QZTST2600302', 'QZTST2600303'];
    await f.modules.owners.createTrack({ isrc: isrcs[0] as string, title: 'Song A' });
    await f.modules.owners.createTrack({ isrc: isrcs[1] as string, title: 'Song A (Slowed)' });
    await f.modules.owners.createTrack({ isrc: isrcs[2] as string, title: 'Song A (Other)' });
    await f.createSplit({ isrc: isrcs[0] as string, validFrom: '2026-01-01', shares: [{ artistId: main.id, percent: '50' }] });
    await f.createSplit({ isrc: isrcs[1] as string, validFrom: '2026-01-01', shares: [{ artistId: main.id, percent: '50' }] });
    await f.createSplit({ isrc: isrcs[2] as string, validFrom: '2026-01-01', shares: [{ artistId: second.id, percent: '50' }] });
    await f.modules.pubv2.ingest({
      path: await workbook('song-artist.xlsx', {
        'Songwriter Breakdown': [['SONG', 'GROSS', 'WITHHOLDING', 'TOTAL PAYABLE'], ['SONGWRITER: Registrar Synth', 100, 0, 100], ['  Song A', 100, 0, 100]],
      }),
      fileName: '0to8_Q22026_Publishing_Statement.xlsx',
      labelId: label.id,
    });
    const writer = (await f.pubV2Links()).find((l) => l.name === 'Registrar Synth') as { songwriterId: string };
    await f.linkSongwriter({ songwriterId: writer.songwriterId, ownerId: registrar.id }, 'tester');
    await f.setPublishingTerm({ ownerId: owner.id, percent: '50', validFrom: '2025-01-01', documentId: confirmed.contractDocId }, 'tester');
    const song = (await f.pubV2Songs()).find((s) => s.title === 'Song A') as { songId: string };
    await f.setPubV2SongOwner(song.songId, owner.id, 'tester');
    return { f, owner, main, second, isrcs, song };
  };
  const positions = async (f: Awaited<ReturnType<typeof newFacade>>, ownerId: string) => {
    const b = await f.ownerBalance(ownerId);
    return { own: b.total.ownerPosition.toString(), artists: b.artists.map((a) => [a.pseudonym, a.position.toString()]).sort() };
  };

  it('without confirmed ISRCs the publishing stays on the owner\'s own position', async () => {
    const { f, owner } = await world();
    expect(await positions(f, owner.id)).toEqual({ own: '50', artists: [['SYNTH MAIN', '0'], ['SYNTH SECOND', '0']] });
  });

  it('with ISRCs of one pseudonym it lands on that pseudonym and nets there; two pseudonyms → the owner\'s own', async () => {
    const { f, owner, isrcs, song } = await world();
    await f.setPubV2SongIsrcs(song.songId, [isrcs[0] as string, isrcs[1] as string], 'tester');
    const one = await f.ownerBalance(owner.id);
    expect(one.total.ownerPosition.toString()).toBe('0');
    expect(one.artists.map((a) => [a.pseudonym, a.position.toString()]).sort()).toEqual([['SYNTH MAIN', '50'], ['SYNTH SECOND', '0']]);
    expect(one.total.payable.toString()).toBe('50');
    await f.setPubV2SongIsrcs(song.songId, isrcs, 'tester');
    expect((await f.ownerBalance(owner.id)).total.ownerPosition.toString()).toBe('50');
  });
});

describe('the split of a song (D-287)', () => {
  // a registrar holds two songs in the report; Song A is the artists', Song B stays the registrar's
  const world = async () => {
    const f = await newFacade();
    const label = (await f.modules.labels.listLabels()).find((l) => l.name === '0to8') as { id: string };
    const registrar = await f.modules.owners.createOwner({ name: 'Registrar Synth', kind: 'person', origin: 'test' });
    const first = await confirmedOwner(f, 'Artist Synth Owner', ['SYNTH MAIN', 'SYNTH SECOND']);
    const other = await confirmedOwner(f, 'Guest Synth Owner', ['SYNTH GUEST']);
    const [main, second] = first.artists;
    const [guest] = other.artists;
    if (!main || !second || !guest) throw new Error('three pseudonyms expected');
    await f.modules.pubv2.ingest({
      path: await workbook('song-split.xlsx', {
        'Songwriter Breakdown': [
          ['SONG', 'GROSS', 'WITHHOLDING', 'TOTAL PAYABLE'],
          ['SONGWRITER: Registrar Synth', 140, 0, 140],
          ['  Song A', 100, 0, 100],
          ['  Song B', 40, 0, 40],
        ],
      }),
      fileName: '0to8_Q22026_Publishing_Statement.xlsx',
      labelId: label.id,
    });
    const writer = (await f.pubV2Links()).find((l) => l.name === 'Registrar Synth') as { songwriterId: string };
    await f.linkSongwriter({ songwriterId: writer.songwriterId, ownerId: registrar.id }, 'tester');
    await f.setPublishingTerm({ ownerId: registrar.id, percent: '90', validFrom: '2025-01-01' }, 'tester');
    await f.setPublishingTerm({ ownerId: first.owner.id, percent: '50', validFrom: '2025-01-01', documentId: first.contractDocId }, 'tester');
    await f.setPublishingTerm({ ownerId: other.owner.id, percent: '60', validFrom: '2025-01-01', documentId: other.contractDocId }, 'tester');
    const songA = (await f.pubV2Songs()).find((x) => x.title === 'Song A') as { songId: string };
    return { f, registrar, owner: first.owner, guestOwner: other.owner, main, second, guest, songA };
  };
  const calc = async (f: Awaited<ReturnType<typeof newFacade>>) => {
    const { owners, splits, labels, sources, publishing, ads, buyouts } = f.modules;
    return (await calculate({ db: f.db, owners, splits, labels, sources, ads, publishing, buyouts })).publishing;
  };
  /** Song A as the calculation sees it: owner, pseudonym, payable, percent, author amount, label amount, category. */
  const songParts = async (f: Awaited<ReturnType<typeof newFacade>>) =>
    (await calc(f))
      .filter((p) => p.workTitle === 'Song A')
      .map((p) => [p.ownerId, p.artistId, p.payable.toFixed(), p.percent.toFixed(), p.authorAmount.toFixed(), p.labelAmount.toFixed(), p.category])
      .sort((a, b) => String(a[1]).localeCompare(String(b[1])));

  it('one pseudonym at the whole song gives the money of the song\'s own owner (D-279), on the pseudonym', async () => {
    const { f, registrar, owner, main, second, songA } = await world();
    expect(await songParts(f)).toEqual([[registrar.id, null, '100', '90', '90', '10', 'C']]);
    await f.setPubV2SongOwner(songA.songId, owner.id, 'tester');
    const byOwner = await songParts(f);
    expect(byOwner).toEqual([[owner.id, null, '100', '50', '50', '50', 'B']]);
    const set = await f.setPubV2SongSplit(songA.songId, { validFrom: '2025-01-15', rows: [{ artistId: main.id, share: '100' }] }, 'tester');
    expect(set.versions.map((v) => [v.validFrom, v.validTo, v.labelShare, v.rows.map((r) => [r.pseudonym, r.share, r.ownerId])])).toEqual([
      ['2025-01-01', null, '0', [['SYNTH MAIN', '100', owner.id]]],
    ]);
    // the same owner, payable, percent, amounts and category; only the pseudonym is named now
    expect(await songParts(f)).toEqual([[owner.id, main.id, '100', '50', '50', '50', 'B']]);
    const b = await f.ownerBalance(owner.id);
    expect([b.total.ownerPosition.toString(), b.total.payable.toString()]).toEqual(['0', '50']);
    expect(b.artists.map((a) => [a.pseudonym, a.position.toString()]).sort()).toEqual([['SYNTH MAIN', '50'], ['SYNTH SECOND', '0']]);
    // D-289: the pseudonym's own page names its publishing; the other pseudonym of the owner has none
    const mine = await f.artistBalance(main.id);
    expect([mine.total.publishingEarned.toString(), mine.total.publishingWaiting.toString(), mine.period.publishingEarned.toString()]).toEqual(['50', '0', '50']);
    expect(mine.publishing.map((p) => [p.period, p.workTitle, p.payable.toString(), p.percent.toString(), p.amount.toString(), p.category])).toEqual([
      ['2026-Q2', 'Song A', '100', '50', '50', 'B'],
    ]);
    expect(mine.total.earned.toString()).toBe('0');
    // D-290: the settlement of the pseudonym: the publishing is its only part, nothing was paid
    expect([mine.settlement.master.position, mine.settlement.publishing.earned, mine.settlement.publishing.position, mine.settlement.total.position, mine.total.position].map(String)).toEqual(['0', '50', '50', '50', '50']);
    expect(mine.paidByYear).toEqual([]);
    const others = await f.artistBalance(second.id);
    expect([others.total.publishingEarned.toString(), others.publishing.length]).toEqual(['0', 0]);
    expect((await f.artistBalance(main.id, { from: '2026-07', to: '2026-09' })).publishing).toEqual([]);
    // the other song of the registrar is not touched
    expect((await calc(f)).filter((p) => p.workTitle === 'Song B').map((p) => [p.ownerId, p.authorAmount.toFixed()])).toEqual([[registrar.id, '36']]);
    // removed: the song's own owner decides again
    expect((await f.setPubV2SongSplit(songA.songId, { rows: null }, 'tester')).versions).toEqual([]);
    expect(await songParts(f)).toEqual(byOwner);
  });

  it('several pseudonyms share the payable by their shares, each at the percent of its own owner', async () => {
    const { f, owner, guestOwner, main, guest, songA } = await world();
    await f.setPubV2SongSplit(songA.songId, { validFrom: '2025-01-01', rows: [{ artistId: main.id, share: '70' }, { artistId: guest.id, share: '30' }] }, 'tester');
    expect(await songParts(f)).toEqual(
      [
        [owner.id, main.id, '70', '50', '35', '35', 'B'],
        [guestOwner.id, guest.id, '30', '60', '18', '12', 'B'],
      ].sort((a, b) => String(a[1]).localeCompare(String(b[1]))),
    );
    expect((await f.ownerBalance(guestOwner.id)).artists.map((a) => [a.pseudonym, a.position.toString()])).toEqual([['SYNTH GUEST', '18']]);
  });

  it('shares below 100 leave the rest to the label; equal thirds keep every pico', async () => {
    const { f, owner, guestOwner, main, second, guest, songA } = await world();
    await f.setPubV2SongSplit(songA.songId, { validFrom: '2025-01-01', rows: [{ artistId: main.id, share: '30' }] }, 'tester');
    // 30 % of the song at the owner's 50 % = 15 % of the line, the label keeps 85
    expect(await songParts(f)).toEqual([[owner.id, main.id, '100', '15', '15', '85', 'B']]);
    expect((await f.pubV2SongSplit(songA.songId)).versions[0]?.labelShare).toBe('70');
    await f.setPubV2SongSplit(
      songA.songId,
      { validFrom: '2025-01-01', rows: [main, second, guest].map((a) => ({ artistId: a.id, share: '20' })) },
      'tester',
    );
    const thirds = await songParts(f);
    expect(thirds.map((p) => [p[0], p[3]]).sort()).toEqual([[guestOwner.id, '36'], [owner.id, '30'], [owner.id, '30']].sort());
    const payables = (await calc(f)).filter((p) => p.workTitle === 'Song A').map((p) => p.payable);
    expect(payables.map((p) => p.toFixed()).sort()).toEqual(['33.333333333333', '33.333333333333', '33.333333333334']);
    expect(payables.reduce((a, p) => a.add(p)).toFixed()).toBe('100');
  });

  it('a version without rows gives the whole song to the label', async () => {
    const { f, registrar, songA } = await world();
    await f.setPubV2SongSplit(songA.songId, { validFrom: '2025-01-01', rows: [], note: 'bought out' }, 'tester');
    expect((await songParts(f)).map((p) => [p[0], p[1], p[2], p[3], p[4], p[5]])).toEqual([[registrar.id, null, '100', '0', '0', '100']]);
  });

  it('a version acts from its month; the one in force closes; an earlier start is refused', async () => {
    const { f, registrar, owner, main, second, songA } = await world();
    // the report month of Q2 2026 is June: a version from July does not act yet
    await f.setPubV2SongSplit(songA.songId, { validFrom: '2026-07-01', rows: [{ artistId: main.id, share: '100' }] }, 'tester');
    expect((await songParts(f)).map((p) => p[0])).toEqual([registrar.id]);
    await expect(f.setPubV2SongSplit(songA.songId, { validFrom: '2026-06-01', rows: [] }, 'tester')).rejects.toMatchObject({ code: 'song_split_overlap' });
    await f.setPubV2SongSplit(songA.songId, { rows: null }, 'tester');
    await f.setPubV2SongSplit(songA.songId, { validFrom: '2025-01-01', rows: [{ artistId: second.id, share: '100' }] }, 'tester');
    await f.setPubV2SongSplit(songA.songId, { validFrom: '2026-06-20', rows: [{ artistId: main.id, share: '100' }] }, 'tester');
    expect((await f.pubV2SongSplit(songA.songId)).versions.map((v) => [v.validFrom, v.validTo, v.rows[0]?.pseudonym])).toEqual([
      ['2025-01-01', '2026-06-01', 'SYNTH SECOND'],
      ['2026-06-01', null, 'SYNTH MAIN'],
    ]);
    expect((await songParts(f)).map((p) => [p[0], p[1]])).toEqual([[owner.id, main.id]]);
    // the same month again replaces the version
    await f.setPubV2SongSplit(songA.songId, { validFrom: '2026-06-01', rows: [{ artistId: second.id, share: '100' }] }, 'tester');
    expect((await f.pubV2SongSplit(songA.songId)).versions.map((v) => [v.validFrom, v.rows[0]?.pseudonym])).toEqual([
      ['2025-01-01', 'SYNTH SECOND'],
      ['2026-06-01', 'SYNTH SECOND'],
    ]);
  });

  it('refuses a wrong split and sets nothing', async () => {
    const { f, main, second, songA } = await world();
    const free = await f.modules.owners.createArtist({ pseudonym: 'SYNTH FREE' });
    const company = await f.modules.owners.createOwner({ name: 'Company Synth', kind: 'label', origin: 'test' });
    const ofCompany = await f.modules.owners.createArtist({ pseudonym: 'SYNTH COMPANY', ownerId: company.id });
    const set = (rows: { artistId: string; share: string }[], validFrom: string | undefined = '2025-01-01') =>
      f.setPubV2SongSplit(songA.songId, { validFrom, rows }, 'tester');
    await expect(set([{ artistId: main.id, share: '60' }, { artistId: second.id, share: '50' }])).rejects.toMatchObject({ code: 'shares_over_100' });
    await expect(set([{ artistId: main.id, share: '0' }])).rejects.toMatchObject({ code: 'share_invalid' });
    await expect(set([{ artistId: main.id, share: '10' }, { artistId: main.id, share: '10' }])).rejects.toMatchObject({ code: 'artist_twice' });
    await expect(set([{ artistId: free.id, share: '50' }])).rejects.toMatchObject({ code: 'artist_without_owner' });
    await expect(set([{ artistId: ofCompany.id, share: '50' }])).rejects.toMatchObject({ code: 'owner_is_label' });
    await expect(set([{ artistId: 'no-such-artist', share: '50' }])).rejects.toMatchObject({ code: 'not_found' });
    await expect(f.setPubV2SongSplit(songA.songId, { rows: [] }, 'tester')).rejects.toMatchObject({ code: 'valid_from_required' });
    await expect(f.setPubV2SongSplit('no-such-song', { validFrom: '2025-01-01', rows: [] }, 'tester')).rejects.toMatchObject({ code: 'not_found' });
    expect(await f.modules.links.songSplits()).toEqual([]);
  });
});

describe('a merge of owners under v2 (D-194)', () => {
  it('moves the songwriters of the merged owner to the survivor; the survivor\'s own term wins over the merged one', async () => {
    const f = await newFacade(0);
    const label = (await f.modules.labels.listLabels()).find((l) => l.name === '0to8') as { id: string };
    const into = await confirmedOwner(f, 'Writer Synth Into', ['Synth Into']);
    const stub = await f.modules.owners.createOwner({ name: 'Writer Synth Stub', kind: 'person', origin: 'test' });
    await f.modules.pubv2.ingest({
      path: await workbook('merge.xlsx', {
        'Songwriter Breakdown': [['SONG', 'GROSS', 'WITHHOLDING', 'TOTAL PAYABLE'], ['SONGWRITER: Writer Synth Stub', 10, 0, 10], ['  Song', 10, 0, 10]],
      }),
      fileName: '0to8_Q22026_Publishing_Statement.xlsx',
      labelId: label.id,
    });
    const row = (await f.pubV2Links()).find((l) => l.name === 'Writer Synth Stub') as { songwriterId: string };
    await f.linkSongwriter({ songwriterId: row.songwriterId, ownerId: stub.id }, 'tester');
    await f.setPublishingTerm({ ownerId: stub.id, percent: '30', validFrom: '2025-01-01' }, 'tester');
    await f.setPublishingTerm({ ownerId: into.owner.id, percent: '70', validFrom: '2025-01-01' }, 'tester');

    await f.mergeOwners(stub.id, into.owner.id, 'same person');
    expect((await f.modules.links.songwriterOwners()).map((l) => [l.songwriterId, l.ownerId])).toEqual([[row.songwriterId, into.owner.id]]);
    const lines = (await f.ownerBalance(into.owner.id)).publishing.map((p) => [p.workTitle, String(p.amount), String(p.percent)]);
    expect(lines).toEqual([['Song', '7', '70']]); // the author's share of 10 at the survivor's percent
  });

  it('the pure choice: the survivor\'s own term first, then a merged one', () => {
    const term = (id: string, ownerId: string, percent: string) => ({
      id, ownerId, percent, validFrom: '2025-01-01', validTo: null, documentId: null, isrc: null, basis: null,
      decidedBy: 't', createdAt: '2025-01-01', cancelledAt: null, cancelledBy: null, cancelReason: null,
    });
    const resolve = (id: string) => (id === 'stub' ? 'into' : id);
    expect(ownerTermAt([term('a', 'stub', '30'), term('b', 'into', '70')], 'into', '2026-01-01', resolve)?.id).toBe('b');
    expect(ownerTermAt([term('a', 'stub', '30')], 'into', '2026-01-01', resolve)?.id).toBe('a');
  });
});

describe('the boundary of publishing v2 (D-182)', () => {
  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((n) => {
      const p = join(dir, n);
      return statSync(p).isDirectory() ? files(p) : p.endsWith('.ts') ? [p] : [];
    });

  it('the calculation, the layers and the balance never read it but through the publishing source', () => {
    const src = join(process.cwd(), 'src');
    // D-234: the old module is gone; the money reads v2 only through `facade/publishing-source.ts`
    const money = [...files(join(src, 'facade', 'layers'))].concat(
      ['calculation.ts', 'balance.ts', 'context.ts', 'payouts.ts', 'payroll.ts', 'owner-scope.ts'].map((f) => join(src, 'facade', f)),
    );
    for (const f of money) expect(readFileSync(f, 'utf8'), f).not.toMatch(/pubv2|modules\/links/i);
  });
});

describe('the terms of an ISRC (D-192)', () => {
  const I = ['QZTST2600301', 'QZTST2600302', 'QZTST2600303'];
  const world = async () => {
    const f = await newFacade(0);
    const label = (await f.modules.labels.listLabels()).find((l) => l.name === '0to8') as { id: string };
    const { owner } = await confirmedOwner(f, 'Writer Synth One', ['SYNTH ONE']);
    for (const [i, t] of [[0, 'Song A'], [1, 'Song A (Slowed)'], [2, 'Song B']] as const)
      await f.modules.owners.createTrack({ isrc: I[i] as string, title: t });
    await f.modules.pubv2.ingest({
      path: await workbook('isrc-terms.xlsx', {
        'Songwriter Breakdown': [
          ['SONG', 'GROSS', 'WITHHOLDING', 'TOTAL PAYABLE'],
          ['SONGWRITER: Writer Synth One', 300, 0, 300],
          ['  Song A', 100, 0, 100],
          ['  Song B', 100, 0, 100],
          ['  Song C', 100, 0, 100],
        ],
      }),
      fileName: '0to8_Q22026_Publishing_Statement.xlsx',
      labelId: label.id,
    });
    const doc = await approvedDoc(f, 'contract', owner.id);
    await f.setPublishingTerm({ ownerId: owner.id, percent: '50', validFrom: '2025-01-01', documentId: doc.id }, 'tester');
    const songs = await f.pubV2Songs();
    await f.linkSongwriter({ songwriterId: songs[0]?.songwriterId as string, ownerId: owner.id }, 'tester');
    const id = (title: string) => songs.find((s) => s.title === title)?.songId as string;
    await f.setPubV2SongIsrcs(id('Song A'), [I[0] as string, I[1] as string], 'tester');
    await f.setPubV2SongIsrcs(id('Song B'), [I[2] as string], 'tester');
    const money = async () =>
      Object.fromEntries(
        (await calculate({ ...f.modules, db: f.db, publishing: f.modules.publishing })).publishing.map((p) => [p.workTitle, [p.percent.toFixed(), p.authorAmount.toFixed(), p.reason]]),
      );
    return { f, owner, doc, id, money };
  };

  it('wins over the percent of the owner from its date; a song without one keeps the owner\'s; versions that disagree wait', async () => {
    const { f, owner, doc, id, money } = await world();
    expect(await money()).toEqual({ 'Song A': ['50', '50', null], 'Song B': ['50', '50', null], 'Song C': ['50', '50', null] });

    // a buyout of Song B from Q2 2026 (the quarter date is 2026-06-01): the seller keeps nothing
    await f.setPublishingTerm({ ownerId: owner.id, percent: '0', validFrom: '2026-06-01', isrc: I[2], documentId: doc.id, basis: 'buyout, the whole share' }, 'tester');
    // the original of Song A sold for a quarter of the share, its slowed version not: the song waits
    await f.setPublishingTerm({ ownerId: owner.id, percent: '37.5', validFrom: '2026-01-01', isrc: I[0], documentId: doc.id }, 'tester');
    expect(await money()).toEqual({
      'Song A': ['50', '50', 'publishing_terms_unconfirmed'],
      'Song B': ['0', '0', null],
      'Song C': ['50', '50', null],
    });
    const rows = await f.pubV2Songs();
    expect(rows.map((s) => [s.title, s.terms.state, s.terms.percent]).sort()).toEqual([
      ['Song A', 'conflict', null],
      ['Song B', 'isrc', '0'],
      ['Song C', 'owner', '50'],
    ]);

    // both versions at one percent: the song takes it
    await f.setPublishingTerm({ ownerId: owner.id, percent: '37.5', validFrom: '2026-01-01', isrc: I[1], documentId: doc.id }, 'tester');
    expect((await money())['Song A']).toEqual(['37.5', '37.5', null]);
    const card = await f.pubV2SongCandidates(id('Song A'));
    expect([card.terms.state, card.isrcTerms.map((t) => [t.isrc, t.percent])]).toEqual(['isrc', [[I[0], '37.5'], [I[1], '37.5']]]);

    // a term of an ISRC never closes the owner's own, and is cancelled within its ISRC only
    expect((await f.modules.links.ownerTerms()).map((t) => [t.percent, t.validTo])).toEqual([['50', null]]);
    const later = await f.setPublishingTerm({ ownerId: owner.id, percent: '10', validFrom: '2026-09-01', isrc: I[2] }, 'tester');
    await expect(f.setPublishingTerm({ ownerId: owner.id, percent: '5', validFrom: '2026-06-01', isrc: I[2] }, 'tester')).rejects.toMatchObject({ code: 'terms_overlap' });
    expect(await f.cancelPublishingTerm(later.id, 'tester', 'a mistake')).toMatchObject({ id: later.id });
    expect((await money())['Song B']).toEqual(['0', '0', null]);
    await expect(f.setPublishingTerm({ ownerId: owner.id, percent: '0', validFrom: '2026-06-01', isrc: 'QZTST2699999' }, 'tester')).rejects.toMatchObject({ code: 'not_found' });
  });

  it('a term without an approved document waits like the owner\'s; the terms of another owner do not count', async () => {
    const { f, owner, money } = await world();
    const other = await f.modules.owners.createOwner({ name: 'Somebody Else', kind: 'person', origin: 'test' });
    await f.setPublishingTerm({ ownerId: other.id, percent: '0', validFrom: '2025-01-01', isrc: I[2] }, 'tester');
    expect((await money())['Song B']).toEqual(['50', '50', null]);
    await f.setPublishingTerm({ ownerId: owner.id, percent: '0', validFrom: '2025-01-01', isrc: I[2] }, 'tester');
    expect((await money())['Song B']).toEqual(['0', '0', 'publishing_terms_unconfirmed']);
  });
});

describe('the source of a song (D-313)', () => {
  const I = ['QZTST2600401', 'QZTST2600402'];
  // a registrar holds Song A and Song B in the reports of two quarters; the track of Song A has two artists and an MC
  const world = async () => {
    const f = await newFacade();
    const label = (await f.modules.labels.listLabels()).find((l) => l.name === '0to8') as { id: string };
    const registrar = await f.modules.owners.createOwner({ name: 'Registrar Synth', kind: 'person', origin: 'test' });
    const first = await confirmedOwner(f, 'Artist Synth Owner', ['SYNTH MAIN', 'SYNTH SECOND']);
    const other = await confirmedOwner(f, 'Guest Synth Owner', ['SYNTH GUEST', 'SYNTH MC']);
    const [main, second] = first.artists;
    const [guest, mc] = other.artists;
    if (!main || !second || !guest || !mc) throw new Error('four pseudonyms expected');
    await f.modules.owners.createTrack({ isrc: I[0] as string, title: 'Song A' });
    await f.modules.owners.createTrack({ isrc: I[1] as string, title: 'Song A (Remix)' });
    await f.createSplit({
      isrc: I[0] as string,
      validFrom: '2026-01-01',
      shares: [{ artistId: main.id, percent: '30' }, { artistId: guest.id, percent: '10' }, { artistId: mc.id, percent: '10', isMc: true }],
    });
    await f.createSplit({ isrc: I[1] as string, validFrom: '2026-01-01', shares: [{ artistId: second.id, percent: '50' }] });
    await f.modules.pubv2.ingest({ path: await workbookPath('Q22026'), fileName: '0to8_Q22026_Publishing_Statement.xlsx', labelId: label.id });
    const writer = (await f.pubV2Links()).find((l) => l.name === 'Registrar Synth') as { songwriterId: string };
    await f.linkSongwriter({ songwriterId: writer.songwriterId, ownerId: registrar.id, registrar: true }, 'tester');
    await f.setPublishingTerm({ ownerId: registrar.id, percent: '90', validFrom: '2025-01-01' }, 'tester');
    await f.setPublishingTerm({ ownerId: first.owner.id, percent: '50', validFrom: '2025-01-01', documentId: first.contractDocId }, 'tester');
    await f.setPublishingTerm({ ownerId: other.owner.id, percent: '60', validFrom: '2025-01-01', documentId: other.contractDocId }, 'tester');
    const songA = (await f.pubV2Songs()).find((x) => x.title === 'Song A') as { songId: string };
    return { f, label, registrar, owner: first.owner, guestOwner: other.owner, main, second, guest, mc, writer, songA };
  };
  // Song B differs by quarter, so the two files are not the same bytes
  const workbookPath = (quarter: string) => {
    const b = quarter === 'Q22026' ? 40 : 41;
    return workbook(`song-source-${quarter}.xlsx`, {
      'Songwriter Breakdown': [
        ['SONG', 'GROSS', 'WITHHOLDING', 'TOTAL PAYABLE'],
        ['SONGWRITER: Registrar Synth', 100 + b, 0, 100 + b],
        ['  Song A', 100, 0, 100],
        ['  Song B', b, 0, b],
      ],
    });
  };
  /** A song as the calculation sees it: period, owner, pseudonym, payable, percent, author amount, label amount. */
  const songParts = async (f: Awaited<ReturnType<typeof newFacade>>, title = 'Song A') => {
    const { owners, splits, labels, sources, publishing, ads, buyouts } = f.modules;
    return (await calculate({ db: f.db, owners, splits, labels, sources, ads, publishing, buyouts })).publishing
      .filter((p) => p.workTitle === title)
      .map((p) => [p.period, p.ownerId, p.artistId, p.payable.toFixed(), p.percent.toFixed(), p.authorAmount.toFixed(), p.labelAmount.toFixed()])
      .sort((a, b) => `${a[0]}${a[2]}`.localeCompare(`${b[0]}${b[2]}`));
  };

  it('a registrar\'s song without a source is the label\'s; with one ISRC its artists share the whole pool, the MC none', async () => {
    const { f, registrar, owner, guestOwner, main, guest, songA } = await world();
    // no track: nothing to the registrar at its 90 %, the whole line stays with the label
    expect(await songParts(f)).toEqual([['2026-Q2', registrar.id, null, '100', '0', '0', '100']]);
    expect(await songParts(f, 'Song B')).toEqual([['2026-Q2', registrar.id, null, '40', '0', '0', '40']]);
    await f.setPubV2SongIsrcs(songA.songId, [I[0] as string], 'tester');
    // master split 30 + 10 (+ MC 10): 75 / 25 of the line, each at the percent of its own owner
    expect(await songParts(f)).toEqual(
      [
        ['2026-Q2', owner.id, main.id, '75', '50', '37.5', '37.5'],
        ['2026-Q2', guestOwner.id, guest.id, '25', '60', '15', '10'],
      ].sort((a, b) => String(a[2]).localeCompare(String(b[2]))),
    );
    expect((await f.ownerBalance(owner.id)).artists.map((a) => [a.pseudonym, a.position.toString()]).sort()).toEqual([['SYNTH MAIN', '37.5'], ['SYNTH SECOND', '0']]);
    // the screens read the same rule (D-314): the list and the card name the source and its rows
    const view = (await f.pubV2Songs()).map((s) => [s.title, s.source.kind, s.source.registrar, s.source.isrc, s.source.rows.map((r) => `${r.pseudonym} ${r.share}`)]);
    expect(view).toEqual(
      expect.arrayContaining([
        ['Song A', 'track', true, I[0], ['SYNTH MAIN 75', 'SYNTH GUEST 25']],
        ['Song B', 'label', true, null, []],
      ]),
    );
    const card = await f.pubV2SongCandidates(songA.songId);
    expect([card.source.kind, card.candidates.map((c) => [c.isrc, c.releaseDate])]).toEqual(['track', [[I[0], null], [I[1], null]]]);
    // two ISRCs name no single track: the label's again
    await f.setPubV2SongIsrcs(songA.songId, I, 'tester');
    expect(await songParts(f)).toEqual([['2026-Q2', registrar.id, null, '100', '0', '0', '100']]);
  });

  it('follows the master split by the report date: a change of the split changes the later quarter only', async () => {
    const { f, label, owner, guestOwner, main, guest, second, songA } = await world();
    await f.setPubV2SongIsrcs(songA.songId, [I[0] as string], 'tester');
    await f.changeSplit({ isrc: I[0] as string, from: '2026-08-01', shares: [{ artistId: second.id, percent: '50' }], documentId: (await approvedDoc(f, 'appendix')).id });
    await f.modules.pubv2.ingest({ path: await workbookPath('Q32026'), fileName: '0to8_Q32026_Publishing_Statement.xlsx', labelId: label.id });
    expect(await songParts(f)).toEqual(
      [
        ['2026-Q2', owner.id, main.id, '75', '50', '37.5', '37.5'],
        ['2026-Q2', guestOwner.id, guest.id, '25', '60', '15', '10'],
        ['2026-Q3', owner.id, second.id, '100', '50', '50', '50'],
      ].sort((a, b) => `${a[0]}${a[2]}`.localeCompare(`${b[0]}${b[2]}`)),
    );
  });

  it('a manual split and a buyout win over the track; a split without artists or none at the date is the label\'s', async () => {
    const { f, registrar, owner, guestOwner, main, guest, mc, songA } = await world();
    await f.setPubV2SongIsrcs(songA.songId, [I[0] as string], 'tester');
    await f.setPubV2SongSplit(songA.songId, { validFrom: '2025-01-01', rows: [{ artistId: guest.id, share: '40' }] }, 'tester');
    expect(await songParts(f)).toEqual([['2026-Q2', guestOwner.id, guest.id, '100', '24', '24', '76']]);
    await f.setPubV2SongSplit(songA.songId, { validFrom: '2025-02-01', rows: [] }, 'tester');
    expect(await songParts(f)).toEqual([['2026-Q2', registrar.id, null, '100', '0', '0', '100']]);
    await f.setPubV2SongSplit(songA.songId, { rows: null }, 'tester');
    expect((await songParts(f)).map((p) => p[2]).sort()).toEqual([guest.id, main.id].sort());
    // only the MC left on the track: nobody shares the pool
    await f.changeSplit({ isrc: I[0] as string, from: '2026-03-01', shares: [{ artistId: mc.id, percent: '10', isMc: true }], documentId: (await approvedDoc(f, 'appendix')).id });
    expect(await songParts(f)).toEqual([['2026-Q2', registrar.id, null, '100', '0', '0', '100']]);
    void owner;
  });

  it('the songwriter\'s own lines land on its pseudonym; the track of the song wins; a pseudonym of another owner is refused', async () => {
    const { f, owner, main, second, guest, writer, songA } = await world();
    // the same rights-holder as an ordinary author of that owner, not a registrar
    await expect(f.linkSongwriter({ songwriterId: writer.songwriterId, ownerId: owner.id, artistId: guest.id, registrar: false }, 'tester')).rejects.toMatchObject({ code: 'artist_of_other_owner' });
    const link = await f.linkSongwriter({ songwriterId: writer.songwriterId, ownerId: owner.id, artistId: second.id, registrar: false }, 'tester');
    expect([link.registrar, link.artistId, link.pseudonym]).toEqual([false, second.id, 'SYNTH SECOND']);
    expect(await songParts(f)).toEqual([['2026-Q2', owner.id, second.id, '100', '50', '50', '50']]);
    expect((await f.ownerBalance(owner.id)).total.ownerPosition.toString()).toBe('0');
    // the track of the song names one pseudonym of the owner: it wins for this song, the other song keeps the default
    await f.setPubV2SongIsrcs(songA.songId, [I[0] as string], 'tester');
    expect((await songParts(f)).map((p) => p[2])).toEqual([main.id]);
    expect((await songParts(f, 'Song B')).map((p) => p[2])).toEqual([second.id]);
    // a field left out keeps the link; null takes the pseudonym away
    expect((await f.linkSongwriter({ songwriterId: writer.songwriterId, ownerId: owner.id }, 'tester')).artistId).toBe(second.id);
    expect((await f.linkSongwriter({ songwriterId: writer.songwriterId, ownerId: owner.id, artistId: null }, 'tester')).artistId).toBeNull();
    expect((await songParts(f, 'Song B')).map((p) => p[2])).toEqual([null]);
    const row = (await f.pubV2Links()).find((l) => l.songwriterId === writer.songwriterId);
    expect([row?.link?.registrar, row?.link?.artistId]).toEqual([false, null]);
  });

  it('the source of a song is set as one decision (D-317): track, manual, buyout, default', async () => {
    const { f, registrar, owner, guestOwner, main, guest, songA } = await world();
    // a manual split first; choosing the track removes it and links the one ISRC
    await f.setPubV2SongSource(songA.songId, { kind: 'manual', validFrom: '2025-01-01', rows: [{ artistId: guest.id, share: '40' }] }, 'tester');
    expect(await songParts(f)).toEqual([['2026-Q2', guestOwner.id, guest.id, '100', '24', '24', '76']]);
    const track = await f.setPubV2SongSource(songA.songId, { kind: 'track', isrc: I[0] as string }, 'tester');
    expect([track.source.kind, track.source.isrc, track.source.rows.map((r) => `${r.pseudonym} ${r.share}`)]).toEqual(['track', I[0], ['SYNTH MAIN 75', 'SYNTH GUEST 25']]);
    expect((await f.pubV2SongSplit(songA.songId)).versions).toEqual([]);
    expect((await songParts(f)).map((p) => p[2]).sort()).toEqual([guest.id, main.id].sort());
    // the card names what each candidate would give as the track
    const card = await f.pubV2SongCandidates(songA.songId);
    expect(card.candidates.map((c) => [c.isrc, c.trackRows.map((r) => `${r.pseudonym} ${r.share}`)])).toEqual([[I[0], ['SYNTH MAIN 75', 'SYNTH GUEST 25']], [I[1], ['SYNTH SECOND 100']]]);
    // a buyout from a month, then nothing of its own: the label's, the track taken away
    expect((await f.setPubV2SongSource(songA.songId, { kind: 'buyout', validFrom: '2025-03-01' }, 'tester')).source.kind).toBe('buyout');
    const none = await f.setPubV2SongSource(songA.songId, { kind: 'default' }, 'tester');
    expect([none.source.kind, (await f.pubV2Songs()).find((s) => s.songId === songA.songId)?.isrcs]).toEqual(['label', []]);
    expect(await songParts(f)).toEqual([['2026-Q2', registrar.id, null, '100', '0', '0', '100']]);
    // refusals write nothing: a track needs its ISRC, a manual split its rows, and only a registrar's song follows a track
    await expect(f.setPubV2SongSource(songA.songId, { kind: 'track' }, 'tester')).rejects.toMatchObject({ code: 'isrc_required' });
    await expect(f.setPubV2SongSource(songA.songId, { kind: 'manual', validFrom: '2025-01-01' }, 'tester')).rejects.toMatchObject({ code: 'rows_required' });
    const writer = (await f.pubV2Links()).find((l) => l.name === 'Registrar Synth') as { songwriterId: string };
    await f.linkSongwriter({ songwriterId: writer.songwriterId, ownerId: owner.id, registrar: false }, 'tester');
    await expect(f.setPubV2SongSource(songA.songId, { kind: 'track', isrc: I[0] as string }, 'tester')).rejects.toMatchObject({ code: 'not_registrar_song' });
  });

  it('songSourceOf: thirds keep the whole pool, merged pseudonyms join, the order of the rule', () => {
    const third = { splitId: 's', shares: [{ artistId: 'a', percent: '16.67' }, { artistId: 'b', percent: '16.67' }, { artistId: 'c', percent: '16.66' }] };
    const base = { version: undefined, hasOwnOwner: false, registrar: true, isrcs: ['X'], masterAt: () => third, survivor: (id: string) => (id === 'c' ? 'b' : id) };
    const track = songSourceOf(base);
    expect(track.kind === 'track' && track.rows.map((r) => [r.artistId, r.share.toFixed(4)])).toEqual([['b', '66.6600'], ['a', '33.3400']]);
    expect(songSourceOf({ ...base, registrar: false }).kind).toBe('author');
    expect(songSourceOf({ ...base, hasOwnOwner: true }).kind).toBe('owner');
    expect(songSourceOf({ ...base, isrcs: [] }).kind).toBe('label');
    expect(songSourceOf({ ...base, masterAt: () => undefined }).kind).toBe('label');
    expect(songSourceOf({ ...base, version: { id: 'v', rows: [] } }).kind).toBe('buyout');
    expect(songSourceOf({ ...base, hasOwnOwner: true, version: { id: 'v', rows: [{ artistId: 'a', share: '40' }] } }).kind).toBe('manual');
  });
});
