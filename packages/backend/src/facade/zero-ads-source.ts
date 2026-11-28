import { readFileSync, statSync } from 'node:fs';
import { ConflictError } from '../shared/errors';
import { normalizeIsrc } from '../shared/identifiers';
import { Decimal } from '../shared/money';
import { distribute } from './layers/exact';
import type { AdsRepository, ExpenseRow } from '../modules/ads';
import type { LabelsService } from '../modules/labels';
import type { LinksService } from '../modules/links';
import type { OwnersService } from '../modules/owners';
import type { SplitsService } from '../modules/splits';

// D-309 (development): the advertising of zero-erp read from the owner's downloads instead of the Main records of the
// ads module, from the video month `ZERO_PROMO_FROM` (default 2025-12) on. `ZERO_PROMO_FILE` = one or more (comma)
// downloads of `scripts/zero-sync/fetch-promo.ts`; `ZERO_RECOUP_FILE` = one or more downloads of
// `scripts/zero-sync/fetch-recoup.ts` (the advertising rows of the finance journal of zero-erp with `recoupable`).
//
// A video → an ISRC (its own, else the one track of the catalog of the ERP its title, version and artist name point to,
// or several tracks whose split of the month is the same) → the split of the video month of the splits module (the
// zero-erp splits of D-303 when they are on), its artists only (no MC row, no zero share, no row of a label owner),
// shares normalised → one record per pseudonym × ISRC × month with the recovery percent of that pseudonym: the share
// of its advertising rows of zero-erp that are `recoupable`, of the report month of Main = the video month − 1 (else
// the nearest month of the pseudonym, earlier first; else 100). A video whose track has no split, or a split without
// an artist, is one record without a pseudonym (the label bears it); a video without a track is left out and counted.
// The Main records of the payer labels the downloads cover are hidden from the same video month on (Main writes the
// spend month in the comment, = video month + 1). Every reader of the ads module sees the result; the zero records
// are read-only here (`409 ads_from_zero`).

export const ZERO_PROMO_SOURCE = 'zero:promo';
/** The labels of zero-erp a download names in its `label` (the x-label-id it was taken under). */
export const ZERO_LABEL_NAMES: Readonly<Record<string, string>> = {
  '00000000-0000-0000-0000-000000000002': '0to8',
  '7487ffb2-cd24-4c90-a6ab-50c55c125552': 'Echo8',
};

export interface PromoRow {
  id: string | number;
  rate?: string | null;
  currency?: string | null;
  promo_date?: string | null;
  spotify_isrc?: string | null;
  track_title_canonical?: string | null;
  raw_track_title?: string | null;
  spotify_track_title?: string | null;
  raw_artist_name?: string | null;
  spotify_artist_name?: string | null;
  label?: string | null;
  duplicate?: string | boolean | null;
  unavailable?: string | boolean | null;
}
export interface PromoFile {
  fetchedAt?: string;
  /** The x-label-id of the download: a label id of zero-erp or `__all__`. */
  label?: string;
  rows: PromoRow[];
}
export interface RecoupRow {
  participantId: string | null;
  periodMonth: string | null;
  amount: string;
  currency?: string | null;
  recoupable: boolean;
}

// ───────────────────────────── titles ─────────────────────────────

const VERSIONS = ['super slowed', 'ultra slowed', 'over slowed', 'slowed reverb', 'slowed', 'super sped up', 'ultra sped up', 'sped up', 'speed up',
  'extended', 'instrumental', 'reverb', 'nightcore', 'tiktok version', 'versions', 'version'];
const VERSION_RE = new RegExp(`\\b(${VERSIONS.join('|')})\\b`, 'g');

/** Lower case, no accents, letters and digits only, single spaces. */
export function normText(s: string | null | undefined): string {
  return (s ?? '')
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^0-9a-zа-яё]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

/** The title without its version words and the sorted version words: `HEAVENLY JUMPSTYLE (Super Slowed)` → base + `super slowed`. */
export function splitTitle(title: string | null | undefined): { base: string; version: string } {
  const n = normText(title);
  const found = [...new Set(n.match(VERSION_RE) ?? [])].sort();
  return { base: n.replace(VERSION_RE, ' ').trim().replace(/\s+/g, ' '), version: found.join('|') };
}

