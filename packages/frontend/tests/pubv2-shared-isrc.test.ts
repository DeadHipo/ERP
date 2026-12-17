import { describe, expect, it } from 'vitest';
import { sharedHint, sharedTitles } from '../src/pages/reference/publishing-v2/shared-isrc';

describe('the other songs of the songwriter on the same ISRC (the warning of P32)', () => {
  it('names each other song once, in the order of the API', () => {
    expect(
      sharedTitles([
        { title: 'Song A Twice' },
        { title: 'Song A Again' },
        { title: 'Song A Twice' },
      ]),
    ).toBe('«Song A Twice», «Song A Again»');
  });

  it('nothing to name: an empty text', () => {
    expect(sharedTitles([])).toBe('');
  });

  it('one sentence per ISRC with its own songs', () => {
    const list = [
      { isrc: 'QZTST2600001', title: 'Song A Twice' },
      { isrc: 'QZTST2600002', title: 'Song A Again' },
      { isrc: 'QZTST2600001', title: 'Song A Again' },
    ];
    expect(sharedHint(list, (isrc, titles) => `${isrc}: ${titles}`)).toBe('QZTST2600001: «Song A Twice», «Song A Again»; QZTST2600002: «Song A Again»');
  });
});
