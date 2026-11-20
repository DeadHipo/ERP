import { assertUpc } from '../shared/identifiers';
import type { ReleaseMetaInput, ReleasePlatformInput } from '../modules/owners';
import type { FacadeContext } from './context';
import { ALL_VIEWER, type Viewer } from './viewer';

/**
 * The metadata of a release (D-265, D-266): one row per UPC (the title as given, artists, type, track count, date,
 * cover…) and the entries of the platforms. Navigation, not money: the calculation never reads it
 * (`tests/boundaries.test.ts`). Read by everyone (the owner, 2026-11-20: as the track meta); a viewer of some labels
 * writes only a UPC of its labels' files or registry, or a UPC nobody holds yet (the UPC rule of `viewer.ts`).
 */
export function releaseMetaApi(ctx: FacadeContext) {
  const { owners, scopeOf } = ctx;
  const meta = owners.releaseMeta;

  async function assertWritable(upc: string, viewer: Viewer) {
    if (viewer.kind !== 'all') await scopeOf(viewer).assertUpc(upc);
  }

  return {
    /** The metadata of a UPC: `meta` (null before the first edit) and its platform entries. */
    async releaseMeta(upcRaw: string) {
      const upc = assertUpc(upcRaw);
      return { upc, ...(await meta.get(upc)) };
    },

    async setReleaseMeta(upcRaw: string, input: ReleaseMetaInput, by: string, viewer: Viewer = ALL_VIEWER) {
      const upc = assertUpc(upcRaw);
      await assertWritable(upc, viewer);
      return meta.set(upc, input, by);
    },

    async addReleasePlatform(upcRaw: string, input: ReleasePlatformInput, by: string, viewer: Viewer = ALL_VIEWER) {
      const upc = assertUpc(upcRaw);
      await assertWritable(upc, viewer);
      return meta.addPlatform(upc, input, by);
    },

    async updateReleasePlatform(id: string, input: Partial<ReleasePlatformInput>, by: string, viewer: Viewer = ALL_VIEWER) {
      await assertWritable((await meta.platform(id)).upc, viewer);
      return meta.updatePlatform(id, input, by);
    },

    async removeReleasePlatform(id: string, viewer: Viewer = ALL_VIEWER) {
      await assertWritable((await meta.platform(id)).upc, viewer);
      return meta.removePlatform(id);
    },
  };
}
