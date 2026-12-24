/**
 * Stage 0 of `docs/идеи/паблишинг_источник_долей/план.md`: the publishing per pseudonym as it is and by the target
 * scheme (a registrar's song takes its shares from the master split of its main ISRC at the report date, MC rows
 * left out, the pool shared proportionally; a registrar's song without a source is the label's). Read-only: nothing
 * is written to the stores, the result goes to `--out` (`plan.json` there is the input of `apply-track-source.ts`).
 *
 *   npx tsx packages/backend/scripts/pubv2/track-source-dryrun.ts --registrars <songwriterId,…> --out <dir> [--org <id>]
 *
 * Simplified money (no layers): author amount = payable × share of the song × the owner's percent (the term in force,
 * else 50). The «before» of the simulation is checked against `calculate()` per pseudonym and the gap is printed.
 * The main ISRC of a song: the earliest release among its linked ISRCs, else among the tracks with exactly its title.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { openFacade } from '../../src/facade';
import { connectOrg, takeOrgArgument } from '../../src/connect-sources';
import { calculate } from '../../src/facade/calculation';
import { ownerTermAt } from '../../src/facade/pubv2-isrc-terms';
import { songArtistOf } from '../../src/facade/pubv2-song-artist';
import { monthStart, quarterEndMonth } from '../../src/shared/dates';
import { normalizeName } from '../../src/shared/identifiers';
import { Decimal } from '../../src/shared/money';

const ORG = takeOrgArgument();
const arg = (name: string) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const registrars = new Set((arg('--registrars') ?? '').split(',').filter(Boolean));
const out = arg('--out');
if (registrars.size === 0 || !out) {
  console.error('usage: track-source-dryrun.ts --registrars <songwriterId,…> --out <dir> [--org <id>]');
  process.exit(1);
}
const dataDir = join(resolve(import.meta.dirname, '..', '..', '..', '..'), 'data');
const stack = await connectOrg({ dataDir, org: ORG });
const f = openFacade({ db: stack.db, orgId: stack.orgId, dataDir, payoutThresholdCents: 5000, sources: stack.sources, defaultBook: stack.book });
const m = f.modules;
const ZERO = new Decimal(0);
const PICO = new Decimal(10).pow(12);

try {
  const calc = await calculate({ ...m, db: stack.db }, []);
  const [lines, links, songOwners, versions, songIsrcs, splits, parts, index, resolveOwner, ownerTerms, tracks, owners] = await Promise.all([
    m.pubv2.linesForCalculation(),
    m.links.songwriterOwners(),
    m.links.songOwners(),
    m.links.songSplits(),
    m.links.songIsrcs(),
    m.splits.listSplits(),
    m.splits.listParticipations(),
    m.owners.artistIndex(),
    m.owners.ownerResolver(),
    m.links.ownerTerms(),
    m.owners.listTracks(),
    m.owners.listOwners(),
  ]);
  const isrcs = tracks.flatMap((t) => (t.isrc ? [t.isrc] : []));
  const released = new Map((await m.owners.trackMeta.of(isrcs)).map((x) => [x.isrc, x.releaseDate ?? null]));
  const ownerName = new Map(owners.map((o) => [o.id, o.name]));
  const nick = (id: string) => index.get(id)?.pseudonym ?? '?';
  const surv = (id: string) => index.get(id)?.id ?? id;
  const ownerOfArtist = (id: string) => {
    const o = index.get(id)?.ownerId;
    return o ? resolveOwner(o) : null;
  };
  const writerOwner = new Map(links.map((l) => [l.songwriterId, resolveOwner(l.ownerId)]));
  const songOwner = new Map(songOwners.map((s) => [s.songId, resolveOwner(s.ownerId)]));
  const versionsOf = new Map<string, typeof versions>();
  for (const v of versions) versionsOf.set(v.songId, [...(versionsOf.get(v.songId) ?? []), v]);
  const linked = new Map<string, string[]>();
  for (const l of songIsrcs) linked.set(l.songId, [...(linked.get(l.songId) ?? []), l.isrc]);
  const byTitle = new Map<string, string[]>();
  for (const t of tracks) if (t.isrc) byTitle.set(normalizeName(t.title), [...(byTitle.get(normalizeName(t.title)) ?? []), t.isrc]);
  const splitsOf = new Map<string, typeof splits>();
  for (const s of splits) splitsOf.set(s.isrc, [...(splitsOf.get(s.isrc) ?? []), s]);
  const onIsrc = new Map<string, string[]>();
  for (const s of splits) for (const sh of s.shares) onIsrc.set(s.isrc, [...(onIsrc.get(s.isrc) ?? []), sh.artistId]);
  for (const p of parts) onIsrc.set(p.isrc, [...(onIsrc.get(p.isrc) ?? []), p.artistId]);
  const pct = (ownerId: string, date: string) => new Decimal(ownerTermAt(ownerTerms, ownerId, date, resolveOwner)?.percent ?? '50');

  /** The main ISRC of a song and how it was found. */
  const mainIsrc = (songId: string, title: string): { isrc: string; via: 'linked' | 'title' } | null => {
    const own = linked.get(songId) ?? [];
    const pool = own.length > 0 ? own : (byTitle.get(normalizeName(title)) ?? []);
    const dated = pool.filter((i) => splitsOf.has(i)).sort((a, b) => (released.get(a) ?? '9999').localeCompare(released.get(b) ?? '9999') || a.localeCompare(b));
    return dated[0] ? { isrc: dated[0], via: own.length > 0 ? 'linked' : 'title' } : null;
  };
  /** The shares of the pool by the master split of an ISRC at a date: MC rows left out, normalised to 100. */
  const trackShares = (isrc: string, date: string): Map<string, Decimal> | null => {
    const v = (splitsOf.get(isrc) ?? []).find((s) => s.validFrom <= date && (s.validTo === null || date < s.validTo));
    if (!v) return null;
    const rows = new Map<string, Decimal>();
    for (const sh of v.shares) if (!sh.isMc && new Decimal(sh.percent).gt(0)) rows.set(surv(sh.artistId), (rows.get(surv(sh.artistId)) ?? ZERO).add(sh.percent));
    const total = [...rows.values()].reduce((a, b) => a.add(b), ZERO);
    return new Map([...rows].map(([k, p]) => [k, p.div(total).mul(100)]));
  };
  const manualShares = (songId: string, date: string) => {
    const v = versionsOf.get(songId)?.find((x) => x.validFrom <= date && (x.validTo === null || date < x.validTo));
    if (!v) return null;
    const rows = new Map<string, Decimal>();
    for (const r of v.rows) rows.set(surv(r.artistId), (rows.get(surv(r.artistId)) ?? ZERO).add(r.share));
    return rows;
  };
  const gap = (a: Map<string, Decimal>, b: Map<string, Decimal>) => {
    if ([...a.keys()].sort().join('|') !== [...b.keys()].sort().join('|')) return null;
    return [...a].reduce((mx, [k, v]) => Decimal.max(mx, v.sub(b.get(k) ?? ZERO).abs()), ZERO);
  };

  // which songs of the registrars can follow their track: every quarter's stored rows equal the track's
  type SongClass = 'exact' | 'rounding' | 'different' | 'no_track' | 'buyout' | 'no_split_track' | 'no_split_no_track';
  const songs = new Map<string, { title: string; quarters: Set<string>; payable: bigint; q3: bigint }>();
  for (const l of lines) {
    if (!registrars.has(l.songwriterId)) continue;
    const s = songs.get(l.songId) ?? { title: l.title, quarters: new Set<string>(), payable: 0n, q3: 0n };
    s.quarters.add(l.period);
    s.payable += l.payablePico;
    if (l.period === '2026-Q3') s.q3 += l.payablePico;
    songs.set(l.songId, s);
  }
  const classOf = new Map<string, { cls: SongClass; main: ReturnType<typeof mainIsrc> }>();
  for (const [songId, s] of songs) {
    const main = mainIsrc(songId, s.title);
    const dates = [...s.quarters].map((q) => monthStart(quarterEndMonth(q)));
    const manual = dates.map((d) => manualShares(songId, d));
    let cls: SongClass;
    if (manual.every((x) => x === null)) cls = main ? 'no_split_track' : 'no_split_no_track';
    else if (manual.every((x) => x === null || x.size === 0)) cls = 'buyout';
    else if (!main) cls = 'no_track';
    else {
      const gaps = dates.map((d, i) => {
        const mn = manual[i];
        const tr = trackShares(main.isrc, d);
        return mn && mn.size > 0 && tr ? gap(mn, tr) : mn === null ? ZERO : null;
      });
      cls = gaps.some((g) => g === null) ? 'different' : gaps.every((g) => (g as Decimal).lte(0.1)) ? 'exact' : gaps.every((g) => (g as Decimal).lte(2)) ? 'rounding' : 'different';
    }
    classOf.set(songId, { cls, main });
  }

  // the money per pseudonym: before (as the source gives it now) and after (the target scheme)
  type Acc = { before: Decimal; after: Decimal; beforeQ3: Decimal; afterQ3: Decimal };
  const money = new Map<string, Acc>();
  const add = (key: string, side: 'before' | 'after', period: string, amount: Decimal) => {
    const a = money.get(key) ?? { before: ZERO, after: ZERO, beforeQ3: ZERO, afterQ3: ZERO };
    a[side] = a[side].add(amount);
    if (period === '2026-Q3') a[`${side}Q3`] = a[`${side}Q3`].add(amount);
    money.set(key, a);
  };
  const artistOfSong = (songId: string, ownerId: string) => {
    const st = songArtistOf(linked.get(songId) ?? [], ownerId, (i) => onIsrc.get(i) ?? [], (id) => index.get(id), resolveOwner);
    return st.kind === 'artist' ? st.artistId : null;
  };
  const byShares = (side: 'before' | 'after', period: string, payable: Decimal, rows: Map<string, Decimal>, date: string) => {
    for (const [artistId, share] of rows) {
      const owner = ownerOfArtist(artistId);
      if (owner) add(artistId, side, period, payable.mul(share).div(100).mul(pct(owner, date)).div(100));
    }
  };
  let toLabelQ3 = ZERO;
  const outcomes = new Map<string, { lines: number; payable: Decimal }>();
  let toLabelAll = ZERO;
  for (const l of lines) {
    const date = monthStart(quarterEndMonth(l.period));
    const payable = new Decimal(l.payablePico.toString()).div(PICO);
    const holder = songOwner.get(l.songId) ?? writerOwner.get(l.songwriterId) ?? null;
    const manual = manualShares(l.songId, date);
    const plain = (side: 'before' | 'after') => {
      if (!holder) return;
      add(artistOfSong(l.songId, holder) ?? `own:${holder}`, side, l.period, payable.mul(pct(holder, date)).div(100));
    };
    if (manual) byShares('before', l.period, payable, manual, date);
    else plain('before');
    if (!registrars.has(l.songwriterId)) {
      if (manual) byShares('after', l.period, payable, manual, date);
      else plain('after');
      continue;
    }
    const c = classOf.get(l.songId);
    const follows = c && c.main && (c.cls === 'exact' || c.cls === 'rounding' || c.cls === 'no_split_track');
    if (!follows) {
      if (manual) byShares('after', l.period, payable, manual, date); // buyout, manual exception: as it is
      else if (holder) {
        toLabelAll = toLabelAll.add(payable.mul(pct(holder, date)).div(100));
        if (l.period === '2026-Q3') toLabelQ3 = toLabelQ3.add(payable.mul(pct(holder, date)).div(100));
      }
      continue;
    }
    const rows = trackShares((c.main as { isrc: string }).isrc, date);
    if (rows) byShares('after', l.period, payable, rows, date);
    // what the track gives this line: no split at the date, a split without artist rows, artists without an owner
    const withOwner = rows ? [...rows].filter(([a]) => ownerOfArtist(a)).reduce((x, [, sh]) => x.add(sh), ZERO) : ZERO;
    const outcome = !rows ? 'нет мастер-сплита на дату отчёта' : rows.size === 0 ? 'мастер-сплит без артистов (100 % лейбл или только MC)' : withOwner.isZero() ? 'артисты сплита без владельца' : withOwner.lt(99.99) ? 'часть артистов без владельца' : 'делится между артистами';
    const o = outcomes.get(`${c.cls}: ${outcome}`) ?? { lines: 0, payable: ZERO };
    outcomes.set(`${c.cls}: ${outcome}`, { lines: o.lines + 1, payable: o.payable.add(payable) });
  }

  // check of the simplified «before» against the calculation
  const real = new Map<string, Decimal>();
  for (const p of calc.publishing) {
    if (!p.ownerId) continue;
    const key = p.artistId ?? `own:${p.ownerId}`;
    real.set(key, (real.get(key) ?? ZERO).add(p.authorAmount));
  }
  let worst = ZERO;
  for (const key of new Set([...real.keys(), ...money.keys()])) worst = Decimal.max(worst, (real.get(key) ?? ZERO).sub(money.get(key)?.before ?? ZERO).abs());

  const name = (key: string) => (key.startsWith('own:') ? `(без псевдонима) ${ownerName.get(key.slice(4)) ?? ''}` : nick(key));
  const rows = [...money.entries()]
    .map(([key, a]) => ({ key, name: name(key), ...a, delta: a.after.sub(a.before), deltaQ3: a.afterQ3.sub(a.beforeQ3) }))
    .sort((a, b) => b.delta.abs().cmp(a.delta.abs()));
  const n = (d: Decimal) => d.toFixed(2).replace('.', ',');
  mkdirSync(out, { recursive: true });
  writeFileSync(
    join(out, 'by-artist.csv'),
    '﻿Артист;До, все кварталы;После, все кварталы;Разница;До, Q3 2026;После, Q3 2026;Разница Q3\n' +
      rows.map((r) => [r.name, n(r.before), n(r.after), n(r.delta), n(r.beforeQ3), n(r.afterQ3), n(r.deltaQ3)].join(';')).join('\n') +
      '\n',
  );
  const usd = (pico: bigint) => new Decimal(pico.toString()).div(PICO);
  writeFileSync(
    join(out, 'registrar-songs.csv'),
    '﻿Песня;Класс;Основной ISRC;Как найден;Релиз;Все кварталы;Q3 2026\n' +
      [...songs.entries()]
        .map(([id, s]) => ({ s, c: classOf.get(id) }))
        .sort((a, b) => (b.s.payable > a.s.payable ? 1 : -1))
        .map(({ s, c }) => [s.title, c?.cls ?? '', c?.main?.isrc ?? '', c?.main?.via ?? '', (c?.main && released.get(c.main.isrc)) ?? '', n(usd(s.payable)), n(usd(s.q3))].join(';'))
        .join('\n') +
      '\n',
  );
  const classes = new Map<string, { songs: number; all: bigint; q3: bigint }>();
  for (const [id, s] of songs) {
    const k = `${classOf.get(id)?.cls ?? '?'}${classOf.get(id)?.main?.via === 'title' ? ' (ISRC по названию)' : ''}`;
    const a = classes.get(k) ?? { songs: 0, all: 0n, q3: 0n };
    classes.set(k, { songs: a.songs + 1, all: a.all + s.payable, q3: a.q3 + s.q3 });
  }
  console.log(`the simplified «before» against calculate(): the largest gap per pseudonym ${worst.toFixed(6)}`);
  console.log(`songs of the registrars: ${songs.size}`);
  for (const [k, a] of [...classes].sort()) console.log(`  ${k}: ${a.songs} songs, payable ${usd(a.all).toFixed(2)} (Q3 ${usd(a.q3).toFixed(2)})`);
  console.log(`registrars' own author amount that becomes the label's: ${toLabelAll.toFixed(2)} (Q3 ${toLabelQ3.toFixed(2)})`);
  for (const [k, o] of [...outcomes].sort()) console.log(`  track → ${k}: ${o.lines} lines, payable ${o.payable.toFixed(2)}`);
  const sum = (pick: (r: (typeof rows)[number]) => Decimal) => rows.reduce((a, r) => a.add(pick(r)), ZERO).toFixed(2);
  console.log(`artists: before ${sum((r) => r.before)} → after ${sum((r) => r.after)}; Q3 ${sum((r) => r.beforeQ3)} → ${sum((r) => r.afterQ3)}`);
  console.log(`positions that change by more than 1 $: ${rows.filter((r) => r.delta.abs().gt(1)).length}`);
  for (const r of rows.slice(0, 25)) console.log(`  ${r.name}: ${r.before.toFixed(2)} → ${r.after.toFixed(2)} (${r.delta.gt(0) ? '+' : ''}${r.delta.toFixed(2)}; Q3 ${r.deltaQ3.gt(0) ? '+' : ''}${r.deltaQ3.toFixed(2)})`);
  // the authors: which pseudonym their lines can land on
  const perOwner = new Map<string, Set<string>>();
  for (const [id, a] of index) if (id === a.id && a.ownerId) perOwner.set(resolveOwner(a.ownerId), new Set([...(perOwner.get(resolveOwner(a.ownerId)) ?? []), id]));
  const authors = links.filter((l) => !registrars.has(l.songwriterId)).map((l) => perOwner.get(resolveOwner(l.ownerId))?.size ?? 0);
  console.log(`authors linked: ${authors.length}; one pseudonym ${authors.filter((x) => x === 1).length}, several ${authors.filter((x) => x > 1).length}, none ${authors.filter((x) => x === 0).length}`);
  // the input of `apply-track-source.ts` (stage 3): what the careful variant writes
  const exact = [...songs.entries()].flatMap(([songId, x]) => {
    const c = classOf.get(songId);
    return c?.cls === 'exact' && c.main ? [{ songId, title: x.title, isrc: c.main.isrc }] : [];
  });
  const exactIds = new Set(exact.map((x) => x.songId));
  const earliest = (list: string[]) => [...list].sort((a, b) => (released.get(a) ?? '9999').localeCompare(released.get(b) ?? '9999') || a.localeCompare(b))[0] as string;
  const several = [...linked.entries()].filter(([songId, list]) => list.length > 1 && !exactIds.has(songId)).map(([songId, list]) => ({ songId, keep: earliest(list), of: list.length }));
  const pseudonymOf = links.flatMap((l) => {
    const own = perOwner.get(resolveOwner(l.ownerId));
    return !registrars.has(l.songwriterId) && !l.artistId && own?.size === 1 ? [{ songwriterId: l.songwriterId, ownerId: resolveOwner(l.ownerId), artistId: [...own][0] as string }] : [];
  });
  const registrarLinks = links.filter((l) => registrars.has(l.songwriterId)).map((l) => ({ songwriterId: l.songwriterId, ownerId: resolveOwner(l.ownerId) }));
  writeFileSync(join(out, 'plan.json'), JSON.stringify({ registrars: registrarLinks, exact, several, authors: pseudonymOf }, null, 1));
  console.log(`plan.json: registrars ${registrarLinks.length}, songs to their track ${exact.length}, songs to one ISRC ${several.length}, authors to a pseudonym ${pseudonymOf.length}`);
} finally {
  await stack.close();
}
