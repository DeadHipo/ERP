// Pure helpers of the advertising screens (D-342, R5): text and selection only, no money arithmetic (R1). Every amount
// and percent is a decimal string of an API answer; these functions trim, compare as text and pick rows.

import type { z } from 'zod';
import type { RECOUP_TERM_CLASSES, recoupTermAction } from '@erp/shared/api-schemas';
import type { ArtistDetail, RecoupTermView } from '@erp/shared/api-responses';

export type RecoupTermAction = z.input<typeof recoupTermAction>;
export type RecoupClass = (typeof RECOUP_TERM_CLASSES)[number];

/** A percent as text without the trailing zeros of its decimals: `100.00` → `100`, `12.50` → `12.5`, `0` → `0`. */
export function percentText(p: string): string {
  if (!p.includes('.')) return p;
  const trimmed = p.replace(/0+$/, '');
  return trimmed.endsWith('.') ? trimmed.slice(0, -1) : trimmed;
}

/** A decimal string that is not zero (any non-zero digit). */
export const isNonZero = (d: string | null | undefined): boolean => d !== null && d !== undefined && /[1-9]/.test(d);

/** The state of a rule: cancelled, closed (it has a last month) or open. */
export function termState(t: Pick<RecoupTermView, 'cancelledAt' | 'to'>): 'open' | 'closed' | 'cancelled' {
  if (t.cancelledAt !== null) return 'cancelled';
  return t.to === null ? 'open' : 'closed';
}

/**
 * The tracks a pseudonym may get a no-recoup rule on from its card (SPEC R5, А3-Б4): every ISRC where it is a split row
 * that is not an MC row with a share above 0 (as signed) in at least one version. Sorted by ISRC.
 */
export function ruleCandidates(detail: Pick<ArtistDetail, 'splits'>, artistId: string): string[] {
  const out = new Set<string>();
  for (const s of detail.splits)
    for (const sh of s.shares)
      if (sh.artistId === artistId && !sh.isMc && isNonZero(sh.buyout?.signedPercent ?? sh.percent)) out.add(s.isrc);
  return [...out].sort();
}

/** The rows of a preview picked by default: every row the apply can write (not an overlap, not an error). */
export function defaultPicks(classes: readonly RecoupClass[]): boolean[] {
  return classes.map((c) => c !== 'overlap' && c !== 'error');
}

/** The items and their expected classes of the picked rows, in order (the apply body). */
export function pickedBody(
  items: readonly RecoupTermAction[],
  classes: readonly RecoupClass[],
  picks: readonly boolean[],
): { items: RecoupTermAction[]; expected: RecoupClass[] } {
  const chosen = items.flatMap((item, i) => (picks[i] === true && classes[i] !== undefined ? [{ item, klass: classes[i] }] : []));
  return { items: chosen.map((c) => c.item), expected: chosen.map((c) => c.klass) };
}

/** Whether a picked set can be saved: at least one row, none an overlap or an error, and something to write. */
export function pickedState(classes: readonly RecoupClass[], picks: readonly boolean[]): 'ok' | 'nothing' | 'blocked' {
  const picked = classes.filter((_, i) => picks[i] === true);
  if (picked.some((c) => c === 'overlap' || c === 'error')) return 'blocked';
  if (picked.filter((c) => c !== 'unchanged').length === 0) return 'nothing';
  return 'ok';
}
