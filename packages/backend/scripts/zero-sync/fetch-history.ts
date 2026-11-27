/**
 * Read-only download of the split history of every track of zero-erp (`GET /api/splits?trackId=`: the versions
 * `current` and `superseded`, newest first), for the tracks of a download of `fetch-splits.ts`.
 *
 * Run by the owner, never by an agent: the token is the owner's session and stays in the env.
 *   ZERO_TOKEN=… npx tsx packages/backend/scripts/zero-sync/fetch-history.ts <splits-heads.json> [--out <file.jsonl>] [--concurrency 4]
 * Env: ZERO_URL (default https://erp.0to8.us), ZERO_LABEL_ID (default the label of the download).
 * One line per track `{ trackId, isrc, splits }` in a jsonl beside the download (`splits-history.jsonl`). Resumable: a
 * track already in the file is skipped, so a run stopped by a network error or an expired token continues where it
 * stopped. 429 and 5xx are retried with a pause; 401 / 403 stop at once. Only GET requests; nothing is written to
 * zero-erp or to the ERP database.
 */
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main(): Promise<void> {
  const token = process.env.ZERO_TOKEN;
  const file = process.argv.slice(2).find((a, i, all) => !a.startsWith('--') && !(all[i - 1] ?? '').startsWith('--'));
  if (!token || !file) {
    console.error('usage: ZERO_TOKEN=… fetch-history.ts <splits-heads.json> [--out <file.jsonl>] [--concurrency 4]');
    process.exit(1);
  }
  const heads = JSON.parse(readFileSync(resolve(file), 'utf8')) as { labelId?: string; rows: { trackId: string; trackIsrc: string | null }[] };
  const base = (process.env.ZERO_URL ?? 'https://erp.0to8.us').replace(/\/$/, '');
  const labelId = process.env.ZERO_LABEL_ID ?? heads.labelId ?? '00000000-0000-0000-0000-000000000002';
  const out = resolve(arg('out') ?? join(dirname(resolve(file)), 'splits-history.jsonl'));
  const concurrency = Math.max(1, Math.min(8, Number.parseInt(arg('concurrency') ?? '4', 10) || 4));

  const done = new Set<string>();
  if (existsSync(out)) {
    for (const line of readFileSync(out, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        done.add((JSON.parse(line) as { trackId: string }).trackId);
      } catch {
        // a line cut by a stop is fetched again
      }
    }
  }
  const tracks = [...new Map(heads.rows.map((r) => [r.trackId, r.trackIsrc])).entries()].filter(([id]) => !done.has(id));
  console.log(`${done.size} tracks already in ${out}; ${tracks.length} to fetch, ${concurrency} at a time`);

  let next = 0;
  let fetched = 0;
  let failed = 0;
  let stop = '';
  const started = Date.now();

  async function one(trackId: string, isrc: string | null): Promise<void> {
    const url = `${base}/api/splits?trackId=${encodeURIComponent(trackId)}`;
    for (let attempt = 1; ; attempt++) {
      let status = 0;
      let text: string;
      try {
        const res = await fetch(url, { headers: { authorization: `Bearer ${token}`, 'x-label-id': labelId, accept: 'application/json' } });
        status = res.status;
        text = await res.text();
      } catch (e) {
        text = String(e);
      }
      if (status === 200) {
        appendFileSync(out, `${JSON.stringify({ trackId, isrc, splits: JSON.parse(text) as unknown })}\n`);
        fetched++;
        return;
      }
      if (status === 401 || status === 403) {
        stop = `${status} on ${url}: the token is refused (expired or no access); rerun with a fresh one, the file resumes`;
        return;
      }
      if (status === 404 || attempt >= 5 || (status !== 0 && status !== 429 && status < 500)) {
        failed++;
        console.error(`GET ${url} → ${status} ${text.slice(0, 200)}`);
        return;
      }
      await sleep(1000 * 2 ** attempt);
    }
  }

  async function worker(): Promise<void> {
    while (!stop && next < tracks.length) {
      const [trackId, isrc] = tracks[next++] as [string, string | null];
      await one(trackId, isrc);
      const n = fetched + failed;
      if (n > 0 && n % 500 === 0) console.log(`${n} of ${tracks.length} (${Math.round((Date.now() - started) / 1000)} s)`);
    }
  }
  await Promise.all(Array.from({ length: concurrency }, () => worker()));

  if (stop) {
    console.error(stop);
    process.exit(2);
  }
  console.log(`${fetched} fetched, ${failed} failed, ${done.size + fetched} tracks in ${out}`);
  if (failed > 0) process.exit(3);
}

void main();
