import { describe, expect, it } from 'vitest';
import { assertParity, historyOf, hundredths, type MainRows } from '../scripts/zero-sandbox/real/adapter-main';
import { MAIN_TODAY_RULE, RUNS_RULE, chooseVersion, divideAsZero, shareOf } from '../scripts/zero-sandbox/real/their-engine';
import { diffRows, loaderTargets, percent6, planRows, rowId, type ErpParticipation, type PairsForLoad, type WorkCatalog } from '../scripts/zero-sandbox/real/participations-plan';
import { assertWorkClickHouse, assertWorkCopy, buildTargets, isExcludedTableData, restoreList } from '../scripts/zero-sandbox/real/work-copy';
import { compareSides, type Ids } from '../scripts/zero-sandbox/real/accept-compare';
import { masked } from '../scripts/zero-sandbox/real/command-log';

// The guard of the local copy of the zero-erp production database (I-196): a refusal is proven here, on plain values,
// never by running a script with another address. No connection is opened by this file.

describe('the guard of the parity copy', () => {
  const ok = { host: '127.0.0.1', port: 5432, database: 'parity_2026_11_25' };

  it('accepts a local host, the port 5432 and a database parity_*', () => {
    expect(() => assertParity(ok)).not.toThrow();
    expect(() => assertParity({ ...ok, host: 'localhost' })).not.toThrow();
  });

  it('refuses a host that is not local', () => {
    expect(() => assertParity({ ...ok, host: 'db.example.test' })).toThrow(/not local/);
    expect(() => assertParity({ ...ok, host: '10.0.0.5' })).toThrow(/not local/);
  });

  it('refuses every other local port: it may be a tunnel to another server', () => {
    for (const port of [15432, 15433, 15532, 25432, 25433, 25434, 5433]) expect(() => assertParity({ ...ok, port })).toThrow(/port/);
  });

  it('refuses a database that is not a parity copy', () => {
    for (const database of ['erp', 'zero_sandbox', 'postgres', 'zero_erp', 'parity', 'xparity_1', 'parity_1; DROP']) expect(() => assertParity({ ...ok, database })).toThrow(/parity_\*/);
  });
});

describe('the guard of the working copy (option «Г»)', () => {
  const ok = { host: '127.0.0.1', port: 5432, database: 'parity_work_2026_11_25' };

  it('accepts a local host, the port 5432 and a database parity_work_*', () => {
    expect(() => assertWorkCopy(ok)).not.toThrow();
    expect(() => assertWorkCopy({ ...ok, host: 'localhost' })).not.toThrow();
  });

  it('refuses another host, every other port and every other database', () => {
    expect(() => assertWorkCopy({ ...ok, host: '10.0.0.5' })).toThrow(/not local/);
    for (const port of [15432, 15433, 15532, 25432, 25433, 25434, 5433]) expect(() => assertWorkCopy({ ...ok, port })).toThrow(/port/);
    for (const database of ['parity_2026_11_25', 'erp', 'zero_sandbox', 'postgres', 'parity_work_', 'xparity_work_1', 'parity_work_1; DROP']) expect(() => assertWorkCopy({ ...ok, database })).toThrow(/parity_work_\*/);
  });

  it('the ClickHouse target: the local server and a database parity_work_* only', () => {
    const ch = { url: 'http://127.0.0.1:8123', database: 'parity_work_2026_11_25' };
    expect(() => assertWorkClickHouse(ch)).not.toThrow();
    expect(() => assertWorkClickHouse({ ...ch, url: 'http://localhost:8123' })).not.toThrow();
    expect(() => assertWorkClickHouse({ ...ch, url: 'http://10.0.0.5:8123' })).toThrow(/not local/);
    expect(() => assertWorkClickHouse({ ...ch, url: 'https://127.0.0.1:8123' })).toThrow(/not local/);
    expect(() => assertWorkClickHouse({ ...ch, url: 'http://127.0.0.1:18123' })).toThrow(/port/);
    expect(() => assertWorkClickHouse({ ...ch, url: 'nonsense' })).toThrow(/not a URL/);
    for (const database of ['believe', 'believe_stage', 'zero_sandbox', 'default', 'parity_2026_11_25']) expect(() => assertWorkClickHouse({ ...ch, database })).toThrow(/parity_work_\*/);
  });
});

