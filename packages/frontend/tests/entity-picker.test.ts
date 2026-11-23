import { describe, expect, it } from 'vitest';
import type { SearchResult } from '@erp/shared/api-responses';
import { pickItems } from '../src/components/fields/EntityPicker';

// D-285: the search answers a track once per catalog row (one per release); the list box of the picker throws on a
// repeated key and the page goes blank, so the options are one per id, the first one winning.
describe('pickItems', () => {
  it('gives a track of several releases once', () => {
    const data = {
      owners: [],
      artists: [],
      documents: [],
      labels: [],
      tracks: [
        { isrc: 'CA5KR2544289', title: 'First' },
        { isrc: 'CA5KR2544289', title: 'Second' },
        { isrc: 'CA5KR2544290', title: 'Other' },
        { isrc: null, title: 'No ISRC' },
      ],
    } as unknown as SearchResult;
    expect(pickItems('tracks', data)).toEqual([
      { id: 'CA5KR2544289', label: 'CA5KR2544289 · First' },
      { id: 'CA5KR2544290', label: 'CA5KR2544290 · Other' },
    ]);
  });
});
