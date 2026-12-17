import { describe, expect, it } from 'vitest';
import { trackRowsText } from '../src/pages/reference/publishing-v2/track-rows';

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
