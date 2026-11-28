import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  buildCatalog,
  creditNames,
  isMainInWindow,
  matchTrack,
  recoveryIndex,
  splitTitle,
  zeroAdRows,
  zeroAdsConfig,
  zeroAdsWrap,
  type PromoFile,
  type WeightsAt,
  type ZeroAdsModules,
} from '../src/facade/zero-ads-source';
import type { AdsRepository, ExpenseRow } from '../src/modules/ads';
import { Decimal } from '../src/shared/money';

// D-309: the zero-erp promo as advertising of the ads module. Pure functions and the wrapper over a fake repository;
// no database is opened.

const A = 'artist-a';
const B = 'artist-b';
const SPLITS: Record<string, { artistId: string; weight: Decimal }[]> = {
  QZAAA2500001: [
    { artistId: A, weight: new Decimal(25) },
    { artistId: B, weight: new Decimal(25) },
  ],
  QZAAA2500002: [{ artistId: A, weight: new Decimal(50) }],
  QZAAA2500003: [{ artistId: A, weight: new Decimal(50) }],
  QZAAA2500004: [],
};
const weightsAt: WeightsAt = (isrc) => SPLITS[isrc];
const CATALOG = buildCatalog(
  [
    { isrc: 'QZAAA2500002', title: 'ACIDO III' },
    { isrc: 'QZAAA2500003', title: 'ACIDO III - Super Slowed' },
    { isrc: 'QZAAA2500001', title: 'Heavenly Jumpstyle' },
    { isrc: 'QZAAA2500004', title: 'Jabik' },
    { isrc: 'QZAAA2500001', title: 'Jabik' },
  ],
  [
    { isrc: 'QZAAA2500002', name: 'UdieNnx' },
    { isrc: 'QZAAA2500003', name: 'UdieNnx' },
    { isrc: 'QZAAA2500001', name: 'TWXNY' },
  ],
);

describe('titles and names', () => {
  it('takes the version words off the title, accents and case aside', () => {
    expect(splitTitle('ÁCIDO III (Super Slowed)')).toEqual({ base: 'acido iii', version: 'super slowed' });
    expect(splitTitle('HEAVENLY JUMPSTYLE - Extended')).toEqual({ base: 'heavenly jumpstyle', version: 'extended' });
    expect([...creditNames('heapper, DJ JUAN & Mc Luizinho feat. Yung x Rio')]).toEqual(['heapper', 'dj juan', 'mc luizinho', 'yung', 'rio']);
  });
});

describe('the track of a video without an ISRC', () => {
  it('finds the version of the artist, and several versions only when their split is the same', () => {
    expect(matchTrack('ACIDO III (Super Slowed)', 'UdieNnx', '2026-01', CATALOG, weightsAt)).toEqual({ isrc: 'QZAAA2500003', kind: 'exact' });
    expect(matchTrack('ACIDO III (Sped Up)', 'UdieNnx', '2026-01', CATALOG, weightsAt)).toEqual({ isrc: 'QZAAA2500002', kind: 'same_split' });
    expect(matchTrack('Heavenly Jumpstyle', 'Pulse Geist', '2026-01', CATALOG, weightsAt)).toEqual({ isrc: 'QZAAA2500001', kind: 'exact_no_artist_check' });
    expect(matchTrack('Unknown song', 'X', '2026-01', CATALOG, weightsAt)).toEqual({ miss: 'not_found' });
    expect(matchTrack('', 'X', '2026-01', CATALOG, weightsAt)).toEqual({ miss: 'no_title' });
  });

  it('refuses two tracks of one title with different splits, and a track without an artist in its split', () => {
    const two = buildCatalog([{ isrc: 'QZAAA2500001', title: 'Same' }, { isrc: 'QZAAA2500002', title: 'Same' }], []);
    expect(matchTrack('Same', '', '2026-01', two, weightsAt)).toEqual({ miss: 'ambiguous' });
    const none = buildCatalog([{ isrc: 'QZAAA2500004', title: 'Lonely' }], []);
    expect(matchTrack('Lonely', '', '2026-01', none, weightsAt)).toEqual({ miss: 'found_no_split' });
  });
});

describe('the recovery percent of a pseudonym', () => {
  const rec = recoveryIndex(
    [
      { participantId: 'pa', periodMonth: '2026-01-01', amount: '300', recoupable: true },
      { participantId: 'pa', periodMonth: '2026-01-01', amount: '100', recoupable: false },
      { participantId: 'pb', periodMonth: '2026-03-01', amount: '50', recoupable: false },
      { participantId: 'nobody', periodMonth: '2026-01-01', amount: '50', recoupable: false },
    ],
    (p) => ({ pa: A, pb: B })[p],
  );
  it('is the recoupable share of the report month = the video month − 1, else the nearest month, else 100', () => {
    expect(rec(A, '2026-02')).toBe('75');
    expect(rec(A, '2026-06')).toBe('75');
    expect(rec(B, '2026-04')).toBe('0');
    expect(rec(B, '2026-01')).toBe('0');
    expect(rec('artist-c', '2026-02')).toBe('100');
  });
});

