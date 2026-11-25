/**
 * The stored results of the earnings engine of zero-erp `main` in the local copy, and a replay of ITS base rule.
 *
 * Read (the same read-only snapshot as `adapter-main.ts`): the runs in force (every run that is not `superseded`), their frozen source
 * lines, their allocations, the split snapshot of each run with its frozen rows, the overlay rules recorded per line.
 * Nothing is written. No name is read: the artist name of a line (`hints`, `dimensions`) is not selected.
 *
 * The replay exists to name causes, not to produce a number of its own. It repeats the base division of zero-erp
 * (`apps/backend/src/earnings/standard-split.calculator.ts` `divideStandardSplit`, read from git objects of `main`) and
 * its choice of a version (`earning-split-snapshot.ts` `selectEffectiveSplit`) with every rule as a switch, so that one
 * switch is flipped per step (`three-way.ts`). There are TWO rules of zero-erp, and they must not be mixed: `RUNS_RULE`,
 * what the stored runs of 2026-10-20 were computed with, and `MAIN_TODAY_RULE`, what the code of `main` does today. Overlays (additional participation,
 * buyout, share redistribution) and the no-split pool of a label policy are NOT replayed: the lines they touched are
 * named by what the run itself recorded (`earning_line_rules`).
 */
import { parsePico } from '../../../src/shared/money';
import { normalizeIsrc } from '../../../src/shared/identifiers';
import { hundredths, type MainRows, type Query } from './adapter-main';

export interface TheirRun {
  id: string;
  labelId: string;
  /** YYYY-MM */
  month: string;
}
export interface TheirLine {
  id: string;
  runId: string;
  labelId: string;
  month: string;
  /** The ISRC as the report wrote it, normalized; '' for a line without one. */
  isrc: string;
  trackId: string | null;
  /** The economic date of the line: the first day of its sales month (`economic_date_policy = sales_month`). */
  salesDay: string;
  net: bigint;
}
/** recipient → pico. A recipient is `P:<participant id>`, `house`, or `unresolved:<reason>`. */
export type Shares = Map<string, bigint>;
export interface Person {
  key: string;
  participantId: string | null;
  hundredths: bigint;
  isLabelShare: boolean;
}

/** `EarningRunStatus` of zero-erp `main`. */
export const RUN_STATUSES = ['draft', 'calculated', 'review_required', 'validated', 'failed', 'superseded'] as const;
/** The statuses whose allocations are a finished result. */
export const COMPUTED_STATUSES = ['calculated', 'review_required', 'validated'] as const;

export interface TheirResults {
  runs: TheirRun[];
  /** Runs that are not in force (superseded): counted only. */
  otherRuns: number;
  lines: TheirLine[];
  /** line id → what the run stored. */
  stored: Map<string, Shares>;
  /** `run|track|day` → the frozen rows of the version the run chose; null = the run found no version. */
  frozen: Map<string, { splitId: string; people: Person[] } | null>;
  /** line id → the kinds of the overlay rules the run applied to it. */
  overlays: Map<string, string[]>;
  economicPolicies: string[];
  /** The economic date policy the runs in force carry. */
  runPolicies: string[];
  statuses: Record<string, number>;
  /** run id → when it froze its splits (the first snapshot row), `YYYY-MM-DD HH24:MI:SS.MS`. */
  frozenAt: Map<string, string>;
  /** split id → the last time the version or one of its rows was created, accepted or updated; track id → its creation. */
  splitTouched: Map<string, string>;
  trackCreated: Map<string, string>;
  /** The ledger, as counters for the next step: category, source type, direction → entries, participants, sum. */
  ledger: { category: string; sourceType: string; direction: string; label: string; recoupable: string; entries: number; participants: number; amount: string }[];
  counts: Record<string, number>;
}

