import { describe, expect, it } from 'vitest';
import { Case } from './helpers/golden-case';
import { assertUpc } from '../src/shared/identifiers';

// The metadata of a release (D-265): one row per UPC (no history) and the platform entries (1 : N), in the owners
// module; the API and the rights come with the next step. Navigation, not money: the calculation never reads it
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