const FILE: PromoFile = {
  fetchedAt: '2026-11-27T23:49:22.814Z',
  label: '__all__',
  rows: [
    { id: 1, rate: '20.00', currency: 'USD', promo_date: '2026-01-10', spotify_isrc: 'QZ-AAA-25-00001', label: '0to8' },
    { id: 2, rate: '10.00', currency: 'USD', promo_date: '2026-01-20', spotify_isrc: 'QZAAA2500001', label: '-' },
    { id: 3, rate: '7.00', currency: 'USD', promo_date: '2026-01-20', track_title_canonical: 'ACIDO III (Super Slowed)', raw_artist_name: 'UdieNnx', label: '0to8' },
    { id: 4, rate: '5.00', currency: 'USD', promo_date: '2026-01-21', spotify_isrc: 'QZAAA2500004', label: '0to8' },
    { id: 5, rate: '9.00', currency: 'USD', promo_date: '2026-01-21', track_title_canonical: 'Nothing like it', label: '0to8' },
    { id: 6, rate: '99.00', currency: 'USD', promo_date: '2026-01-21', spotify_isrc: 'QZAAA2500001', duplicate: 'true', label: '0to8' },
    { id: 7, rate: '99.00', currency: 'USD', promo_date: '2026-01-21', spotify_isrc: 'QZAAA2500001', unavailable: 'true', label: '0to8' },
    { id: 8, rate: '99.00', currency: 'EUR', promo_date: '2026-01-21', spotify_isrc: 'QZAAA2500001', label: '0to8' },
    { id: 9, rate: '99.00', currency: 'USD', promo_date: '2025-11-30', spotify_isrc: 'QZAAA2500001', label: '0to8' },
    { id: 10, rate: '4.00', currency: 'USD', promo_date: '2026-01-21', spotify_isrc: 'QZAAA2500001', label: 'Echo8' },
    { id: 1, rate: '20.00', currency: 'USD', promo_date: '2026-01-10', spotify_isrc: 'QZAAA2500001', label: '0to8' },
  ],
};
const LABELS: Record<string, string> = { '0to8': 'label-0to8', Echo8: 'label-echo8' };

describe('the records of the downloads', () => {
  const out = zeroAdRows([FILE], {
    from: '2025-12',
    labelIdOf: (n) => LABELS[n],
    weightsAt,
    catalog: CATALOG,
    recovery: (artistId) => (artistId === B ? '0' : '100'),
    createdAt: FILE.fetchedAt as string,
  });
  const byId = new Map(out.rows.map((r) => [r.id, r]));

  it('groups a label, an ISRC and a video month, and splits it 25/25 in halves with the percent of each pseudonym', () => {
    expect(byId.get(`zero:promo:label-0to8:QZAAA2500001:2026-01:${A}`)).toMatchObject({ amountCents: 1500, recoveryPercent: '100', artistId: A, isrc: 'QZAAA2500001', month: '2026-01-01', labelId: 'label-0to8', source: 'zero:promo', scope: 'any' });
    expect(byId.get(`zero:promo:label-0to8:QZAAA2500001:2026-01:${B}`)).toMatchObject({ amountCents: 1500, recoveryPercent: '0', artistId: B });
    expect(byId.get(`zero:promo:label-echo8:QZAAA2500001:2026-01:${A}`)).toMatchObject({ amountCents: 200, labelId: 'label-echo8' });
    expect(byId.get(`zero:promo:label-echo8:QZAAA2500001:2026-01:${B}`)).toMatchObject({ amountCents: 200, recoveryPercent: '0' });
  });

  it('finds the track of a video by its title, leaves a split without an artist to the label, a video without a track out', () => {
    expect(byId.get(`zero:promo:label-0to8:QZAAA2500003:2026-01:${A}`)).toMatchObject({ amountCents: 700, recoveryPercent: '100' });
    expect(byId.get('zero:promo:label-0to8:QZAAA2500004:2026-01:-')).toMatchObject({ amountCents: 500, artistId: null, recoveryPercent: '100' });
    expect(out.misses).toEqual([expect.objectContaining({ reason: 'not_found', videos: 1, usd: new Decimal(9) })]);
    expect(out.rows).toHaveLength(6);
  });

  it('skips duplicates, unavailable, other currencies, a repeated id and the months before the window', () => {
    expect(out.stats.skipped).toEqual({ duplicate: 1, unavailable: 1, not_usd: 1, before_window: 1, repeated_id: 1 });
    expect(out.stats.usd).toMatchObject({ 'left_out:not_found': '9.00', 'on_label:no_artist': '5.00', on_artists: '41.00' });
    expect([...out.labels].sort()).toEqual(['label-0to8', 'label-echo8']);
  });
});

describe('the Main records of the window', () => {
  it('are those whose spend month (comment) is the video month + 1 of the window, else by the report month', () => {
    const main = (comment: string, month: string) => ({ source: 'mvp:main', comment, month });
    expect(isMainInWindow(main('Main income_expense row 6220, spend 2026-01, ISRC method c', '2025-11-01'), '2025-12')).toBe(true);
    expect(isMainInWindow(main('Main income_expense row 6220, spend 2025-12, ISRC method c', '2025-10-01'), '2025-12')).toBe(false);
    expect(isMainInWindow(main('no month here', '2025-11-01'), '2025-12')).toBe(true);
    expect(isMainInWindow({ source: 'manual', comment: 'spend 2026-05', month: '2026-04-01' }, '2025-12')).toBe(false);
  });
});