export async function readTheirResults(q: Query): Promise<TheirResults> {
  const allRuns = await q<{ id: string; label_id: string; month: string; status: string; policy: string }>(
    `SELECT id, label_id, to_char(reporting_period, 'YYYY-MM') AS month, status::text AS status, economic_date_policy::text AS policy FROM earning_runs ORDER BY label_id, reporting_period, id`,
  );
  // a run in force is every run that is not superseded; a status this file does not know stops the read
  const unknown = allRuns.filter((r) => !(RUN_STATUSES as readonly string[]).includes(r.status));
  if (unknown.length > 0) throw new Error(`their-engine: ${unknown.length} run(s) of an unknown status (${[...new Set(unknown.map((r) => r.status))].join(', ')})`);
  const inForce = allRuns.filter((r) => r.status !== 'superseded');
  const notComputed = inForce.filter((r) => !(COMPUTED_STATUSES as readonly string[]).includes(r.status));
  if (notComputed.length > 0) throw new Error(`their-engine: ${notComputed.length} run(s) in force are not computed (${[...new Set(notComputed.map((r) => r.status))].join(', ')}): their allocations are not a result`);
  const runs = inForce.map((r) => ({ id: r.id, labelId: r.label_id, month: r.month }));
  const seen = new Set<string>();
  for (const r of runs) {
    if (seen.has(`${r.labelId}|${r.month}`)) throw new Error('their-engine: two runs in force for one label and month');
    seen.add(`${r.labelId}|${r.month}`);
  }
  const ids = runs.map((r) => r.id);
  const runOf = new Map(runs.map((r) => [r.id, r]));
  const lines = (
    await q<{ id: string; run_id: string; raw_isrc: string | null; track_id: string | null; day: string | null; net: string }>(
      `SELECT id, run_id, raw_isrc, track_id, to_char(economic_effective_date, 'YYYY-MM-DD') AS day, net_revenue::text AS net FROM earning_source_lines WHERE run_id = ANY($1) ORDER BY run_id, id`,
      [ids],
    )
  ).map((l): TheirLine => {
    const run = runOf.get(l.run_id) as TheirRun;
    if (l.day === null) throw new Error('their-engine: a source line without an economic date');
    return { id: l.id, runId: l.run_id, labelId: run.labelId, month: run.month, isrc: normalizeIsrc(l.raw_isrc), trackId: l.track_id, salesDay: l.day, net: parsePico(l.net) };
  });
  const stored = new Map<string, Shares>();
  for (const a of await q<{ line: string; bucket: string; participant: string | null; amount: string; reason: string | null }>(
    `SELECT source_line_id AS line, bucket::text AS bucket, earned_by_participant_id AS participant, exact_amount::text AS amount, unresolved_reason::text AS reason
       FROM earning_allocations WHERE run_id = ANY($1)`,
    [ids],
  )) {
    const key = a.bucket === 'house' ? 'house' : a.bucket === 'unresolved' ? `unresolved:${a.reason ?? ''}` : `P:${a.participant ?? ''}`;
    let shares = stored.get(a.line);
    if (!shares) stored.set(a.line, (shares = new Map()));
    shares.set(key, (shares.get(key) ?? 0n) + parsePico(a.amount));
  }
  const people = new Map<string, Person[]>();
  for (const p of await q<{ composition_id: string; id: string; participant_id: string | null; percent: string; is_label_share: boolean }>(
    `SELECT cp.composition_id, cp.split_participant_id AS id, cp.participant_id, cp.share_percent::text AS percent, cp.is_label_share
       FROM earning_run_split_composition_participants cp JOIN earning_run_split_compositions c ON c.id = cp.composition_id WHERE c.run_id = ANY($1) ORDER BY cp.composition_id, cp.split_participant_id`,
    [ids],
  ))
    people.set(p.composition_id, [...(people.get(p.composition_id) ?? []), { key: p.id, participantId: p.participant_id, hundredths: hundredths(p.percent), isLabelShare: p.is_label_share }]);
  const frozen: TheirResults['frozen'] = new Map();
  let onRelease = 0;
  for (const s of await q<{ run_id: string; track_id: string; day: string; split_id: string | null; composition_id: string | null; composition_key: string }>(
    `SELECT run_id, track_id, to_char(economic_date, 'YYYY-MM-DD') AS day, split_id, composition_id, composition_key FROM earning_run_split_snapshots WHERE run_id = ANY($1)`,
    [ids],
  )) {
    if (s.composition_key !== 'track') {
      onRelease++;
      continue;
    }
    frozen.set(`${s.run_id}|${s.track_id}|${s.day}`, s.split_id === null ? null : { splitId: s.split_id, people: people.get(s.composition_id ?? '') ?? [] });
  }
  const overlays = new Map<string, string[]>();
  for (const r of await q<{ line: string; kind: string; phase: string }>(
    `SELECT lr.source_line_id AS line, v.rule_kind::text AS kind, lr.phase::text AS phase
       FROM earning_line_rules lr JOIN earning_rule_versions v ON v.id = lr.rule_version_id WHERE lr.run_id = ANY($1) AND lr.role = 'overlay' ORDER BY lr.source_line_id, lr.order_index`,
    [ids],
  ))
    overlays.set(r.line, [...new Set([...(overlays.get(r.line) ?? []), r.kind])]);
  const ledger = (
    await q<{ category: string; source_type: string; direction: string; label_id: string; recoupable: string; entries: string; participants: string; amount: string }>(
      `SELECT category::text AS category, source_type::text AS source_type, direction::text AS direction, coalesce(label_id, '') AS label_id, coalesce(recoupable::text, '') AS recoupable,
              count(*)::text AS entries, count(DISTINCT participant_id)::text AS participants, sum(amount)::text AS amount
         FROM financial_entries GROUP BY 1, 2, 3, 4, 5 ORDER BY 1, 2, 3, 4, 5`,
    )
  ).map((r) => ({ category: r.category, sourceType: r.source_type, direction: r.direction, label: r.label_id, recoupable: r.recoupable, entries: Number(r.entries), participants: Number(r.participants), amount: r.amount }));
  const TS = `'YYYY-MM-DD HH24:MI:SS.MS'`;
  const frozenAt = new Map((await q<{ run_id: string; at: string }>(`SELECT run_id, to_char(min(created_at), ${TS}) AS at FROM earning_run_split_snapshots WHERE run_id = ANY($1) GROUP BY 1`, [ids])).map((r) => [r.run_id, r.at]));
  const splitTouched = new Map(
    (
      await q<{ id: string; at: string }>(
        `SELECT s.id, to_char(greatest(s."createdAt", s.updated_at, coalesce(s.accepted_at, s."createdAt"), coalesce((SELECT max(sp."createdAt") FROM split_participants sp WHERE sp.split_id = s.id), s."createdAt")), ${TS}) AS at FROM splits s`,
      )
    ).map((r) => [r.id, r.at]),
  );
  const trackCreated = new Map((await q<{ id: string; at: string }>(`SELECT id, to_char("createdAt", ${TS}) AS at FROM tracks`)).map((r) => [r.id, r.at]));
  const statuses: Record<string, number> = {};
  for (const r of allRuns) statuses[r.status] = (statuses[r.status] ?? 0) + 1;
  const one = async (sql: string) => Number((await q<{ n: string }>(sql))[0]?.n ?? 0);
  return {
    runs,
    otherRuns: allRuns.length - runs.length,
    lines,
    stored,
    frozen,
    overlays,
    economicPolicies: [...new Set(allRuns.map((r) => r.policy))],
    runPolicies: [...new Set(inForce.map((r) => r.policy))],
    statuses,
    frozenAt,
    splitTouched,
    trackCreated,
    ledger,
    counts: {
      'split snapshots on a release (not on a track)': onRelease,
      'earnings_accrual_postings (accruals posted to the ledger)': await one(`SELECT count(*)::text AS n FROM earnings_accrual_postings`),
      'track_buyout_settlements': await one(`SELECT count(*)::text AS n FROM track_buyout_settlements`),
      'earning_rule_versions additional_participation': await one(`SELECT count(*)::text AS n FROM earning_rule_versions WHERE rule_kind::text = 'additional_participation'`),
      'earning_rule_versions buyout': await one(`SELECT count(*)::text AS n FROM earning_rule_versions WHERE rule_kind::text = 'buyout'`),
      'earning_rule_versions share_redistribution': await one(`SELECT count(*)::text AS n FROM earning_rule_versions WHERE rule_kind::text = 'share_redistribution'`),
      'label policy versions with a no-split pool': await one(`SELECT count(*)::text AS n FROM label_earning_policy_versions WHERE params ? 'noSplitFallback'`),
    },
  };
}

