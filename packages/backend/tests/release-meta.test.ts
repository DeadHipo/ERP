import { describe, expect, it } from 'vitest';
import { ACC2, Case, I, UPC_NO_TRACKS } from './helpers/golden-case';
import { assertUpc } from '../src/shared/identifiers';
import { labelsViewer } from '../src/facade/viewer';

// The metadata of a release (D-265): one row per UPC (no history) and the platform entries (1 : N), in the owners
// module and the facade (D-266: read by everyone, written under the UPC rule). Navigation, not money: the calculation never reads it
// (`boundaries.test.ts`). Synthetic data only.

const U1 = '0000000000017';
const U2 = '000000000024';

async function meta() {
  const c = await Case.start();
  return c.f.modules.owners.releaseMeta;
}

describe('assertUpc (D-265)', () => {
  it('takes 11 to 14 digits and refuses anything else instead of returning an empty string', () => {
    expect(assertUpc('0000000000017')).toBe('0000000000017');
    expect(assertUpc('00000000001')).toBe('00000000001');
    expect(assertUpc(' 0000000000017 ')).toBe('0000000000017');
    for (const bad of ['', 'contract-missing', '1234567890', '123456789012345', '0000-0000-0017', 'QZTST2600001'])
      expect(() => assertUpc(bad), bad).toThrow(/Invalid UPC/);
  });
});

describe('the metadata of a release (D-265)', () => {
  it('sets the fields sent, keeps the others, clears a field sent as null; the title is kept as given', async () => {
    const m = await meta();
    expect(await m.get(U1)).toEqual({ meta: null, platforms: [] });
    const first = await m.set(U1, { title: 'Record (Slowed)', releaseType: 'single', trackCount: 2, coverUrl: 'https://example.com/r.jpg', primaryPlatform: 'spotify' }, 'op1');
    expect([first.title, first.releaseType, first.trackCount, first.coverUrl, first.primaryPlatform, first.updatedBy]).toEqual([
      'Record (Slowed)',
      'single',
      2,
      'https://example.com/r.jpg',
      'spotify',
      'op1',
    ]);
    const second = await m.set(U1, { artists: 'A, B', trackCount: null, releaseDate: '2026-07-22' }, 'op2');
    expect([second.title, second.artists, second.trackCount, second.releaseDate, second.releaseType, second.updatedBy]).toEqual([
      'Record (Slowed)',
      'A, B',
      null,
      '2026-07-22',
      'single',
      'op2',
    ]);
    expect((await m.get(U1)).meta).toEqual(second);
    expect(await m.of([U1, U2])).toEqual([second]);
  });

  it('refuses a bad UPC, release type, track count, link, date or platform', async () => {
    const m = await meta();
    await expect(m.set('nope', { title: 'x' }, 'op')).rejects.toMatchObject({ statusCode: 400 });
    await expect(m.set(U1, { releaseType: 'ep' }, 'op')).rejects.toMatchObject({ code: 'unknown_release_type' });
    await expect(m.set(U1, { trackCount: 0 }, 'op')).rejects.toMatchObject({ statusCode: 400 });
    await expect(m.set(U1, { coverUrl: 'ftp://x' }, 'op')).rejects.toMatchObject({ statusCode: 400 });
    await expect(m.set(U1, { releaseDate: '22.07.2026' }, 'op')).rejects.toMatchObject({ statusCode: 400 });
    await expect(m.set(U1, { primaryPlatform: 'myspace' }, 'op')).rejects.toMatchObject({ code: 'unknown_platform' });
    await expect(m.addPlatform(U1, { platform: 'myspace' }, 'op')).rejects.toMatchObject({ code: 'unknown_platform' });
    expect((await m.get(U1)).meta).toBeNull();
  });

  it('platform entries: added, the same entry twice is 409, a lookup that found nothing is its own entry, changed, removed', async () => {
    const m = await meta();
    const sp = await m.addPlatform(U1, { platform: 'spotify', platformId: 'al1', url: 'https://open.spotify.com/album/al1', trackCount: 2, releaseType: 'single' }, 'op');
    expect([sp.platform, sp.status, sp.source, sp.upc, sp.trackCount]).toEqual(['spotify', 'found', 'manual', U1, 2]);
    await expect(m.addPlatform(U1, { platform: 'spotify', platformId: 'al1' }, 'op')).rejects.toMatchObject({ statusCode: 409, code: 'platform_taken' });
    // the same platform without an id twice is the same entry (coalesce(platform_id, '') of the unique index)
    await m.addPlatform(U1, { platform: 'apple_music', status: 'not_found', source: 'isrc-lookup' }, 'loader');
    await expect(m.addPlatform(U1, { platform: 'apple_music', status: 'not_found' }, 'op')).rejects.toMatchObject({ code: 'platform_taken' });
    await m.addPlatform(U2, { platform: 'spotify', platformId: 'al1' }, 'op');
    expect((await m.get(U1)).platforms.map((p) => [p.platform, p.platformId, p.status, p.source])).toEqual([
      ['apple_music', null, 'not_found', 'isrc-lookup'],
      ['spotify', 'al1', 'found', 'manual'],
    ]);
    const changed = await m.updatePlatform(sp.id, { title: 'Record', url: null }, 'op2');
    expect([changed.title, changed.url, changed.trackCount, changed.updatedBy]).toEqual(['Record', null, 2, 'op2']);
    await m.removePlatform(sp.id);
    expect((await m.get(U1)).platforms).toHaveLength(1);
    await expect(m.removePlatform(sp.id)).rejects.toMatchObject({ statusCode: 404 });
  });
});