describe('the wrapper of the ads repository', () => {
  const dir = mkdtempSync(join(tmpdir(), 'zero-ads-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const promo = join(dir, 'promo.json');
  writeFileSync(promo, JSON.stringify({ ...FILE, label: '00000000-0000-0000-0000-000000000002', rows: FILE.rows.slice(0, 2) }));
  const own = (id: string, over: Partial<ExpenseRow>): ExpenseRow => ({
    id, isrc: 'QZAAA2500002', month: '2026-01-01', amountCents: 100, recoveryPercent: '100', scope: 'any', artistId: A, externalRef: id, source: 'mvp:main',
    migration: true, comment: 'Main income_expense row 1, spend 2026-02', createdAt: '2026-11-06T00:00:00.000Z', deactivatedAt: null, deactivatedReason: null,
    labelId: 'label-0to8', bearerSublabelId: null, ...over,
  });
  const rows = [own('main-in', {}), own('main-before', { comment: 'Main row 2, spend 2025-11', month: '2025-09-01' }), own('manual', { source: 'manual', comment: '' })];
  const writes: string[] = [];
  const base = {
    transaction: <T,>(fn: () => Promise<T>) => fn(),
    insert: async () => {},
    get: async (id: string) => rows.find((r) => r.id === id),
    existingRefs: async () => new Set<string>(),
    list: async (f: { artistIds?: string[] } = {}) => rows.filter((r) => !f.artistIds || (r.artistId !== null && f.artistIds.includes(r.artistId))),
    all: async () => [...rows],
    update: async (id: string) => {
      writes.push(id);
    },
    assignLabel: async (id: string) => {
      writes.push(id);
      return true;
    },
  } as unknown as AdsRepository;
  const modules = {
    owners: {
      artistIndex: async () => new Map([[A, { id: A, pseudonym: 'A', ownerId: 'o1', status: 'confirmed' }], [B, { id: B, pseudonym: 'B', ownerId: 'o2', status: 'confirmed' }]]),
      listOwners: async () => [{ id: 'o1', kind: 'person' }, { id: 'o2', kind: 'person' }],
      listTracks: async () => [],
      trackMeta: { of: async () => [] },
    },
    links: { zeroParticipants: async () => [] },
    labels: { listLabels: async () => [{ id: 'label-0to8', name: '0to8' }] },
    splits: {
      index: async () => ({ at: (isrc: string) => (SPLITS[isrc] ? { shares: (SPLITS[isrc] ?? []).map((w) => ({ artistId: w.artistId, percent: w.weight, documentId: null })) } : undefined) }),
      listSplits: async () => [],
    },
  } as unknown as ZeroAdsModules;
  const repo = zeroAdsWrap({ promo: [promo], recoup: [], from: '2025-12' }, 'org-test', () => modules)(base);

  it('hides the Main records of the window, keeps the others, adds the zero records, and filters them like the module', async () => {
    const ids = (await repo.list({ active: true })).map((r) => r.id).sort();
    expect(ids).toEqual(['main-before', 'manual', `zero:promo:label-0to8:QZAAA2500001:2026-01:${A}`, `zero:promo:label-0to8:QZAAA2500001:2026-01:${B}`].sort());
    expect((await repo.list({ artistIds: [B] })).map((r) => r.amountCents)).toEqual([1500]);
    expect(await repo.get('main-in')).toBeUndefined();
    expect((await repo.get(`zero:promo:label-0to8:QZAAA2500001:2026-01:${A}`))?.amountCents).toBe(1500);
    expect((await repo.all()).length).toBe(4);
  });

  it('refuses a change of a zero record and of a hidden Main record, passes the others', async () => {
    await expect(repo.update(`zero:promo:label-0to8:QZAAA2500001:2026-01:${A}`, { recoveryPercent: '0' })).rejects.toMatchObject({ statusCode: 409, code: 'ads_from_zero' });
    await expect(repo.assignLabel('main-in', 'label-0to8')).rejects.toMatchObject({ code: 'ads_from_zero' });
    await repo.update('manual', { recoveryPercent: '0' });
    expect(writes).toEqual(['manual']);
  });

  it('is off without a download', () => {
    expect(zeroAdsConfig({}, (p) => p)).toBeUndefined();
    expect(zeroAdsConfig({ ZERO_PROMO_FILE: 'a.json, b.json', ZERO_RECOUP_FILE: 'r.json' }, (p) => `/root/${p}`)).toEqual({ promo: ['/root/a.json', '/root/b.json'], recoup: ['/root/r.json'], from: '2025-12' });
    expect(() => zeroAdsConfig({ ZERO_PROMO_FILE: 'a.json', ZERO_PROMO_FROM: '12.2025' }, (p) => p)).toThrow(/YYYY-MM/);
  });
});
