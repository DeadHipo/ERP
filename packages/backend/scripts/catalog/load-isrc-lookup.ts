/**
 * D-241: the track meta (D-238) from the isrc-lookup collector (`~/Desktop/isrc-lookup/data/isrc.db`, read only).
 * Every ISRC the collector finished (`status = 'done'`) since the last run: a found one sets the meta (the platform
 * title, the version = the tail after « - » when the title is ours plus it, the artists, the cover, primary platform
 * spotify) and its Spotify entry (the album link, source `isrc-lookup`); a not found one gets only a Spotify entry
 * with the status `not_found`. Through the facade (the same code as the API), each write in the audit under the
 * operator `isrc-lookup`; a meta edited by a person (another `updated_by`) is never overwritten. The last `fetched_at`
 * taken is kept in a state file, so a run takes only what is new (`--all` takes everything again). Dry run by
 * default; nothing here reads or changes money.
 *
 * D-268: a found track also gets its duration and release date (the columns `duration_ms`, `release_date` of the
 * collector; sent only when present, so a null never clears a value). With `--releases`, a second pass does the same
 * for the releases of the collector's table `upcs` (`status = 'done'`) into the release meta of D-265: a found UPC sets
 * the meta (the title as given, the artists, single | album | compilation, the track count, the date when its
 * precision is a day, the 640 cover, primary platform spotify) and its Spotify entry (the album link and id, source
 * `isrc-lookup`); a not found one gets only a Spotify entry `not_found`. Its own `lastUpcFetchedAt` in the state file.
 *
 *   npx tsx packages/backend/scripts/catalog/load-isrc-lookup.ts <isrc.db> [--apply] [--all] [--releases] [--state <file>] [--org <id>] [dataDir]
 */
import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { openFacade } from '../../src/facade';
import { connectOrg, takeOrgArgument } from '../../src/connect-sources';

const ORG = takeOrgArgument();
const args = process.argv.slice(2);
const apply = args.includes('--apply');
const all = args.includes('--all');
const withReleases = args.includes('--releases');
const valueOf = (flag: string) => {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : undefined;
};
const positional = args.filter((a, i) => !a.startsWith('--') && args[i - 1] !== '--state');
const [dbPath, dataDirArg] = positional;
if (!dbPath) {
  console.error('usage: load-isrc-lookup.ts <isrc.db> [--apply] [--all] [--releases] [--state <file>] [--org <id>] [dataDir]');
  process.exit(1);
}
const root = resolve(import.meta.dirname, '..', '..', '..', '..');
const dataDir = resolve(dataDirArg ?? join(root, 'data'));
const statePath = resolve(valueOf('--state') ?? join(root, 'data', 'mvp-load', 'isrc-lookup', 'state.json'));
const OP = 'isrc-lookup';

type State = { lastFetchedAt: number; lastUpcFetchedAt?: number; lastRunAt: string };
const state: State = existsSync(statePath) ? (JSON.parse(readFileSync(statePath, 'utf8')) as State) : { lastFetchedAt: 0, lastRunAt: '' };
const since = all ? 0 : state.lastFetchedAt;
const upcSince = all ? 0 : (state.lastUpcFetchedAt ?? 0);

interface Row {
  isrc: string;
  found: number | null;
  title: string | null;
  artist: string | null;
  spotify_url: string | null;
  cover: string | null;
  data: string | null;
  fetched_at: number;
  duration_ms: number | null;
  release_date: string | null;
}
interface UpcRow {
  upc: string;
  found: number | null;
  spotify_url: string | null;
  name: string | null;
  album_type: string | null;
  total_tracks: number | null;
  release_date: string | null;
  release_date_precision: string | null;
  images: string | null;
  data: string | null;
  fetched_at: number;
}
const src = new DatabaseSync(resolve(dbPath), { readOnly: true });
const rows = src
  .prepare(
    "SELECT isrc, found, title, artist, spotify_url, cover, data, fetched_at, duration_ms, release_date FROM isrcs WHERE status = 'done' AND fetched_at > ? ORDER BY fetched_at",
  )
  .all(since) as unknown as Row[];
const upcRows = withReleases
  ? (src
      .prepare(
        "SELECT upc, found, spotify_url, name, album_type, total_tracks, release_date, release_date_precision, images, data, fetched_at FROM upcs WHERE status = 'done' AND fetched_at > ? ORDER BY fetched_at",
      )
      .all(upcSince) as unknown as UpcRow[])
  : [];