describe('the release metadata through the facade and the UPC rule of writes (D-266)', () => {
  const forbidden = { statusCode: 403, code: 'label_forbidden' };
  const UA = '0000000000031'; // in a file of 0to8
  const UB = '0000000000048'; // in a file of Echo8
  const UREG = '0000000000055'; // only in the registry of Echo8
  const UALBUM = UPC_NO_TRACKS; // album lines only (no ISRC), in a file of Echo8
  const UFREE = '0000000000062'; // nowhere yet

  async function world() {
    const c = await Case.start();
    const f = c.f;
    await c.load('2026-03', [{ isrc: I(1), net: '100', upc: UA }]);
    await c.load('2026-03', [{ isrc: I(2), net: '100', upc: UB, label: 'Echo8' }, { isrc: '', net: '5', label: 'Echo8' }], ACC2);
    const echo = f.testLabels.Echo8 as string;
    await f.modules.owners.releases.upsert(echo, [
      { upc: UREG, releaseTitle: 'Reg', version: null, artistString: null, labelString: null, releasedAt: null, trackCount: 1, catalogNumber: null, territories: null, stores: null },
    ]);
    return { f, vA: labelsViewer([f.testLabels['0to8'] as string]), vB: labelsViewer([echo]) };
  }

  it('reads are open to everyone: the facade read takes no viewer', async () => {
    const { f } = await world();
    await f.setReleaseMeta(UB, { title: 'Their record' }, 'admin');
    expect((await f.releaseMeta(UB)).meta?.title).toBe('Their record');
    expect(await f.releaseMeta(UFREE)).toEqual({ upc: UFREE, meta: null, platforms: [] });
    await expect(f.releaseMeta('contract-missing')).rejects.toMatchObject({ statusCode: 400 });
  });

  it('a viewer writes a UPC of its files or registry, or one nobody holds; another label\'s is 403', async () => {
    const { f, vA, vB } = await world();
    expect((await f.setReleaseMeta(UA, { title: 'mine' }, 'm', vA)).title).toBe('mine');
    expect((await f.setReleaseMeta(UFREE, { title: 'new' }, 'm', vA)).title).toBe('new');
    for (const upc of [UB, UREG, UALBUM]) {
      await expect(f.setReleaseMeta(upc, { title: 'theirs' }, 'm', vA), upc).rejects.toMatchObject(forbidden);
      await expect(f.addReleasePlatform(upc, { platform: 'spotify' }, 'm', vA), upc).rejects.toMatchObject(forbidden);
    }
    // Echo8 holds its file, its registry row and its album lines
    for (const upc of [UB, UREG, UALBUM]) expect((await f.setReleaseMeta(upc, { title: 'ours' }, 'm', vB)).title, upc).toBe('ours');
    const other = await f.addReleasePlatform(UB, { platform: 'spotify', platformId: 'b1' }, 'admin');
    await expect(f.updateReleasePlatform(other.id, { title: 'x' }, 'm', vA)).rejects.toMatchObject(forbidden);
    await expect(f.removeReleasePlatform(other.id, vA)).rejects.toMatchObject(forbidden);
    expect((await f.updateReleasePlatform(other.id, { title: 'y' }, 'm', vB)).title).toBe('y');
  });
});

describe('the release meta in the track directory and the cover of a release (D-267)', () => {
  const UA = '0000000000031';
  const UB = '0000000000048';

  async function world() {
    const c = await Case.start();
    const f = c.f;
    await c.load('2026-03', [{ isrc: I(1), net: '100', upc: UA }]);
    await c.load('2026-03', [{ isrc: I(2), net: '100', upc: UB, label: 'Echo8' }], ACC2);
    return { f, vA: labelsViewer([f.testLabels['0to8'] as string]) };
  }

  it('ReleaseView carries the release meta for every user, beside the registry and report titles as they are', async () => {
    const { f, vA } = await world();
    expect((await f.tracksOf([I(1)])).releases[UA]).toEqual({ upc: UA, registryTitle: null, reportTitle: 'Synthetic Release', meta: null });
    await f.setReleaseMeta(UA, { title: 'Record (Slowed)', releaseType: 'album', trackCount: 3, coverUrl: 'https://example.com/r.jpg' }, 'op');
    const meta = { title: 'Record (Slowed)', artists: null, releaseType: 'album', trackCount: 3, releaseDate: null, coverUrl: 'https://example.com/r.jpg', primaryPlatform: null };
    expect((await f.tracksOf([I(1)])).releases[UA]?.meta).toEqual(meta);
    expect((await f.tracksOf([I(1)], vA)).releases[UA]?.meta).toEqual(meta);
    // the directory never names a UPC of a track the viewer may not touch, so a foreign release is simply absent
    await f.setReleaseMeta(UB, { title: 'Their record' }, 'op');
    expect(Object.keys((await f.tracksOf([I(2)], vA)).releases)).toEqual([]);
  });

  it('the cover of a release is the one of its meta; without it the cover of its first track (D-240)', async () => {
    const { f } = await world();
    expect((await f.release(UA)).coverUrl).toBeNull();
    await f.setTrackMeta(I(1), { coverUrl: 'https://example.com/t.jpg' }, 'op');
    expect((await f.release(UA)).coverUrl).toBe('https://example.com/t.jpg');
    await f.setReleaseMeta(UA, { coverUrl: 'https://example.com/r.jpg' }, 'op');
    expect((await f.release(UA)).coverUrl).toBe('https://example.com/r.jpg');
    await f.setReleaseMeta(UA, { coverUrl: null }, 'op');
    expect((await f.release(UA)).coverUrl).toBe('https://example.com/t.jpg');
  });
});