// ───────────────────────────── the replay of the base rule ─────────────────────────────

/** `net × hundredths / 10000`, 12 places, half away from zero (`shareAmount`). */
export function shareOf(net: bigint, h: bigint): bigint {
  const negative = net < 0n;
  const product = (negative ? -net : net) * h;
  const rounded = (product * 2n + 10000n) / 20000n;
  return negative ? -rounded : rounded;
}
const sign = (x: bigint) => (x > 0n ? 1 : x < 0n ? -1 : 0);

/**
 * `divideStandardSplit`: the artists by `shareOf`, the house by subtraction; when the sign of the house differs from
 * the sign of the unrounded house, the difference moves to the artist with the largest share. A participant named
 * twice, an artist row without a participant and rows above 100 refuse the line (`invalid_split`); no row at all is
 * `no_split`. (`foreign_participant`, a participant outside the label, does not occur in the stored runs.)
 */
export function divideAsZero(net: bigint, people: readonly Person[]): Shares {
  const whole = (reason: string): Shares => new Map([[`unresolved:${reason}`, net]]);
  if (people.length === 0) return whole('no_split');
  const artists: { key: string; id: string; amount: bigint }[] = [];
  const seen = new Set<string>();
  let total = 0n;
  for (const p of people) {
    if (p.hundredths > 10000n) return whole('invalid_split');
    if (p.isLabelShare) continue;
    if (!p.participantId || seen.has(p.participantId)) return whole('invalid_split');
    seen.add(p.participantId);
    total += p.hundredths;
    artists.push({ key: p.key, id: p.participantId, amount: shareOf(net, p.hundredths) });
  }
  if (total > 10000n) return whole('invalid_split');
  let remainder = net - artists.reduce((s, a) => s + a.amount, 0n);
  const exactSign = total === 10000n ? 0 : sign(net);
  if (sign(remainder) !== exactSign) {
    const target = shareOf(net, 10000n - total);
    const abs = (x: bigint) => (x < 0n ? -x : x);
    const carrier = [...artists].sort((a, b) => (abs(b.amount) > abs(a.amount) ? 1 : abs(b.amount) < abs(a.amount) ? -1 : a.key < b.key ? -1 : a.key > b.key ? 1 : 0))[0];
    if (!carrier) return whole('invalid_split');
    carrier.amount += remainder - target;
    remainder = target;
  }
  const out: Shares = new Map([['house', remainder]]);
  for (const a of artists) out.set(`P:${a.id}`, a.amount);
  return out;
}