/** The names of a credit line: `heapper, DJ JUAN & Mc X feat. Y` → each name normalised. */
export function creditNames(s: string | null | undefined): Set<string> {
  return new Set(
    (s ?? '')
      .split(/\s*(?:,|&|\/|\bx\b|\bfeat\.?|\bft\.?|\bwith\b)\s*/i)
      .map(normText)
      .filter((x) => x !== ''),
  );
}

export interface PromoCatalog {
  /** base title → ISRCs */
  byBase: Map<string, Set<string>>;
  /** ISRC → `base|version` keys */
  keys: Map<string, Set<string>>;
  /** ISRC → the names of its artists (every version of its split) */
  names: Map<string, Set<string>>;
}

export function buildCatalog(titles: readonly { isrc: string; title: string }[], names: readonly { isrc: string; name: string }[]): PromoCatalog {
  const cat: PromoCatalog = { byBase: new Map(), keys: new Map(), names: new Map() };
  for (const t of titles) {
    const { base, version } = splitTitle(t.title);
    if (!base) continue;
    cat.byBase.set(base, (cat.byBase.get(base) ?? new Set()).add(t.isrc));
    cat.keys.set(t.isrc, (cat.keys.get(t.isrc) ?? new Set()).add(`${base}|${version}`));
  }
  for (const n of names) {
    const k = normText(n.name);
    if (k) cat.names.set(n.isrc, (cat.names.get(n.isrc) ?? new Set()).add(k));
  }
  return cat;
}

// ───────────────────────────── the rows ─────────────────────────────

/** Weights of a split at a month: undefined = no split; [] = a split without an artist. */
export type WeightsAt = (isrc: string, month: string) => { artistId: string; weight: Decimal }[] | undefined;

export type MatchKind = 'isrc' | 'exact' | 'same_split' | 'exact_no_artist_check' | 'same_split_no_artist_check';
export type MissKind = 'no_title' | 'not_found' | 'found_no_split' | 'ambiguous';

const allocationKey = (w: { artistId: string; weight: Decimal }[]): string => {
  const total = w.reduce((a, x) => a.add(x.weight), new Decimal(0));
  return w
    .map((x) => `${x.artistId}:${x.weight.div(total).toDecimalPlaces(6).toFixed()}`)
    .sort()
    .join(',');
};

/** The track of a video without an ISRC: the title, then the artist, then the version; several tracks only if their split agrees. */
export function matchTrack(title: string, artist: string, month: string, cat: PromoCatalog, weightsAt: WeightsAt): { isrc: string; kind: MatchKind } | { miss: MissKind } {
  const { base, version } = splitTitle(title);
  if (!base) return { miss: 'no_title' };
  let c = [...(cat.byBase.get(base) ?? [])];
  if (c.length === 0) return { miss: 'not_found' };
  const an = creditNames(artist);
  const ca = an.size > 0 ? c.filter((i) => [...(cat.names.get(i) ?? [])].some((n) => an.has(n))) : [];
  if (ca.length > 0) c = ca;
  const cv = c.filter((i) => cat.keys.get(i)?.has(`${base}|${version}`));
  if (cv.length > 0) c = cv;
  const al = new Map<string, string>();
  for (const i of c) {
    const w = weightsAt(i, month);
    if (w && w.length > 0) al.set(i, allocationKey(w));
  }
  if (al.size === 0) return { miss: 'found_no_split' };
  if (new Set(al.values()).size > 1) return { miss: 'ambiguous' };
  const isrc = [...al.keys()].sort()[0] as string;
  const kind = (al.size === 1 ? 'exact' : 'same_split') + (ca.length > 0 ? '' : '_no_artist_check');
  return { isrc, kind: kind as MatchKind };
}

