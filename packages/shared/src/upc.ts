/**
 * A UPC / EAN as a key (D-270): the digits of the string, 11 to 14 of them, else `null`; the backend's `assertUpc`
 * refuses the same strings. The frontend never sends a string this answers `null` for.
 */
export function upcKey(raw: string | null | undefined): string | null {
  const t = (raw ?? '').trim();
  return /^\d{11,14}$/.test(t) ? t : null;
}
