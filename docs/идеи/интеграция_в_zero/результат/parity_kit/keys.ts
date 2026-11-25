/**
 * Parity kit, level 3: the keys both sides compute the same way. No dependency but node:crypto.
 *
 * A name never leaves a database. What leaves is sha256(salt | kind | normalized name), hex. The zero-erp side hashes
 * the `normalized_name` it stores (zero-erp `packages/shared/src/participant-identity.ts` normalizeParticipantAlias:
 * trim, lower case, whitespace runs → one space); the ERP side applies the same function to its pseudonym.
 * The owner of a pseudonym (a Performer of zero-erp, an owner of the ERP) leaves the same way: sha256(salt | owner | key).
 */
import { createHash } from 'node:crypto';

/** The alias normalization of zero-erp, repeated: `value.trim().toLowerCase().replace(/\s+/g, ' ')`. */
export const zeroNormalize = (value: string): string => value.trim().toLowerCase().replace(/\s+/g, ' ');

/** The «loose» form: the normalized name without ASCII punctuation, spaces and control characters (same class as export.sql). */
// eslint-disable-next-line no-control-regex
export const loosen = (normalized: string): string => normalized.replace(/[\x01-\x2f\x3a-\x40\x5b-\x60\x7b-\x7f]+/g, '');

const digest = (salt: string, kind: string, text: string): string => createHash('sha256').update(`${salt}|${kind}|${text}`, 'utf8').digest('hex');

export const aliasHash = (salt: string, normalized: string): string => digest(salt, 'alias', normalized);
export const looseHash = (salt: string, normalized: string): string => digest(salt, 'loose', loosen(normalized));
export const labelHash = (salt: string, name: string): string => digest(salt, 'label', name);
/**
 * The key of an owner: the words of a name, lower case, sorted by their UTF-8 bytes, joined by one space. A word is a
 * run of characters between ASCII punctuation, spaces and control characters (the class of `loosen`), so the order of
 * the given name and the family name and the punctuation between them do not matter. `export.sql` builds the same
 * text with `lower()`, which lowers only ASCII letters in a database of the C locale: `ascii` repeats that.
 */
// eslint-disable-next-line no-control-regex
const OWNER_SEPARATORS = /[\x01-\x2f\x3a-\x40\x5b-\x60\x7b-\x7f]+/;
export function ownerKey(name: string, lower: 'full' | 'ascii'): string {
  const text = lower === 'full' ? name.toLowerCase() : name.replace(/[A-Z]+/g, (m) => m.toLowerCase());
  return text
    .split(OWNER_SEPARATORS)
    .filter((w) => w !== '')
    .sort((a, b) => Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8')))
    .join(' ');
}
export const ownerHash = (salt: string, key: string): string => (key === '' ? '' : digest(salt, 'owner', key));
/** Every hash a name of an owner may have on the other side (two ways of lower case), without repeats. */
export function ownerHashes(salt: string, names: readonly string[]): string[] {
  const out = new Set<string>();
  for (const name of names) for (const lower of ['full', 'ascii'] as const) out.add(ownerHash(salt, ownerKey(name, lower)));
  out.delete('');
  return [...out].sort();
}
/** Lets compare.ts refuse two exports made with different salts, without knowing the salt. */
export const saltCheck = (salt: string): string => createHash('sha256').update(`${salt}|parity-kit`, 'utf8').digest('hex');

/** One CSV cell: quoted when it holds a comma, a quote or a line break. */
export const csvCell = (v: string): string => (/[,"\n\r]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v);

/** A section of an export file: `#section <name>`, a header line, the rows. */
export function csvSection(name: string, header: readonly string[], rows: readonly (readonly string[])[]): string {
  const lines = [`#section ${name}`, header.join(',')];
  for (const r of rows) lines.push(r.map(csvCell).join(','));
  return lines.join('\n') + '\n';
}
