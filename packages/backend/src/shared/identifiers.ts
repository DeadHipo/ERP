import { randomUUID } from 'node:crypto';
import { ValidationError } from './errors';

export const newId = (): string => randomUUID();

/** ISRC normalization shared by all modules: no dashes or spaces, upper case. */
export function normalizeIsrc(raw: string | null | undefined): string {
  return (raw ?? '').replace(/[-\s]/g, '').toUpperCase();
}

/** ISRC format: CC + 3 alphanumerics + 2-digit year + 5 digits. */
export function assertIsrc(raw: string): string {
  const isrc = normalizeIsrc(raw);
  if (!/^[A-Z]{2}[A-Z0-9]{3}\d{7}$/.test(isrc)) throw new ValidationError(`Invalid ISRC "${raw}"`);
  return isrc;
}

/** UPC/EAN: digits only. */
export function normalizeUpc(raw: string | null | undefined): string {
  return (raw ?? '').replace(/\D/g, '');
}

/**
 * A UPC/EAN as a key (D-265): digits only after `normalizeUpc`, 11 to 14 of them (the catalog holds UPC-A with its
 * leading zero dropped, 11 digits). Unlike `normalizeUpc`, it refuses anything else instead of returning ''.
 */
export function assertUpc(raw: string): string {
  const upc = normalizeUpc(raw);
  if (!/^\d{11,14}$/.test(upc) || upc.length !== (raw ?? '').trim().length) throw new ValidationError(`Invalid UPC "${raw}"`);
  return upc;
}

/**
 * Name key used only for operator hints (possible duplicates) and for publishing writer aliases.
 * Never used to decide who gets master money.
 */
export function normalizeName(raw: string): string {
  return raw
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}
