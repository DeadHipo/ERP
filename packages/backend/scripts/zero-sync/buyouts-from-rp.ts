/**
 * D-320: the buyout list of the report processor (its export `artist_share_buyouts.csv`: Артист, ISRC, …, one row per
 * artist and ISRC) as the file of `ZERO_BUYOUTS_FILE`: `isrc;artist_id;pseudonym;rp_artist;scope`.
 *
 *   npx tsx packages/backend/scripts/zero-sync/buyouts-from-rp.ts <artist_share_buyouts.csv> [--out <file.csv>] [--org <id>]
 *
 * The name of an artist of the list is matched (letters and digits, no case) to the pseudonyms of the ERP and to the
 * names of the participants of zero-erp (`links.zero_participant`); a name with several pseudonyms or none is listed
 * and left out. Read-only on the store; writes only the file (default `data/zero-sync/buyouts.csv`). Then set
 * `ZERO_BUYOUTS_FILE` in `.env` to it and restart the API and the stage.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { openFacade } from '../../src/facade';
import { connectOrg, takeOrgArgument } from '../../src/connect-sources';
import { normalizeIsrc } from '../../src/shared/identifiers';

const args = process.argv.slice(2);
const ORG = takeOrgArgument(args);
const outIdx = args.indexOf('--out');
const file = args.find((a, i) => !a.startsWith('--') && !['--out', '--org'].includes(args[i - 1] ?? ''));
if (!file) {
  console.error('usage: buyouts-from-rp.ts <artist_share_buyouts.csv> [--out <file.csv>] [--org <id>]');
  process.exit(1);
}
const root = resolve(import.meta.dirname, '..', '..', '..', '..');
const out = outIdx >= 0 ? resolve(args[outIdx + 1] as string) : join(root, 'data', 'zero-sync', 'buyouts.csv');

/** One csv line with quotes (`,` separated). */
function cells(line: string): string[] {
  const res: string[] = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i] as string;
    if (ch === '"' && q && line[i + 1] === '"') {
      cur += '"';
      i++;
    } else if (ch === '"') q = !q;
    else if (ch === ',' && !q) {
      res.push(cur);
      cur = '';
    } else cur += ch;
  }
  res.push(cur);
  return res;
}
const key = (s: string) => s.normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}☆]/gu, '');

const lines = readFileSync(resolve(file), 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim());
const head = cells(lines[0] ?? '');
const col = (name: string) => {
  const i = head.indexOf(name);
  if (i < 0) throw new Error(`no column «${name}» in ${file}`);
  return i;
};
const [cArtist, cIsrc, cScope] = [col('Артист'), col('ISRC'), col('Охват')];
const rows = lines.slice(1).map(cells).map((c) => ({ artist: (c[cArtist] ?? '').trim(), isrc: normalizeIsrc(c[cIsrc] ?? ''), scope: (c[cScope] ?? '').trim() }));

process.env.ZERO_SPLITS_FILE = ''; // the names are matched against the store, not the download
const dataDir = join(root, 'data');
const stack = await connectOrg({ dataDir, org: ORG });
const f = openFacade({ db: stack.db, orgId: stack.orgId, dataDir, payoutThresholdCents: 5000, sources: stack.sources });
try {
  const index = await f.modules.owners.artistIndex();
  const byName = new Map<string, Set<string>>();
  const add = (name: string, id: string) => {
    const k = key(name);
    if (k) byName.set(k, (byName.get(k) ?? new Set()).add(index.get(id)?.id ?? id));
  };
  for (const [id, a] of index) if (a.id === id) add(a.pseudonym, id);
  for (const m of await f.modules.links.zeroParticipants()) if (m.zeroName) add(m.zeroName, m.artistId);
  const seen = new Set<string>();
  const result: string[] = ['isrc;artist_id;pseudonym;rp_artist;scope'];
  const unmatched = new Map<string, string>();
  for (const r of rows) {
    if (!r.isrc || !r.artist) continue;
    const ids = byName.get(key(r.artist));
    if (!ids || ids.size !== 1) {
      unmatched.set(r.artist, ids ? `${ids.size} pseudonyms` : 'no pseudonym');
      continue;
    }
    const id = [...ids][0] as string;
    if (seen.has(`${r.isrc}|${id}`)) continue;
    seen.add(`${r.isrc}|${id}`);
    result.push([r.isrc, id, index.get(id)?.pseudonym ?? '', r.artist, r.scope].map((v) => v.replace(/;/g, ',')).join(';'));
  }
  writeFileSync(out, `${result.join('\n')}\n`);
  const artists = new Set(rows.map((r) => r.artist));
  console.log(`rows ${rows.length}, artists ${artists.size}; written ${result.length - 1} pairs → ${out}`);
  for (const [name, why] of unmatched) console.log(`  left out: ${name} (${why})`);
} finally {
  await stack.close();
}
