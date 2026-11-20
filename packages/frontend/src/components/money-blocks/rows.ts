import type { MasterRow } from '@erp/shared/api-responses';

/**
 * The rows of a money answer at the grain `isrc` by their ISRC (D-255): how a list of tracks (the block «by
 * tracks», the P5 grid) finds the money of a track. An ISRC without a row has no units: the list shows «—» or the
 * sums of no units, by its own rule.
 */
/** The rows of a money answer at the grain `upc` by their UPC (D-272): the releases page finds the money of a release. */
export function rowsByUpc(rows: readonly MasterRow[] | undefined): Map<string, MasterRow> {
  return new Map((rows ?? []).flatMap((r) => (r.upc === undefined ? [] : [[r.upc, r] as const])));
}

export function rowsByIsrc(rows: readonly MasterRow[] | undefined): Map<string, MasterRow> {
  return new Map((rows ?? []).flatMap((r) => (r.isrc === undefined ? [] : [[r.isrc, r] as const])));
}
