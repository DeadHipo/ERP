/**
 * Positions and payouts, stage 6, FOR INFORMATION ONLY (never a pass / fail condition): the positions the module
 * `royalty` of the zero-erp branch gives against the positions the ERP itself shows for the same pseudonyms on its
 * OWN data, per label, with the difference of every pseudonym divided by cause.
 *
 * The ERP side is the code path of the facade as it is: `calculate()` over the real services of the ERP and
 * `artistBalance()` of `src/facade/balance.ts` under the view of one label (D-168) with the operations of the owner —
 * what the page of a pseudonym shows. Nothing is written; the caller opened the ERP session read only.
 *
 * The difference `module − ERP` of a position is divided exactly, per pseudonym and label (the causes add up to it):
 *   publishing income           the ERP has the publishing earned by the pseudonym, the module has no publishing;
 *   publishing operations       the rest of the publishing area of the ERP: its operations and its recoup;
 *   documents                   money of the pseudonym the ERP keeps waiting in C (owner or split not confirmed, an
 *                               assumption, no owner), which the module pays: «everything is confirmed»;
 *   the accruals of the master, by track, by the first class that names the track:
 *     track of another label    the ISRC is in zero-erp a track of another label only;
 *     not a track               the ISRC is not a track in zero-erp at all;
 *     participation not loaded  the track has a participation of the ERP that was not loaded (a pseudonym without a pair);
 *     unpaired row              a split row or participation of the track belongs to a pseudonym without a pair;
 *     MC mark                   a split row of the track is marked MC in the ERP;
 *     loaded participation      the track has a loaded participation (the «row or participation» conflicts live here);
 *     split history             everything else: versions, dates, rows or percents of the splits differ;
 *   recoup                      another part of the advances is recouped (it follows the income);
 *   advertising                 advertising charged differently (records not loaded: their ISRC is not a track);
 *   master operations           payouts, returns, credits, adjustments, write-offs of the master area that differ;
 *   shared                      operations of the ERP owner without a pseudonym, shared to its pseudonyms (D-181).
 * The classes of the accruals are attributes of a TRACK taken in a fixed order, not the steps of a ladder: a track
 * with two causes is counted under the first.
 *
 * The table per pseudonym holds ids and amounts: it is returned for a file outside the repository. The summary holds
 * counts and totals of a label only.
 */
import { Decimal, floorToCents } from '../../../src/shared/money';
import type { OperationView } from '../../../src/modules/settlements';
import type { Calculation } from '../../../src/facade/calculation';
import { artistBalance, artistUnitIndex, ownerIndex, type PositionParts } from '../../../src/facade/balance';
import type { Part } from './positions-compare';

export const ACCRUAL_CLASSES = ['track_of_another_label', 'not_a_track_in_zero_erp', 'participation_not_loaded', 'unpaired_pseudonym_row', 'mc_mark', 'track_with_a_loaded_participation', 'split_history', 'accruals_not_attributed_to_a_track'] as const;
export const CAUSES = ['publishing_income', 'publishing_operations_and_recoup', 'documents', ...ACCRUAL_CLASSES, 'recoup', 'advertising', 'master_operations', 'shared_owner_operations'] as const;
export type Cause = (typeof CAUSES)[number];

/** What is known of a track, for the classes of the accruals. */
export interface TrackFacts {
  /** ISRC → the labels of zero-erp that have it as a track. */
  zeroLabelsOf: ReadonlyMap<string, ReadonlySet<string>>;
  participationNotLoaded: ReadonlySet<string>;
  participationLoaded: ReadonlySet<string>;
  unpairedRow: ReadonlySet<string>;
  mc: ReadonlySet<string>;
}

export interface ErpPositionsInput {
  /** `calculate()` of the ERP over its own services. */
  calc: Calculation;
  /** Every operation of the ERP (`settlements.listOperations({})`). */
  operations: readonly OperationView[];
  /** The ERP labels compared, and the label of zero-erp of each. */
  labels: readonly { erpLabelId: string; zeroLabelId: string }[];
  /** The participant of zero-erp of a living pseudonym of the ERP; undefined = no pair. */
  participantOf: (artistId: string) => string | undefined;
  /** The rows of `positions.csv` of the driver of the module. */
  modulePositions: readonly Record<string, string>[];
  /** `<ERP pseudonym>|<ERP label>` → ISRC → what the reference (= the module to the cent) allocates to it, all time. */
  referenceTracks: ReadonlyMap<string, ReadonlyMap<string, Decimal>>;
  tracks: TrackFacts;
}

