import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { BuyoutMark } from '@erp/shared/api-responses';
import { actionSplitId, buyoutActs, dayText, fromStart, hasActingBuyout, signedPercent, signedShares } from '../src/lib/buyouts';

const mark = (over: Partial<BuyoutMark> = {}): BuyoutMark => ({
  dealId: 'deal1',
  itemId: 'item1',
  buyoutDate: '2026-06-15',
  startDate: '2026-06-15',
  boughtPoints: '12',
  signedPercent: '25',
  state: 'active',
  ...over,
});

const read = (file: string) => readFileSync(join(__dirname, '..', file), 'utf8');

describe('buyout marks on the screens (D-322)', () => {
  it('an edit form gets the share as signed, never the effective one', () => {
    // a partial buyout: 12 of the seller's 25 points; the read row shows the effective 13
    expect(signedPercent({ percent: '13', buyout: mark() })).toBe('25');
    expect(signedPercent({ percent: '40' })).toBe('40');
    const rows = signedShares([
      { artistId: 'a1', percent: '13', buyout: mark() },
      { artistId: 'a2', percent: '40' },
    ]);
    expect(rows.map((r) => [r.artistId, r.percent])).toEqual([['a1', '25'], ['a2', '40']]);
  });

  it('a whole buyout (effective 0) still pre-fills the signed share', () => {
    expect(signedPercent({ percent: '0', buyout: mark({ boughtPoints: null, signedPercent: '30' }) })).toBe('30');
  });

  it('an action names the stored version of a piece', () => {
    expect(actionSplitId({ id: 'v1~2026-06', baseSplitId: 'v1' })).toBe('v1');
    expect(actionSplitId({ id: 'v1', baseSplitId: 'v1' })).toBe('v1');
    expect(actionSplitId({ id: 'v2' })).toBe('v2');
  });

  it('only active and waiting_document act', () => {
    expect(buyoutActs('active')).toBe(true);
    expect(buyoutActs('waiting_document')).toBe(true);
    for (const s of ['inactive_document', 'seller_not_in_split', 'no_split', 'cancelled'] as const) expect(buyoutActs(s)).toBe(false);
    expect(hasActingBuyout([{ shares: [{ percent: '10', buyout: mark({ state: 'inactive_document' }) }] }])).toBe(false);
    expect(hasActingBuyout([{ shares: [{ percent: '10' }] }, { shares: [{ percent: '0', buyout: mark({ state: 'waiting_document' }) }] }])).toBe(true);
  });

  it('shows dates as DD.MM.YYYY and knows «с самого начала»', () => {
    expect(dayText('2026-06-15')).toBe('15.06.2026');
    expect(dayText('2026-06')).toBe('2026-06');
    expect(fromStart('1970-01-01')).toBe(true);
    expect(fromStart('2026-06-15')).toBe(false);
  });

  it('every split form pre-fills the signed share and every split action names the stored version', () => {
    // «Изменить сплит с месяца» and the replace-document dialog read the share through the helper, never `sh.percent` alone
    expect(read('src/pages/catalog/track/SplitDialogs.tsx')).toMatch(/percent: signedPercent\(sh\)/);
    const dialogs = read('src/pages/work/actions/dialogs.tsx');
    expect(dialogs).toMatch(/signedShares\(split\.shares\)/);
    expect(dialogs).toMatch(/api\.splits\.confirm\(actionSplitId/);
    for (const file of ['src/pages/catalog/track/RulesTab.tsx', 'src/pages/reference/splits/SplitHistoryPanel.tsx']) {
      const text = read(file);
      expect(text, file).not.toMatch(/splitId=\{[a-z.]*\.id\}/);
    }
  });
});