describe('the split history of the copy under the options', () => {
  const main: MainRows = {
    labels: [{ id: 'L', name: 'Label' }],
    jobs: [],
    participants: [{ id: 'p1', mergedInto: null }, { id: 'p2', mergedInto: 'p1' }],
    tracks: [{ id: 't', labelId: 'L', isrc: 'QZTST2600001' }],
    pairs: [],
    versions: [
      { id: 'v1', trackId: 't', version: 1, status: 'superseded', from: '1970-01-01', to: '2026-03-15' },
      { id: 'v2', trackId: 't', version: 2, status: 'superseded', from: '2026-03-15', to: '2026-03-20' },
      { id: 'v3', trackId: 't', version: 3, status: 'current', from: '2026-03-20', to: null },
    ],
    rows: [
      { id: 'r1', splitId: 'v1', participantId: 'p1', percent: '50.00', isLabelShare: false },
      { id: 'r2', splitId: 'v1', participantId: null, percent: '50.00', isLabelShare: true },
      { id: 'r3', splitId: 'v3', participantId: 'p1', percent: '20.00', isLabelShare: false },
      { id: 'r4', splitId: 'v3', participantId: 'p2', percent: '10.50', isLabelShare: false },
      { id: 'r5', splitId: 'v3', participantId: null, percent: '69.50', isLabelShare: true },
    ],
    counts: {},
  };

  it('floor (M52): both ends on the first day; a period that becomes empty is not read; merged rows are summed', () => {
    const h = historyOf(main, { midMonth: 'floor', duplicateRows: 'summed' });
    expect(h.versions.map((v) => [v.id, v.validFrom, v.validTo])).toEqual([['v3', '2026-03-01', null], ['v1', '1970-01-01', '2026-03-01']]);
    expect(h.versions[0]?.rows).toEqual([{ participantId: 'p1', hundredths: 3050n }]);
    expect(h.checks.find((c) => c.what.startsWith('versions whose period becomes empty'))?.violations).toBe(1);
  });

  it('as_written: the dates of the copy are kept', () => {
    const h = historyOf(main, { midMonth: 'as_written', duplicateRows: 'summed' });
    expect(h.versions.map((v) => [v.id, v.validFrom, v.validTo])).toEqual([['v3', '2026-03-20', null], ['v2', '2026-03-15', '2026-03-20'], ['v1', '1970-01-01', '2026-03-15']]);
  });
});