interface CauseTotal { net: Decimal; abs: Decimal; pseudonyms: number }
export interface ErpPositionsLabel {
  erpLabelId: string;
  zeroLabelId: string;
  pairedPseudonyms: number;
  samePayableToTheCent: number;
  payableDiffers: number;
  samePositionToTheCent: number;
  payableOfTheModule: string;
  payableOfTheErp: string;
  absolutePayableDifference: string;
  positionOfTheModule: string;
  positionOfTheErp: string;
  positionDifference: string;
  absolutePositionDifference: string;
  causes: Record<string, { net: string; absolute: string; pseudonyms: number }>;
  documentsByReason: Record<string, string>;
  rowsWhoseCausesDoNotAddUp: number;
  /** Pseudonyms of the ERP without a pair, with money or operations in this book. */
  onTheErpOnly: { pseudonyms: number; position: string; payable: string; earnedAndWaiting: string };
  /** Participants of zero-erp without a pair in the ERP, with a row in the module's file. */
  onTheModuleOnly: { pseudonyms: number; position: string; payable: string; earned: string };
}

const ZERO = new Decimal(0);
const HALF_CENT = new Decimal('0.005');
const payableCents = (position: Decimal) => Math.max(0, floorToCents(position));
const dollars = (cents: number) => new Decimal(cents).div(100).toFixed(2);

