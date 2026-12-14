/**
 * D-347: the song splits of publishing v2 whose shares sum to less than 100 (copies of Main's past distribution, D-287).
 *
 *   npx tsx packages/backend/scripts/pubv2/fix-partial-song-splits.ts [--only '<title>|<title>'] [--apply] [--dump <lines.json>] [--org <id>]
 *
 * `--only`: just the songs of these titles (every songwriter's song of the title).
 *
 * - a registrar's song (D-313) gets its track: the one catalog candidate of its title whose master split gives rows
 *   (the earliest release when several do), through `setPubV2SongSource({ kind: 'track' })`, so the master split
 *   (zero-erp) decides from now on; only a track of exactly the song's title (a remix is not its original) that no
 *   other song of the songwriter holds; a song without such a candidate is listed and left as it is;
 * - an author's song keeps its versions, and every version whose shares sum to more than 0 and less than 100 is
 *   stretched to 100 in proportion (`importPubV2SongSplits`, quantised to 6 decimals, the remainder to the largest);
 *   a song whose versions have a gap (a closed version without a next one) is listed and left as it is.
 * Dry run by default: everything is written in one transaction, the publishing per pseudonym (before 2026-Q3 and
 * 2026-Q3 on) is calculated before and after, and the transaction is rolled back. `--apply` commits. The report goes
 * to `data/mvp-load/song-splits-partial/<date>/`.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { openFacade } from '../../src/facade';
import { connectOrg, takeOrgArgument } from '../../src/connect-sources';
import { calculate } from '../../src/facade/calculation';
import { Decimal } from '../../src/shared/money';
import { normalizeName } from '../../src/shared/identifiers';

class Rollback extends Error {}
const ORG = takeOrgArgument();
const args = process.argv.slice(2);
const apply = args.includes('--apply');
const dumpIdx = args.indexOf('--dump');
const dump = dumpIdx >= 0 ? args[dumpIdx + 1] : undefined;
const onlyIdx = args.indexOf('--only');
const only = onlyIdx >= 0 ? new Set(args[onlyIdx + 1]!.split('|').map((t) => normalizeName(t))) : null;
/** D-348: every song with a stored split with rows goes to its track (the stored copy is removed); none is stretched. */
const toTrack = args.includes('--to-track');
/** D-349: an author's song loses its stored copies of the past distribution: the author's line is the author's (D-186). */
const authorsOwn = args.includes('--authors-own');
const clear: { songId: string; title: string; was: string }[] = [];
const operator = toTrack ? 'loader-songs-to-track' : 'loader-partial-song-splits';
const CUT = '2026-Q3';

const root = resolve(import.meta.dirname, '..', '..', '..', '..');
const dataDir = join(root, 'data');
const outDir = join(dataDir, 'mvp-load', 'song-splits-partial', new Date().toISOString().slice(0, 10));
const stack = await connectOrg({ dataDir, org: ORG });
const f = openFacade({ db: stack.db, orgId: stack.orgId, dataDir, payoutThresholdCents: 10000, sources: stack.sources });

type Bucket = { old: Decimal; q3: Decimal };
async function table(withLines: boolean) {
  const calc = await calculate({ ...f.modules, db: stack.db }, []);
  const artists = await f.modules.owners.artistIndex();
  const by = new Map<string, Bucket>();
  let label = new Decimal(0);
  const lines = [];
  for (const p of calc.publishing) {
    label = label.add(p.labelAmount);
    const name = p.artistId ? (artists.get(p.artistId)?.pseudonym ?? p.artistId) : p.ownerId ? `owner:${p.ownerId}` : '';
    const author = p.ownerId ? p.authorAmount : new Decimal(0);
    if (name) {
      const b = by.get(name) ?? { old: new Decimal(0), q3: new Decimal(0) };
      if (p.period < CUT) b.old = b.old.add(author);
      else b.q3 = b.q3.add(author);
      by.set(name, b);
    }
    if (withLines)
      lines.push({ period: p.period, work: p.workTitle, owner: p.ownerId, artist: p.artistId, pseudonym: p.artistId ? (artists.get(p.artistId)?.pseudonym ?? '') : '', payable: p.payable.toFixed(12), percent: p.percent.toFixed(4), author: (p.ownerId ? p.authorAmount : p.payable).toFixed(12), label: p.labelAmount.toFixed(12), cat: p.category, reason: p.reason });
  }
  return { by, label, lines };
}

/** Shares × 100 / Σ, 6 decimals, the remainder to the largest share. */
function stretch(rows: { artistId: string; share: string }[]) {
  const sum = rows.reduce((a, r) => a.add(r.share), new Decimal(0));
  const out = rows.map((r) => ({ artistId: r.artistId, share: new Decimal(r.share).mul(100).div(sum).toDecimalPlaces(6, Decimal.ROUND_DOWN) }));
  const rest = new Decimal(100).sub(out.reduce((a, r) => a.add(r.share), new Decimal(0)));
  const top = out.reduce((m, r) => (r.share.gt(m.share) ? r : m), out[0]!);
  top.share = top.share.add(rest);
  return out.map((r) => ({ artistId: r.artistId, share: r.share.toFixed(6) }));
}

