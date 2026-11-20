import { describe, expect, it } from 'vitest';
import { displayReleaseTitleOf } from '@erp/shared/release-title';
import { upcKey } from '@erp/shared/upc';
import { ACC1, ACC2, Case, I } from './helpers/golden-case';
import { writeBelieve } from './helpers/fixtures';
import { labelsViewer, viewerScope } from '../src/facade/viewer';

// The release directory of the facade (D-270): a release by UPC with its tracks, pseudonyms, report title and artist
// and the registry rows of the labels the viewer sees; the UPC rule for a list. Navigation, not money. Synthetic data.

const UA = '2000000000001'; // in a file of A (0to8): I(1) with a split row of PA and a participation of QA, I(2) only a catalog row
const UB = '2000000000002'; // in a file of B (Echo8): I(3)
const US = '2000000000003'; // in the files of both: I(4) in A's («Shared A»), I(5) in B's («Shared B»)
const UR = '2000000000004'; // only a registry row of B
const UM = '2000000000005'; // in a file of B, with a release meta
const UC = '2000000000006'; // only a catalog row (owners.tracks) of I(6), in no file
const UN = '2000000000009'; // nowhere

const row = (upc: string, releaseTitle: string, trackCount: number | null = null) => ({
  upc,
  releaseTitle,
  version: null,
  artistString: null,
  labelString: null,
  releasedAt: '2026-02-03T10:00:00',
  trackCount,
  catalogNumber: null,
  territories: null,
  stores: null,
});

async function world() {
  const c = await Case.start();
  const f = c.f;
  const A = f.testLabels['0to8'] as string;
  const B = f.testLabels.Echo8 as string;
  const o = f.modules.owners;
  await c.person('PA', 'QA');
  await o.createTrack({ title: 'Catalog two', isrc: I(2), upc: UA });
  await o.createTrack({ title: 'Catalog six', isrc: I(6), upc: UC });
  await c.split(I(1), [['PA', '50']]);
  await c.part(I(1), 'QA', '10', 'bucket', 'label_share');
  await f.ingestBelieve(
    writeBelieve(
      '2026-03',
      [
        { isrc: I(1), upc: UA, net: '100', releaseTitle: 'Release A', artistName: 'Artist A' },
        { isrc: I(4), upc: US, net: '100', releaseTitle: 'Shared A' },
      ],
      { account: ACC1 },
    ),
    A,
  );
  await f.ingestBelieve(
    writeBelieve(
      '2026-03',
      [
        { isrc: I(3), upc: UB, net: '100', releaseTitle: 'Release B', labelName: 'Echo8' },
        { isrc: I(5), upc: US, net: '100', releaseTitle: 'Shared B', labelName: 'Echo8' },
        { isrc: I(7), upc: UM, net: '100', releaseTitle: 'Release M', labelName: 'Echo8' },
      ],
      { account: ACC2 },
    ),
    B,
  );
  await o.releases.upsert(A, [row(UA, 'Registry A', 2)]);
  await o.releases.upsert(B, [row(UR, 'Registry R of B', 3)]);
  await f.setReleaseMeta(UM, { title: 'Meta M', releaseType: 'single', coverUrl: 'https://example.com/m.jpg' }, 'op');
  return { c, f, A, B, vA: labelsViewer([A]), vB: labelsViewer([B]) };
}

describe('the release directory of the facade (D-270)', () => {
  it('every label: the tracks, the pseudonyms, the report title and artist, the registry rows and the meta', async () => {
    const { c, f, A } = await world();
    const r = await f.releasesOf([UA, UB, US, UR, UM, UC, UN]);
    expect(Object.keys(r.releases).sort()).toEqual([UA, UB, US, UR, UM, UC].sort());
    expect(r.releases[UA]).toEqual({
      upc: UA,
      registryTitle: 'Registry A',
      reportTitle: 'Release A',
      meta: null,
      isrcs: [I(1), I(2)],
      artists: [c.id('PA')],
      participants: [c.id('QA')],
      reportArtist: 'Artist A',
      registry: [{ labelId: A, labelName: '0to8', releaseTitle: 'Registry A', trackCount: 2, releasedAt: '2026-02-03T10:00:00' }],
    });
    expect(r.artists[c.id('PA')]).toMatchObject({ id: c.id('PA'), pseudonym: 'PA' });
    // both files of the shared release: both tracks, the first pair in key order names it
    expect(r.releases[US]).toMatchObject({ isrcs: [I(4), I(5)], reportTitle: 'Shared A' });
    expect(r.releases[UR]).toMatchObject({ isrcs: [], registryTitle: 'Registry R of B', reportTitle: null });
    expect(r.releases[UM]?.meta).toEqual({ title: 'Meta M', artists: null, releaseType: 'single', trackCount: null, releaseDate: null, coverUrl: 'https://example.com/m.jpg', primaryPlatform: null });
    expect(r.releases[UC]).toMatchObject({ isrcs: [I(6)], reportTitle: null, registry: [] });
  });

  it('a viewer of A: another book\'s UPC is absent, unless its meta (open to all); a shared one carries only its own files', async () => {
    const { f, vA } = await world();
    const r = await f.releasesOf([UA, UB, US, UR, UM, UC, UN], vA);
    expect(Object.keys(r.releases).sort()).toEqual([UA, US, UM, UC].sort());
    expect(r.releases[UM]).toEqual({ upc: UM, registryTitle: null, reportTitle: null, meta: expect.objectContaining({ title: 'Meta M' }), isrcs: null, artists: null, participants: null, reportArtist: null, registry: [] });
    expect(r.releases[US]).toMatchObject({ isrcs: [I(4)], reportTitle: 'Shared A' });
    // B sees its own side of the shared release
    expect((await f.releasesOf([US], labelsViewer([f.testLabels.Echo8 as string]))).releases[US]).toMatchObject({ isrcs: [I(5)], reportTitle: 'Shared B' });
  });

  it('the UPC rule for a list answers as the rule for one UPC', async () => {
    const { f, vA, vB } = await world();
    const list = [UA, UB, US, UR, UM, UC, UN];
    const expected = new Map([
      [vA, [true, false, true, false, false, true, true]],
      [vB, [false, true, true, true, true, true, true]],
    ]);
    for (const [v, want] of expected) {
      const scope = viewerScope(f.modules as never, v);
      const pred = await scope.upcFilter(list);
      expect(list.map(pred)).toEqual(want);
      for (const upc of list) expect(await viewerScope(f.modules as never, v).mayTouchUpc(upc), upc).toBe(pred(upc));
    }
  });

  it('a malformed UPC is refused; an empty list is empty', async () => {
    const { f } = await world();
    await expect(f.releasesOf(['contract-missing'])).rejects.toMatchObject({ statusCode: 400 });
    expect(await f.releasesOf([])).toEqual({ releases: {}, artists: {} });
  });

  it('owners.listTracks takes UPCs', async () => {
    const { f } = await world();
    expect((await f.modules.owners.listTracks({ upcs: [UA, UC] })).map((t) => t.isrc).sort()).toEqual([I(2), I(6)]);
    expect(await f.modules.owners.listTracks({ upcs: [] })).toEqual([]);
  });
});