export function erpPositions(input: ErpPositionsInput): { table: (string | number)[][]; labels: ErpPositionsLabel[] } {
  const { calc } = input;
  const index = ownerIndex(calc);
  const unitsOf = artistUnitIndex(calc);
  const opsOf = new Map<string, OperationView[]>();
  for (const o of input.operations) if (o.ownerId) opsOf.set(o.ownerId, [...(opsOf.get(o.ownerId) ?? []), o]);
  const moduleBy = new Map(input.modulePositions.map((r) => [`${r.participant}|${r.label}`, r]));

  const classOf = (isrc: string, zeroLabelId: string): (typeof ACCRUAL_CLASSES)[number] => {
    const labels = input.tracks.zeroLabelsOf.get(isrc);
    if (!labels || labels.size === 0) return 'not_a_track_in_zero_erp';
    if (!labels.has(zeroLabelId)) return 'track_of_another_label';
    if (input.tracks.participationNotLoaded.has(isrc)) return 'participation_not_loaded';
    if (input.tracks.unpairedRow.has(isrc)) return 'unpaired_pseudonym_row';
    if (input.tracks.mc.has(isrc)) return 'mc_mark';
    if (input.tracks.participationLoaded.has(isrc)) return 'track_with_a_loaded_participation';
    return 'split_history';
  };

  const table: (string | number)[][] = [['pseudonym of the ERP', 'participant of zero-erp', 'label of zero-erp', 'position of the module', 'position of the ERP', 'module − ERP', 'payable cents of the module', 'payable cents of the ERP', ...CAUSES]];
  const labels: ErpPositionsLabel[] = [];
  for (const { erpLabelId, zeroLabelId } of input.labels) {
    const causes = Object.fromEntries(CAUSES.map((c) => [c, { net: ZERO, abs: ZERO, pseudonyms: 0 }])) as Record<Cause, CauseTotal>;
    const documentsByReason: Record<string, Decimal> = {};
    const seen = new Set<string>();
    const t = { paired: 0, samePayable: 0, samePosition: 0, payableModule: 0, payableErp: 0, absPayable: 0, positionModule: ZERO, positionErp: ZERO, absPosition: ZERO, notAddingUp: 0 };
    const erpOnly = { pseudonyms: 0, position: ZERO, payable: 0, earnedAndWaiting: ZERO };
    for (const [id, e] of calc.artistIndex) {
      if (id !== e.id) continue;
      const money = artistBalance(calc, e.id, e.ownerId ? (opsOf.get(e.ownerId) ?? []) : [], {}, { units: unitsOf.get(e.id) ?? [], owner: e.ownerId ? (index.get(e.ownerId) ?? { units: [], publishing: [] }) : undefined }, { labelId: erpLabelId });
      const master: PositionParts = money.settlement.master;
      const publishing: PositionParts = money.settlement.publishing;
      const waiting = money.total.waiting;
      const erpPosition = money.settlement.total.position;
      const erpHasSomething = !waiting.isZero() || [master, publishing].some((p) => Object.values(p).some((v) => !v.isZero()));
      const participant = input.participantOf(e.id);
      if (participant === undefined) {
        if (!erpHasSomething) continue;
        erpOnly.pseudonyms++;
        erpOnly.position = erpOnly.position.add(erpPosition);
        erpOnly.payable += payableCents(erpPosition);
        erpOnly.earnedAndWaiting = erpOnly.earnedAndWaiting.add(master.earned).add(waiting);
        continue;
      }
      const key = `${participant}|${zeroLabelId}`;
      const m = moduleBy.get(key);
      seen.add(key);
      if (!m && !erpHasSomething) continue;
      const part = (p: Part) => new Decimal(m?.[p] ?? '0');
      const modulePosition = new Decimal(m?.position ?? '0');

      const own = Object.fromEntries(CAUSES.map((c) => [c, ZERO])) as Record<Cause, Decimal>;
      own.publishing_income = publishing.earned.neg();
      own.publishing_operations_and_recoup = publishing.position.sub(publishing.earned).neg();
      own.documents = waiting;
      own.recoup = part('recouped').sub(master.recouped).neg();
      own.advertising = part('adsCharged').sub(master.adsCharged).neg();
      own.master_operations = part('paid').sub(master.paid).neg().add(part('returns').sub(master.returns)).add(part('credits').sub(master.credits)).add(part('adjustments').sub(master.adjustments)).sub(part('writtenOff').sub(master.writtenOff));
      own.shared_owner_operations = master.shared.neg();
      // the accruals of the master, by track: what the reference allocates against what the ERP allocates (confirmed and waiting)
      const accruals = part('earned').sub(master.earned).sub(waiting);
      const reference = input.referenceTracks.get(`${e.id}|${erpLabelId}`);
      const erpTracks = new Map(money.tracks.map((x) => [x.isrc, x.amount.add(x.waiting)]));
      let attributed = ZERO;
      for (const isrc of new Set([...(reference?.keys() ?? []), ...erpTracks.keys()])) {
        const d = (reference?.get(isrc) ?? ZERO).sub(erpTracks.get(isrc) ?? ZERO);
        if (d.isZero()) continue;
        const cls = classOf(isrc, zeroLabelId);
        own[cls] = own[cls].add(d);
        attributed = attributed.add(d);
      }
      own.accruals_not_attributed_to_a_track = accruals.sub(attributed);

      const difference = modulePosition.sub(erpPosition);
      const added = CAUSES.reduce((s, c) => s.add(own[c]), ZERO);
      // the driver prints 12 decimals, the ERP keeps more: the causes add up to the difference within a pico per term
      if (added.sub(difference).abs().gt('0.00000001')) t.notAddingUp++;
      for (const c of CAUSES) {
        causes[c].net = causes[c].net.add(own[c]);
        causes[c].abs = causes[c].abs.add(own[c].abs());
        if (own[c].abs().gte(HALF_CENT)) causes[c].pseudonyms++;
      }
      for (const [reason, v] of Object.entries(money.period.waitingBreakdown)) documentsByReason[reason] = (documentsByReason[reason] ?? ZERO).add(v);
      const mp = payableCents(modulePosition);
      const ep = payableCents(erpPosition);
      t.paired++;
      if (mp === ep) t.samePayable++;
      if (difference.abs().lt(HALF_CENT)) t.samePosition++;
      t.payableModule += mp;
      t.payableErp += ep;
      t.absPayable += Math.abs(mp - ep);
      t.positionModule = t.positionModule.add(modulePosition);
      t.positionErp = t.positionErp.add(erpPosition);
      t.absPosition = t.absPosition.add(difference.abs());
      table.push([e.id, participant, zeroLabelId, modulePosition.toFixed(), erpPosition.toFixed(), difference.toFixed(), mp, ep, ...CAUSES.map((c) => own[c].toFixed())]);
    }
    // the rows of the module nobody of the ERP stands behind
    const moduleOnly = { pseudonyms: 0, position: ZERO, payable: 0, earned: ZERO };
    for (const [key, m] of moduleBy) {
      if (m.label !== zeroLabelId || seen.has(key)) continue;
      const position = new Decimal(m.position ?? '0');
      moduleOnly.pseudonyms++;
      moduleOnly.position = moduleOnly.position.add(position);
      moduleOnly.payable += payableCents(position);
      moduleOnly.earned = moduleOnly.earned.add(m.earned ?? '0');
    }
    labels.push({
      erpLabelId, zeroLabelId, pairedPseudonyms: t.paired, samePayableToTheCent: t.samePayable, payableDiffers: t.paired - t.samePayable, samePositionToTheCent: t.samePosition,
      payableOfTheModule: dollars(t.payableModule), payableOfTheErp: dollars(t.payableErp), absolutePayableDifference: dollars(t.absPayable),
      positionOfTheModule: t.positionModule.toFixed(2), positionOfTheErp: t.positionErp.toFixed(2), positionDifference: t.positionModule.sub(t.positionErp).toFixed(2), absolutePositionDifference: t.absPosition.toFixed(2),
      causes: Object.fromEntries(CAUSES.map((c) => [c, { net: causes[c].net.toFixed(2), absolute: causes[c].abs.toFixed(2), pseudonyms: causes[c].pseudonyms }])),
      documentsByReason: Object.fromEntries(Object.entries(documentsByReason).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, v.toFixed(2)])),
      rowsWhoseCausesDoNotAddUp: t.notAddingUp,
      onTheErpOnly: { pseudonyms: erpOnly.pseudonyms, position: erpOnly.position.toFixed(2), payable: dollars(erpOnly.payable), earnedAndWaiting: erpOnly.earnedAndWaiting.toFixed(2) },
      onTheModuleOnly: { pseudonyms: moduleOnly.pseudonyms, position: moduleOnly.position.toFixed(2), payable: dollars(moduleOnly.payable), earned: moduleOnly.earned.toFixed(2) },
    });
  }
  return { table, labels };
}
