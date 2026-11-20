/**
 * The title of a release as a screen shows it (D-270), one rule for the catalog of the releases (its search and its
 * sort, on the server) and for the screens: the title of the release meta, else the title of the registry row of the
 * label of the page (under «Все» the first row of the answer: the last updated, equal times the smaller label id),
 * else the release title of the reports. An empty title, or one equal to the UPC, is no title.
 */
export interface ReleaseTitleInput {
  upc: string;
  meta: { title: string | null } | null;
  reportTitle: string | null;
  registry: readonly { labelId: string; releaseTitle: string }[];
}

const isTitle = (v: string | null | undefined, upc: string): v is string => typeof v === 'string' && v.trim() !== '' && v.trim() !== upc;

/** The registry row of the page's label; under «Все» (null) the first one (the answer lists the last updated first). */
export function pageRegistryRow<R extends { labelId: string }>(registry: readonly R[], labelId: string | null): R | null {
  if (labelId) return registry.find((r) => r.labelId === labelId) ?? null;
  return registry[0] ?? null;
}

export function displayReleaseTitleOf(entry: ReleaseTitleInput, labelId: string | null): string | null {
  if (isTitle(entry.meta?.title, entry.upc)) return entry.meta.title;
  const row = pageRegistryRow(entry.registry, labelId);
  if (row && isTitle(row.releaseTitle, entry.upc)) return row.releaseTitle;
  if (isTitle(entry.reportTitle, entry.upc)) return entry.reportTitle;
  return null;
}