/** The recovery percent of a pseudonym for a video month, from the advertising rows of zero-erp (per report month). */
export function recoveryIndex(rows: readonly RecoupRow[], artistOf: (participantId: string) => string | undefined) {
  const by = new Map<string, Map<string, { all: Decimal; on: Decimal }>>();
  for (const r of rows) {
    if (!r.participantId || !r.periodMonth || (r.currency && r.currency !== 'USD')) continue;
    const a = artistOf(r.participantId);
    if (!a) continue;
    const m = r.periodMonth.slice(0, 7);
    const months = by.get(a) ?? new Map<string, { all: Decimal; on: Decimal }>();
    const cell = months.get(m) ?? { all: new Decimal(0), on: new Decimal(0) };
    const amount = new Decimal(r.amount);
    cell.all = cell.all.add(amount);
    if (r.recoupable) cell.on = cell.on.add(amount);
    months.set(m, cell);
    by.set(a, months);
  }
  return (artistId: string, videoMonth: string): string => {
    const months = by.get(artistId);
    if (!months) return '100';
    const report = shiftMonth(videoMonth, -1);
    const sorted = [...months.keys()].filter((m) => months.get(m)?.all.gt(0)).sort();
    const pick = months.get(report)?.all.gt(0) ? report : ([...sorted].reverse().find((m) => m < report) ?? sorted.find((m) => m > report));
    const cell = pick ? months.get(pick) : undefined;
    if (!cell) return '100';
    return cell.on.mul(100).div(cell.all).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed();
  };
}

export function shiftMonth(month: string, k: number): string {
  const [y, m] = month.split('-').map((x) => Number.parseInt(x, 10)) as [number, number];
  const t = y * 12 + (m - 1) + k;
  // months are whole numbers: the division by 12 of a multiple of 12 is exact
  return `${(t - (t % 12)) / 12}-${String((t % 12) + 1).padStart(2, '0')}`;
}

const truthy = (v: unknown): boolean => v === true || v === 'true';

/** The label name of a video: the download's label, else its own column («-» / empty = 0to8). */
export function labelNameOf(file: Pick<PromoFile, 'label'>, row: PromoRow): string {
  const named = file.label ? ZERO_LABEL_NAMES[file.label] : undefined;
  if (named) return named;
  const own = (row.label ?? '').trim();
  return own === '' || own === '-' ? '0to8' : own;
}

export interface ZeroAdStats {
  videos: number;
  skipped: Record<string, number>;
  /** USD by how the track was found, and by what is left out. */
  usd: Record<string, string>;
  records: number;
  hiddenMain: number;
}

export interface ZeroAdMiss {
  reason: string;
  label: string;
  month: string;
  artist: string;
  title: string;
  usd: Decimal;
  videos: number;
}

export interface ZeroAdDeps {
  from: string;
  labelIdOf: (labelName: string) => string | undefined;
  weightsAt: WeightsAt;
  catalog: PromoCatalog;
  recovery: (artistId: string, videoMonth: string) => string;
  createdAt: string;
}

