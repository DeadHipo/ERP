/**
 * Stage 4.5 of the zero-erp integration (docs/идеи/интеграция_в_zero): level 3, the parity kit run on the sandbox.
 *
 *   npx tsx packages/backend/scripts/zero-sandbox/level3.ts [--only <name>,…] [--seeds <a>,<b>,…] [--no-distortions] [--no-restore] [--org <id>]
 *
 * One command, in this order:
 *   1. rebuilds `zero_sandbox` WITHOUT the delta (transfer.ts): the schema of zero-erp as is;
 *   2. runs `parity_kit/export.sql` on it with psql, with its defaults (no hash of a legal name, no sums), and checks the file: the columns are those of the kit, and no cell
 *      equals a name, a title, a number of an agreement, a file name or a comment of the sandbox;
 *   3. runs `parity_kit/export_erp.ts` and `parity_kit/compare.ts`: the sandbox against the ERP (level 1 in the kit's terms);
 *   4. for every distortion of distort.ts and every seed: restore the sandbox of step 1 from its dump, distort, export,
 *      compare; the distortion is found when every class it expects appears among the classes that grew against step 3.
 *      A distortion the kit sees only with an opt-in switch of the export (`owners=on`, `entries=on`, I-132) is run with
 *      it and marked; what the default export shows of it is recorded beside;
 *   5. rebuilds `zero_sandbox` WITH the delta (the state of level 2).
 *
 * Writes `zero_sandbox` only. Files go to data/mvp-load/integration-zero/2026-11-24/level3/ (outside the repository).
 * stdout holds counters and class names; no id, no name, no amount of a person.
 */
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import pg from 'pg';
import { assertSandboxCommand, sandboxConfig, SANDBOX_DATABASE } from './build';
import { DISTORTIONS, TEXT_MARKERS, distort, type OptIn } from './distort';
import { ownerHash, ownerKey } from '../../../../docs/идеи/интеграция_в_zero/результат/parity_kit/keys';

const REPO_ROOT = resolve(import.meta.dirname, '..', '..', '..', '..');
const KIT = join(REPO_ROOT, 'docs', 'идеи', 'интеграция_в_zero', 'результат', 'parity_kit');
const OUT = join(REPO_ROOT, 'data', 'mvp-load', 'integration-zero', '2026-11-24', 'level3');
/** psql inside the container of the ERP stack; another command through ZERO_SANDBOX_PSQL (words separated by spaces). */
const PSQL = (process.env.ZERO_SANDBOX_PSQL ?? `docker exec -i royalty-erp-postgres-1 psql -U erp -d ${SANDBOX_DATABASE}`).split(' ');

/** pg_dump of the sandbox, for the restore between two distortions; another command through ZERO_SANDBOX_PG_DUMP. */
const PG_DUMP = (process.env.ZERO_SANDBOX_PG_DUMP ?? `docker exec royalty-erp-postgres-1 pg_dump -U erp -d ${SANDBOX_DATABASE}`).split(' ');

// both commands write or read the sandbox: they must name `zero_sandbox`, and no host or port but the local 5432 (I-131)
assertSandboxCommand(PSQL);
assertSandboxCommand(PG_DUMP);

