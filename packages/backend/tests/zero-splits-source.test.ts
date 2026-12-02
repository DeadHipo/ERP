import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { readBuyoutPairs, zeroSplitRows, type ZeroTrackLine } from '../src/facade/zero-splits-source';
import { openFacade } from '../src/facade';
import { newFacade } from './helpers/fixtures';
import { testSources, testStack } from './helpers/test-sources';
import { TMP } from './helpers/tmp-root';

// D-303: the splits of a zero-erp download read instead of the module's. Synthetic ids, names and ISRCs only.

const A = 'QZTST2600001';
const B = 'QZTST2600002';

const version = (id: string, version: number, from: string, people: [string | null, string, boolean?][], status = 'current'): ZeroTrackLine['splits'][number] => ({
  id,
  version,
  status,
  effectiveFrom: from,
  effectiveTo: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  participants: people.map(([participantId, sharePercent, isLabelShare]) => ({ participantId, sharePercent, isLabelShare: isLabelShare ?? false })),
});

describe('the versions of zero-erp as split rows (pure)', () => {
  it('floors to a month, keeps the later of one month, chains the ends and translates the people', () => {
    const { splits, shares, stats } = zeroSplitRows(
      [
        {
          isrc: A.toLowerCase(),
          splits: [
            version('v1', 1, '1970-01-01T00:00:00.000Z', [[null, '50', true], ['z1', '16.67'], ['z2', '16.67'], ['z3', '16.66']], 'superseded'),
            version('v2', 2, '2026-09-05T00:00:00.000Z', [[null, '50', true], ['z1', '25'], ['z2', '25']], 'superseded'),
            version('v3', 3, '2026-09-20T00:00:00.000Z', [[null, '40', true], ['z1', '30'], ['z2', '30'], ['zx', '0']]),
            version('d', 9, '2026-10-01T00:00:00.000Z', [['z1', '100']], 'proposed'),
          ],
        },
        { isrc: B, splits: [version('w1', 1, '2025-03-15T00:00:00.000Z', [['z1', '50'], ['z9', '10'], ['z2', '10'], ['z2', '5']])] },
        { isrc: null, splits: [] },
      ],
      {
        artistOf: (id) => ({ z1: 'a1', z2: 'a2', z3: 'a3' })[id],
        isMc: (id) => id === 'a3',
        hasParticipation: (isrc, id) => isrc === A && id === 'a2' && false,
        documentId: 'doc',
      },
    );
    expect(splits.map((s) => [s.id, s.isrc, s.validFrom, s.validTo, s.documentId, s.origin])).toEqual([
      ['zero:v1', A, '1970-01-01', '2026-09-01', 'doc', 'zero'],
      ['zero:v3', A, '2026-09-01', null, 'doc', 'zero'],
      ['zero:w1', B, '2025-03-01', null, 'doc', 'zero'],
    ]);
    expect(shares.map((s) => [s.splitId, s.artistId, s.percent, s.isMc])).toEqual([
      ['zero:v1', 'a1', '16.67', false],
      ['zero:v1', 'a2', '16.67', false],
      ['zero:v1', 'a3', '16.66', true],
      ['zero:v3', 'a1', '30', false],
      ['zero:v3', 'a2', '30', false],
      ['zero:w1', 'a1', '50', false],
      ['zero:w1', 'a2', '15', false],
    ]);
    expect(stats).toEqual({ tracks: 2, versions: 3, sameMonth: 1, rows: 7, unmappedRows: 1, participationRows: 0, boughtOutRows: 0 });
  });

  it('leaves out a pseudonym that has a participation on the ISRC (one or the other)', () => {
    const { shares, stats } = zeroSplitRows([{ isrc: A, splits: [version('v', 1, '1970-01-01T00:00:00.000Z', [['z1', '40'], ['z2', '10']])] }], {
      artistOf: (id) => ({ z1: 'a1', z2: 'a2' })[id],
      isMc: () => false,
      hasParticipation: (_isrc, id) => id === 'a2',
      documentId: null,
    });
    expect(shares.map((s) => [s.artistId, s.percent])).toEqual([['a1', '40']]);
    expect(stats.participationRows).toBe(1);
  });

  it('D-319: a participation hides the row only in the versions it is in force for', () => {
    const seen: [string, string | null][] = [];
    const { shares, stats } = zeroSplitRows(
      [
        {
          isrc: A,
          splits: [
            version('v1', 1, '1970-01-01T00:00:00.000Z', [['z1', '40'], ['z2', '10']]),
            version('v2', 2, '2026-12-01T00:00:00.000Z', [['z1', '40'], ['z2', '10']]),
          ],
        },
      ],
      {
        artistOf: (id) => ({ z1: 'a1', z2: 'a2' })[id],
        isMc: () => false,
        // the participation of a2 is closed at 2026-12-01
        hasParticipation: (_isrc, id, from, to) => {
          if (id === 'a2') seen.push([from, to]);
          return id === 'a2' && from < '2026-12-01' && (to === null || to > '1970-01-01');
        },
        documentId: null,
      },
    );
    expect(seen).toEqual([
      ['1970-01-01', '2026-12-01'],
      ['2026-12-01', null],
    ]);
    expect(shares.map((s) => [s.splitId, s.artistId, s.percent])).toEqual([
      ['zero:v1', 'a1', '40'],
      ['zero:v2', 'a1', '40'],
      ['zero:v2', 'a2', '10'],
    ]);
    expect(stats.participationRows).toBe(1);
  });
});

