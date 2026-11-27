/**
 * Read-only download of the marketing promo rows of zero-erp (the screen «Promo expenses»:
 * `POST /api/marketing/promo-expenses/server-side-rows`, the AG Grid server-side row model — a read with a body).
 *
 * Run by the owner, never by an agent: the token is the owner's session and stays in the env.
 *   ZERO_TOKEN=… npx tsx packages/backend/scripts/zero-sync/fetch-promo.ts [--label __all__|<labelId>] [--sort id|promo_date] [--page 5000] [--out <file.json>]
 * Env: ZERO_URL (default https://erp.0to8.us).
 * Only this one read endpoint; nothing is written to zero-erp or to the ERP database. The rows hold personal data
 * (managers, bloggers' profiles): the output goes under the git-ignored `data/`, never into the repository.
 *
 * Pages are asked by `startRow` / `endRow` in a fixed order; rows are kept once per `id`, and the run fails when the
 * number of distinct ids differs from the server's `rowCount` (a page that moved under the download).
 */
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

interface Page {
  rowData?: Record<string, unknown>[];
  rowCount?: number;
}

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
  const label = arg('label') ?? '__all__';
  const sortCol = arg('sort') ?? 'id';
  const pageSize = Number.parseInt(arg('page') ?? '5000', 10);
  const day = new Date().toISOString().slice(0, 10);
  const out = arg('out') ?? `data/zero-sync/${day}/promo-expenses-${label === '__all__' ? 'all' : label}.json`;
  const url = `${base}/api/marketing/promo-expenses/server-side-rows`;

  const byId = new Map<string, Record<string, unknown>>();
  let total: number | undefined;
  let repeated = 0;
  for (let start = 0; total === undefined || start < total; ) {
    const body = {
      startRow: start,
      endRow: start + pageSize,
      rowGroupCols: [],
      valueCols: [],
      pivotCols: [],
      pivotMode: false,
      groupKeys: [],
      filterModel: {},
      sortModel: [{ sort: 'asc', colId: sortCol }],
    };
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'x-label-id': label,
        'content-type': 'application/json',
        accept: 'application/json',
        origin: base,
        referer: `${base}/marketing/promo-expenses`,
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      console.error(`POST ${url} [${start}..${start + pageSize}] → ${res.status} ${(await res.text().catch(() => '')).slice(0, 500)}`);
      process.exit(1);
    }
    const page = (await res.json()) as Page;
    const rows = page.rowData ?? [];
    if (typeof page.rowCount === 'number') total = page.rowCount;
    for (const r of rows) {
      const id = String(r.id);
      if (byId.has(id)) repeated += 1;
      byId.set(id, r);
    }
    console.log(`rows ${start}..${start + rows.length}${total !== undefined ? ` of ${total}` : ''}`);
    if (rows.length === 0) break;
    // The server may cap a page below the asked size: go on from what it actually gave.
    start += rows.length;
  }

  const rows = [...byId.values()];
  if (total !== undefined && rows.length !== total) {
    console.error(`distinct ids ${rows.length} ≠ rowCount ${total} (repeated ${repeated}); nothing written — run again, or try --sort promo_date`);
    process.exit(1);
  }

  const text = JSON.stringify({ fetchedAt: new Date().toISOString(), label, sort: sortCol, rowCount: total ?? null, rows }, null, 1);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, text);
  const sha = createHash('sha256').update(text).digest('hex');
  console.log(`${rows.length} rows → ${out}\nsha256 ${sha}`);
}

void main();
