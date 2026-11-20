import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReleaseEntry } from '@erp/shared/api-responses';
import { isMoneyKey } from '../src/api/queries/core';
import { releaseKeys } from '../src/api/queries/releases';

// The batch loader of the release directory (D-273): the asks of one frame are one `POST /releases/query`, a list
// longer than 1 000 goes out in chunks, a string that is not a UPC never travels, and every UPC gets its own release
// with the pseudonyms it names. `fetch` is replaced: the loader runs over the real client.

vi.mock('../src/lib/operator', () => ({ getOperator: () => '' }));

const { createReleasesLoader, RELEASES_BATCH } = await import('../src/api/releases-loader');

const upcOf = (n: number) => `2${String(n).padStart(12, '0')}`;
const entryOf = (upc: string): ReleaseEntry => ({
  upc,
  registryTitle: null,
  reportTitle: `Release ${upc}`,
  meta: null,
  isrcs: [],
  artists: [`artist-${upc}`],
  participants: [],
  reportArtist: null,
  registry: [],
});

const sent: string[][] = [];

beforeEach(() => {
  sent.length = 0;
  vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
    expect(url).toBe('/api/v1/releases/query');
    expect(init.method).toBe('POST');
    const { upcs } = JSON.parse(init.body as string) as { upcs: string[] };
    sent.push(upcs);
    const body = {
      releases: Object.fromEntries(upcs.map((u) => [u, entryOf(u)])),
      artists: Object.fromEntries(upcs.map((u) => [`artist-${u}`, { id: `artist-${u}`, pseudonym: `Nick ${u}`, ownerId: null }])),
    };
    return Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } }));
  });
});
afterEach(() => vi.unstubAllGlobals());

describe('the releases loader (D-273)', () => {
  it('three load() of one frame are one request, a repeated UPC once', async () => {
    const loader = createReleasesLoader();
    const [a, b, again] = [loader.load(upcOf(1)), loader.load(upcOf(2)), loader.load(upcOf(1))];
    expect(sent).toHaveLength(0);
    const entries = await Promise.all([a, b, again]);
    expect(sent).toEqual([[upcOf(1), upcOf(2)]]);
    expect(entries.map((e) => e.release?.upc)).toEqual([upcOf(1), upcOf(2), upcOf(1)]);
    expect(Object.keys(entries[0]?.artists ?? {})).toEqual([`artist-${upcOf(1)}`]);
  });

  it('1 500 UPCs are two requests of at most 1 000', async () => {
    const loader = createReleasesLoader();
    const upcs = Array.from({ length: 1500 }, (_, n) => upcOf(n));
    await Promise.all(upcs.map((u) => loader.load(u)));
    expect(sent.map((s) => s.length)).toEqual([RELEASES_BATCH, 500]);
  });

  it('a string that is not a UPC never travels and gets the empty entry', async () => {
    const loader = createReleasesLoader();
    await expect(loader.load('contract-missing')).resolves.toEqual({ release: null, artists: {} });
    expect(sent).toHaveLength(0);
  });

  it('the release keys are not money keys', () => {
    expect(isMoneyKey(releaseKeys.view(upcOf(1)))).toBe(false);
    expect(isMoneyKey(releaseKeys.catalog({ labelId: '', q: '', sort: 'upc', dir: 'asc', limit: 50, offset: 0 }))).toBe(false);
  });
});
