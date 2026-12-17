// The other songs of the same songwriter that carry an ISRC (the API's `sharedIsrc`): one work spelt two ways in the
// statements, so both are calculated by the same track. A warning, never a refusal; the list comes from the API (R1).

/** The titles of the other songs as one text: «A», «B» (each once, in the API's order). */
export function sharedTitles(list: readonly { title: string }[]): string {
  return [...new Set(list.map((x) => x.title))].map((title) => `«${title}»`).join(', ');
}

/** One sentence per ISRC (in the API's order) with the other songs that carry it, joined by «; ». */
export function sharedHint(list: readonly { isrc: string; title: string }[], sentence: (isrc: string, titles: string) => string): string {
  const isrcs = [...new Set(list.map((x) => x.isrc))];
  return isrcs.map((isrc) => sentence(isrc, sharedTitles(list.filter((x) => x.isrc === isrc)))).join('; ');
}