/** The rule of the choice of a version, one switch per difference between zero-erp and the ERP. */
export interface ChoiceRule {
  /** The day a version must cover: the first day of the sales month of the line, or of the reporting month (ERP, D-025). */
  date: 'sales_month' | 'reporting_month';
  /** No version covers the day and every version starts later → the earliest one (`main` since c67bfa0d, 2026-10-27). */
  earliestLater: boolean;
  /** No version covers the day → the first version that starts inside that month (`main` since c67bfa0d, 2026-10-27). */
  startsInMonth: boolean;
  /** ERP rule M52: both ends of a period are the first day of their month. */
  floor: boolean;
  /** Two rows of one participant: zero-erp refuses the version, the adapter sums them. */
  duplicates: 'invalid' | 'summed';
}
/**
 * What the stored runs were computed with (2026-10-20): `economic_date_policy = sales_month` on every run, and only a
 * version that covers the day. The two fallbacks entered `main` a week later; no stored snapshot uses them.
 */
export const RUNS_RULE: ChoiceRule = { date: 'sales_month', earliestLater: false, startsInMonth: false, floor: false, duplicates: 'invalid' };
/** What the code of `main` does today (fc70a980): the reporting month (since b9b88822, 2026-10-28) and the two fallbacks. */
export const MAIN_TODAY_RULE: ChoiceRule = { date: 'reporting_month', earliestLater: true, startsInMonth: true, floor: false, duplicates: 'invalid' };