/** The columns `export.sql` may print, per section: anything else fails the run. */
const ALLOWED_COLUMNS: Record<string, string[]> = {
  meta: ['key', 'value'],
  table_counts: ['table_name', 'rows', 'counted'],
  schema: ['table_name', 'column_name', 'read', 'present'],
  labels: ['label_id', 'company_id', 'name_hash', 'name_hash_lower'],
  participants: ['participant_id', 'type', 'merged_into_id', 'payment_delegate_id', 'performer_ids', 'primary_performer_ids'],
  performers: ['performer_id', 'name_hash', 'name_hash_full'],
  aliases: ['participant_id', 'name_hash', 'loose_hash', 'homonym', 'is_primary', 'valid_from', 'valid_to'],
  tracks: ['track_id', 'label_id', 'isrc', 'isrc_canonical', 'split_expectation', 'split_expectation_source', 'recoupable'],
  releases: ['release_id', 'label_id', 'upc', 'product_type', 'release_date', 'recoupable'],
  release_tracks: ['release_id', 'track_id'],
  splits: ['split_id', 'track_id', 'release_id', 'version', 'status', 'authority', 'origin', 'effective_from', 'effective_to', 'accepted', 'source_contract_id'],
  split_rows: ['split_id', 'participant_id', 'role', 'share_percent', 'is_label_share', 'payee_participant_id'],
  contracts: ['contract_id', 'participant_id', 'label_id', 'pandadoc_status', 'contract_status', 'kind', 'has_contract_type', 'signed_on', 'expires_on', 'contract_date', 'cancelled', 'archived', 'has_parent', 'supersedes'],
  entries: ['participant_id', 'label_id', 'direction', 'category', 'source_type', 'recoupable', 'counted', 'occurred_on', 'period_month', 'currency', 'n', 'amount'],
  payment_methods: ['participant_id', 'label_id', 'method_type', 'is_active', 'is_primary', 'activated_on', 'deactivated_on'],
  import_jobs: ['job_id', 'label_id', 'platform', 'status', 'reporting_month', 'file_hash', 'rows_loaded'],
  end: [],
};
/**
 * Every text column of the sandbox that holds a name, a title, a contact, a requisite, a number or free text.
 * No cell of the export may equal one of their values (three characters and more, compared in lower case).
 */
const PERSONAL: [table: string, columns: string[]][] = [
  ['companies', ['name']],
  ['labels', ['name', 'legal_name', 'legal_address']],
  ['users', ['name', 'email']],
  ['participant_aliases', ['name', 'normalized_name']],
  ['performers', ['first_name', 'last_name', 'middle_name', 'email', 'telegram', 'discord', 'address', 'phone']],
  ['tracks', ['title', 'version']],
  ['releases', ['title']],
  ['participant_contracts', ['agreement_number', 'pandadoc_document_id']],
  ['splits', ['note']],
  ['financial_entries', ['comment', 'source_id']],
  ['participant_payment_methods', ['account_id', 'account_email', 'bank_name', 'bank_account', 'bank_routing', 'notes']],
  ['import_jobs', ['file_name', 'file_key']],
];

function run(command: string, args: string[], opts: { input?: string; env?: NodeJS.ProcessEnv } = {}): string {
  const r = spawnSync(command, args, { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 1 << 30, ...(opts.input === undefined ? {} : { input: opts.input }), env: { ...process.env, ...opts.env } });
  if (r.status !== 0) throw new Error(`${command} ${args.slice(0, 3).join(' ')}… failed (${r.status}):\n${(r.stderr || r.stdout).slice(-2000)}`);
  return r.stdout;
}
const tsx = (script: string, args: string[], env?: NodeJS.ProcessEnv) => run('npx', ['tsx', script, ...args], env ? { env } : {});

function takeFlag(argv: string[], name: string): boolean {
  const i = argv.indexOf(name);
  if (i >= 0) argv.splice(i, 1);
  return i >= 0;
}
function takeValue(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(name);
  if (i < 0) return undefined;
  const v = argv[i + 1];
  if (v === undefined) throw new Error(`${name} needs a value`);
  argv.splice(i, 2);
  return v;
}

const argv = process.argv.slice(2);
const only = takeValue(argv, '--only')?.split(',');
const seeds = takeValue(argv, '--seeds')?.split(',') ?? ['1'];
const noDistortions = takeFlag(argv, '--no-distortions');
const noRestore = takeFlag(argv, '--no-restore');
const org = takeValue(argv, '--org');
if (argv.length > 0) throw new Error(`Unknown arguments: ${argv.join(' ')}`);
const orgArgs = org ? ['--org', org] : [];

mkdirSync(OUT, { recursive: true });
const saltPath = join(OUT, 'salt.txt');
if (!existsSync(saltPath)) writeFileSync(saltPath, `${randomBytes(24).toString('hex')}\n`, { mode: 0o600 });
const salt = readFileSync(saltPath, 'utf8').trim();
const exportSql = readFileSync(join(KIT, 'export.sql'), 'utf8');

