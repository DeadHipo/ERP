/**
 * Phase 2 of the zero-erp integration (§14.3.5, I-182…I-185): THE ACCEPTANCE OF THE MODULE. Level 2 repeated through
 * the real code of zero-erp: the module `earnings` (Prisma readers, the ClickHouse units reader, the engine package)
 * over `zero_sandbox` against `calculate()` and the balances of the ERP over the live database, byte for byte.
 *
 *   1. the ERP: `calculate()`, the reconciliation, the balance and the gate of every pseudonym and owner, through the
 *      real services (the ERP side of `compare.ts`), written as the canonical dump `erp/engine.ndjson`;
 *   2. the ERP answers of three reads per label of the organization: the balance of one pseudonym in the book of the
 *      label (`facade.artistBalance`), the C queue by reason (the steps of `facade.queue`: the calculation of the
 *      label's files, `underLabel`, `cItems`; the largest reason is also asked from `facade.queue` itself), the units
 *      of one ISRC (`facade.explainTrack`) → `erp/service.ndjson`. The pseudonym and the ISRC are the ones with the
 *      most units in the book, chosen from the data at run time;
 *   3. the driver of zero-erp (`apps/backend/scripts/earnings-acceptance/dump-engine.ts`), started as a child process
 *      with `DATABASE_URL=…127.0.0.1:5432/zero_sandbox` and the local ClickHouse database `zero_sandbox` on its
 *      command line: the module's calculation service and the service methods behind the three routes →
 *      `zero/engine.ndjson`, `zero/service.ndjson`;
 *   4. the comparison of the two dumps by key: exact strings, every list in full, a field one side lacks is a
 *      difference; then the sha256 of the files. Anything but 0 differences is exit code 1.
 *
 *   NODE_OPTIONS=--max-old-space-size=12288 npx tsx packages/backend/scripts/zero-sandbox/accept-module.ts [--org <id>] [--out <dir>] [--zero <zero-erp root>]
 *
 * Before it: `transfer.ts --zero-migration --module` (the sandbox with the migration of zero-erp, `participant_labels`
 * and the Believe lines in the ClickHouse database `zero_sandbox`).
 * Reads: the ERP PostgreSQL and ClickHouse (SELECT only); the driver reads `zero_sandbox` (read only sessions).
 * Writes: files in `--out` (default `data/mvp-load/integration-zero/2026-11-24/phase2/accept`, outside the
 * repositories: ids and amounts per pseudonym). Stdout holds counters only.
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { appendFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { finished } from 'node:stream/promises';
import { C_REASONS, type CReason } from '@erp/shared/api-responses';
import { Decimal } from '../../src/shared/money';
import { orgScope } from '../../src/shared/org-scope';
import { connectOrg, orgFilesDir, takeOrgArgument } from '../../src/connect-sources';
import { createSourceFilesRegistry, createSourcesService } from '../../src/modules/sources';
import { openFacade } from '../../src/facade';
import { calculate } from '../../src/facade/calculation';
import { underLabel } from '../../src/facade/label-scope';
import { openModules } from '../../src/facade/modules';
import { pubV2Source } from '../../src/facade/publishing-source';
import { cItems } from '../../src/facade/queue';
import { scoped } from '../../src/facade/scope';
import { assertSandbox, sandboxConfig, SANDBOX_DATABASE } from './build';
import { evaluate, flatten, gateText, rememberUnits, unitSignature, type Flat, type Outcome, type Runtime } from './core';
import { SANDBOX_CLICKHOUSE } from './module-rows';

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
type Rec = [kind: string, key: string, value: unknown];

// ───────────────────────────── the canonical dump ─────────────────────────────

const isFlat = (v: unknown): v is Flat => typeof v === 'object' && v !== null && !Array.isArray(v) && Object.values(v).every((x) => typeof x === 'string');
/** One line of a dump: `[kind, key, value]`; the paths of a flat value in code-unit order. */
const lineOf = ([kind, key, value]: Rec): string => JSON.stringify([kind, key, isFlat(value) ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => byText(a, b))) : value]);
/** The lines of one kind in the order of a file: by key, equal keys by their text. */
const sortedLines = (records: Rec[]): string[] =>
  records
    .map((r) => ({ key: r[1], line: lineOf(r) }))
    .sort((a, b) => byText(a.key, b.key) || byText(a.line, b.line))
    .map((x) => x.line);

