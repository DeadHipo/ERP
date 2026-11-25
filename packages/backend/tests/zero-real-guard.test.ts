import { describe, expect, it } from 'vitest';
import { assertParity, historyOf, hundredths, type MainRows } from '../scripts/zero-sandbox/real/adapter-main';
import { MAIN_TODAY_RULE, RUNS_RULE, chooseVersion, divideAsZero, shareOf } from '../scripts/zero-sandbox/real/their-engine';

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
