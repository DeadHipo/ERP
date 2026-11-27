/**
 * Read-only download of the track splits of zero-erp (`GET /api/splits/catalog-rows`).
 *
 * Run by the owner, never by an agent: the token is the owner's session and stays in the env.
 *   ZERO_TOKEN=… npx tsx packages/backend/scripts/zero-sync/fetch-splits.ts [--view heads|effective] [--out <file.json>]
 * Env: ZERO_URL (default https://erp.0to8.us), ZERO_LABEL_ID (default the 0to8 label of zero-erp).
 * Only GET requests; nothing is written to zero-erp or to the ERP database.
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const PAGE = 5000;

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main(): Promise<void> {
  const token = process.env.ZERO_TOKEN;
  if (!token) {
    console.error('ZERO_TOKEN is not set');
    process.exit(1);
  }
  const base = (process.env.ZERO_URL ?? 'https://erp.0to8.us').replace(/\/$/, '');
  const labelId = process.env.ZERO_LABEL_ID ?? '00000000-0000-0000-0000-000000000002';
  const view = arg('view') ?? 'heads';
  const day = new Date().toISOString().slice(0, 10);
  const out = arg('out') ?? `data/zero-sync/${day}/splits-${view}.json`;

  const rows: unknown[] = [];
  let total: number | undefined;
  for (let start = 0; total === undefined || start < total; start += PAGE) {
    const url = `${base}/api/splits/catalog-rows?_start=${start}&_end=${start + PAGE}&view=${encodeURIComponent(view)}`;
    const res = await fetch(url, {
      headers: { authorization: `Bearer ${token}`, 'x-label-id': labelId, accept: 'application/json' },
    });
    if (!res.ok) {
      console.error(`GET ${url} → ${res.status} ${await res.text().catch(() => '')}`);
      process.exit(1);
    }
    const body = (await res.json()) as { data?: unknown[]; rows?: unknown[]; total?: number } | unknown[];
    const page = Array.isArray(body) ? body : (body.data ?? body.rows ?? []);
    total = Array.isArray(body) ? undefined : body.total;
    rows.push(...page);
    console.log(`rows ${start}..${start + page.length}${total !== undefined ? ` of ${total}` : ''}`);
    if (page.length < PAGE) break;
    if (total === undefined && page.length === 0) break;
  }

  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify({ fetchedAt: new Date().toISOString(), view, labelId, rows }, null, 1));
  console.log(`${rows.length} rows → ${out}`);
}

void main();