describe('the catalog of the releases (D-271)', () => {
  it('the set: under a label its files, its registry and the catalog rows of its ISRCs; under «Все» everything', async () => {
    const { f, A, B } = await world();
    const all = await f.releaseCatalogPage({});
    expect([...all.upcs].sort()).toEqual([UA, UB, US, UR, UM, UC].sort());
    expect(all).toMatchObject({ total: 6, limit: 50, offset: 0 });
    expect([...(await f.releaseCatalogPage({ label: A })).upcs].sort()).toEqual([UA, US].sort());
    expect([...(await f.releaseCatalogPage({ label: B })).upcs].sort()).toEqual([UB, US, UR, UM].sort());
    await expect(f.releaseCatalogPage({ label: 'no-such-label' })).rejects.toMatchObject({ statusCode: 404 });
  });

  it('search by the shown title or the UPC; sort by title and date with the empty ones last; pages', async () => {
    const { f } = await world();
    expect((await f.releaseCatalogPage({ q: 'shared' })).upcs).toEqual([US]);
    expect((await f.releaseCatalogPage({ q: '2000-0000-00004' })).upcs).toEqual([UR]);
    expect((await f.releaseCatalogPage({ q: 'meta m' })).upcs).toEqual([UM]);
    const byTitle = (await f.releaseCatalogPage({ sort: 'title' })).upcs;
    expect(byTitle).toEqual([UM, UA, UR, UB, US, UC]);
    expect((await f.releaseCatalogPage({ sort: 'title', dir: 'desc' })).upcs).toEqual([US, UB, UR, UA, UM, UC]);
    expect((await f.releaseCatalogPage({ sort: 'date' })).upcs).toEqual([UA, UR, UB, US, UM, UC]);
    expect((await f.releaseCatalogPage({ sort: 'upc', limit: 2, offset: 1 })).upcs).toEqual([UB, US]);
    // the title the catalog sorts by is the one the directory gives the screen
    const dir = (await f.releasesOf(byTitle)).releases;
    const shown = byTitle.map((u) => (dir[u] ? displayReleaseTitleOf(dir[u], null) : null));
    expect(shown).toEqual(['Meta M', 'Registry A', 'Registry R of B', 'Release B', 'Shared A', null]);
  });
});

describe('the shared helpers of a release (D-270)', () => {
  it('displayReleaseTitleOf: the meta, the registry row of the page label (else the first), the report; empty or the UPC is no title', () => {
    const reg = [
      { labelId: 'B', releaseTitle: 'Reg B' },
      { labelId: 'A', releaseTitle: 'Reg A' },
    ];
    const e = { upc: UA, meta: null, reportTitle: 'Report', registry: reg };
    expect(displayReleaseTitleOf({ ...e, meta: { title: 'Meta' } }, 'A')).toBe('Meta');
    expect(displayReleaseTitleOf(e, 'A')).toBe('Reg A');
    expect(displayReleaseTitleOf(e, null)).toBe('Reg B');
    expect(displayReleaseTitleOf(e, 'C')).toBe('Report');
    expect(displayReleaseTitleOf({ ...e, meta: { title: ' ' }, registry: [{ labelId: 'A', releaseTitle: UA }] }, 'A')).toBe('Report');
    expect(displayReleaseTitleOf({ upc: UA, meta: null, reportTitle: null, registry: [] }, null)).toBeNull();
  });

  it('upcKey: 11 to 14 digits, else null', () => {
    expect(upcKey(' 2000000000001 ')).toBe('2000000000001');
    expect(upcKey('00000000001')).toBe('00000000001');
    for (const bad of ['', null, undefined, 'contract-missing', '1234567890', '123456789012345', '2000-0000-0001']) expect(upcKey(bad)).toBeNull();
  });
});