/** The records of the downloads (pure): one per payer label × ISRC × video month × pseudonym. */
export function zeroAdRows(files: readonly PromoFile[], deps: ZeroAdDeps): { rows: ExpenseRow[]; stats: ZeroAdStats; misses: ZeroAdMiss[]; labels: Set<string> } {
  const skipped: Record<string, number> = {};
  const usd = new Map<string, Decimal>();
  const add = (k: string, v: Decimal) => usd.set(k, (usd.get(k) ?? new Decimal(0)).add(v));
  const groups = new Map<string, { labelId: string; isrc: string; month: string; amount: Decimal; videos: number; kinds: Set<string> }>();
  const misses = new Map<string, ZeroAdMiss>();
  const seen = new Set<string>();
  const labels = new Set<string>();
  let videos = 0;
  for (const file of files) {
    for (const r of file.rows) {
      const id = String(r.id);
      const skip = (why: string) => (skipped[why] = (skipped[why] ?? 0) + 1);
      if (seen.has(id)) {
        skip('repeated_id');
        continue;
      }
      seen.add(id);
      if (truthy(r.duplicate)) {
        skip('duplicate');
        continue;
      }
      if (truthy(r.unavailable)) {
        skip('unavailable');
        continue;
      }
      if ((r.currency ?? '') !== 'USD') {
        skip('not_usd');
        continue;
      }
      if (!r.rate || !/^\d+(\.\d+)?$/.test(r.rate.trim()) || new Decimal(r.rate.trim()).lte(0)) {
        skip('no_rate');
        continue;
      }
      if (!r.promo_date || !/^\d{4}-\d{2}/.test(r.promo_date)) {
        skip('no_date');
        continue;
      }
      const month = r.promo_date.slice(0, 7);
      if (month < deps.from) {
        skip('before_window');
        continue;
      }
      const labelName = labelNameOf(file, r);
      const labelId = deps.labelIdOf(labelName);
      if (!labelId) {
        skip(`no_own_label:${labelName}`);
        continue;
      }
      labels.add(labelId);
      videos++;
      const amount = new Decimal(r.rate.trim());
      const title = r.track_title_canonical || r.raw_track_title || r.spotify_track_title || '';
      const artist = r.raw_artist_name || r.spotify_artist_name || '';
      let isrc: string | null = null;
      let kind: string;
      const own = (r.spotify_isrc ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
      if (own) {
        try {
          isrc = normalizeIsrc(own);
          kind = 'isrc';
        } catch {
          kind = 'bad_isrc';
        }
      } else {
        const m = matchTrack(title, artist, month, deps.catalog, deps.weightsAt);
        if ('miss' in m) kind = m.miss;
        else {
          isrc = m.isrc;
          kind = m.kind;
        }
      }
      if (!isrc) {
        add(`left_out:${kind}`, amount);
        const key = `${kind}|${labelName}|${month}|${normText(artist)}|${normText(title)}`;
        const miss = misses.get(key) ?? { reason: kind, label: labelName, month, artist, title, usd: new Decimal(0), videos: 0 };
        miss.usd = miss.usd.add(amount);
        miss.videos++;
        misses.set(key, miss);
        continue;
      }
      add(`track:${kind}`, amount);
      const gk = `${labelId}|${isrc}|${month}`;
      const g = groups.get(gk) ?? { labelId, isrc, month, amount: new Decimal(0), videos: 0, kinds: new Set<string>() };
      g.amount = g.amount.add(amount);
      g.videos++;
      g.kinds.add(kind);
      groups.set(gk, g);
    }
  }

  const rows: ExpenseRow[] = [];
  const toCents = (d: Decimal) => d.mul(100).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber();
  const record = (g: { labelId: string; isrc: string; month: string; videos: number; kinds: Set<string> }, artistId: string | null, cents: number, recovery: string, note: string): ExpenseRow => {
    const id = `${ZERO_PROMO_SOURCE}:${g.labelId}:${g.isrc}:${g.month}:${artistId ?? '-'}`;
    return {
      id,
      isrc: g.isrc,
      month: `${g.month}-01`,
      amountCents: cents,
      recoveryPercent: recovery,
      scope: 'any',
      artistId,
      externalRef: id,
      source: ZERO_PROMO_SOURCE,
      migration: false,
      comment: `zero-erp promo: ${g.videos} video(s) of ${g.month}, track by ${[...g.kinds].sort().join('+')}${note}`,
      createdAt: deps.createdAt,
      deactivatedAt: null,
      deactivatedReason: null,
      labelId: g.labelId,
      bearerSublabelId: null,
    };
  };
  for (const g of [...groups.values()].sort((a, b) => a.month.localeCompare(b.month) || a.isrc.localeCompare(b.isrc) || a.labelId.localeCompare(b.labelId))) {
    const w = deps.weightsAt(g.isrc, g.month);
    if (!w || w.length === 0) {
      const cents = toCents(g.amount);
      add(w ? 'on_label:no_artist' : 'on_label:no_split', g.amount);
      if (cents > 0) rows.push(record(g, null, cents, '100', w ? ', no artist in the split' : ', no split'));
      continue;
    }
    const parts = distribute(g.amount, w.map((x) => ({ key: x.artistId, weight: x.weight })));
    w.forEach((x, i) => {
      const cents = toCents(parts[i] as Decimal);
      if (cents > 0) rows.push(record(g, x.artistId, cents, deps.recovery(x.artistId, g.month), ''));
    });
    add('on_artists', g.amount);
  }
  const stats: ZeroAdStats = {
    videos,
    skipped,
    usd: Object.fromEntries([...usd].sort((a, b) => a[0].localeCompare(b[0])).map(([k, v]) => [k, v.toFixed(2)])),
    records: rows.length,
    hiddenMain: 0,
  };
  return { rows, stats, misses: [...misses.values()].sort((a, b) => b.usd.comparedTo(a.usd)), labels };
}

/** A Main record of the window: its spend month (the comment of the loader) is the video month + 1, else its report month + 1 is. */
export function isMainInWindow(r: Pick<ExpenseRow, 'source' | 'comment' | 'month'>, from: string): boolean {
  if (!r.source.startsWith('mvp:main')) return false;
  const spend = /spend (\d{4}-\d{2})/.exec(r.comment)?.[1];
  const video = spend ? shiftMonth(spend, -1) : shiftMonth(r.month.slice(0, 7), 1);
  return video >= from;
}

// ───────────────────────────── the wrapper ─────────────────────────────

export interface ZeroAdsData {
  rows: ExpenseRow[];
  byId: Map<string, ExpenseRow>;
  /** The payer labels the downloads cover: their Main records of the window are hidden. */
  labels: Set<string>;
  stats: ZeroAdStats;
  misses: ZeroAdMiss[];
}

export interface ZeroAdsModules {
  owners: OwnersService;
  links: LinksService;
  labels: LabelsService;
  splits: SplitsService;
}

const files = (list: string): string[] => list.split(',').map((s) => s.trim()).filter(Boolean);

/** Reads the downloads and the modules and builds the records (one consistent read of the modules by the caller). */
export async function loadZeroAds(promoFiles: readonly string[], recoupFiles: readonly string[], from: string, m: ZeroAdsModules): Promise<ZeroAdsData> {
  const promo = promoFiles.map((f) => JSON.parse(readFileSync(f, 'utf8')) as PromoFile);
  const recoup = recoupFiles.flatMap((f) => (JSON.parse(readFileSync(f, 'utf8')) as { rows: RecoupRow[] }).rows);
  const [index, owners, labels, map, splitIndex, splits, tracks] = await Promise.all([
    m.owners.artistIndex(),
    m.owners.listOwners(),
    m.labels.listLabels(),
    m.links.zeroParticipants(),
    m.splits.index(),
    m.splits.listSplits(),
    m.owners.listTracks(),
  ]);
  // a stored ISRC of an odd shape (a test row) is left out of the meta read, which refuses it
  const isrcs = [...new Set([...splits.map((s) => s.isrc), ...tracks.flatMap((t) => (t.isrc ? [t.isrc] : []))])].filter((i) => /^[A-Z]{2}[A-Z0-9]{3}\d{7}$/.test(i));
  const meta = isrcs.length > 0 ? await m.owners.trackMeta.of(isrcs) : [];
  const labelOwners = new Set(owners.filter((o) => o.kind === 'label').map((o) => o.id));
  const canon = (id: string) => index.get(id);
  const weightsAt: WeightsAt = (isrc, month) => {
    const sp = splitIndex.at(isrc, `${month}-01`);
    if (!sp) return undefined;
    const w = new Map<string, Decimal>();
    for (const sh of sp.shares) {
      if (sh.percent.isZero() || sh.isMc === true) continue;
      const a = canon(sh.artistId);
      if (a?.ownerId && labelOwners.has(a.ownerId)) continue;
      const id = a?.id ?? sh.artistId;
      w.set(id, (w.get(id) ?? new Decimal(0)).add(sh.percent));
    }
    return [...w].map(([artistId, weight]) => ({ artistId, weight }));
  };
  const titles = [
    ...tracks.flatMap((t) => (t.isrc ? [{ isrc: t.isrc, title: t.title }] : [])),
    ...meta.flatMap((x) => (x.title ? [{ isrc: x.isrc, title: x.title }, ...(x.version && !x.title.toLowerCase().includes(x.version.toLowerCase()) ? [{ isrc: x.isrc, title: `${x.title} ${x.version}` }] : [])] : [])),
  ];
  const names = splits.flatMap((s) => s.shares.map((sh) => ({ isrc: s.isrc, name: canon(sh.artistId)?.pseudonym ?? '' })));
  const participant = new Map(map.map((r) => [r.zeroParticipantId, canon(r.artistId)?.id ?? r.artistId]));
  const ownLabel = new Map(labels.map((l) => [l.name, l.id]));
  const out = zeroAdRows(promo, {
    from,
    labelIdOf: (name) => ownLabel.get(name),
    weightsAt,
    catalog: buildCatalog(titles, names),
    recovery: recoveryIndex(recoup, (id) => participant.get(id)),
    createdAt: promo.map((p) => p.fetchedAt ?? '').sort().at(-1) || new Date(0).toISOString(),
  });
  return { rows: out.rows, byId: new Map(out.rows.map((r) => [r.id, r])), labels: out.labels, stats: out.stats, misses: out.misses };
}

const cache = new Map<string, { stamp: string; data: Promise<ZeroAdsData> }>();

/** The files of the environment, or undefined when the source is off. */
export function zeroAdsConfig(env: NodeJS.ProcessEnv, resolvePath: (p: string) => string): { promo: string[]; recoup: string[]; from: string } | undefined {
  const promo = files(env.ZERO_PROMO_FILE ?? '').map(resolvePath);
  if (promo.length === 0) return undefined;
  const from = (env.ZERO_PROMO_FROM ?? '2025-12').trim();
  if (!/^\d{4}-\d{2}$/.test(from)) throw new Error(`ZERO_PROMO_FROM "${from}" is not YYYY-MM`);
  return { promo, recoup: files(env.ZERO_RECOUP_FILE ?? '').map(resolvePath), from };
}

/** Wraps the reads of the ads module with the downloads (one load per organization and version of the files). */
export function zeroAdsWrap(cfg: { promo: string[]; recoup: string[]; from: string }, orgId: string, m: () => ZeroAdsModules) {
  return (base: AdsRepository): AdsRepository => {
    const data = (): Promise<ZeroAdsData> => {
      const all = [...cfg.promo, ...cfg.recoup];
      const stamp = `${cfg.from}|${all.map((f) => `${f}@${statSync(f).mtimeMs}`).join(',')}`;
      const key = `${orgId}|${all.join(',')}`;
      const hit = cache.get(key);
      if (hit && hit.stamp === stamp) return hit.data;
      const fresh = {
        stamp,
        data: loadZeroAds(cfg.promo, cfg.recoup, cfg.from, m()).then((d) => {
          console.log(`[zero-ads] ${cfg.promo.join(', ')}: ${JSON.stringify(d.stats)}`);
          return d;
        }),
      };
      fresh.data.catch(() => cache.delete(key));
      cache.set(key, fresh);
      return fresh.data;
    };
    const hidden = (z: ZeroAdsData, r: ExpenseRow) => r.labelId !== null && z.labels.has(r.labelId) && isMainInWindow(r, cfg.from);
    const matches = (r: ExpenseRow, f: Parameters<AdsRepository['list']>[0] = {}) =>
      (!f.isrc || r.isrc === f.isrc) &&
      (!f.artistIds || (r.artistId !== null && f.artistIds.includes(r.artistId))) &&
      (!f.from || r.month >= f.from) &&
      (!f.to || r.month <= f.to) &&
      (f.labelId === undefined || r.labelId === f.labelId) &&
      (f.active === undefined || f.active === (r.deactivatedAt === null));
    const byOrder = (a: ExpenseRow, b: ExpenseRow) => b.month.localeCompare(a.month) || b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id);
    const refuse = (): never => {
      throw new ConflictError('This advertising comes from zero-erp; change it there', 'ads_from_zero');
    };
    const guard = async (id: string) => {
      const z = await data();
      if (z.byId.has(id)) refuse();
      const own = await base.get(id);
      if (own && hidden(z, own)) refuse();
    };
    return {
      ...base,
      get: async (id) => {
        const z = await data();
        if (z.byId.has(id)) return z.byId.get(id);
        const own = await base.get(id);
        return own && hidden(z, own) ? undefined : own;
      },
      list: async (f = {}) => {
        const z = await data();
        const own = (await base.list(f)).filter((r) => !hidden(z, r));
        return [...own, ...z.rows.filter((r) => matches(r, f))].sort(byOrder);
      },
      all: async () => {
        const z = await data();
        return [...(await base.all()).filter((r) => !hidden(z, r)), ...z.rows];
      },
      update: async (id, set) => {
        await guard(id);
        return base.update(id, set);
      },
      assignLabel: async (id, labelId) => {
        await guard(id);
        return base.assignLabel(id, labelId);
      },
    };
  };
}

/** The data of the wrapper, for the report script (the same load, the same cache). */
export async function zeroAdsData(cfg: { promo: string[]; recoup: string[]; from: string }, m: ZeroAdsModules): Promise<ZeroAdsData> {
  return loadZeroAds(cfg.promo, cfg.recoup, cfg.from, m);
}