interface Version {
  id: string;
  version: number;
  from: string;
  to: string | null;
  people: Person[];
}
export type VersionsByTrack = Map<string, Version[]>;

/** The canonical versions of the copy per track, with their rows as written. */
export function versionsByTrack(main: MainRows): VersionsByTrack {
  const rows = new Map<string, Person[]>();
  for (const r of main.rows) rows.set(r.splitId, [...(rows.get(r.splitId) ?? []), { key: r.id, participantId: r.participantId, hundredths: hundredths(r.percent), isLabelShare: r.isLabelShare }]);
  const out: VersionsByTrack = new Map();
  for (const v of main.versions) out.set(v.trackId, [...(out.get(v.trackId) ?? []), { id: v.id, version: v.version, from: v.from, to: v.to, people: rows.get(v.id) ?? [] }]);
  return out;
}

const monthStart = (day: string) => `${day.slice(0, 7)}-01`;

/** `selectEffectiveSplit` with its fallbacks as switches. */
export function chooseVersion(versions: readonly Version[], day: string, rule: ChoiceRule): Version | null {
  const windows = versions.map((v) => ({ v, from: rule.floor ? monthStart(v.from) : v.from, to: v.to === null ? null : rule.floor ? monthStart(v.to) : v.to }));
  const covering = windows.filter((w) => w.from <= day && (w.to === null || w.to > day)).sort((a, b) => b.v.version - a.v.version)[0];
  if (covering) return covering.v;
  const canonical = windows.filter((w) => w.to === null || w.to > w.from).sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : b.v.version - a.v.version));
  if (rule.startsInMonth) {
    const inMonth = canonical.find((w) => w.from.slice(0, 7) === day.slice(0, 7));
    if (inMonth) return inMonth.v;
  }
  if (rule.earliestLater) {
    const earliest = canonical[0];
    if (earliest && earliest.from > day) return earliest.v;
  }
  return null;
}

const summed = (people: readonly Person[]): Person[] => {
  const out = new Map<string, Person>();
  for (const p of people) {
    const key = p.isLabelShare || !p.participantId ? p.key : `P:${p.participantId}`;
    const at = out.get(key);
    out.set(key, at ? { ...at, hundredths: at.hundredths + p.hundredths } : p);
  }
  return [...out.values()];
};

/** One line under a rule of choice, over the current tables of the copy. Returns the version chosen too. */
export function replayLine(line: TheirLine, versions: VersionsByTrack, rule: ChoiceRule): { shares: Shares; splitId: string | null } {
  if (line.trackId === null) return { shares: new Map([['unresolved:no_track', line.net]]), splitId: null };
  const day = rule.date === 'sales_month' ? line.salesDay : `${line.month}-01`;
  const v = chooseVersion(versions.get(line.trackId) ?? [], day, rule);
  if (!v) return { shares: new Map([['unresolved:no_split', line.net]]), splitId: null };
  return { shares: divideAsZero(line.net, rule.duplicates === 'summed' ? summed(v.people) : v.people), splitId: v.id };
}

/** One line over the rows the run froze for it. */
export function replayFrozen(line: TheirLine, frozen: TheirResults['frozen']): { shares: Shares; splitId: string | null } {
  if (line.trackId === null) return { shares: new Map([['unresolved:no_track', line.net]]), splitId: null };
  const snapshot = frozen.get(`${line.runId}|${line.trackId}|${line.salesDay}`);
  if (!snapshot) return { shares: new Map([['unresolved:no_split', line.net]]), splitId: null };
  return { shares: divideAsZero(line.net, snapshot.people), splitId: snapshot.splitId };
}