const rebuild = (delta: boolean) => tsx('packages/backend/scripts/zero-sandbox/transfer.ts', [...orgArgs, '--out', join(OUT, delta ? 'transfer_delta' : 'transfer_asis'), ...(delta ? ['--delta'] : [])]);
/** The sandbox of step 1 as a plain SQL dump (outside the repository: it holds pseudonyms), and its restore. */
const dumpPath = join(OUT, 'sandbox_asis.dump.sql');
const dumpSandbox = () => writeFileSync(dumpPath, run(PG_DUMP[0] as string, [...PG_DUMP.slice(1), '--clean', '--if-exists', '--no-owner']), { mode: 0o600 });
const restoreSandbox = () => void run(PSQL[0] as string, [...PSQL.slice(1), '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-o', '/dev/null'], { input: readFileSync(dumpPath, 'utf8') });
/**
 * `export.sql` with its defaults, or with the switches named: `owners` and `entries` are off unless asked for (I-132).
 */
const exportZero = (file: string, optIn: readonly OptIn[] = []) =>
  writeFileSync(file, run(PSQL[0] as string, [...PSQL.slice(1), '-X', '-q', '-v', `salt=${salt}`, ...optIn.flatMap((o) => ['-v', `${o}=on`])], { input: exportSql }));
const modeOf = (optIn: readonly OptIn[] = []) => [...optIn].sort().join('+');
/** The export of the ERP side: without the key of an owner by default, with the sandbox's stub key when `owners` is on. */
const erpFile = (optIn: readonly OptIn[] = []) => join(OUT, optIn.includes('owners') ? 'erp_export_owners.csv' : 'erp_export.csv');
/** A text typed into the database, as it could show in the export: lower case, without spaces and hyphens. */
const squeeze = (text: string) => text.toLowerCase().replace(/[-\s]/g, '');
const markersIn = (file: string) => {
  const text = squeeze(readFileSync(file, 'utf8'));
  return TEXT_MARKERS.filter((m) => text.includes(squeeze(m)));
};

/** export.sql without a salt, or with a short one, must fail: a status other than 0 and nothing on stdout. */
function checkSaltRequired(): void {
  for (const args of [[], ['-v', 'salt=short']]) {
    const r = spawnSync(PSQL[0] as string, [...PSQL.slice(1), '-X', '-q', ...args], { cwd: REPO_ROOT, encoding: 'utf8', input: exportSql });
    if (r.status === 0 || r.stdout !== '') throw new Error(`export.sql ${args.length === 0 ? 'without a salt' : 'with a short salt'}: status ${r.status}, ${r.stdout.length} bytes on stdout`);
  }
  console.log('  export.sql without a salt and with a short salt: fails, stdout empty');
}

/**
 * The key of an owner is computed the same way by export.sql and by keys.ts: four performers get made-up names (mixed
 * case, two scripts, punctuation, a middle name, the family name first), the export is read back and its hashes are
 * compared with those of keys.ts. Says which lower case the database has. The caller restores the sandbox.
 */
const MADE_UP_NAMES: [first: string, last: string, middle: string | null][] = [
  ['Zzgiven', 'Zzfamily', null],
  ['ZZFAMILY-Second', "  O'zzgiven ", 'Zzmiddle'],
  ['Ззимя', 'ЗЗФАМИЛИЯ', 'Ззотчество'],
  ['zzfamily,', 'ззимя.', null],
];
async function checkOwnerKeys(): Promise<void> {
  const client = new pg.Client(sandboxConfig());
  await client.connect();
  const ids: string[] = [];
  try {
    const r = await client.query<{ id: string }>(`SELECT id FROM performers ORDER BY id LIMIT $1`, [MADE_UP_NAMES.length]);
    for (const [i, row] of r.rows.entries()) {
      const name = MADE_UP_NAMES[i];
      if (!name) continue;
      await client.query(`UPDATE performers SET first_name = $2, last_name = $3, middle_name = $4 WHERE id = $1`, [row.id, ...name]);
      ids.push(row.id);
    }
  } finally {
    await client.end();
  }
  const file = join(OUT, 'zero_export_owner_keys.csv');
  exportZero(file, ['owners']);
  const text = readFileSync(file, 'utf8');
  const lowers = new Set<string>();
  for (const [i, id] of ids.entries()) {
    const [first, last, middle] = MADE_UP_NAMES[i] as [string, string, string | null];
    const line = text.split('\n').find((l) => l.startsWith(`${id},`));
    const [, short, long] = (line ?? '').split(',');
    const lower = (['full', 'ascii'] as const).filter(
      (mode) => short === ownerHash(salt, ownerKey(`${first} ${last}`, mode)) && long === ownerHash(salt, ownerKey(`${first} ${last} ${middle ?? ''}`, mode)),
    );
    if (lower.length === 0) throw new Error(`the key of an owner differs between export.sql and keys.ts (made-up name ${i + 1})`);
    if (lower.length === 1) lowers.add(lower[0] as string);
  }
  // the same words in another order and case are one key
  if (ownerKey('Zzgiven Zzfamily', 'full') !== ownerKey('zzfamily, ZZGIVEN', 'full')) throw new Error('the key of an owner depends on the order or case of the words');
  if (lowers.size > 1) throw new Error('lower() of the database is neither full nor ASCII-only');
  if (markersIn(file).length > 0) throw new Error('the export holds a made-up name of a performer');
  console.log(`  the key of an owner: export.sql and keys.ts agree on ${ids.length} made-up names; lower() of the database: ${[...lowers][0] ?? 'full or ascii (no difference seen)'}`);
}