describe('D-320: a buyout list over the versions of zero-erp', () => {
  it('reads the pairs of the csv', () => {
    expect(readBuyoutPairs('\uFEFFisrc;artist_id;pseudonym\r\nqztst2600001;a2;Beta\n;a3;x\nQZTST2600002;;y\n')).toEqual([{ isrc: A, artistId: 'a2' }]);
    expect(() => readBuyoutPairs('isrc;nick\nQZTST2600001;x\n')).toThrow();
  });

  it('leaves the bought-out pseudonym out of every version of that ISRC only; the label takes its share', () => {
    const { shares, stats } = zeroSplitRows(
      [
        {
          isrc: A,
          splits: [
            version('v1', 1, '1970-01-01T00:00:00.000Z', [[null, '50', true], ['z1', '30'], ['z2', '20']]),
            version('v2', 2, '2026-10-01T00:00:00.000Z', [[null, '40', true], ['z1', '30'], ['z2', '30']]),
          ],
        },
        { isrc: B, splits: [version('w1', 1, '1970-01-01T00:00:00.000Z', [['z1', '30'], ['z2', '20']])] },
      ],
      {
        artistOf: (id) => ({ z1: 'a1', z2: 'a2' })[id],
        isMc: () => false,
        hasParticipation: () => false,
        boughtOut: (isrc, id) => isrc === A && id === 'a2',
        documentId: null,
      },
    );
    expect(shares.map((s) => [s.splitId, s.artistId, s.percent])).toEqual([
      ['zero:v1', 'a1', '30'],
      ['zero:v2', 'a1', '30'],
      ['zero:w1', 'a1', '30'],
      ['zero:w1', 'a2', '20'],
    ]);
    expect(stats.boughtOutRows).toBe(2);
  });
});

describe('the splits module read through a download (facade)', () => {
  afterEach(() => {
    process.env.ZERO_SPLITS_FILE = '';
    process.env.ZERO_BUYOUTS_FILE = '';
  });

  it('answers the splits of a zero ISRC from the file, keeps the others and refuses a write on a zero ISRC', async () => {
    const seed = await newFacade();
    const alpha = await seed.modules.owners.createArtist({ pseudonym: 'Alpha' });
    const beta = await seed.modules.owners.createArtist({ pseudonym: 'Beta' });
    await seed.modules.splits.createSplit({ isrc: A, validFrom: '2025-01-01', shares: [{ artistId: alpha.id, percent: '50' }] });
    await seed.modules.splits.createSplit({ isrc: B, validFrom: '2025-01-01', shares: [{ artistId: beta.id, percent: '20' }] });
    await seed.setZeroParticipants([{ zeroParticipantId: 'z1', zeroName: 'Alpha', artistId: alpha.id, source: 'manual' }], 'tester');

    const dir = join(TMP, 'zero-splits');
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `history-${Date.now()}.jsonl`);
    writeFileSync(file, `${JSON.stringify({ trackId: 't1', isrc: A, splits: [version('v1', 1, '1970-01-01T00:00:00.000Z', [[null, '25', true], ['z1', '75']])] })}\n`);
    process.env.ZERO_SPLITS_FILE = file;
    // a second facade on the same data (newFacade would empty the modules)
    const stack = await testStack();
    const f = openFacade({ db: stack.db, orgId: stack.orgId, dataDir: dir, payoutThresholdCents: 0, sources: testSources() });

    const a = await f.modules.splits.listSplits({ isrc: A });
    expect(a.map((s) => [s.id, s.validFrom, s.shares.map((x) => [x.artistId, x.percent]), s.ourShare])).toEqual([['zero:v1', '1970-01-01', [[alpha.id, '75']], '25']]);
    const b = await f.modules.splits.listSplits({ isrc: B });
    expect(b.map((s) => s.shares.map((x) => [x.artistId, x.percent]))).toEqual([[[beta.id, '20']]]);
    expect((await f.modules.splits.listSplits()).map((s) => s.isrc).sort()).toEqual([A, B]);
    expect((await f.modules.splits.listSplits({ artistId: alpha.id })).map((s) => s.id)).toEqual(['zero:v1']);
    expect((await f.modules.splits.index()).at(A, '2026-01-01')?.shares.map((x) => x.percent.toFixed())).toEqual(['75']);
    await expect(f.modules.splits.changeSplit({ isrc: A, from: '2026-01-01', shares: [{ artistId: beta.id, percent: '10' }], documentId: 'd' })).rejects.toMatchObject({ code: 'splits_from_zero' });
    await expect(f.modules.splits.createSplit({ isrc: A, validFrom: '1960-01-01', validTo: '1965-01-01', shares: [{ artistId: beta.id, percent: '10' }] })).rejects.toMatchObject({ code: 'splits_from_zero' });
    expect((await f.modules.splits.createSplit({ isrc: 'QZTST2600003', validFrom: '2026-01-01', shares: [{ artistId: beta.id, percent: '10' }] })).isrc).toBe('QZTST2600003');

    // D-320: the buyout list takes the bought-out pseudonym off the zero ISRC; the module's ISRC is untouched
    const buyouts = join(dir, `buyouts-${Date.now()}.csv`);
    writeFileSync(buyouts, `isrc;artist_id;pseudonym\n${A};${alpha.id};Alpha\n${B};${beta.id};Beta\n`);
    process.env.ZERO_BUYOUTS_FILE = buyouts;
    const g = openFacade({ db: stack.db, orgId: stack.orgId, dataDir: dir, payoutThresholdCents: 0, sources: testSources() });
    expect((await g.modules.splits.listSplits({ isrc: A })).map((s) => [s.id, s.shares.length, s.ourShare])).toEqual([['zero:v1', 0, '100']]);
    expect((await g.modules.splits.listSplits({ isrc: B })).map((s) => s.shares.map((x) => [x.artistId, x.percent]))).toEqual([[[beta.id, '20']]]);
  });
});