describe('the replay of the base rule of zero-erp', () => {
  it('rounds a share half away from zero at 12 places', () => {
    expect(hundredths('12.5')).toBe(1250n);
    expect(shareOf(1n, 5000n)).toBe(1n);
    expect(shareOf(-1n, 5000n)).toBe(-1n);
    expect(shareOf(3n, 3333n)).toBe(1n);
  });

  it('the house is the remainder; a participant named twice refuses the line', () => {
    const person = (key: string, participantId: string | null, h: bigint, isLabelShare = false) => ({ key, participantId, hundredths: h, isLabelShare });
    expect([...divideAsZero(1000n, [person('a', 'p1', 2500n), person('l', null, 7500n, true)])]).toEqual([['house', 750n], ['P:p1', 250n]]);
    expect([...divideAsZero(1000n, [person('a', 'p1', 2500n), person('b', 'p1', 2500n)])]).toEqual([['unresolved:invalid_split', 1000n]]);
    expect([...divideAsZero(1000n, [])]).toEqual([['unresolved:no_split', 1000n]]);
    // the half-unit residue of the house goes back to it from the largest artist
    expect([...divideAsZero(1n, [person('a', 'p1', 5000n), person('l', null, 5000n, true)])]).toEqual([['house', 1n], ['P:p1', 0n]]);
  });

  it('chooses a version as selectEffectiveSplit does, each fallback a switch', () => {
    const v = (id: string, version: number, from: string, to: string | null) => ({ id, version, from, to, people: [] });
    const history = [v('a', 1, '2026-02-10', '2026-04-15'), v('b', 2, '2026-04-15', null)];
    expect(chooseVersion(history, '2026-03-01', MAIN_TODAY_RULE)?.id).toBe('a');
    expect(chooseVersion(history, '2026-04-01', MAIN_TODAY_RULE)?.id).toBe('a');
    expect(chooseVersion(history, '2026-02-01', MAIN_TODAY_RULE)?.id).toBe('a'); // starts inside the month
    expect(chooseVersion(history, '2026-01-01', MAIN_TODAY_RULE)?.id).toBe('a'); // every version starts later
    expect(chooseVersion(history, '2026-02-01', RUNS_RULE)).toBeNull(); // the stored runs: only a version that covers the day
    expect(chooseVersion(history, '2026-01-01', RUNS_RULE)).toBeNull();
    expect(chooseVersion(history, '2026-03-01', RUNS_RULE)?.id).toBe('a');
    expect(chooseVersion(history, '2026-01-01', { ...MAIN_TODAY_RULE, earliestLater: false })).toBeNull();
    expect(chooseVersion(history, '2026-04-01', { ...MAIN_TODAY_RULE, floor: true })?.id).toBe('b');
    expect(chooseVersion(history, '2026-02-01', { ...MAIN_TODAY_RULE, startsInMonth: false, earliestLater: false, floor: true })?.id).toBe('a');
  });
});

