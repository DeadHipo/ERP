import { describe, expect, it } from 'vitest';
import { Decimal } from '../../src/shared/money';
import { boughtOfShare, effectiveShare, takeBought } from '../../src/facade/layers';
import { exactAfterEveryLayer, I1, I2, run, unit, type PartSpec, type World } from './world';

// Section C of docs/идеи/выкупы/SPEC.md (the owner's task of 2026-12-03): the buyout of the master is a layer after the
// carves; the split is read as signed at every step. Hand-computed, synthetic names only.

const D = (v: string) => new Decimal(v);
const stateAfter = (o: ReturnType<typeof run>, layer: string) => o.states.find((s) => s.layer === layer)?.state;

describe('layer: buyout (after the carves)', () => {
  it('the owner\'s table: Петя 30 bought, Вася 20, ours 50, an MC pool 10 pro rata → Петя 0, Вася 16, MC 10, ours 74', () => {
    const w: World = {
      splits: { [I1]: [{ shares: [['Petya', '30'], ['Vasya', '20']] }] },
      parts: [{ artist: 'MC', percent: '10', funded: 'artist_pool' }],
      buyouts: [{ artist: 'Petya' }],
    };
    const o = run(w, unit('100'));
    // the step «вычет»: Петя 24, Вася 16, MC 10, ours 50
    const carve = stateAfter(o, 'carve');
    expect(carve?.rows.map((r) => [r.artistId, r.amount.toFixed()])).toEqual([['Petya', '24'], ['Vasya', '16'], ['MC', '10']]);
    expect(carve?.labelShare.toFixed()).toBe('50');
    // the step «выкуп»: Петя leaves, his 24 is ours
    expect(['Petya', 'Vasya', 'MC'].map(o.amount)).toEqual([undefined, '16', '10']);
    expect([o.B, o.C, o.ours]).toEqual(['26', '0', '74']);
    expect(exactAfterEveryLayer(o, D('100'))).toBeNull();
  });

  it('a part: 10 of the signed 30 → a third of the seller\'s money after the carves goes to the label', () => {
    const o = run({ splits: { [I1]: [{ shares: [['A', '30'], ['B', '20']] }] }, buyouts: [{ artist: 'A', points: '10' }] }, unit('100'));
    expect([o.amount('A'), o.amount('B'), o.ours]).toEqual(['20', '20', '60']);
    // with the pool: A bears 6 → 24, a third = 8 moves
    const p = run(
      {
        splits: { [I1]: [{ shares: [['A', '30'], ['B', '20']] }] },
        parts: [{ artist: 'MC', percent: '10', funded: 'artist_pool' }],
        buyouts: [{ artist: 'A', points: '10' }],
      },
      unit('100'),
    );
    expect([p.amount('A'), p.amount('B'), p.amount('MC'), p.ours]).toEqual(['16', '16', '10', '58']);
  });

  it('a part is quantised once to 12 decimals, the rest stays the seller\'s by subtraction', () => {
    // net 1e-11: A 30 % = 3e-12; 7 of 30 → q(0.7e-12) = 1e-12 moves, A keeps 2e-12
    const o = run({ splits: { [I1]: [{ shares: [['A', '30'], ['B', '20']] }] }, buyouts: [{ artist: 'A', points: '7' }] }, unit('0.00000000001'));
    expect([o.amount('A'), o.amount('B'), o.ours]).toEqual(['0.000000000002', '0.000000000002', '0.000000000006']);
    expect(exactAfterEveryLayer(o, D('0.00000000001'))).toBeNull();
  });

  it('tranches add up; points above the signed share make it whole; a whole item wins over a part', () => {
    const s: World['splits'] = { [I1]: [{ shares: [['A', '30'], ['B', '20']] }] };
    expect(run({ splits: s, buyouts: [{ artist: 'A', points: '10' }, { artist: 'A', points: '10' }] }, unit('100')).amount('A')).toBe('10');
    expect(run({ splits: s, buyouts: [{ artist: 'A', points: '20' }, { artist: 'A', points: '20' }] }, unit('100')).amount('A')).toBeUndefined();
    expect(run({ splits: s, buyouts: [{ artist: 'A', points: '5' }, { artist: 'A' }] }, unit('100')).amount('A')).toBeUndefined();
  });

  it('a participation funded from the seller is untouched: it takes its part first, the buyout takes the rest', () => {
    const o = run(
      {
        splits: { [I1]: [{ shares: [['A', '30'], ['B', '20']] }] },
        parts: [{ artist: 'E', percent: '20', funded: 'artist_share', from: 'A' }],
        buyouts: [{ artist: 'A' }],
      },
      unit('100'),
    );
    expect(['A', 'B', 'E'].map(o.amount)).toEqual([undefined, '20', '6']);
    expect(o.ours).toBe('74');
  });

  it('the top and a label-share carve are untouched; the buyout takes the seller\'s row of the scaled net', () => {
    const o = run(
      {
        splits: { [I1]: [{ shares: [['A', '30'], ['B', '20']] }] },
        parts: [
          { artist: 'T', percent: '10', funded: 'top' },
          { artist: 'L', percent: '10', funded: 'label_share', base: 'bucket' },
        ],
        buyouts: [{ artist: 'A' }],
      },
      unit('100'),
    );
    // scaled net 90: A 27, B 18, label 45 → L 4.5, label 40.5; then A's 27 → label 67.5
    expect(['T', 'A', 'B', 'L'].map(o.amount)).toEqual(['10', undefined, '18', '4.5']);
    expect(o.ours).toBe('67.5');
  });

  it('merges: rows under ids merged into the seller are the seller; an item named by a merged id acts the same; a part is taken pro rata', () => {
    const w = (artist: string, points: string | null): World => ({
      splits: { [I1]: [{ shares: [['A1', '25'], ['A2', '25'], ['B', '20']] }] },
      merged: { A1: 'A', A2: 'A' },
      buyouts: [{ artist, points }],
    });
    // signed Σ 50, 10 bought → a fifth of 50 moves, 5 off each row
    const part = run(w('A1', '10'), unit('100'));
    expect(part.state.rows.filter((r) => r.artistId === 'A').map((r) => r.amount.toFixed())).toEqual(['20', '20']);
    expect([part.amount('A'), part.ours]).toEqual(['40', '40']);
    expect(run(w('A', '10'), unit('100')).amount('A')).toBe('40');
    const whole = run(w('A2', null), unit('100'));
    expect([whole.amount('A'), whole.amount('B'), whole.ours]).toEqual([undefined, '20', '80']);
  });

  it('the moved money takes the category of the label share: ours, or its C reason; a C seller row becomes ours', () => {
    const unmapped = run({ splits: { [I1]: [{ shares: [['A', '30'], ['B', '20']] }] }, buyouts: [{ artist: 'A' }] }, unit('100', { labelName: 'Mystery Records' }));
    expect([unmapped.state.labelShareCategory, unmapped.state.labelShare.toFixed(), unmapped.ours, unmapped.C]).toEqual(['label_unmapped', '80', '0', '80']);
    const unconfirmed = run({ splits: { [I1]: [{ shares: [['A', '30', 'no'], ['B', '20']] }] }, buyouts: [{ artist: 'A' }] }, unit('100'));
    expect([unconfirmed.C, unconfirmed.ours]).toEqual(['0', '80']);
    const partC = run({ splits: { [I1]: [{ shares: [['A', '30', 'no'], ['B', '20']] }] }, buyouts: [{ artist: 'A', points: '15' }] }, unit('100'));
    expect([partC.reason('A'), partC.amount('A'), partC.C, partC.ours]).toEqual(['split_unconfirmed', '15', '15', '65']);
  });

  it('an MC row bought: its money goes to the label too (the pool was borne by the others)', () => {
    const o = run(
      {
        splits: { [I1]: [{ shares: [['A', '30'], ['M', '10', null, 'mc']] }] },
        parts: [{ artist: 'K', percent: '6', funded: 'artist_pool' }],
        buyouts: [{ artist: 'M' }],
      },
      unit('100'),
    );
    expect(['A', 'M', 'K'].map(o.amount)).toEqual(['24', undefined, '6']);
    expect(o.ours).toBe('70');
  });

  it('nothing acts → the state of the carves comes back as it is: before the bound, another ISRC, a seller not in the split, no split', () => {
    const s: World['splits'] = { [I1]: [{ shares: [['A', '30'], ['B', '20']] }] };
    for (const w of [
      { splits: s, buyouts: [{ artist: 'A', from: '2026-04-01' }] },
      { splits: s, buyouts: [{ artist: 'A', isrc: I2 }] },
      { splits: s, buyouts: [{ artist: 'X' }] },
      { buyouts: [{ artist: 'A' }] },
      { splits: s },
    ] as World[]) {
      const o = run(w, unit('100'));
      const carve = stateAfter(o, 'carve');
      if (carve) expect(stateAfter(o, 'buyout')).toBe(carve);
    }
    // at the bound month it acts (report date = the first day of the reporting month)
    expect(run({ splits: s, buyouts: [{ artist: 'A', from: '2026-03-01' }] }, unit('100')).amount('A')).toBeUndefined();
  });

  it('negative nets: the same rule, no row crosses zero', () => {
    const o = run({ splits: { [I1]: [{ shares: [['A', '30'], ['B', '20']] }] }, buyouts: [{ artist: 'A', points: '10' }] }, unit('-100'));
    expect([o.amount('A'), o.amount('B'), o.ours]).toEqual(['-20', '-20', '-60']);
  });

  it('the share-level rule of the screens and the ads', () => {
    expect(boughtOfShare(D('30'), [{ boughtPoints: null }]).toFixed()).toBe('30');
    expect(boughtOfShare(D('30'), [{ boughtPoints: D('10') }, { boughtPoints: D('5') }]).toFixed()).toBe('15');
    expect(boughtOfShare(D('30'), [{ boughtPoints: D('40') }]).toFixed()).toBe('30');
    expect(boughtOfShare(D('0'), [{ boughtPoints: null }]).toFixed()).toBe('0');
    expect(effectiveShare(D('25'), [{ boughtPoints: D('12') }]).toFixed()).toBe('13');
    expect(effectiveShare(D('25'), [{ boughtPoints: null }]).toFixed()).toBe('0');
    expect(takeBought(D('100'), D('30'), D('10')).toFixed()).toBe('33.333333333333');
    expect(takeBought(D('100'), D('30'), D('30')).toFixed()).toBe('100');
    expect(takeBought(D('100'), D('30'), D('0')).toFixed()).toBe('0');
  });

  it('seeded random worlds with buyouts: Σ = net, ≤ 12 decimals and the sign of the unit after every layer', () => {
    let a = 20261203 >>> 0;
    const r = () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const int = (n: number) => Math.floor(r() * n);
    const pc = (max: number) => {
      const micro = int(max * 1_000_000 + 1);
      return `${Math.floor(micro / 1_000_000)}.${String(micro % 1_000_000).padStart(6, '0')}`;
    };
    const failures: string[] = [];
    for (let i = 0; i < 5_000; i++) {
      const nRows = 1 + int(4);
      const shares: [string, string, (string | null)?, 'mc'?][] = [];
      for (let k = 0; k < nRows; k++) shares.push([`A${k}`, pc(100 / nRows), null, int(5) === 0 ? 'mc' : undefined]);
      const parts: PartSpec[] = [];
      if (int(2) === 0) parts.push({ artist: 'T0', percent: pc(30), funded: 'top' });
      if (int(2) === 0) parts.push({ artist: 'M0', percent: pc(40), funded: 'artist_pool' });
      if (int(2) === 0) parts.push({ artist: 'E0', percent: pc(60), funded: 'artist_share', from: `A${int(nRows)}` });
      if (int(2) === 0) parts.push({ artist: 'P0', percent: pc(40), funded: 'label_share', base: int(2) === 0 ? 'net' : 'bucket' });
      const buyouts = Array.from({ length: int(4) }, () => ({ artist: `A${int(nRows + 1)}`, points: int(3) === 0 ? null : pc(60) }));
      const merged = int(4) === 0 ? { A1: 'A0' } : undefined;
      const sign = int(4) === 0 ? '-' : '';
      const net = `${sign}${int(100_000)}.${String(int(1_000_000)).padStart(6, '0')}${String(int(1_000_000)).padStart(6, '0')}`;
      const o = run({ splits: { [I1]: [{ shares }] }, parts, buyouts, ...(merged ? { merged } : {}) }, unit(net));
      const n = D(net);
      const err =
        exactAfterEveryLayer(o, n) ??
        o.states
          .flatMap(({ layer, state }) => [...state.rows.map((x) => x.amount), state.labelShare].map((d) => [layer, d] as const))
          .filter(([, d]) => !d.isZero() && !n.isZero() && d.isNegative() !== n.isNegative())
          .map(([layer, d]) => `${layer}: ${d.toFixed()}`)[0] ??
        null;
      if (err && failures.length < 3) failures.push(`${net}: ${err}`);
    }
    expect(failures).toEqual([]);
  });
});
