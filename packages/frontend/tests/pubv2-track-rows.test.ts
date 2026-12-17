import { describe, expect, it } from 'vitest';
import { trackGivesText, trackRowsText } from '../src/pages/reference/publishing-v2/track-rows';
import { ru } from '../src/i18n/ru';

const label = (share: string) => `лейблу ${share} %`;

describe('the rows of a track source and the label part of the line from the API (P32)', () => {
  it('prints the label part the API gives, as it is (no subtraction on the client)', () => {
    expect(trackRowsText([{ pseudonym: 'TEST ARTIST', share: '50' }], '50', label)).toBe('TEST ARTIST 50 %, лейблу 50 %');
    // rows rounded to 4 decimals do not sum to the true rest: the API's exact label part is printed
    const thirds = ['A', 'B', 'C'].map((pseudonym) => ({ pseudonym, share: '1.6667' }));
    expect(trackRowsText(thirds, '95', label)).toBe('A 1.6667 % + B 1.6667 % + C 1.6667 %, лейблу 95 %');
  });

  it('no label part when the API gives 0 or none', () => {
    expect(trackRowsText([{ pseudonym: 'A', share: '60' }, { pseudonym: 'B', share: '40' }], '0', label)).toBe('A 60 % + B 40 %');
    expect(trackRowsText([{ pseudonym: 'A', share: '60' }], null, label)).toBe('A 60 %');
  });
});

describe('a track that gives nobody anything prints the reason of the API (D-387)', () => {
  const words = { labelPart: label, empty: ru.reference.publishingV2.source.trackEmpty, nothing: 'никто' };
  it('one sentence per reason, the label part not computed', () => {
    expect(trackGivesText({ rows: [], labelShare: '100', empty: 'no_split' }, words)).toBe('у трека нет сплита на этот месяц: всё лейблу');
    expect(trackGivesText({ rows: [], labelShare: '100', empty: 'no_artists' }, words)).toBe('в сплите трека нет артистов с долей (только MC или нулевые доли): всё лейблу');
    expect(trackGivesText({ rows: [], labelShare: '100', empty: 'all_bought' }, words)).toBe('доли артистов выкуплены: всё лейблу');
    expect(trackGivesText({ rows: [], labelShare: null, empty: null }, words)).toBe('никто');
  });
  it('rows win over the reason', () => {
    expect(trackGivesText({ rows: [{ pseudonym: 'A', share: '10' }], labelShare: '90', empty: null }, words)).toBe('A 10 %, лейблу 90 %');
  });
});
