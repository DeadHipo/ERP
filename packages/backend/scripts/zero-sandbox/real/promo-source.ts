/**
 * Advertising by ISRC (spec_реклама_по_isrc.md): the two exports of the marketing screens of zero-erp, read into the
 * few facts the plan needs. Pure parsing (`promoOf`, `paymentOf`) plus one reader of a frozen file (`readExport`).
 *
 * The exports hold personal data (e-mails, profiles and links of bloggers, the managers): this module keeps only the
 * id of a row, its money, its date, its ISRC and its flags; the manager and the profile id are kept for the operator
 * lists, which are written outside the repository. Nothing here prints a value of a row.
 *
 * Formats seen in the exports of 2026-11-26:
 *  - promo rows: `Rate` with a decimal point (`12.50`), `Promo date` `DD / MM / YYYY`, `Currency` (`USD`, a few others),
 *    `ISRC` as the enrichment found it (any case, maybe with hyphens), `Duplicate` / `Unavailable` / `Original sound`
 *    `true` | `false` | empty, `Label` `0to8` or `-` (the tenant: `-` and empty mean 0to8);
 *  - payment requests: `USD value` either `$1.041,90` (rows from Coda: point for thousands, comma for decimals) or
 *    `120` / `12.5` (rows from the bot), `Payment date` / `Request date` `DD / MM / YYYY HH:MM`, `Status`.
 */
import { createReadStream } from 'node:fs';
import { parseCsv } from '../../../src/shared/csv';
import { normalizeIsrc } from '../../../src/shared/identifiers';

export const PROMO_COLUMNS = ['ID', 'Rate', 'Currency', 'Promo date', 'ISRC', 'Duplicate', 'Unavailable', 'Original sound', 'Label', 'Manager', 'Profile ID'] as const;
export const PAYMENT_COLUMNS = ['ID', 'Status', 'USD value', 'Payment date', 'Request date', 'Label', 'Profile ID', 'Promotional quantities'] as const;

/** One promo row: one video. */
export interface PromoRow {
  id: string;
  /** Whole cents of the rate, or null when the rate is empty or not a number. */
  rateCents: bigint | null;
  /** The rate is not empty but cannot be read (another format): its own outcome, never silently zero. */
  rateUnreadable: boolean;
  currency: string;
  /** `YYYY-MM` of the promo date, or null. */
  month: string | null;
  /** Normalized ISRC, '' when none. */
  isrc: string;
  duplicate: boolean;
  unavailable: boolean;
  originalSound: boolean;
  /** The tenant as zero-erp names it: `-` and '' are 0to8. */
  tenant: string;
  /** For the operator lists only (outside the repository). */
  manager: string;
  profileId: string;
}

/** One payment request: money paid to a blogger, no track. */
export interface PaymentRow {
  id: string;
  status: string;
  /** Whole cents of the USD value, or null. */
  usdCents: bigint | null;
  /** `YYYY-MM` of the payment date, else of the request date, or null. */
  month: string | null;
  tenant: string;
  profileId: string;
  quantity: number | null;
}

/** `DD / MM / YYYY[ HH:MM]` → `YYYY-MM`, or null. */
export function monthOfDay(text: string): string | null {
  const m = /^\s*(\d{1,2})\s*\/\s*(\d{1,2})\s*\/\s*(\d{4})(?:\s+\d{1,2}:\d{2})?\s*$/.exec(text);
  if (!m) return null;
  const month = Number(m[2]);
  const day = Number(m[1]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return `${m[3]}-${String(month).padStart(2, '0')}`;
}

/** A decimal with a point (`12`, `12.5`, `12.50`) → whole cents, rounded half up; null when it is not one. */
export function centsOfPoint(text: string): bigint | null {
  const m = /^\s*(\d+)(?:\.(\d+))?\s*$/.exec(text);
  if (!m) return null;
  const frac = m[2] ?? '';
  const cents = BigInt(m[1] as string) * 100n + BigInt(frac.slice(0, 2).padEnd(2, '0'));
  return frac.length > 2 && Number(frac[2]) >= 5 ? cents + 1n : cents;
}

/**
 * A USD value of a payment request: `$1.041,90` / `$90,00` (Coda: point for thousands, comma for decimals) or `120` /
 * `12.5` (the bot) → whole cents; null when it is neither.
 */
export function centsOfUsdValue(text: string): bigint | null {
  const t = text.trim();
  if (t.startsWith('$')) {
    const m = /^\$(\d{1,3}(?:\.\d{3})*|\d+)(?:,(\d{1,2}))?$/.exec(t);
    if (!m) return null;
    return BigInt((m[1] as string).replaceAll('.', '')) * 100n + BigInt((m[2] ?? '').padEnd(2, '0'));
  }
  return centsOfPoint(t);
}

const flag = (text: string) => text.trim().toLowerCase() === 'true';
export const tenantOf = (text: string) => (text.trim() === '' || text.trim() === '-' ? '0to8' : text.trim());

type Cells = Record<string, string>;

export function promoOf(r: Cells): PromoRow {
  return {
    id: (r.ID ?? '').trim(),
    rateCents: centsOfPoint(r.Rate ?? ''),
    rateUnreadable: (r.Rate ?? '').trim() !== '' && centsOfPoint(r.Rate ?? '') === null,
    currency: (r.Currency ?? '').trim(),
    month: monthOfDay(r['Promo date'] ?? ''),
    isrc: normalizeIsrc(r.ISRC ?? ''),
    duplicate: flag(r.Duplicate ?? ''),
    unavailable: flag(r.Unavailable ?? ''),
    originalSound: flag(r['Original sound'] ?? ''),
    tenant: tenantOf(r.Label ?? ''),
    manager: (r.Manager ?? '').trim(),
    profileId: (r['Profile ID'] ?? '').trim(),
  };
}

export function paymentOf(r: Cells): PaymentRow {
  const q = (r['Promotional quantities'] ?? '').trim();
  return {
    id: (r.ID ?? '').trim(),
    status: (r.Status ?? '').trim(),
    usdCents: centsOfUsdValue(r['USD value'] ?? ''),
    month: monthOfDay(r['Payment date'] ?? '') ?? monthOfDay(r['Request date'] ?? ''),
    tenant: tenantOf(r.Label ?? ''),
    profileId: (r['Profile ID'] ?? '').trim(),
    quantity: /^\d+$/.test(q) ? Number(q) : null,
  };
}

/** The rows of one export (comma-separated, a header line) as records by column name; the columns asked must exist. */
export async function readExport(path: string, columns: readonly string[]): Promise<Cells[]> {
  const out: Cells[] = [];
  let header: string[] | null = null;
  for await (const record of parseCsv(createReadStream(path), ',')) {
    if (header === null) {
      header = record.map((h) => h.trim());
      const missing = columns.filter((c) => !(header as string[]).includes(c));
      if (missing.length > 0) throw new Error(`promo-source: the export has no column ${missing.join(', ')}`);
      continue;
    }
    if (record.length !== header.length) throw new Error(`promo-source: a record of ${record.length} fields, the header has ${header.length}`);
    const cells: Cells = {};
    for (const c of columns) cells[c] = record[header.indexOf(c)] as string;
    out.push(cells);
  }
  if (header === null) throw new Error('promo-source: the export is empty');
  return out;
}

export const readPromo = async (path: string): Promise<PromoRow[]> => (await readExport(path, PROMO_COLUMNS)).map(promoOf);
export const readPayments = async (path: string): Promise<PaymentRow[]> => (await readExport(path, PAYMENT_COLUMNS)).map(paymentOf);
