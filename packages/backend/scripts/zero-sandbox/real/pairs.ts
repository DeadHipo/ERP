/**
 * The pairs of the parity kit as a map: ERP label ↔ zero-erp label, ERP pseudonym ↔ zero-erp participant.
 *
 * The two systems share no id. The parity kit (`docs/идеи/интеграция_в_zero/результат/parity_kit/compare.ts`,
 * version 5) pairs them from two export files of salted hashes; it reports differences and keeps the pairs to itself.
 * This file repeats ITS pairing, step for step, over the same two export files, and returns the map: the kit is not
 * changed (its copy in zero-erp is byte for byte the same, and this step changes nothing there). Each block names
 * the lines of the kit it repeats; `three-way.ts` checks the number of pairs against the kit's own `summary.json`.
 *
 * The export files hold ids and hashes, never a name; they live outside the repository.
 */
import { readFileSync } from 'node:fs';

type Row = Record<string, string>;
type Export = Map<string, Row[]>;

// compare.ts «reading an export»
function parseCsvLine(line: string): string[] {
  if (!line.includes('"')) return line.split(',');
  const out: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line.charAt(i);
    if (quoted) {
      if (ch === '"' && line.charAt(i + 1) === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      out.push(cell);
      cell = '';
    } else cell += ch;
  }
  out.push(cell);
  return out;
}
function readExport(path: string): Export {
  const out: Export = new Map();
  let rows: Row[] | null = null;
  let header: string[] | null = null;
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    if (line.startsWith('#section ')) {
      rows = [];
      header = null;
      out.set(line.slice(9).trim(), rows);
      continue;
    }
    if (rows === null || line === '') continue;
    const cells = parseCsvLine(line);
    if (header === null) {
      header = cells;
      continue;
    }
    const row: Row = {};
    for (const [i, name] of header.entries()) row[name] = cells[i] ?? '';
    rows.push(row);
  }
  if (!out.has('end')) throw new Error(`${path}: the export is not complete (no «#section end»)`);
  return out;
}

// compare.ts «small helpers»
const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const get = (r: Row, f: string): string => r[f] ?? '';
const day = (t: string) => t.slice(0, 10);
const OPEN_START = '2000-01-01';
const startOf = (t: string) => (t !== '' && day(t) <= OPEN_START ? `${OPEN_START}T00:00:00` : t);
const normIsrc = (t: string) => t.replace(/[-\s]/g, '').toUpperCase();
function scaled(text: string, scale: number): bigint {
  const negative = text.startsWith('-');
  const [whole = '0', frac = ''] = (negative ? text.slice(1) : text).split('.');
  const v = BigInt(whole === '' ? '0' : whole) * 10n ** BigInt(scale) + BigInt(frac.padEnd(scale, '0').slice(0, scale) || '0');
  return negative ? -v : v;
}
const push = <K, V>(m: Map<K, V[]>, k: K, v: V) => {
  const list = m.get(k);
  if (list) list.push(v);
  else m.set(k, [v]);
};
const add = <K, V>(m: Map<K, Set<V>>, k: K, v: V) => {
  const set = m.get(k);
  if (set) set.add(v);
  else m.set(k, new Set([v]));
};
function canon(rows: Row[]): (id: string) => string {
  const into = new Map(rows.map((r) => [get(r, 'participant_id'), get(r, 'merged_into_id')]));
  const memo = new Map<string, string>();
  return (id: string) => {
    const known = memo.get(id);
    if (known !== undefined) return known;
    let at = id;
    for (let hops = 0; into.get(at); hops++) {
      if (hops > into.size) break;
      at = into.get(at) as string;
    }
    memo.set(id, at);
    return at;
  };
}