src.close();

const stack = await connectOrg({ dataDir, org: ORG });
const f = openFacade({ db: stack.db, orgId: stack.orgId, dataDir, payoutThresholdCents: 5000, sources: stack.sources, defaultBook: stack.book });
const stats = { mode: apply ? 'apply' : 'dry-run', since: since ? new Date(since).toISOString() : null, rows: rows.length, found: 0, notFound: 0, notInCatalog: 0, withVersion: 0, withDuration: 0, withReleaseDate: 0, skippedManual: 0, metaWritten: 0, platformAdded: 0, platformUpdated: 0 };
const releaseStats = { rows: upcRows.length, found: 0, notFound: 0, badUpc: 0, notKnown: 0, withDate: 0, skippedManual: 0, metaWritten: 0, platformAdded: 0, platformUpdated: 0 };
const RELEASE_TYPES = new Set(['single', 'album', 'compilation']);
try {
  const ours = new Map<string, string>();
  if (rows.length > 0) for (const t of await f.modules.owners.listTracks({ isrcs: rows.map((r) => r.isrc) })) if (t.isrc && !ours.has(t.isrc)) ours.set(t.isrc, t.title);
  for (const r of rows) {
    const d = JSON.parse(r.data ?? '{}') as { spotifyType?: string; spotifyId?: string; message?: string };
    const our = ours.get(r.isrc);
    if (!our) stats.notInCatalog += 1;
    const cur = await f.trackMeta(r.isrc);
    const existing = cur.platforms.find((p) => p.platform === 'spotify' && p.source === OP);
    const fetchedAt = new Date(r.fetched_at).toISOString();
    const savePlatform = async (entry: Record<string, unknown>) => {
      if (!apply) return;
      if (existing) {
        await f.updateTrackPlatform(existing.id, entry, OP);
        stats.platformUpdated += 1;
      } else {
        const p = await f.addTrackPlatform(r.isrc, { platform: 'spotify', ...entry }, OP);
        await f.recordAction({ operator: OP, method: 'POST', route: '/tracks/:isrc/platforms', entityIds: [p.id], summary: { isrc: r.isrc, platform: 'spotify', status: p.status }, labelId: null });
        stats.platformAdded += 1;
      }
    };
    if (r.found !== 1) {
      stats.notFound += 1;
      await savePlatform({ status: 'not_found', source: OP, raw: { message: d.message ?? null }, fetchedAt });
      continue;
    }
    stats.found += 1;
    let version: string | null = null;
    if (r.title && our && r.title.toLowerCase().startsWith(`${our.toLowerCase()} - `)) version = r.title.slice(our.length + 3).trim() || null;
    if (version) stats.withVersion += 1;
    if (r.duration_ms && r.duration_ms > 0) stats.withDuration += 1;
    if (r.release_date) stats.withReleaseDate += 1;
    if (cur.meta && cur.meta.updatedBy && cur.meta.updatedBy !== OP) {
      stats.skippedManual += 1;
    } else if (apply) {
      // D-268: the duration and the date only when the collector has them (a null never clears a value)
      const extras = {
        ...(r.duration_ms && r.duration_ms > 0 ? { durationMs: r.duration_ms } : {}),
        ...(r.release_date && /^\d{4}-\d{2}-\d{2}$/.test(r.release_date) ? { releaseDate: r.release_date } : {}),
      };
      await f.setTrackMeta(r.isrc, { title: r.title, version, artists: r.artist, coverUrl: r.cover, primaryPlatform: 'spotify', ...extras }, OP);
      await f.recordAction({ operator: OP, method: 'PATCH', route: '/tracks/:isrc/meta', entityIds: [r.isrc], summary: { isrc: r.isrc }, labelId: null });
      stats.metaWritten += 1;
    }
    const isAlbum = d.spotifyType === 'album';
    await savePlatform({
      albumId: isAlbum ? (d.spotifyId ?? null) : null,
      albumUrl: isAlbum ? r.spotify_url : null,
      platformId: d.spotifyType === 'track' ? (d.spotifyId ?? null) : null,
      url: d.spotifyType === 'track' ? r.spotify_url : null,
      title: r.title,
      artists: r.artist,
      coverUrl: r.cover,
      status: 'found',
      source: OP,
      raw: { spotifyType: d.spotifyType ?? null, spotifyId: d.spotifyId ?? null, spotifyUrl: r.spotify_url },
      fetchedAt,
    });
  }
  // D-268: the releases of the collector into the release meta (D-265), the same rules as the tracks
  const known = new Set<string>();
  if (upcRows.length > 0) {
    for (const t of await f.modules.owners.listTracks()) if (t.upc) known.add(t.upc);
    for (const x of await f.modules.owners.releases.list()) known.add(x.upc);
  }
  for (const u of upcRows) {
    if (!/^\d{11,14}$/.test(u.upc)) {
      releaseStats.badUpc += 1;
      continue;
    }
    if (!known.has(u.upc)) releaseStats.notKnown += 1;
    const d = JSON.parse(u.data ?? '{}') as { spotifyId?: string; artists?: { name?: string }[]; message?: string };
    const cur = await f.releaseMeta(u.upc);
    const existing = cur.platforms.find((p) => p.platform === 'spotify' && p.source === OP);
    const savePlatform = async (entry: Record<string, unknown>) => {
      if (!apply) return;
      if (existing) {
        await f.updateReleasePlatform(existing.id, entry, OP);
        releaseStats.platformUpdated += 1;
      } else {
        const p = await f.addReleasePlatform(u.upc, { platform: 'spotify', ...entry }, OP);
        await f.recordAction({ operator: OP, method: 'POST', route: '/releases/:upc/platforms', entityIds: [p.id], summary: { upc: u.upc, platform: 'spotify', status: p.status }, labelId: null });
        releaseStats.platformAdded += 1;
      }
    };
    if (u.found !== 1) {
      releaseStats.notFound += 1;
      await savePlatform({ status: 'not_found', source: OP });
      continue;
    }
    releaseStats.found += 1;
    const images = JSON.parse(u.images ?? '[]') as { url?: string; width?: number }[];
    const cover = [...images].sort((a, b) => (b.width ?? 0) - (a.width ?? 0))[0]?.url ?? null;
    const artists = (d.artists ?? []).map((a) => a.name).filter((n): n is string => !!n).join(', ') || null;
    const releaseType = u.album_type && RELEASE_TYPES.has(u.album_type) ? u.album_type : null;
    const releaseDate = u.release_date_precision === 'day' && u.release_date && /^\d{4}-\d{2}-\d{2}$/.test(u.release_date) ? u.release_date : null;
    const trackCount = u.total_tracks && u.total_tracks > 0 ? u.total_tracks : null;
    if (releaseDate) releaseStats.withDate += 1;
    const fields = { title: u.name, artists, releaseType, trackCount, releaseDate, coverUrl: cover };
    if (cur.meta && cur.meta.updatedBy && cur.meta.updatedBy !== OP) {
      releaseStats.skippedManual += 1;
    } else if (apply) {
      await f.setReleaseMeta(u.upc, { ...fields, primaryPlatform: 'spotify' }, OP);
      await f.recordAction({ operator: OP, method: 'PATCH', route: '/releases/:upc/meta', entityIds: [u.upc], summary: { upc: u.upc }, labelId: null });
      releaseStats.metaWritten += 1;
    }
    await savePlatform({ ...fields, platformId: d.spotifyId ?? null, url: u.spotify_url, status: 'found', source: OP });
  }
  if (apply && (rows.length > 0 || upcRows.length > 0)) {
    mkdirSync(dirname(statePath), { recursive: true });
    const lastTrack = rows.length > 0 ? (rows[rows.length - 1] as Row).fetched_at : 0;
    const lastUpc = upcRows.length > 0 ? (upcRows[upcRows.length - 1] as UpcRow).fetched_at : 0;
    const next: State = {
      lastFetchedAt: Math.max(state.lastFetchedAt, lastTrack),
      ...(withReleases || state.lastUpcFetchedAt !== undefined ? { lastUpcFetchedAt: Math.max(state.lastUpcFetchedAt ?? 0, lastUpc) } : {}),
      lastRunAt: new Date().toISOString(),
    };
    writeFileSync(statePath, JSON.stringify(next, null, 2));
  }
  console.log(JSON.stringify({ at: new Date().toISOString(), ...stats, ...(withReleases ? { releases: releaseStats } : {}) }));
} finally {
  await stack.close();
}
