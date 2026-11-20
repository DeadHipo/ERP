import type { z } from 'zod';
import type * as R from '@erp/shared/api-responses';
import { upcKey } from '@erp/shared/upc';
import { releases } from './client';

// The batch loader of the release directory (D-273), no React, the mirror of `tracks-loader.ts`: every `load(upc)` of
// one frame lands in one queue; a `setTimeout(0)` later it goes out as `POST /releases/query`, 1 000 UPCs a request,
// and each caller gets its own release with the pseudonyms it names. What is fresh in the query cache never reaches the
// loader (`api/queries/releases.ts`), so only the missing UPCs travel. A string the server would refuse (not 11 to 14
// digits, `upcKey`) never travels: it gets the empty entry at once.

/** The most UPCs of one `POST /releases/query` (`releasesQueryBody`). */
export const RELEASES_BATCH = 1000;

/** One UPC of an answer: its release (null = the directory gives none for this user) and the pseudonyms it names. */
function entryOf(res: z.output<typeof R.releasesQueryResponseSchema>, key: string) {
  const release = res.releases[key] ?? null;
  const artists: Record<string, R.ArtistView> = {};
  for (const artistId of [...(release?.artists ?? []), ...(release?.participants ?? [])]) {
    const artist = res.artists[artistId];
    if (artist) artists[artistId] = artist;
  }
  return { release, artists };
}

const noRelease = (): ReturnType<typeof entryOf> => ({ release: null, artists: {} });

export function createReleasesLoader(query: (upcs: readonly string[]) => Promise<z.output<typeof R.releasesQueryResponseSchema>> = releases.query) {
  let queue = new Map<string, { key: string; promise: Promise<ReturnType<typeof entryOf>>; resolve: (entry: ReturnType<typeof entryOf>) => void; reject: (error: unknown) => void }>();
  let scheduled = false;

  function flush(): void {
    const batch = [...queue.values()];
    queue = new Map();
    scheduled = false;
    const keys = [...new Set(batch.map((w) => w.key))];
    for (let from = 0; from < keys.length; from += RELEASES_BATCH) {
      const chunk = new Set(keys.slice(from, from + RELEASES_BATCH));
      const waiting = batch.filter((w) => chunk.has(w.key));
      const fail = (error: unknown) => {
        for (const w of waiting) w.reject(error);
      };
      query([...chunk]).then((res) => {
        try {
          for (const w of waiting) w.resolve(entryOf(res, w.key));
        } catch (error) {
          fail(error);
        }
      }, fail);
    }
  }

  return {
    /** The release of the UPC with its pseudonyms; asked together with every other `load()` of the frame. */
    load(upc: string): Promise<ReturnType<typeof entryOf>> {
      const key = upcKey(upc);
      if (key === null) return Promise.resolve(noRelease());
      const waiting = queue.get(upc);
      if (waiting) return waiting.promise;
      let resolve!: (entry: ReturnType<typeof entryOf>) => void;
      let reject!: (error: unknown) => void;
      const promise = new Promise<ReturnType<typeof entryOf>>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      queue.set(upc, { key, promise, resolve, reject });
      if (!scheduled) {
        scheduled = true;
        setTimeout(flush, 0);
      }
      return promise;
    },
  };
}

/** The loader of the app: one queue for every page. */
export const releasesLoader = createReleasesLoader();