try {
  const songs = await f.modules.pubv2.listSongs();
  const registrarOf = new Map((await f.modules.links.songwriterOwners()).map((l) => [l.songwriterId, l.registrar]));
  const artists = await f.modules.owners.artistIndex();
  const allIsrcs = await f.modules.links.songIsrcs();
  const nameOf = (id: string) => artists.get(id)?.pseudonym ?? id;
  const plan: { track: { songId: string; title: string; isrc: string; rows: string; was: string }[]; stretch: { songId: string; title: string; versions: { validFrom: string; rows: { artistId: string; share: string }[]; was: string }[] }[]; left: { title: string; registrar: boolean; why: string }[] } = { track: [], stretch: [], left: [] };

  const versionsOf = new Map<string, Awaited<ReturnType<typeof f.modules.links.songSplits>>>();
  for (const v of await f.modules.links.songSplits()) versionsOf.set(v.songId, [...(versionsOf.get(v.songId) ?? []), v]);
  for (const s of songs) {
    const versions = (versionsOf.get(s.id) ?? []).sort((a, b) => a.validFrom.localeCompare(b.validFrom));
    const partial = versions.filter((v) => v.rows.length > 0 && v.rows.reduce((a, r) => a.add(r.share), new Decimal(0)).lt(100));
    if (only && !only.has(normalizeName(s.title))) continue;
    if (authorsOwn) {
      if (registrarOf.get(s.songwriterId) || versions.length === 0) continue;
      const last = versions.at(-1)!;
      const was = versions.map((v) => `${v.validFrom}: ${v.rows.map((r) => `${nameOf(r.artistId)} ${new Decimal(r.share).toFixed()}`).join(', ') || 'label'}`).join(' ; ');
      if (versions.some((v) => v.source !== 'import')) plan.left.push({ title: s.title, registrar: false, why: `a version set by the operator: ${was}` });
      else if (versions.some((v) => v.rows.length === 0)) plan.left.push({ title: s.title, registrar: false, why: `a buyout version: ${was}` });
      else clear.push({ songId: s.id, title: s.title, was });
      void last;
      continue;
    }
    if (toTrack) {
      const stored = versions.filter((v) => v.rows.length > 0);
      if (stored.length === 0) continue;
      const own = allIsrcs.filter((l) => l.songId === s.id).map((l) => l.isrc);
      const was = stored.at(-1)!.rows.map((r) => `${nameOf(r.artistId)} ${new Decimal(r.share).toFixed()}`).join(', ');
      const card = await f.pubV2SongCandidates(s.id);
      if (own.length === 1) {
        const rows = card.isrcs[0]?.trackRows ?? [];
        if (rows.length === 0) plan.left.push({ title: s.title, registrar: Boolean(registrarOf.get(s.songwriterId)), why: `its track ${own[0]} has no master split with artists` });
        else plan.track.push({ songId: s.id, title: s.title, isrc: own[0]!, rows: rows.map((r) => `${r.pseudonym} ${r.share}`).join(', '), was });
        continue;
      }
      const taken = new Set(allIsrcs.filter((l) => l.songwriterId === s.songwriterId && l.songId !== s.id).map((l) => l.isrc));
      const pick = card.candidates
        .filter((c) => c.trackRows.length > 0 && !taken.has(c.isrc) && normalizeName(c.title) === normalizeName(s.title))
        .sort((a, b) => (a.releaseDate ?? '9999').localeCompare(b.releaseDate ?? '9999'))[0];
      if (!pick) plan.left.push({ title: s.title, registrar: Boolean(registrarOf.get(s.songwriterId)), why: `no catalog track of exactly this title, free and with a master split (candidates ${card.candidates.length}, own ISRCs ${own.length})` });
      else plan.track.push({ songId: s.id, title: s.title, isrc: pick.isrc, rows: pick.trackRows.map((r) => `${r.pseudonym} ${r.share}`).join(', '), was });
      continue;
    }
    if (partial.length === 0) continue;
    const show = (rows: { artistId: string; share: string | Decimal }[]) => rows.map((r) => `${nameOf(r.artistId)} ${new Decimal(r.share).toFixed()}`).join(', ');
    if (registrarOf.get(s.songwriterId)) {
      const card = await f.pubV2SongCandidates(s.id);
      const taken = new Set(allIsrcs.filter((l) => l.songwriterId === s.songwriterId && l.songId !== s.id).map((l) => l.isrc));
      const giving = card.candidates
        .filter((c) => c.trackRows.length > 0 && !taken.has(c.isrc) && normalizeName(c.title) === normalizeName(s.title)).sort((a, b) => (a.releaseDate ?? '9999').localeCompare(b.releaseDate ?? '9999'));
      const pick = giving[0];
      if (!pick) plan.left.push({ title: s.title, registrar: true, why: `no catalog track of exactly this title, free and with a master split (candidates ${card.candidates.length})` });
      else plan.track.push({ songId: s.id, title: s.title, isrc: pick.isrc, rows: pick.trackRows.map((r) => `${r.pseudonym} ${r.share}`).join(', '), was: show(partial.at(-1)!.rows) });
      continue;
    }
    const gap = versions.some((v, i) => v.validTo !== null && versions[i + 1]?.validFrom !== v.validTo);
    if (gap) {
      plan.left.push({ title: s.title, registrar: false, why: 'a gap between its versions' });
      continue;
    }
    plan.stretch.push({
      songId: s.id,
      title: s.title,
      versions: versions.map((v) => {
        const rows = v.rows.map((r) => ({ artistId: r.artistId, share: new Decimal(r.share).toFixed() }));
        const sum = rows.reduce((a, r) => a.add(r.share), new Decimal(0));
        return { validFrom: v.validFrom, rows: rows.length > 0 && sum.lt(100) ? stretch(rows) : rows, was: show(rows) };
      }),
    });
  }

  for (const t of plan.track) console.log(`track  ${t.title}: ${t.isrc} [${t.rows}] (was ${t.was})`);
  for (const s of plan.stretch) for (const v of s.versions) console.log(`stretch ${s.title} from ${v.validFrom}: ${v.was} -> ${v.rows.map((r) => `${nameOf(r.artistId)} ${r.share}`).join(', ')}`);
  for (const l of plan.left) console.log(`left   ${l.title} (${l.registrar ? 'registrar' : 'author'}): ${l.why}`);

  const before = await table(false);
  let after = before;
  try {
    await stack.db.transaction(async () => {
      for (const t of plan.track) {
        // the stored copies go and the song keeps exactly this ISRC: its master split decides (D-313, D-348)
        await f.setPubV2SongSplit(t.songId, { rows: null }, operator);
        await f.setPubV2SongIsrcs(t.songId, [t.isrc], operator);
      }
      for (const c of clear) await f.setPubV2SongSplit(c.songId, { rows: null }, operator);
      if (plan.stretch.length > 0)
        await f.importPubV2SongSplits(plan.stretch.map((s) => ({ songId: s.songId, versions: s.versions.map((v) => ({ validFrom: v.validFrom, rows: v.rows, note: 'D-347: stretched to 100' })) })), operator);
      after = await table(Boolean(dump));
      if (!apply) throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }

  const names = new Set([...before.by.keys(), ...after.by.keys()]);
  const zero = { old: new Decimal(0), q3: new Decimal(0) };
  const diff = [...names]
    .map((n) => {
      const b = before.by.get(n) ?? zero;
      const a = after.by.get(n) ?? zero;
      return { pseudonym: n, beforeOld: b.old.toFixed(2), afterOld: a.old.toFixed(2), beforeQ3: b.q3.toFixed(2), afterQ3: a.q3.toFixed(2), d: a.old.sub(b.old).add(a.q3.sub(b.q3)) };
    })
    .filter((x) => x.d.abs().gte(0.01))
    .sort((x, y) => y.d.abs().cmp(x.d.abs()));
  console.log(`\nlabel: ${before.label.toFixed(2)} -> ${after.label.toFixed(2)}`);
  console.log(`pseudonym            before<Q3     after<Q3     beforeQ3     afterQ3`);
  for (const x of diff) console.log(`${x.pseudonym.padEnd(20)} ${x.beforeOld.padStart(11)} ${x.afterOld.padStart(11)} ${x.beforeQ3.padStart(11)} ${x.afterQ3.padStart(11)}`);
  mkdirSync(outDir, { recursive: true });
  const stamp = `${apply ? 'applied' : 'dry-run'}${authorsOwn ? '-authors-own' : toTrack ? '-to-track' : ''}`;
  writeFileSync(join(outDir, `${stamp}.json`), JSON.stringify({ plan, clear, label: { before: before.label.toFixed(2), after: after.label.toFixed(2) }, diff: diff.map(({ d: _d, ...x }) => x) }, null, 1));
  if (dump) writeFileSync(dump, JSON.stringify(after.lines));
  console.log(`${apply ? 'APPLIED' : 'dry run, rolled back'}: ${clear.length} author songs cleared, ${plan.track.length} songs to their track, ${plan.stretch.length} stretched, ${plan.left.length} left; ${join(outDir, `${stamp}.json`)}`);
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  await stack.close();
  process.exit();
}
