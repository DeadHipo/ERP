import { BUYOUT_FROM_START, type BuyoutItemState } from '@erp/shared/buyouts';
import type { BuyoutMark } from '@erp/shared/api-responses';

// The buyout registry on the screens (D-322): plain text helpers, no arithmetic (R1). The money is the backend's: a split
// read row carries the effective share (`percent`) and, on a row of a seller, the mark with the share as signed.

/** The states of an item (or a mark) whose buyout acts on the money: approved, or the deal still waits for its document. */
export const buyoutActs = (state: BuyoutItemState): boolean => state === 'active' || state === 'waiting_document';

/** A share of a split read row, as the API gives it: the effective `percent` and an optional buyout mark. */
export type MarkedShare = { percent: string; buyout?: BuyoutMark | undefined };

/**
 * The share an edit form pre-fills and sends: the share as signed (the stored split), never the effective one. A form
 * that saved the effective share would write the buyout into the split itself and take it twice (D-322).
 */
export const signedPercent = (share: MarkedShare): string => share.buyout?.signedPercent ?? share.percent;

/** The shares of a split for a form: the same rows with the share as signed. */
export const signedShares = <S extends MarkedShare>(shares: readonly S[]): (S & { percent: string })[] =>
  shares.map((s) => ({ ...s, percent: signedPercent(s) }));

/** The id an action (confirm, assume, replace the document) names: the stored version, never a piece `<id>~<YYYY-MM>`. */
export const actionSplitId = (split: { id: string; baseSplitId?: string | undefined }): string => split.baseSplitId ?? split.id;

/** Whether any row of the splits is under an acting buyout (the «выкуплен» badge of the track). */
export const hasActingBuyout = (splits: readonly { shares: readonly MarkedShare[] }[]): boolean =>
  splits.some((s) => s.shares.some((sh) => sh.buyout !== undefined && buyoutActs(sh.buyout.state)));

/** `YYYY-MM-DD` as `DD.MM.YYYY` (text only); anything else is shown as it is. */
export const dayText = (iso: string): string => (/^\d{4}-\d{2}-\d{2}$/.test(iso) ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}` : iso);

/** Whether a start date is «с самого начала». */
export const fromStart = (startDate: string): boolean => startDate === BUYOUT_FROM_START;

export { BUYOUT_FROM_START };
