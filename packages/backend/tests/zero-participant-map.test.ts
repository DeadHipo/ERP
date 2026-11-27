import { describe, expect, it } from 'vitest';
import { nameKey, proposeParticipantMap, type ZeroSplitRow } from '../scripts/zero-sync/participant-map';
import { newFacade } from './helpers/fixtures';

// D-302: the map «participant of zero-erp → pseudonym of the ERP». Synthetic names and ids only.

const A = 'QZTST2600001';
const B = 'QZTST2600002';
const C = 'QZTST2600003';

const row = (isrc: string, ...people: [string, string][]): ZeroSplitRow => ({
  isrc,
  participants: [{ id: '', name: '', isLabelShare: true }, ...people.map(([id, name]) => ({ id, name, isLabelShare: false }))],
});

describe('the proposal of the map (pure)', () => {
  it('keys a name without case, spaces and signs', () => {
    expect(nameKey('Broken.')).toBe(nameKey('broken'));
    expect(nameKey('DJ  Alpha')).toBe(nameKey('dj-alpha'));
    expect(nameKey('Alpha')).not.toBe(nameKey('Alpha 2'));
  });

  it('prefers a pseudonym on the same ISRC, then a single name, else unresolved', () => {
    const { decisions, unresolved } = proposeParticipantMap({
      rows: [row(A, ['z1', 'Alpha'], ['z2', 'Beta.']), row(B, ['z1', 'Alpha'], ['z3', 'Gamma']), row(C, ['z4', 'Delta'], ['z5', 'Nobody'])],
      artists: [
        { id: 'a1', pseudonym: 'ALPHA' },
        { id: 'a1x', pseudonym: 'alpha' },
        { id: 'b1', pseudonym: 'Beta' },
        { id: 'g1', pseudonym: 'Gamma' },
        { id: 'd1', pseudonym: 'Delta' },
        { id: 'd2', pseudonym: 'DELTA' },
      ],
      erpOnIsrc: new Map([
        [A, new Set(['a1x', 'b1'])],
        [B, new Set(['a1x'])],
      ]),
    });
    expect(decisions).toEqual([
      // two pseudonyms are named Alpha: the one in force on its ISRCs wins
      { zeroParticipantId: 'z1', zeroName: 'Alpha', artistId: 'a1x', source: 'name_isrc' },
      { zeroParticipantId: 'z2', zeroName: 'Beta.', artistId: 'b1', source: 'name_isrc' },
      // Gamma stands on B in zero only: one pseudonym of that name
      { zeroParticipantId: 'z3', zeroName: 'Gamma', artistId: 'g1', source: 'name' },
    ]);
    expect(unresolved).toEqual([
      { zeroParticipantId: 'z4', zeroName: 'Delta', reason: 'ambiguous', candidates: ['d1', 'd2'], isrcs: 1, isrcsInErp: 0 },
      { zeroParticipantId: 'z5', zeroName: 'Nobody', reason: 'none', candidates: [], isrcs: 1, isrcsInErp: 0 },
    ]);
  });

  it('takes an override of the operator over anything found', () => {
    const { decisions, unresolved } = proposeParticipantMap({
      rows: [row(A, ['z1', 'Alpha'], ['z5', 'Nobody'])],
      artists: [{ id: 'a1', pseudonym: 'Alpha' }],
      erpOnIsrc: new Map([[A, new Set(['a1'])]]),
      overrides: new Map([
        ['z1', 'other'],
        ['z5', 'n1'],
      ]),
    });
    expect(decisions.map((d) => [d.zeroParticipantId, d.artistId, d.source])).toEqual([
      ['z1', 'other', 'manual'],
      ['z5', 'n1', 'manual'],
    ]);
    expect(unresolved).toEqual([]);
  });
});

describe('the stored map (facade)', () => {
  it('writes, resolves a merge, keeps a manual decision and refuses an unknown pseudonym', async () => {
    const f = await newFacade();
    const o = f.modules.owners;
    const alpha = await o.createArtist({ pseudonym: 'Alpha' });
    const alpha2 = await o.createArtist({ pseudonym: 'Alpha Two' });
    const beta = await o.createArtist({ pseudonym: 'Beta' });

    expect(
      await f.setZeroParticipants(
        [
          { zeroParticipantId: 'z1', zeroName: 'Alpha', artistId: alpha.id, source: 'name_isrc' },
          { zeroParticipantId: 'z2', zeroName: 'Beta', artistId: beta.id, source: 'manual' },
        ],
        'tester',
      ),
    ).toEqual({ written: 2, unchanged: 0, keptManual: 0 });

    // the same again changes nothing; a found decision never replaces a manual one
    expect(
      await f.setZeroParticipants(
        [
          { zeroParticipantId: 'z1', zeroName: 'Alpha', artistId: alpha.id, source: 'name_isrc' },
          { zeroParticipantId: 'z2', zeroName: 'Beta', artistId: alpha.id, source: 'name' },
        ],
        'tester',
      ),
    ).toEqual({ written: 0, unchanged: 1, keptManual: 1 });

    // a merged pseudonym reads as its survivor and is stored as it
    await o.mergeArtists(alpha.id, alpha2.id, 'test');
    await f.setZeroParticipants([{ zeroParticipantId: 'z3', zeroName: 'Alpha', artistId: alpha.id, source: 'manual' }], 'tester');
    const map = new Map((await f.zeroParticipantMap()).map((r) => [r.zeroParticipantId, r]));
    expect([map.get('z1')?.artistId, map.get('z1')?.pseudonym]).toEqual([alpha2.id, 'Alpha Two']);
    expect([map.get('z2')?.artistId, map.get('z2')?.source]).toEqual([beta.id, 'manual']);
    expect(map.get('z3')?.artistId).toBe(alpha2.id);

    // all or nothing
    await expect(
      f.setZeroParticipants(
        [
          { zeroParticipantId: 'z4', zeroName: 'X', artistId: beta.id, source: 'manual' },
          { zeroParticipantId: 'z5', zeroName: 'Y', artistId: 'nope', source: 'manual' },
        ],
        'tester',
      ),
    ).rejects.toMatchObject({ code: 'not_found' });
    expect((await f.zeroParticipantMap()).map((r) => r.zeroParticipantId).sort()).toEqual(['z1', 'z2', 'z3']);
    await expect(f.setZeroParticipants([], ' ')).rejects.toMatchObject({ code: 'operator_required' });
  });
});