interface Summary { classes: Record<string, { kind: string; n: number; facts: number; tracks: number; level1: string }>; branch: string; failed: string[]; metrics: Record<string, number> }
function compare(zeroFile: string, dir: string, optIn: readonly OptIn[] = []): Summary {
  tsx(join(KIT, 'compare.ts'), ['--erp', erpFile(optIn), '--zero', zeroFile, '--out', dir]);
  return JSON.parse(readFileSync(join(dir, 'summary.json'), 'utf8')) as Summary;
}

/** The columns of the export are the kit's; no cell is a name, a title or a text of the sandbox. Returns the cells scanned. */
async function checkExport(file: string): Promise<{ cells: number; strings: number }> {
  const personal = new Set<string>();
  const client = new pg.Client(sandboxConfig());
  await client.connect();
  try {
    for (const [table, columns] of PERSONAL)
      for (const column of columns) {
        const r = await client.query<{ v: string }>(`SELECT DISTINCT lower(btrim("${column}")) AS v FROM "${table}" WHERE "${column}" IS NOT NULL AND length(btrim("${column}")) >= 3`);
        for (const row of r.rows) personal.add(row.v);
      }
  } finally {
    await client.end();
  }
  let section = '';
  let header: string[] | null = null;
  let cells = 0;
  const leaks = new Map<string, number>();
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (line.startsWith('#section ')) {
      section = line.slice(9).trim();
      header = null;
      if (!(section in ALLOWED_COLUMNS)) throw new Error(`export.sql printed an unknown section "${section}"`);
      continue;
    }
    if (line === '') continue;
    const row = line.split(',');
    if (header === null) {
      header = row;
      const allowed = ALLOWED_COLUMNS[section] ?? [];
      if (row.join(',') !== allowed.join(',')) throw new Error(`export.sql, section ${section}: the columns are ${row.join(',')}, the kit allows ${allowed.join(',')}`);
      continue;
    }
    // table and column names are not data; the values of `meta` are the kit's own
    if (section === 'table_counts' || section === 'meta' || section === 'schema') continue;
    for (const [i, value] of row.entries()) {
      cells++;
      if (value.length >= 3 && personal.has(value.toLowerCase())) leaks.set(`${section}.${header[i] ?? i}`, (leaks.get(`${section}.${header[i] ?? i}`) ?? 0) + 1);
    }
  }
  // a title may happen to be a word of an enum, an ISRC or a number: such a cell is the enum or the key, not the title
  const CODES = new Set(['type', 'role', 'status', 'kind', 'product_type', 'direction', 'category', 'source_type', 'platform', 'isrc', 'upc', 'version', 'n', 'amount', 'share_percent', 'rows_loaded', 'currency', 'method_type']);
  const real = [...leaks].filter(([k]) => !CODES.has(k.split('.')[1] ?? ''));
  if (real.length > 0) throw new Error(`the export holds values of personal columns: ${real.map(([k, n]) => `${k} ×${n}`).join(', ')}`);
  console.log(`  export check: ${cells} cells, ${personal.size} strings of names, titles and texts of the sandbox, 0 found${leaks.size > 0 ? ` (code columns that coincide with a title: ${[...leaks].map(([k, n]) => `${k} ×${n}`).join(', ')})` : ''}`);
  return { cells, strings: personal.size };
}