describe('the loader of the participations (option «Г», stage 4)', () => {
  const erpDb = { host: '127.0.0.1', port: 5432, database: 'erp', user: 'u', password: 'p' };

  it('writes the working copy on the local server only; every other target is refused before a connection', () => {
    const t = loaderTargets(erpDb, 'parity_work_2026_11_25');
    expect([t.erp.database, t.work.database, t.work.host, t.work.port]).toEqual(['erp', 'parity_work_2026_11_25', '127.0.0.1', 5432]);
    for (const database of ['parity_2026_11_25', 'erp', 'zero_sandbox', 'postgres', 'parity_work_', 'parity_work_1; DROP']) expect(() => loaderTargets(erpDb, database)).toThrow(/parity_work_\*/);
    for (const port of [15432, 15433, 15532, 25432, 25433, 25434, 5433]) expect(() => loaderTargets({ ...erpDb, port }, 'parity_work_2026_11_25')).toThrow(/port/);
    for (const host of ['10.0.0.4', '10.0.0.5', '77.42.39.110', 'db.example.test']) expect(() => loaderTargets({ ...erpDb, host }, 'parity_work_2026_11_25')).toThrow(/not local/);
    expect(() => loaderTargets({ ...erpDb, database: 'parity_work_2026_11_25' }, 'parity_work_2026_11_25')).toThrow(/target itself/);
  });

  const participation = (id: string, more: Partial<ErpParticipation> = {}): ErpParticipation => ({ id, isrc: 'QZTST2600001', artistId: 'nick-1', percent: '10.000000', base: 'net', fundedFrom: 'artist_pool', fromArtistId: null, validFrom: '2026-01-01', validTo: null, ...more });
  const catalog: WorkCatalog = {
    labels: [{ id: 'zl-a', companyId: 'c1' }, { id: 'zl-b', companyId: 'c1' }, { id: 'zl-free', companyId: 'c1' }],
    tracks: [{ labelId: 'zl-a', isrc: 'qz-tst-26-00001' }, { labelId: 'zl-b', isrc: 'QZTST2600002' }, { labelId: 'zl-a', isrc: 'QZTST2600003' }, { labelId: 'zl-b', isrc: 'QZTST2600003' }, { labelId: 'zl-free', isrc: 'QZTST2600004' }, { labelId: 'zl-a', isrc: null }],
    participants: [{ id: 'zp-1', companyId: 'c1' }, { id: 'zp-2', companyId: 'c1' }, { id: 'zp-far', companyId: 'c2' }],
  };
  const pairs: PairsForLoad = {
    labelOfZero: new Map([['zl-a', 'el-a'], ['zl-b', 'el-b']]),
    zeroOfNick: new Map([['nick-1', 'zp-1'], ['nick-2', 'zp-2'], ['nick-far', 'zp-far'], ['nick-gone', 'zp-gone']]),
    erpCanon: (id) => (id === 'nick-1-old' ? 'nick-1' : id),
  };

  it('a participation is a row under every paired label that has its ISRC as a track, on the paired participant', () => {
    const { rows, outcomes } = planRows(
      [
        participation('e1'),
        participation('e2', { artistId: 'nick-1-old', isrc: 'QZTST2600003', percent: '12.3456', fundedFrom: 'artist_share', base: 'bucket', fromArtistId: 'nick-2', validTo: '2026-06-01' }),
      ],
      catalog,
      pairs,
    );
    expect(outcomes).toEqual([{ erpId: 'e1', reason: 'loaded', rows: 1, detail: '' }, { erpId: 'e2', reason: 'loaded', rows: 2, detail: '' }]);
    expect(rows).toEqual([
      { id: rowId('zl-a', 'e1'), labelId: 'zl-a', participantId: 'zp-1', isrc: 'QZTST2600001', percent: '10.000000', base: 'net', fundedFrom: 'artist_pool', fromParticipantId: null, validFrom: '2026-01-01', validTo: null, sourceObjectId: 'e1' },
      { id: rowId('zl-a', 'e2'), labelId: 'zl-a', participantId: 'zp-1', isrc: 'QZTST2600003', percent: '12.345600', base: 'bucket', fundedFrom: 'artist_share', fromParticipantId: 'zp-2', validFrom: '2026-01-01', validTo: '2026-06-01', sourceObjectId: 'e2' },
      { id: rowId('zl-b', 'e2'), labelId: 'zl-b', participantId: 'zp-1', isrc: 'QZTST2600003', percent: '12.345600', base: 'bucket', fundedFrom: 'artist_share', fromParticipantId: 'zp-2', validFrom: '2026-01-01', validTo: '2026-06-01', sourceObjectId: 'e2' },
    ]);
    expect(rowId('zl-a', 'e1')).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(rowId('zl-a', 'e1')).not.toBe(rowId('zl-b', 'e1'));
  });

  it('every participation that is not loaded has one reason', () => {
    const { rows, outcomes } = planRows(
      [
        participation('no-pair', { artistId: 'nick-9' }),
        participation('no-source-pair', { fundedFrom: 'artist_share', fromArtistId: 'nick-9' }),
        participation('no-track', { isrc: 'QZTST2699999' }),
        participation('track-of-an-unpaired-label', { isrc: 'QZTST2600004' }),
        participation('other-company', { artistId: 'nick-far' }),
        participation('not-in-the-copy', { artistId: 'nick-gone' }),
        participation('mid-month', { validFrom: '2026-01-15' }),
        participation('empty', { validTo: '2026-01-01' }),
        participation('seven-decimals', { percent: '1.1234567' }),
        participation('zero', { percent: '0.000000' }),
        participation('kind', { fundedFrom: 'sublabel' }),
      ],
      catalog,
      pairs,
    );
    expect(rows).toEqual([]);
    expect(outcomes.map((o) => [o.erpId, o.reason, o.detail])).toEqual([
      ['no-pair', 'unpaired_pseudonym', ''],
      ['no-source-pair', 'unpaired_source_pseudonym', ''],
      ['no-track', 'isrc_not_track', ''],
      ['track-of-an-unpaired-label', 'isrc_not_track', ''],
      ['other-company', 'other_participant_not_in_copy', ''],
      ['not-in-the-copy', 'other_participant_not_in_copy', ''],
      ['mid-month', 'other_value', 'period_not_month_start'],
      ['empty', 'other_value', 'empty_period'],
      ['seven-decimals', 'other_value', 'percent'],
      ['zero', 'other_value', 'percent'],
      ['kind', 'other_value', 'funded_from'],
    ]);
  });

  it('keeps a percent exact at six decimals', () => {
    expect([percent6('5'), percent6('33.333333'), percent6('100.000000'), percent6('0.000001')]).toEqual(['5.000000', '33.333333', '100.000000', '0.000001']);
    expect([percent6('100.000001'), percent6('0'), percent6('-1'), percent6('1e2'), percent6('1.0000001')]).toEqual([null, null, null, null, null]);
  });

  it('a second run changes nothing; a changed, a new and a vanished participation are an update, an insert and a delete', () => {
    const first = planRows([participation('e1'), participation('e2', { isrc: 'QZTST2600002' })], catalog, pairs).rows;
    expect(diffRows(first, [])).toMatchObject({ unchanged: 0, update: [], remove: [] });
    expect(diffRows(first, first)).toEqual({ insert: [], update: [], unchanged: 2, remove: [] });
    const next = planRows([participation('e1', { percent: '11' }), participation('e3', { isrc: 'QZTST2600002' })], catalog, pairs).rows;
    const change = diffRows(next, first);
    expect([change.insert.map((r) => r.sourceObjectId), change.update.map((r) => r.sourceObjectId), change.unchanged, change.remove]).toEqual([['e3'], ['e1'], 0, [rowId('zl-b', 'e2')]]);
  });
});