/** The outcome of the ERP as the records of the dump, kind by kind in the order of the file. */
function engineGroups(o: Outcome): { kind: string; lines: string[] }[] {
  const of = (kind: string, m: Map<string, Flat>): Rec[] => [...m].map(([key, flat]) => [kind, key, flat]);
  return [
    { kind: 'recon', lines: sortedLines(of('recon', o.recon)) },
    { kind: 'unit', lines: sortedLines(o.unitKeys.map((key, i) => ['unit', key, JSON.parse(o.unitSigs[i] as string) as unknown])) },
    { kind: 'publishing', lines: sortedLines(of('publishing', o.publishing)) },
    { kind: 'ad', lines: sortedLines(of('ad', o.ads)) },
    { kind: 'pseudonym', lines: sortedLines(of('pseudonym', o.artists)) },
    { kind: 'owner', lines: sortedLines(of('owner', o.owners)) },
  ];
}

async function writeLines(path: string, groups: string[][]): Promise<{ lines: number; sha256: string }> {
  const hash = createHash('sha256');
  const stream = createWriteStream(path);
  let lines = 0;
  for (const group of groups)
    for (const line of group) {
      const text = `${line}\n`;
      hash.update(text);
      if (!stream.write(text)) await new Promise<void>((drained) => stream.once('drain', drained));
      lines++;
    }
  stream.end();
  await finished(stream);
  return { lines, sha256: hash.digest('hex') };
}

// ───────────────────────────── the comparison of two dumps ─────────────────────────────

const ABSENT = '<absent>';
interface Diff {
  kind: string;
  key: string;
  field: string;
  erp: string;
  zero: string;
}
interface Compared {
  /** Per kind: the records of each side, the records that differ, of them the ones only one side has. */
  byKind: Record<string, { erp: number; zero: number; differ: number; onlyErp: number; onlyZero: number; gates: number }>;
  diffs: Diff[];
  /** Values that differ, in all (`diffs` keeps the first `DIFF_LINES`). */
  values: number;
}
const DIFF_LINES = 200_000;

/** The fields of a record as `path → text`: a flat value as it is, anything else as one text. */
const fieldsOf = (value: unknown): Flat => (isFlat(value) ? value : { value: JSON.stringify(value) });

/**
 * Compares the lines of the ERP (in memory) with the file of zero-erp, read line by line. Records are joined by kind
 * and key; several records of one key are joined in the order of their text. Exact strings, no tolerance.
 */
async function compareDump(erpLines: string[], zeroPath: string): Promise<Compared> {
  const out: Compared = { byKind: {}, diffs: [], values: 0 };
  const kindOf = (kind: string) => (out.byKind[kind] ??= { erp: 0, zero: 0, differ: 0, onlyErp: 0, onlyZero: 0, gates: 0 });
  // kind|key → the lines of the ERP not yet met
  const waiting = new Map<string, string[]>();
  for (const line of erpLines) {
    const [kind, key] = JSON.parse(line) as Rec;
    kindOf(kind).erp++;
    const id = `${kind}\u0000${key}`;
    const list = waiting.get(id);
    if (list) list.push(line);
    else waiting.set(id, [line]);
  }
  const note = (kind: string, key: string, a: Flat | undefined, b: Flat | undefined) => {
    const k = kindOf(kind);
    k.differ++;
    if (!a) k.onlyZero++;
    if (!b) k.onlyErp++;
    let gate = false;
    for (const field of new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})])) {
      const x = a?.[field];
      const y = b?.[field];
      if (x === y) continue;
      out.values++;
      if (field.startsWith('gate.')) gate = true;
      if (out.diffs.length < DIFF_LINES) out.diffs.push({ kind, key, field, erp: x ?? ABSENT, zero: y ?? ABSENT });
    }
    if (gate) k.gates++;
  };
  const unmatched: { kind: string; key: string; line: string }[] = [];
  for await (const line of createInterface({ input: createReadStream(zeroPath), crlfDelay: Infinity })) {
    if (line === '') continue;
    const [kind, key] = JSON.parse(line) as Rec;
    kindOf(kind).zero++;
    const list = waiting.get(`${kind}\u0000${key}`);
    const at = list ? list.indexOf(line) : -1;
    if (list && at >= 0) {
      list.splice(at, 1);
      continue;
    }
    unmatched.push({ kind, key, line });
  }
  // what is left on both sides under one key is paired in order; the rest exists on one side only
  for (const z of unmatched) {
    const mine = waiting.get(`${z.kind}\u0000${z.key}`)?.shift();
    note(z.kind, z.key, mine === undefined ? undefined : fieldsOf((JSON.parse(mine) as Rec)[2]), fieldsOf((JSON.parse(z.line) as Rec)[2]));
  }
  for (const list of waiting.values())
    for (const line of list) {
      const [kind, key, value] = JSON.parse(line) as Rec;
      note(kind, key, fieldsOf(value), undefined);
    }
  return out;
}