export interface PairMap {
  /** zero-erp label id → ERP label id. */
  labelOfZero: Map<string, string>;
  /** Canonical zero-erp participant ↔ canonical ERP pseudonym. One to one. */
  nickOfZero: Map<string, string>;
  zeroOfNick: Map<string, string>;
  /** The surviving row of an id, on each side. */
  zeroCanon: (participantId: string) => string;
  erpCanon: (artistId: string) => string;
  counts: { erpNicks: number; zeroParticipants: number; pairs: number; byName: number; byHoldings: number; byLooseName: number; byWhatItHolds: number };
}

export function pairMap(erpPath: string, zeroPath: string): PairMap {
  const erp = readExport(erpPath);
  const zero = readExport(zeroPath);
  const E = (s: string) => erp.get(s) ?? [];
  const Z = (s: string) => zero.get(s) ?? [];
  const metaOf = (x: Export) => new Map((x.get('meta') ?? []).map((r) => [get(r, 'key'), get(r, 'value')]));
  if (metaOf(erp).get('side') !== 'erp' || metaOf(zero).get('side') !== 'zero') throw new Error('pairs: the first file must be the export of export_erp.ts and the second the export of export.sql');
  if (metaOf(erp).get('salt_check') !== metaOf(zero).get('salt_check')) throw new Error('pairs: the two exports were made with different salts');
  const ownersOff = metaOf(zero).get('owners') !== 'on' || metaOf(erp).get('owners') !== 'on';

  // compare.ts «labels» (without --label-map)
  const erpLabelIds = E('labels').map((l) => get(l, 'label_id'));
  const labelOfZero = new Map<string, string>();
  {
    const byHash = new Map<string, string[]>();
    for (const l of E('labels')) for (const h of new Set([get(l, 'name_hash'), get(l, 'name_hash_lower')])) push(byHash, h, get(l, 'label_id'));
    const taken = new Set<string>();
    for (const l of Z('labels')) {
      const hit = [byHash.get(get(l, 'name_hash')), byHash.get(get(l, 'name_hash_lower'))].find((c) => c?.length === 1)?.[0];
      if (hit && erpLabelIds.includes(hit) && !taken.has(hit)) {
        labelOfZero.set(get(l, 'label_id'), hit);
        taken.add(hit);
      }
    }
  }
  const zl = (zeroLabelId: string) => labelOfZero.get(zeroLabelId) ?? `?L:${zeroLabelId}`;

  // compare.ts «raw structures of both sides»: what a participant holds
  const eCanon = canon(E('participants'));
  const zCanon = canon(Z('participants'));
  const zTrackKey = new Map<string, { label: string; isrc: string }>();
  for (const t of Z('tracks')) zTrackKey.set(get(t, 'track_id'), { label: zl(get(t, 'label_id')), isrc: get(t, 'isrc') === '<text>' ? '' : normIsrc(get(t, 'isrc')) });
  const zSplitRows = new Map<string, Row[]>();
  for (const r of Z('split_rows')) push(zSplitRows, get(r, 'split_id'), r);
  const zSplitsOfTrack = new Map<string, Row[]>();
  for (const s of Z('splits')) {
    const track = zTrackKey.get(get(s, 'track_id'));
    if (track && track.isrc !== '') push(zSplitsOfTrack, `${track.label}|${track.isrc}`, s);
  }
  const eSplitRows = new Map<string, Row[]>();
  for (const r of E('split_rows')) push(eSplitRows, get(r, 'split_id'), r);
  const eSplitsOfIsrc = new Map<string, Row[]>();
  for (const s of E('splits')) push(eSplitsOfIsrc, normIsrc(get(s, 'isrc')), s);
  const eHolds = new Map<string, Set<string>>();
  const zHolds = new Map<string, Set<string>>();
  const item = (isrc: string, s: Row, r: Row) => `s|${isrc}|${day(startOf(get(s, 'effective_from')))}|${scaled(get(r, 'share_percent'), 6)}`;
  for (const [isrc, list] of eSplitsOfIsrc)
    for (const s of list) for (const r of eSplitRows.get(get(s, 'split_id')) ?? []) if (get(r, 'participant_id') !== '') add(eHolds, eCanon(get(r, 'participant_id')), item(isrc, s, r));
  for (const [key, list] of zSplitsOfTrack) {
    const isrc = key.slice(key.indexOf('|') + 1);
    for (const s of list) for (const r of zSplitRows.get(get(s, 'split_id')) ?? []) if (get(r, 'participant_id') !== '') add(zHolds, zCanon(get(r, 'participant_id')), item(isrc, s, r));
  }
  const entryItem = (r: Row, label: string) => `e|${label}|${get(r, 'occurred_on')}|${get(r, 'direction')}|${get(r, 'category')}|${scaled(get(r, 'amount'), 2)}`;
  for (const r of E('entries')) add(eHolds, eCanon(get(r, 'participant_id')), entryItem(r, get(r, 'label_id')));
  for (const r of Z('entries')) add(zHolds, zCanon(get(r, 'participant_id')), entryItem(r, zl(get(r, 'label_id'))));
  if (!ownersOff) {
    const eOwnerKeys = new Map<string, Set<string>>();
    for (const r of E('performers')) for (const h of get(r, 'name_hashes').split('|').filter(Boolean)) add(eOwnerKeys, get(r, 'performer_id'), h);
    const zPerformerKeys = new Map<string, Set<string>>();
    for (const r of Z('performers')) for (const h of [get(r, 'name_hash'), get(r, 'name_hash_full')].filter(Boolean)) add(zPerformerKeys, get(r, 'performer_id'), h);
    for (const r of E('participants')) for (const h of eOwnerKeys.get(get(r, 'performer_ids')) ?? []) add(eHolds, eCanon(get(r, 'participant_id')), `o|${h}`);
    for (const r of Z('participants'))
      for (const performer of get(r, 'performer_ids').split('|').filter(Boolean)) for (const h of zPerformerKeys.get(performer) ?? []) add(zHolds, zCanon(get(r, 'participant_id')), `o|${h}`);
  }
  const overlap = (nick: string, p: string) => {
    const a = eHolds.get(nick);
    const b = zHolds.get(p);
    if (!a || !b) return 0;
    let k = 0;
    for (const x of a.size <= b.size ? a : b) if ((a.size <= b.size ? b : a).has(x)) k++;
    return k;
  };

  // compare.ts «pseudonyms: ERP nick ↔ zero participant»
  const eNames = new Map<string, { exact: string[]; loose: string[] }[]>();
  for (const a of E('aliases'))
    push(eNames, eCanon(get(a, 'participant_id')), {
      exact: [...new Set([get(a, 'name_hash'), get(a, 'alt_name_hash')].filter(Boolean))],
      loose: [...new Set([get(a, 'loose_hash'), get(a, 'alt_loose_hash')].filter(Boolean))],
    });
  const zExact = new Map<string, Set<string>>();
  const zLoose = new Map<string, Set<string>>();
  for (const a of Z('aliases')) {
    const p = zCanon(get(a, 'participant_id'));
    add(zExact, get(a, 'name_hash'), p);
    if (get(a, 'loose_hash') !== '') add(zLoose, get(a, 'loose_hash'), p);
  }
  const eNicks = [...new Set(E('participants').map((p) => eCanon(get(p, 'participant_id'))))].sort(byText);
  const zParticipants = [...new Set(Z('participants').map((p) => zCanon(get(p, 'participant_id'))))].sort(byText);
  const eHashes = new Map<string, Set<string>>();
  for (const [nick, names] of eNames) eHashes.set(nick, new Set(names.flatMap((x) => x.exact)));

  const nickOfZero = new Map<string, string>();
  const zeroOfNick = new Map<string, string>();
  const counts = { erpNicks: eNicks.length, zeroParticipants: zParticipants.length, pairs: 0, byName: 0, byHoldings: 0, byLooseName: 0, byWhatItHolds: 0 };
  const link = (nick: string, p: string, how: 'byName' | 'byHoldings' | 'byLooseName' | 'byWhatItHolds') => {
    nickOfZero.set(p, nick);
    zeroOfNick.set(nick, p);
    counts[how]++;
    counts.pairs++;
  };
  const candidates = new Map<string, Set<string>>();
  const claimants = new Map<string, Set<string>>();
  for (const nick of eNicks)
    for (const h of eHashes.get(nick) ?? [])
      for (const p of zExact.get(h) ?? []) {
        add(candidates, nick, p);
        add(claimants, p, nick);
      }
  // one name, one participant on each side
  for (const [nick, set] of candidates) {
    const [p] = [...set];
    if (set.size === 1 && p !== undefined && claimants.get(p)?.size === 1) link(nick, p, 'byName');
  }
  // the rest (homonyms, merges that differ): the pair that shares the most of what it holds goes first
  {
    const edges: { n: string; p: string; score: number }[] = [];
    for (const [nick, set] of candidates) if (!zeroOfNick.has(nick)) for (const p of set) edges.push({ n: nick, p, score: overlap(nick, p) });
    edges.sort((a, b) => b.score - a.score || byText(a.n, b.n) || byText(a.p, b.p));
    for (const e of edges) {
      if (zeroOfNick.has(e.n) || nickOfZero.has(e.p)) continue;
      const free = [...(candidates.get(e.n) ?? [])].filter((p) => !nickOfZero.has(p));
      const rivals = [...(claimants.get(e.p) ?? [])].filter((nick) => !zeroOfNick.has(nick));
      if (e.score === 0 && (free.length > 1 || rivals.length > 1)) continue;
      link(e.n, e.p, 'byHoldings');
    }
  }
  const unresolved = new Set<string>();
  for (const nick of candidates.keys()) if (!zeroOfNick.has(nick)) unresolved.add(nick);
  // no alias with the name: the loose key, then what the participant holds
  for (const nick of eNicks) {
    if (zeroOfNick.has(nick) || candidates.has(nick)) continue;
    const loose = new Set<string>();
    for (const name of eNames.get(nick) ?? []) for (const h of name.loose) for (const p of zLoose.get(h) ?? []) if (!nickOfZero.has(p)) loose.add(p);
    const [p] = [...loose];
    if (loose.size === 1 && p !== undefined) link(nick, p, 'byLooseName');
  }
  {
    const index = new Map<string, string[]>();
    for (const p of zParticipants) if (!nickOfZero.has(p)) for (const held of zHolds.get(p) ?? []) push(index, held, p);
    const best = (nick: string): { p: string; shared: number } | null => {
      const hits = new Map<string, number>();
      for (const held of eHolds.get(nick) ?? []) for (const p of index.get(held) ?? []) hits.set(p, (hits.get(p) ?? 0) + 1);
      const [first, second] = [...hits].sort(([, a], [, b]) => b - a);
      if (!first || (second && second[1] === first[1])) return null;
      return { p: first[0], shared: first[1] };
    };
    const proposals = new Map<string, { n: string; shared: number }[]>();
    for (const nick of eNicks) {
      if (zeroOfNick.has(nick) || unresolved.has(nick)) continue;
      const hit = best(nick);
      const size = eHolds.get(nick)?.size ?? 0;
      if (hit && hit.shared * 2 >= size) push(proposals, hit.p, { n: nick, shared: hit.shared });
    }
    const structural = new Map<string, string>();
    for (const [p, list] of proposals) {
      const [only] = list;
      if (list.length === 1 && only) structural.set(only.n, p);
    }
    for (const nick of eNicks) {
      if (zeroOfNick.has(nick) || unresolved.has(nick)) continue;
      const p = structural.get(nick);
      if (p !== undefined) link(nick, p, 'byWhatItHolds');
    }
  }
  return { labelOfZero, nickOfZero, zeroOfNick, zeroCanon: zCanon, erpCanon: eCanon, counts };
}