describe('the rebuild of the working copy and the acceptance (option «Г», stage 7)', () => {
  const env = { host: '127.0.0.1', port: 5432, user: 'u', password: 'p' };

  it('drops and creates a parity_work_* database on the local server only; the pristine copy is refused', () => {
    const t = buildTargets(env, 'parity_work_2026_11_25');
    expect(t.work.database).toBe('parity_work_2026_11_25');
    expect(t.maintenance).toMatchObject({ host: '127.0.0.1', port: 5432, database: 'postgres' });
    for (const database of ['parity_2026_11_25', 'erp', 'zero_sandbox', 'postgres', 'parity_work_', 'parity_work_1"; DROP DATABASE erp; --']) expect(() => buildTargets(env, database)).toThrow(/parity_work_\*/);
    for (const port of [15432, 15433, 15532, 25432, 25433, 25434, 5433]) expect(() => buildTargets({ ...env, port }, 'parity_work_2026_11_25')).toThrow(/port/);
    expect(() => buildTargets({ ...env, host: '10.0.0.4' }, 'parity_work_2026_11_25')).toThrow(/not local/);
  });

  it('restores every entry of the dump but the data of the excluded tables', () => {
    const toc = [
      ';',
      '; Archive created at 2026-11-25',
      '215; 1259 16400 TABLE public splits owner',
      '216; 1259 16410 TABLE public abuse_candidates owner',
      '217; 1259 16420 TABLE public believe_sync_runs owner',
      '4000; 0 16400 TABLE DATA public splits owner',
      '4001; 0 16410 TABLE DATA public abuse_candidates owner',
      '4002; 0 16420 TABLE DATA public believe_sync_runs owner',
      '4100; 0 0 SEQUENCE SET public abuse_candidates_id_seq owner',
      '',
    ].join('\n');
    const plan = restoreList(toc);
    expect(plan.tables).toEqual(['abuse_candidates', 'believe_sync_runs', 'splits']);
    expect(plan.excluded).toEqual(['abuse_candidates', 'believe_sync_runs']);
    expect(plan.list.split('\n').filter((l) => l !== '')).toEqual([
      '215; 1259 16400 TABLE public splits owner',
      '216; 1259 16410 TABLE public abuse_candidates owner',
      '217; 1259 16420 TABLE public believe_sync_runs owner',
      '4000; 0 16400 TABLE DATA public splits owner',
      '4100; 0 0 SEQUENCE SET public abuse_candidates_id_seq owner',
    ]);
    // what the calculation reads is never excluded
    for (const table of ['splits', 'split_participants', 'tracks', 'participants', 'import_jobs', 'labels', 'releases', 'release_tracks', 'earning_rule_versions', 'sentric_sync_runs']) expect(isExcludedTableData(table)).toBe(false);
  });

  it('masks every password of a logged command', () => {
    expect(masked('DATABASE_URL=postgresql://erp:secret@127.0.0.1:5432/parity_work_1 CLICKHOUSE_PASSWORD=other x')).toBe('DATABASE_URL=postgresql://erp:***@127.0.0.1:5432/parity_work_1 CLICKHOUSE_PASSWORD=*** x');
  });

  const ids: Ids = { labelOf: (l) => (l === 'zl' ? 'L' : `?L:${l}`), artistOf: (p) => (p === 'zp' ? 'N' : `z:${p}`) };
  const moduleSide = (earned: string, extra = '') => ({
    labelMonths: `label;month;A;B;C;ours;A - (B + C + ours);C by reason\nzl;2026-01;10;${earned};1;5;0;"{""no_split"":""1""}"\n`,
    pseudonyms: `participant;label;month;earned (B);waiting (C)\nzp;zl;2026-01;${earned};0\n${extra}`,
  });
  const referenceSide = {
    labelMonths: 'label;month;side;A;B (to pseudonyms);C (waiting);ours;A of the report lines;A − (B + C + ours);C by reason\nL;2026-01;O;10;4;1;5;10;0;"{""no_split"":""1""}"\nL;2026-01;T;10;9;0;1;10;0;{}\n',
    pseudonyms: 'pseudonym (ERP id, or z:<participant> without a pair);participant of zero-erp;paired;label;month;O our core on their splits;O confirmed (B)\nN;zp;1;L;2026-01;4;4\n',
  };

  it('equal sides are exact; a difference below half a cent is «to the cent»; half a cent is not', () => {
    const same = compareSides(moduleSide('4'), referenceSide, ids);
    expect(same.exact).toBe(true);
    expect(same.toTheCent).toBe(true);
    expect(same.labelMonths.stats.values).toBe(5);
    expect(same.pseudonyms.keys).toBe(1);

    const pico = compareSides(moduleSide('4.000000000001'), referenceSide, ids);
    expect(pico.exact).toBe(false);
    expect(pico.toTheCent).toBe(true);
    expect(pico.pseudonyms.stats.largest).toBe(1n);

    const half = compareSides(moduleSide('4.005'), referenceSide, ids);
    expect(half.toTheCent).toBe(false);
    expect(half.labelMonths.stats.aCentOrMore).toBe(1);
    expect(half.pseudonyms.stats.aCentOrMore).toBe(1);
  });

  it('a key with money on one side only is a difference, never a zero', () => {
    const extra = compareSides(moduleSide('4', 'other;zl;2026-01;0.000000000001;0\nnomoney;zl;2026-01;0;0\n'), referenceSide, ids);
    expect(extra.pseudonyms.keys).toBe(2);
    expect(extra.pseudonyms.keysOnOneSideOnly).toBe(1);
    expect(extra.toTheCent).toBe(false);
    const missingMonth = compareSides({ ...moduleSide('4'), labelMonths: 'label;month;A;B;C;ours;A - (B + C + ours);C by reason\n' }, referenceSide, ids);
    expect(missingMonth.labelMonths.stats.oneSideOnly).toBe(5);
    expect(missingMonth.toTheCent).toBe(false);
  });

  it('earned and waiting are compared each on its own', () => {
    const moved = compareSides({ ...moduleSide('4'), pseudonyms: 'participant;label;month;earned (B);waiting (C)\nzp;zl;2026-01;3;1\n' }, referenceSide, ids);
    expect(moved.pseudonyms.stats.aCentOrMore).toBe(2);
    expect(moved.toTheCent).toBe(false);
  });
});
