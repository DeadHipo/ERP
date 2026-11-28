/**
 * D-309: read-only download of the advertising rows of the finance journal of zero-erp (`GET /api/finance/entries`),
 * for their `recoupable` flag: zero-erp imports every advertising row of Main with `recoupable = !«ОБНУЛИТЬ ADS
 * расход»` and `periodMonth` = the report month of Main, per participant. The ERP reads it as the recovery percent of
 * the promo of a pseudonym (`facade/zero-ads-source.ts`).
 *
 * Run by the owner, never by an agent: the token is the owner's session and stays in the env.
 *   ZERO_TOKEN=… npx tsx packages/backend/scripts/zero-sync/fetch-recoup.ts [--from 2025-01-01] [--to 2026-12-31] [--out <file.json>]
 * Env: ZERO_URL (default https://erp.0to8.us), ZERO_LABEL_ID (default the 0to8 label of zero-erp).
 * Only this one GET; nothing is written to zero-erp or to the ERP database. Only the advertising rows are kept, and of
 * them only the fields the ERP reads (no comment, no author): the output goes under the git-ignored `data/`.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const KEEP = ['id', 'participantId', 'participantName', 'direction', 'category', 'amount', 'currency', 'periodMonth', 'occurredOn', 'recoupable', 'recoupState', 'counted', 'sourceType'] as const;

async function main(): Promise<void> {
  const token = process.env.ZERO_TOKEN;
  if (!token) {
    console.error('ZERO_TOKEN is not set');
    process.exit(1);
  }
  const base = (process.env.ZERO_URL ?? 'https://erp.0to8.us').replace(/\/$/, '');
  const labelId = process.env.ZERO_LABEL_ID ?? '00000000-0000-0000-0000-000000000002';
  const from = arg('from') ?? '2023-01-01';
  const to = arg('to') ?? `${new Date().getUTCFullYear() + 1}-12-31`;
  const day = new Date().toISOString().slice(0, 10);
  const out = arg('out') ?? `data/zero-sync/${day}/finance-ads-${labelId}.json`;
  const url = `${base}/api/finance/entries?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;

  const res = await fetch(url, { headers: { authorization: `Bearer ${token}`, 'x-label-id': labelId, accept: 'application/json' } });
  if (!res.ok) {
    console.error(`GET ${url} → ${res.status} ${(await res.text().catch(() => '')).slice(0, 500)}`);
    process.exit(1);
  }
  const all = (await res.json()) as Record<string, unknown>[];
  if (!Array.isArray(all)) {
    console.error('the answer is not a list of entries');
    process.exit(1);
  }
  const rows = all
    .filter((r) => r.category === 'advertising')
    .map((r) => Object.fromEntries(KEEP.map((k) => [k, r[k] ?? null])));
  const text = JSON.stringify({ fetchedAt: new Date().toISOString(), labelId, from, to, entries: all.length, rows }, null, 1);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, text);
  const off = rows.filter((r) => r.recoupable === false).length;
  console.log(`${all.length} entries, ${rows.length} advertising (${off} not recoupable) → ${out}\nsha256 ${createHash('sha256').update(text).digest('hex')}`);
}

void main();