const differences = (c: Compared) => Object.values(c.byKind).reduce((s, k) => s + k.differ, 0);
const csv = (rows: (string | number)[][]) => rows.map((r) => r.map((c) => (/[;"\n]/.test(String(c)) ? `"${String(c).replaceAll('"', '""')}"` : String(c))).join(';')).join('\n') + '\n';
const sha256Of = async (path: string) => {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest('hex');
};

// ───────────────────────────── the driver of zero-erp ─────────────────────────────

const REPO_ROOT = resolve(import.meta.dirname, '..', '..', '..', '..');

/** Starts the driver of zero-erp on the sandbox and waits for it. The password is never printed or logged. */
async function runDriver(zeroRoot: string, outDir: string, requests: string[], thresholdCents: number): Promise<number> {
  const pg = sandboxConfig();
  assertSandbox(pg);
  const chHost = process.env.CLICKHOUSE_HOST || 'localhost';
  if (chHost !== 'localhost' && chHost !== '127.0.0.1') throw new Error(`accept-module: refused, the ClickHouse host "${chHost}" is not local`);
  if ((process.env.CLICKHOUSE_HTTP_PORT || '8123') !== '8123') throw new Error('accept-module: refused, the ClickHouse port is not 8123');
  const args = [
    '--filter', '@zero-erp/backend', 'exec', 'tsx', '--tsconfig', 'tsconfig.json', 'scripts/earnings-acceptance/dump-engine.ts',
    '--clickhouse-url', 'http://127.0.0.1:8123', '--clickhouse-database', SANDBOX_CLICKHOUSE, '--out', outDir, '--threshold-cents', String(thresholdCents), ...requests,
  ];
  const target = `127.0.0.1:${pg.port}/${SANDBOX_DATABASE} + clickhouse 127.0.0.1:8123/${SANDBOX_CLICKHOUSE}`;
  const shown = `DATABASE_URL=postgresql://${pg.user}:***@127.0.0.1:${pg.port}/${SANDBOX_DATABASE} CLICKHOUSE_USER=*** CLICKHOUSE_PASSWORD=*** pnpm ${args.join(' ')}`;
  // one line per command that reaches a database (§14.2)
  const log = join(REPO_ROOT, 'data', 'mvp-load', 'integration-zero', '2026-11-24', 'phase2', 'commands.log');
  if (existsSync(log)) await appendFile(log, `${new Date().toISOString()}\taccept-module: ${shown}\t${target}\n`);
  // the child gets a clean environment: nothing of the ERP `.env` but the three values of the sandbox
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR, LANG: process.env.LANG,
    DATABASE_URL: `postgresql://${encodeURIComponent(pg.user)}:${encodeURIComponent(pg.password)}@127.0.0.1:${pg.port}/${SANDBOX_DATABASE}`,
    CLICKHOUSE_USER: process.env.CLICKHOUSE_USERNAME ?? '', CLICKHOUSE_PASSWORD: process.env.CLICKHOUSE_PASSWORD ?? '',
    NODE_OPTIONS: '--max-old-space-size=12288', CHECKPOINT_DISABLE: '1', PRISMA_HIDE_UPDATE_MESSAGE: '1', DO_NOT_TRACK: '1', NO_COLOR: '1',
  };
  return new Promise<number>((done, fail) => {
    const child = spawn('pnpm', args, { cwd: zeroRoot, env, stdio: ['ignore', 'inherit', 'inherit'] });
    child.on('error', fail);
    child.on('close', (code) => done(code ?? 1));
  });
}

// ───────────────────────────── the run ─────────────────────────────

function takeValue(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(name);
  if (i < 0) return undefined;
  const v = argv.splice(i, 2)[1];
  if (!v) throw new Error(`${name} needs a value`);
  return v;
}

const org = takeOrgArgument();
const argv = process.argv.slice(2);
const outDir = resolve(takeValue(argv, '--out') ?? join(REPO_ROOT, 'data', 'mvp-load', 'integration-zero', '2026-11-24', 'phase2', 'accept'));
const zeroRoot = resolve(takeValue(argv, '--zero') ?? join(REPO_ROOT, '..', 'zero-erp'));
if (argv.length > 0) throw new Error(`Unknown arguments: ${argv.join(' ')}`);
if (!existsSync(join(zeroRoot, 'apps', 'backend', 'scripts', 'earnings-acceptance', 'dump-engine.ts'))) throw new Error(`accept-module: ${zeroRoot} has no driver apps/backend/scripts/earnings-acceptance/dump-engine.ts`);

const started = performance.now();
const elapsed = () => `${((performance.now() - started) / 1000).toFixed(0)} s`;
const thresholdCents = Number(process.env.PAYOUT_THRESHOLD_CENTS ?? 5000); // main.ts:14
const dataDir = join(REPO_ROOT, 'data');
const erpDir = join(outDir, 'erp');
const zeroDir = join(outDir, 'zero');
await rm(erpDir, { recursive: true, force: true });
await rm(zeroDir, { recursive: true, force: true });
await mkdir(erpDir, { recursive: true });

let erpEngineLines: string[];
let erpServiceLines: string[];
let erpEngineFile: { lines: number; sha256: string };
let erpServiceFile: { lines: number; sha256: string };
let erpCounts: Record<string, number>;
let erpGates: { pseudonyms: Record<string, number>; owners: Record<string, number> };
const requests: string[] = [];
const stack = await connectOrg({ dataDir, ...(org ? { org } : {}) });
try {
  const scope = orgScope(stack.orgId);
  const columnar = rememberUnits(stack.columnar);
  const registry = createSourceFilesRegistry(stack.pool, scope);

  // 1. the ERP itself: the real services over the live database (as step 1 of compare.ts)
  const opened = openModules(stack.db, scope, { publishingDir: orgFilesDir(dataDir, stack.orgId, 'publishing') });
  const sources = createSourcesService({ registry, columnar, storageDir: orgFilesDir(dataDir, stack.orgId, 'sources') });
  const publishing = pubV2Source(stack.db, { pubv2: opened.pubv2, links: opened.links, owners: opened.owners, splits: opened.splits, buyouts: opened.buyouts }); // the signed splits and the registry, as the API
  const modules: Runtime['modules'] = { db: stack.db, owners: opened.owners, splits: opened.splits, labels: opened.labels, sources, publishing, ads: opened.ads, buyouts: opened.buyouts, adTerms: opened.adTerms };
  const erp = await evaluate({ modules, settlements: opened.settlements }, { thresholdCents });
  const groups = engineGroups(erp);
  erpCounts = Object.fromEntries(groups.map((g) => [g.kind, g.lines.length]));
  const gateCounts = (m: Map<string, Flat>) => {
    const out: Record<string, number> = {};
    for (const f of m.values()) {
      const name = f['gate.allowed'] === 'true' ? 'allowed' : (f['gate.reason'] ?? '');
      out[name] = (out[name] ?? 0) + 1;
    }
    return out;
  };
  erpGates = { pseudonyms: gateCounts(erp.artists), owners: gateCounts(erp.owners) };
  erpEngineFile = await writeLines(join(erpDir, 'engine.ndjson'), groups.map((g) => g.lines));
  erpEngineLines = groups.flatMap((g) => g.lines);
  console.log(`ERP: ${erp.totals.units} units, ${erp.recon.size} reconciliation rows, ${erp.publishing.size} publishing keys, ${erp.ads.size} ad records, ${erp.artists.size} pseudonyms, ${erp.owners.size} owners (${elapsed()})`);

  // 2. the three reads per label, from the facade of the ERP
  // the pseudonym and the ISRC with the most units in the book of each label (ties: the smaller id)
  const perLabel = new Map<string, { artists: Map<string, number>; isrcs: Map<string, number> }>();
  erp.unitKeys.forEach((key, i) => {
    const sig = JSON.parse(erp.unitSigs[i] as string) as { bl: string; a: string[][] };
    if (sig.bl === '') return;
    let book = perLabel.get(sig.bl);
    if (!book) perLabel.set(sig.bl, (book = { artists: new Map(), isrcs: new Map() }));
    const isrc = key.split('|')[1] ?? '';
    if (isrc !== '') book.isrcs.set(isrc, (book.isrcs.get(isrc) ?? 0) + 1);
    for (const artistId of new Set(sig.a.map((row) => row[0] as string))) if (erp.artists.has(artistId)) book.artists.set(artistId, (book.artists.get(artistId) ?? 0) + 1);
  });
  const top = (m: Map<string, number>) => [...m].sort(([a, x], [b, y]) => y - x || byText(a, b))[0]?.[0];

  const facade = openFacade({ db: stack.db, orgId: stack.orgId, dataDir, sources, payoutThresholdCents: thresholdCents });
  const docIds = (await opened.settlements.allOperations()).flatMap((o) => [o.documentId, o.paymentProofId].filter((x): x is string => !!x)); // context.ts:138–142
  const answers: Rec[] = [];
  for (const labelId of [...perLabel.keys()].sort(byText)) {
    const book = perLabel.get(labelId) as NonNullable<ReturnType<typeof perLabel.get>>;
    const artistId = top(book.artists);
    const isrc = top(book.isrcs);

    if (artistId) {
      // GET /artists/:id/balance?label= of the ERP
      const answer = await facade.artistBalance(artistId, {}, labelId);
      // the money of the answer: everything but the two cards, the holds and the gate (compared as the gate below)
      const money = Object.fromEntries(Object.entries(answer).filter(([k]) => k !== 'artist' && k !== 'owner' && k !== 'holds' && k !== 'payout'));
      const flat: Flat = {};
      flatten(money, '', flat);
      answers.push(['balance', `${labelId}|${artistId}`, { ...flat, ...gateText(answer.payout) }]);
      requests.push('--balance', `${labelId}:${artistId}`);
    }

    // the C queue of the label's book by reason: the steps of facade.queue (reports.ts) without the grouping
    const calc = underLabel(await calculate(scoped(modules, { labelIds: [labelId] }), docIds), labelId);
    const byReason = new Map<CReason, { amount: Decimal; items: number }>();
    let amount = new Decimal(0);
    for (const item of cItems(calc, {})) {
      const s = byReason.get(item.reason) ?? { amount: new Decimal(0), items: 0 };
      byReason.set(item.reason, { amount: s.amount.add(item.amount), items: s.items + 1 });
      amount = amount.add(item.amount);
    }
    const waiting: Flat = {};
    flatten({ amount, reasons: Object.fromEntries(C_REASONS.map((r) => [r, { amount: byReason.get(r)?.amount ?? new Decimal(0), items: byReason.get(r)?.items ?? 0 }])) }, '', waiting);
    answers.push(['waiting', labelId, waiting]);
    requests.push('--waiting', labelId);
    // the same total of the largest reason from the route's own method (the groups of GET /queue/:reason?label=)
    const largest = [...byReason].sort(([a, x], [b, y]) => y.amount.abs().cmp(x.amount.abs()) || byText(a, b))[0];
    if (largest) {
      const { groups: asked } = await facade.queue(largest[0], {}, {}, labelId);
      const total = asked.reduce((s, g) => s.add(g.amount), new Decimal(0));
      if (!total.eq(largest[1].amount)) throw new Error(`accept-module: facade.queue of the largest reason gives another total than cItems for a label (${total.toFixed()} against ${largest[1].amount.toFixed()})`);
    }

    if (isrc) {
      // GET /tracks/:isrc/explain of the ERP, the units of the book of the label
      const explained = await facade.explainTrack(isrc);
      const units = explained.units.filter((u) => u.bookLabelId === labelId);
      const totals = { net: new Decimal(0), notOurs: new Decimal(0), waiting: new Decimal(0), ours: new Decimal(0) };
      const track: Flat = {};
      for (const u of units) {
        totals.net = totals.net.add(u.net);
        totals.ours = totals.ours.add(u.ours);
        if (u.labelShareCategory !== 'ours') totals.waiting = totals.waiting.add(u.labelShare);
        for (const a of u.allocations) {
          if (a.category === 'B') totals.notOurs = totals.notOurs.add(a.amount);
          else totals.waiting = totals.waiting.add(a.amount);
        }
        track[`unit[${u.account}|${u.isrc}|${u.upc}|${u.reportingMonth}|${u.salesMonth}|${u.labelName}]`] = unitSignature({ ...u, layers: undefined });
      }
      flatten({ isrc: explained.isrc, totals, units: units.length }, '', track);
      answers.push(['track', `${labelId}|${explained.isrc}`, track]);
      requests.push('--track', `${labelId}:${isrc}`);
    }
    console.log(`ERP: the three reads of one label done (${elapsed()})`);
  }
  erpServiceLines = answers.map((r) => ({ sort: `${r[0]}|${r[1]}`, line: lineOf(r) })).sort((a, b) => byText(a.sort, b.sort)).map((x) => x.line);
  erpServiceFile = await writeLines(join(erpDir, 'service.ndjson'), [erpServiceLines]);
} finally {
  await stack.close();
}

// 3. the module of zero-erp over the sandbox, in its own process
console.log(`\nzero-erp: the driver of the module on ${SANDBOX_DATABASE} (PostgreSQL and ClickHouse, read only)`);
const code = await runDriver(zeroRoot, zeroDir, requests, thresholdCents);
if (code !== 0) throw new Error(`accept-module: the driver of zero-erp ended with code ${code}`);
const zeroSummary = JSON.parse(await readFile(join(zeroDir, 'summary.json'), 'utf8')) as {
  engine: { file: { lines: number; sha256: string }; records: Record<string, number>; gates: { pseudonyms: Record<string, number>; owners: Record<string, number> }; visibility: Record<string, number>; read: { refusals: string[] } };
  service: { file: { lines: number; sha256: string } };
  seconds: number;
};

// 4. the comparison
const engine = await compareDump(erpEngineLines, join(zeroDir, 'engine.ndjson'));
const service = await compareDump(erpServiceLines, join(zeroDir, 'service.ndjson'));
const zeroEngineSha = await sha256Of(join(zeroDir, 'engine.ndjson'));
const zeroServiceSha = await sha256Of(join(zeroDir, 'service.ndjson'));
const nEngine = differences(engine);
const nService = differences(service);
const bytesEqual = zeroEngineSha === erpEngineFile.sha256 && zeroServiceSha === erpServiceFile.sha256;

const pad = (s: string, n: number) => s.padEnd(n);
console.log('\nthe full calculation: records of the ERP / of the module of zero-erp / that differ (only ERP, only zero-erp)');
for (const kind of ['recon', 'unit', 'publishing', 'ad', 'pseudonym', 'owner']) {
  const k = engine.byKind[kind] ?? { erp: 0, zero: 0, differ: 0, onlyErp: 0, onlyZero: 0, gates: 0 };
  console.log(`  ${pad(kind, 12)} ${String(k.erp).padStart(7)} / ${String(k.zero).padStart(7)} / ${String(k.differ).padStart(7)} (${k.onlyErp}, ${k.onlyZero})${kind === 'pseudonym' || kind === 'owner' ? `; gate differs for ${k.gates}` : ''}`);
}
console.log(`  gates of the pseudonyms, ERP      ${JSON.stringify(erpGates.pseudonyms)}`);
console.log(`  gates of the pseudonyms, zero-erp ${JSON.stringify(zeroSummary.engine.gates.pseudonyms)}`);
console.log(`  gates of the owners, ERP          ${JSON.stringify(erpGates.owners)}`);
console.log(`  gates of the owners, zero-erp     ${JSON.stringify(zeroSummary.engine.gates.owners)}`);
console.log('the service methods behind the three routes: answers of the ERP / of zero-erp / that differ');
for (const kind of ['balance', 'waiting', 'track']) {
  const k = service.byKind[kind] ?? { erp: 0, zero: 0, differ: 0, onlyErp: 0, onlyZero: 0, gates: 0 };
  console.log(`  ${pad(kind, 12)} ${String(k.erp).padStart(7)} / ${String(k.zero).padStart(7)} / ${String(k.differ).padStart(7)}`);
}
console.log(`  fields compared: ${erpServiceLines.reduce((s, l) => s + Object.keys(fieldsOf((JSON.parse(l) as Rec)[2])).length, 0)}`);
console.log(`visibility of the balance route: ${zeroSummary.engine.visibility['pseudonymLabelPairsWithMoney']} pairs (pseudonym, label) with money in the book, ${zeroSummary.engine.visibility['withoutParticipantLabel']} of them without a participant_labels row`);
console.log(`sha256 engine.ndjson   ERP ${erpEngineFile.sha256}\n                       zero ${zeroEngineSha}`);
console.log(`sha256 service.ndjson  ERP ${erpServiceFile.sha256}\n                       zero ${zeroServiceSha}`);

const fieldRows = (c: Compared) => c.diffs.map((d) => [d.kind, d.key, d.field, d.erp, d.zero]);
await writeFile(join(outDir, 'differences.csv'), csv([['kind', 'key', 'field', 'erp', 'zero-erp'], ...fieldRows(engine), ...fieldRows(service)]));
const patterns = new Map<string, number>();
for (const d of [...engine.diffs, ...service.diffs]) {
  const name = `${d.kind}: ${d.field.replace(/\[[^\]]*\]/g, '[]')}`;
  patterns.set(name, (patterns.get(name) ?? 0) + 1);
}
if (patterns.size > 0) {
  console.log('fields that differ (the first 30)');
  for (const [name, n] of [...patterns].sort(([, a], [, b]) => b - a).slice(0, 30)) console.log(`  ${pad(name, 70)} ${n}`);
}
const total = nEngine + nService;
const ok = total === 0 && bytesEqual;
await writeFile(
  join(outDir, 'summary.json'),
  JSON.stringify(
    {
      ok,
      differences: total,
      bytesEqual,
      engine: { erp: { ...erpEngineFile, records: erpCounts, gates: erpGates }, zero: { ...zeroSummary.engine.file, sha256: zeroEngineSha, records: zeroSummary.engine.records, gates: zeroSummary.engine.gates }, byKind: engine.byKind, values: engine.values },
      service: { erp: erpServiceFile, zero: { ...zeroSummary.service.file, sha256: zeroServiceSha }, requests: requests.length / 2, byKind: service.byKind, values: service.values },
      visibility: zeroSummary.engine.visibility,
      refusals: zeroSummary.engine.read.refusals,
      seconds: { driver: zeroSummary.seconds, total: Math.round((performance.now() - started) / 1000) },
    },
    null,
    2,
  ) + '\n',
);
console.log(
  `\nACCEPTANCE: ${total} differences byte for byte (recon rows ${engine.byKind['recon']?.differ ?? 0}, units ${engine.byKind['unit']?.differ ?? 0}, publishing keys ${engine.byKind['publishing']?.differ ?? 0}, ` +
    `ad records ${engine.byKind['ad']?.differ ?? 0}, pseudonyms ${engine.byKind['pseudonym']?.differ ?? 0}, owners ${engine.byKind['owner']?.differ ?? 0}, service answers ${nService}); the files are ${bytesEqual ? 'equal' : 'NOT equal'} as bytes`,
);
console.log(`files in ${outDir}`);
console.log(`done in ${elapsed()} (the driver of zero-erp ${zeroSummary.seconds} s)`);
process.exitCode = ok ? 0 : 1;