const started = performance.now();
console.log('1. zero_sandbox without the delta');
console.log(`  ${rebuild(false).split('\n')[0]}`);

console.log('2. export.sql on the schema as is, with its defaults (owners and entries off)');
const zeroFile = join(OUT, 'zero_export.csv');
exportZero(zeroFile);
await checkExport(zeroFile);
checkSaltRequired();
// the default export carries no hash of a legal name and no sum: the two sections are empty
for (const section of ['performers', 'entries']) {
  const text = readFileSync(zeroFile, 'utf8');
  const from = text.indexOf(`#section ${section}\n`);
  const body = text.slice(from, text.indexOf('#section ', from + 1)).split('\n').filter((l) => l !== '');
  if (from < 0 || body.length !== 2) throw new Error(`the default export must leave the section ${section} empty: ${body.length - 2} rows`);
}
console.log('  the default export: the sections performers and entries are empty');

console.log('3. the sandbox against the ERP');
const lines = (s: Summary, kind: string) => Object.values(s.classes).filter((c) => c.kind === kind).reduce((sum, c) => sum + c.n, 0);
// the modes of the export the run needs: the defaults, and every set of opt-in switches a distortion names
const modes = new Map<string, readonly OptIn[]>([['', []]]);
for (const d of DISTORTIONS) if (d.optIn && (!only || only.includes(d.name)) && !noDistortions) modes.set(modeOf(d.optIn), d.optIn);
// the ERP side: no key of an owner by default; with `owners` on, the sandbox holds `owner:<id>` instead of the name
// of an owner, so the ERP side makes the key of an owner of the same text (`--owner-key stub`)
tsx(join(KIT, 'export_erp.ts'), [...orgArgs, '--out', erpFile()], { PARITY_SALT: salt });
if ([...modes.values()].some((m) => m.includes('owners'))) tsx(join(KIT, 'export_erp.ts'), [...orgArgs, '--owner-key', 'stub', '--out', erpFile(['owners'])], { PARITY_SALT: salt });
const bases = new Map<string, Summary>();
for (const [mode, optIn] of modes) {
  const file = mode === '' ? zeroFile : join(OUT, `zero_export_${mode}.csv`);
  if (mode !== '') {
    exportZero(file, optIn);
    await checkExport(file);
  }
  const s = compare(file, join(OUT, mode === '' ? 'sandbox_asis' : `sandbox_asis_${mode}`), optIn);
  bases.set(mode, s);
  console.log(`  ${mode === '' ? 'defaults' : `opt-in ${mode}`}: data ${lines(s, 'data')}, schema ${lines(s, 'schema')}, info ${lines(s, 'info')}; branch: ${s.branch}`);
  for (const [cls, c] of Object.entries(s.classes)) console.log(`    ${cls.padEnd(34)} ${c.kind.padEnd(7)} lines ${String(c.n).padStart(6)}  facts ${String(c.facts).padStart(6)}  level 1: ${c.level1 || '—'}`);
  if (lines(s, 'data') !== 0) throw new Error(`the sandbox as is differs from the ERP in data (${mode === '' ? 'defaults' : mode}): the kit or the transfer is wrong`);
}

