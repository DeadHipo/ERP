/**
 * The proposal of the map «participant of zero-erp → pseudonym of the ERP» (D-302), a pure function: the loader
 * `load-participant-map.ts` reads the inputs and writes the decisions through the facade; the tests call it directly.
 *
 * A participant is matched by the key of its name (the normal form without spaces and signs: «broken.» = «broken»):
 * - `name_isrc`: a pseudonym with that key stands in force on an ISRC where the participant stands in zero-erp
 *   (the most frequent one when several do);
 * - `name`: no common ISRC, but exactly one pseudonym of the registry has that key;
 * - an override of the operator (`manual`) wins over both;
 * - otherwise the participant is unresolved: `ambiguous` (several pseudonyms with that key) or `none`.
 */
import { normalizeName } from '../../src/shared/identifiers';

export interface ZeroSplitRow {
  isrc: string;
  participants: { id: string; name: string; isLabelShare: boolean }[];
}

export interface ProposedDecision {
  zeroParticipantId: string;
  zeroName: string;
  artistId: string;
  source: 'name_isrc' | 'name' | 'manual';
}

export interface Unresolved {
  zeroParticipantId: string;
  zeroName: string;
  reason: 'ambiguous' | 'none';
  /** The pseudonyms with the same key (ambiguous only). */
  candidates: string[];
  isrcs: number;
  /** Of them, the ISRCs that have a split or a participation in force in the ERP. */
  isrcsInErp: number;
}

export const nameKey = (raw: string): string => normalizeName(raw).replace(/ /g, '');

export function proposeParticipantMap(input: {
  rows: readonly ZeroSplitRow[];
  /** The live pseudonyms (merged ones left out). */
  artists: readonly { id: string; pseudonym: string }[];
  /** The pseudonyms in force per ISRC in the ERP (split rows and participations). */
  erpOnIsrc: ReadonlyMap<string, ReadonlySet<string>>;
  overrides?: ReadonlyMap<string, string>;
}): { decisions: ProposedDecision[]; unresolved: Unresolved[] } {
  const byKey = new Map<string, string[]>();
  for (const a of input.artists) {
    const k = nameKey(a.pseudonym);
    if (!k) continue;
    byKey.set(k, [...(byKey.get(k) ?? []), a.id]);
  }
  const names = new Map<string, string>();
  const isrcsOf = new Map<string, Set<string>>();
  for (const r of input.rows) {
    for (const p of r.participants) {
      if (p.isLabelShare || !p.id) continue;
      names.set(p.id, p.name);
      const s = isrcsOf.get(p.id) ?? new Set<string>();
      s.add(r.isrc);
      isrcsOf.set(p.id, s);
    }
  }
  const decisions: ProposedDecision[] = [];
  const unresolved: Unresolved[] = [];
  for (const [id, name] of [...names].sort((a, b) => a[1].localeCompare(b[1]) || a[0].localeCompare(b[0]))) {
    const isrcs = isrcsOf.get(id) ?? new Set<string>();
    const override = input.overrides?.get(id);
    if (override) {
      decisions.push({ zeroParticipantId: id, zeroName: name, artistId: override, source: 'manual' });
      continue;
    }
    const same = byKey.get(nameKey(name)) ?? [];
    const hits = new Map<string, number>();
    let inErp = 0;
    for (const isrc of isrcs) {
      const there = input.erpOnIsrc.get(isrc);
      if (!there) continue;
      inErp++;
      for (const a of same) if (there.has(a)) hits.set(a, (hits.get(a) ?? 0) + 1);
    }
    const best = [...hits].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
    if (best) decisions.push({ zeroParticipantId: id, zeroName: name, artistId: best[0], source: 'name_isrc' });
    else if (same.length === 1) decisions.push({ zeroParticipantId: id, zeroName: name, artistId: same[0] as string, source: 'name' });
    else
      unresolved.push({
        zeroParticipantId: id,
        zeroName: name,
        reason: same.length > 1 ? 'ambiguous' : 'none',
        candidates: same,
        isrcs: isrcs.size,
        isrcsInErp: inErp,
      });
  }
  return { decisions, unresolved };
}