let failed = 0;
if (!noDistortions) {
  console.log('4. distortions');
  const report: string[][] = [['distortion', 'seed', 'rows', 'opt_in', 'found', 'expected', 'new_classes', 'branch', 'failed_thresholds', 'seen_with_defaults']];
  dumpSandbox();
  // the restore gives back the sandbox of step 1: its export is the file of step 2, byte for byte, but the time in
  // `meta` and the row estimates of the tables the export does not read (statistics of the catalog, not content)
  restoreSandbox();
  exportZero(join(OUT, 'zero_export_restored.csv'));
  const body = (file: string) => readFileSync(file, 'utf8').split('\n').filter((l) => !l.startsWith('exported_at,') && !l.endsWith(',estimate')).join('\n');
  if (body(zeroFile) !== body(join(OUT, 'zero_export_restored.csv'))) throw new Error('the restored sandbox does not export as the built one');
  await checkOwnerKeys();
  const grownOf = (s: Summary, base: Summary) => Object.entries(s.classes).filter(([cls, c]) => c.n > (base.classes[cls]?.n ?? 0)).map(([cls]) => cls);
  for (const d of DISTORTIONS) {
    if (only && !only.includes(d.name)) continue;
    for (const seed of seeds) {
      restoreSandbox();
      const { rows } = await distort(d.name, seed);
      const dir = join(OUT, 'distort', `${d.name}-${seed}`);
      mkdirSync(dir, { recursive: true });
      const optIn = d.optIn ?? [];
      const base = bases.get(modeOf(optIn)) as Summary;
      exportZero(join(dir, 'zero_export.csv'), optIn);
      // text typed into the TEXT columns the export reads (kinds, a currency, a hash, a name, an ISRC, a UPC, an id) must not leave the database
      const leaked = markersIn(join(dir, 'zero_export.csv'));
      if (leaked.length > 0) throw new Error(`the export holds free text of the database: ${leaked.length} of ${TEXT_MARKERS.length} markers`);
      const s = compare(join(dir, 'zero_export.csv'), dir, optIn);
      const grown = grownOf(s, base);
      const real = grown.filter((cls) => s.classes[cls]?.kind !== 'info');
      // a distortion of a few rows leaves the branch; a mass distortion must fail exactly the thresholds it names
      const failedOk = [...(d.expectFailed ?? [])].sort().join() === [...s.failed].sort().join();
      const ok = failedOk && d.expect.every((cls) => grown.includes(cls)) && (!d.expectAny || d.expectAny.some((cls) => grown.includes(cls))) && (d.expect.length + (d.expectAny?.length ?? 0) > 0 || real.length === 0);
      if (!ok) failed++;
      // a distortion that needs an opt-in switch: what the default export shows of it (recorded, not required)
      let seenByDefault = '';
      if (optIn.length > 0) {
        const plain = join(dir, 'default');
        mkdirSync(plain, { recursive: true });
        exportZero(join(plain, 'zero_export.csv'));
        if (markersIn(join(plain, 'zero_export.csv')).length > 0) throw new Error('the default export holds free text of the database');
        const base0 = bases.get('') as Summary;
        const s0 = compare(join(plain, 'zero_export.csv'), plain);
        const grown0 = grownOf(s0, base0);
        seenByDefault = grown0.filter((cls) => s0.classes[cls]?.kind !== 'info').join(' ') || (grown0.length > 0 ? `info only: ${grown0.join(' ')}` : 'nothing');
      }
      report.push([d.name, seed, String(rows), optIn.map((o) => `${o}=on`).join(' '), ok ? 'yes' : 'NO', [...d.expect, ...(d.expectAny ? [`any(${d.expectAny.join('|')})`] : [])].join(' '), grown.join(' '), s.branch, s.failed.join(' '), seenByDefault]);
      console.log(`  ${ok ? 'found ' : 'MISSED'} ${d.name.padEnd(18)} seed ${seed.padEnd(3)} rows ${String(rows).padStart(5)}${optIn.length > 0 ? `  [opt-in ${optIn.map((o) => `${o}=on`).join(', ')}; with the defaults: ${seenByDefault}]` : ''}  → ${grown.join(', ') || 'no class grew'}${s.failed.length > 0 ? `; ${s.branch} (${s.failed.join(', ')})` : ''}`);
    }
  }
  writeFileSync(join(OUT, 'distortions.csv'), report.map((l) => l.join(';')).join('\n') + '\n');
  console.log(`  ${report.length - 1 - failed} of ${report.length - 1} found and named`);
}

if (!noRestore) {
  console.log('5. zero_sandbox with the delta (the state of level 2)');
  console.log(`  ${rebuild(true).split('\n')[0]}`);
}
console.log(`done in ${((performance.now() - started) / 1000).toFixed(0)} s; files in ${OUT}`);
if (failed > 0) process.exit(1);
