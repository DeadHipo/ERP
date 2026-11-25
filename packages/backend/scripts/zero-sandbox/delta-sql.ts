/**
 * Stage 4.4 of the zero-erp integration (docs/идеи/интеграция_в_zero): `schema_delta.sql` from `schema_delta.prisma`.
 *
 * 1. Reads the zero-erp schema of the freeze (`git show <freeze commit>:apps/backend/prisma/schema.prisma`: since phase 2
 *    the working tree of zero-erp already holds the delta, so the base is taken from git, read only) and
 *    `результат/schema_delta.prisma`.
 * 2. Writes two files into a scratch directory outside both repositories' tracked files
 *    (`data/mvp-load/integration-zero/2026-11-24/work/schema/`): `base.prisma` (the zero-erp schema as is) and
 *    `schema.prisma` (the same with the delta applied).
 * 3. Runs the Prisma binary of zero-erp, `migrate diff … --script` only (it writes nothing and needs no database):
 *    first `--from-empty --to-schema-datamodel base.prisma` (its sha256 must be the frozen DDL: the base is the frozen
 *    schema), then `--from-schema-datamodel base.prisma --to-schema-datamodel schema.prisma` (the delta SQL).
 * 4. Refuses a result with a DROP or a destructive ALTER and writes `результат/schema_delta.sql`.
 *
 *   npx tsx packages/backend/scripts/zero-sandbox/delta-sql.ts [--zero <zero-erp dir>] [--check] [--write-zero] [--migration <name>]
 *
 * `--check` writes nothing into the repository: it fails when the generated SQL differs from the committed file. It
 * also looks at the working tree of zero-erp (phase 2, §14.3.2, I-160): a `schema.prisma` that is not the freeze must be
 * exactly the assembled schema, and a migration folder `*_royalty_engine` must hold exactly the statements of the delta.
 * `--write-zero` writes the assembled schema into `<zero-erp>/apps/backend/prisma/schema.prisma`; with
 * `--migration <timestamp>_royalty_engine` also the migration file (a header + the generated statements).
 * The binary runs with the scratch directory as its working directory (no `.env` of zero-erp is read) and with
 * DATABASE_URL pointing at 127.0.0.1 / zero_sandbox in its environment.
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { DEFAULT_DELTA_SQL_PATH, FREEZE_DDL_SHA256 } from './build';

const run = promisify(execFile);
const REPO_ROOT = resolve(import.meta.dirname, '..', '..', '..', '..');
const RESULT_DIR = join(REPO_ROOT, 'docs', 'идеи', 'интеграция_в_zero', 'результат');
export const DELTA_PRISMA_PATH = join(RESULT_DIR, 'schema_delta.prisma');
export const DELTA_SQL_PATH = DEFAULT_DELTA_SQL_PATH;
const WORK_DIR = join(REPO_ROOT, 'data', 'mvp-load', 'integration-zero', '2026-11-24', 'work', 'schema');
/** The only URL the Prisma binary ever sees: the local sandbox. `migrate diff` between two datamodels opens no connection. */
const SANDBOX_URL = 'postgresql://erp@127.0.0.1:5432/zero_sandbox';
/** zero-erp `dev` of the freeze (`результат/freeze.md`): the schema the delta is written against. */
export const FREEZE_ZERO_COMMIT = '82bf24955d65b6bc21f54db9fb50bcfb30c9f2e5';
const ZERO_SCHEMA = join('apps', 'backend', 'prisma', 'schema.prisma');
/** The migration folders of zero-erp that carry the delta (phase 2). */
const MIGRATION_SUFFIX = '_royalty_engine';

interface Block {
  kind: 'model' | 'enum';
  name: string;
  extend: boolean;
  /** The doc comments above the block (without the `@extend` marker) and the block itself. */
  head: string[];
  body: string[];
}

/** The top-level blocks of the delta file: `model X { … }` / `enum X { … }`, with the `///` lines right above each. */
export function parseDelta(text: string): Block[] {
  const blocks: Block[] = [];
  let doc: string[] = [];
  // a `// ── Domain: … ──` line opens a domain section of zero-erp (`domain-boundaries.mdc`): it goes with the first new block below it
  let section: string | undefined;
  let current: Block | undefined;
  for (const line of text.split('\n')) {
    if (current) {
      if (line === '}') {
        blocks.push(current);
        current = undefined;
      } else current.body.push(line);
      continue;
    }
    const open = /^(model|enum)\s+(\w+)\s*\{$/.exec(line);
    if (open) {
      const extend = doc.some((d) => d.trim() === '/// @extend');
      const head = doc.filter((d) => d.trim() !== '/// @extend');
      current = { kind: open[1] as Block['kind'], name: open[2] as string, extend, head: !extend && section ? [section, '', ...head] : head, body: [] };
      if (!extend) section = undefined;
      doc = [];
    } else if (line.startsWith('///')) doc.push(line);
    else {
      doc = [];
      if (line.startsWith('// ── ')) section = line;
    }
  }
  if (current) throw new Error(`delta-sql: the block ${current.name} is not closed`);
  return blocks;
}

/** A body as items: a field or attribute line with the comment lines above it. */
function items(body: string[]): { comments: string[]; line: string }[] {
  const out: { comments: string[]; line: string }[] = [];
  let comments: string[] = [];
  for (const line of body) {
    const t = line.trim();
    if (t === '') continue;
    if (t.startsWith('//')) comments.push(line);
    else {
      out.push({ comments, line });
      comments = [];
    }
  }
  return out;
}

const fieldName = (line: string) => /^\s*(\w+)\s/.exec(line)?.[1];

/** The zero-erp schema with the delta applied. Reports what it did per model. */
export function applyDelta(base: string, delta: string): { schema: string; report: string[] } {
  const lines = base.split('\n');
  const report: string[] = [];
  const appended: string[] = [];
  for (const b of parseDelta(delta)) {
    if (!b.extend) {
      if (new RegExp(`^(model|enum)\\s+${b.name}\\s*\\{`, 'm').test(base)) throw new Error(`delta-sql: ${b.kind} ${b.name} already exists in the zero-erp schema`);
      appended.push('', ...b.head, `${b.kind} ${b.name} {`, ...b.body, '}');
      report.push(`new ${b.kind} ${b.name}`);
      continue;
    }
    const start = lines.findIndex((l) => new RegExp(`^model\\s+${b.name}\\s*\\{`).test(l));
    if (start < 0) throw new Error(`delta-sql: model ${b.name} to extend is not in the zero-erp schema`);
    const end = lines.findIndex((l, i) => i > start && l === '}');
    const added: string[] = [];
    const attributes: string[] = [];
    for (const item of items(b.body)) {
      if (item.line.trim().startsWith('@@')) {
        attributes.push(...item.comments, item.line);
        report.push(`${b.name}: + ${item.line.trim()}`);
        continue;
      }
      const name = fieldName(item.line);
      if (!name) throw new Error(`delta-sql: cannot read the field of "${item.line}"`);
      const at = lines.findIndex((l, i) => i > start && i < end && fieldName(l) === name && !l.trim().startsWith('//') && !l.trim().startsWith('@@'));
      if (at >= 0) {
        report.push(`${b.name}.${name}: ${(lines[at] as string).trim().replace(/\s+/g, ' ')}  →  ${item.line.trim().replace(/\s+/g, ' ')}`);
        lines.splice(at, 1, ...item.comments, item.line);
      } else {
        added.push(...item.comments, item.line);
        report.push(`${b.name}: + ${name}`);
      }
    }
    // new fields go before the first `@@` attribute of the model, new attributes before its closing brace
    // (before the model's `@@map`, which closes a model of zero-erp, when it has one)
    const close = lines.findIndex((l, i) => i > start && l === '}');
    const map = lines.findIndex((l, i) => i > start && i < close && l.trim().startsWith('@@map('));
    lines.splice(map >= 0 ? map : close, 0, ...attributes);
    const firstAttribute = lines.findIndex((l, i) => i > start && i <= close && l.trim().startsWith('@@'));
    const insertAt = firstAttribute >= 0 ? firstAttribute : close;
    if (added.length > 0) lines.splice(insertAt, 0, '  // ── schema delta (royalty engine) ──', ...added, '');
  }
  if (lines[lines.length - 1] === '') lines.pop(); // the base ends with a newline: one blank line before the new section
  return { schema: [...lines, ...appended, ''].join('\n'), report };
}

/** What the generated SQL must not hold (the delta is additive). Returns the offending statements. */
export function destructive(sql: string): string[] {
  const statements = sql.split(/;\s*\n/).map((s) => s.replace(/^\s*--.*$/gm, '').trim()).filter((s) => s !== '');
  const bad: string[] = [];
  for (const s of statements) {
    // the referential actions of a foreign key are not statements
    const one = s.replace(/\s+/g, ' ').replace(/ ON (DELETE|UPDATE) (RESTRICT|CASCADE|SET NULL|NO ACTION)/g, '');
    const widening = /^ALTER TABLE "split_participants" (ADD COLUMN "\w+" \w+(\([\d, ]+\))?, )*ALTER COLUMN "share_percent" SET DATA TYPE DECIMAL\(9,6\)(, ADD COLUMN "\w+" \w+(\([\d, ]+\))?)*$/.test(one);
    if (/\bDROP\b|\bTRUNCATE\b|\bDELETE\b|\bRENAME\b|\bSET NOT NULL\b/i.test(one)) bad.push(one);
    else if (/\bALTER COLUMN\b/i.test(one) && !widening) bad.push(one);
    else if (/^ALTER TABLE .*ADD COLUMN "\w+" [^,]*\bNOT NULL\b/i.test(one)) bad.push(one);
    else if (/^ALTER TYPE\b/i.test(one)) bad.push(one);
  }
  return bad;
}

async function prismaDiff(prisma: string, args: string[]): Promise<string> {
  const { stdout } = await run(prisma, ['migrate', 'diff', ...args, '--script'], {
    cwd: WORK_DIR,
    // nothing of the ERP environment reaches the binary
    env: { PATH: process.env['PATH'] ?? '', HOME: process.env['HOME'] ?? '', DATABASE_URL: SANDBOX_URL, CHECKPOINT_DISABLE: '1', PRISMA_HIDE_UPDATE_MESSAGE: '1' },
    maxBuffer: 64 * 1024 * 1024,
  });
  return stdout;
}

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

/** The zero-erp schema of the freeze, from git (the working tree may already hold the delta). */
export async function freezeSchema(zeroDir: string): Promise<string> {
  const { stdout } = await run('git', ['-C', zeroDir, 'show', `${FREEZE_ZERO_COMMIT}:${ZERO_SCHEMA}`], { maxBuffer: 64 * 1024 * 1024 });
  return stdout;
}

/** The statements of a SQL script without comments and blank lines: what a database executes. */
export const statementsOf = (sql: string) => sql.split('\n').filter((l) => !l.startsWith('--') && l.trim() !== '').join('\n');

const migrationHeader = (deltaSha: string) =>
  [
    '-- Royalty engine: the schema delta of the earnings module (inputs of @zero-erp/royalty-engine).',
    '-- Statements GENERATED, not written by hand:',
    '--   prisma migrate diff --from-schema-datamodel <schema.prisma at dev 82bf2495> --to-schema-datamodel prisma/schema.prisma --script',
    `--   (ERP repository: packages/backend/scripts/zero-sandbox/delta-sql.ts --write-zero; schema_delta.prisma sha256 ${deltaSha})`,
    '--',
    '-- Additive: 6 enums, 15 tables with their indexes and foreign keys, 2 nullable columns (splits.document_id,',
    '-- split_participants.document_id), their 2 indexes and 2 foreign keys, and ONE widening:',
    '--   split_participants.share_percent DECIMAL(5,2) -> DECIMAL(9,6).',
    '-- No DROP, no RENAME, no SET NOT NULL, no data statement. Every stored value fits the wider type.',
    '--',
    '-- Deploy class (apps/backend/src/deploy/migration-class.ts): `reject`, because of the type change of',
    '-- share_percent (a change of the scale rewrites split_participants under ACCESS EXCLUSIVE). This file therefore',
    '-- goes the stop-the-world path, started by a person (docs/production-deploy.md). Without that statement the',
    '-- rest is `expand_rollback_safe`: the two indexes on existing tables are written plainly, as the classifier',
    '-- demands (it builds them CONCURRENTLY itself and adds the two foreign keys NOT VALID + VALIDATE).',
    '',
    '',
  ].join('\n');

export async function generateDeltaSql(zeroDir: string): Promise<{ sql: string; body: string; report: string[]; baseDdlSha256: string; schema: string; base: string; deltaSha256: string }> {
  const backend = join(zeroDir, 'apps', 'backend');
  const base = await freezeSchema(zeroDir);
  const delta = await readFile(DELTA_PRISMA_PATH, 'utf8');
  const { schema, report } = applyDelta(base, delta);
  await mkdir(WORK_DIR, { recursive: true });
  const basePath = join(WORK_DIR, 'base.prisma');
  const nextPath = join(WORK_DIR, 'schema.prisma');
  await writeFile(basePath, base);
  await writeFile(nextPath, schema);
  const prisma = join(backend, 'node_modules', '.bin', 'prisma');
  const baseDdlSha256 = sha256(await prismaDiff(prisma, ['--from-empty', '--to-schema-datamodel', basePath]));
  if (baseDdlSha256 !== FREEZE_DDL_SHA256) throw new Error(`delta-sql: the zero-erp schema gives a DDL with sha256 ${baseDdlSha256}, the freeze has ${FREEZE_DDL_SHA256}`);
  const body = await prismaDiff(prisma, ['--from-schema-datamodel', basePath, '--to-schema-datamodel', nextPath]);
  const bad = destructive(body);
  if (bad.length > 0) throw new Error(`delta-sql: the delta is not additive:\n  ${bad.join('\n  ')}`);
  const header = [
    '-- GENERATED, do not edit: packages/backend/scripts/zero-sandbox/delta-sql.ts',
    '--   prisma migrate diff --from-schema-datamodel <zero-erp schema.prisma> --to-schema-datamodel <the same + schema_delta.prisma> --script',
    `--   base: zero-erp schema whose DDL has sha256 ${baseDdlSha256} (the freeze); Prisma 6.19.2`,
    `--   delta: schema_delta.prisma sha256 ${sha256(delta)}`,
    '-- Additive: CREATE TYPE / CREATE TABLE / CREATE INDEX / ADD COLUMN (nullable) / ADD CONSTRAINT and one widening',
    '-- (split_participants.share_percent DECIMAL(5,2) → DECIMAL(9,6)). No DROP, no RENAME, no SET NOT NULL.',
    '',
  ].join('\n');
  return { sql: header + body, body, report, baseDdlSha256, schema, base, deltaSha256: sha256(delta) };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2);
  const zi = argv.indexOf('--zero');
  const zeroDir = resolve(zi >= 0 ? (argv[zi + 1] ?? '') : join(REPO_ROOT, '..', 'zero-erp'));
  const check = argv.includes('--check');
  const writeZero = argv.includes('--write-zero');
  const mi = argv.indexOf('--migration');
  const migrationName = mi >= 0 ? (argv[mi + 1] ?? '') : undefined;
  if (check && writeZero) throw new Error('delta-sql: --check and --write-zero exclude each other');
  if (migrationName !== undefined && !(writeZero && new RegExp(`^\\d{14}${MIGRATION_SUFFIX}$`).test(migrationName)))
    throw new Error(`delta-sql: --migration needs --write-zero and a name <14 digits>${MIGRATION_SUFFIX}`);
  const { sql, body, report, baseDdlSha256, schema, base, deltaSha256 } = await generateDeltaSql(zeroDir);
  const zeroSchemaPath = join(zeroDir, ZERO_SCHEMA);
  const migrationsDir = join(zeroDir, 'apps', 'backend', 'prisma', 'migrations');
  console.log(`base schema: git ${FREEZE_ZERO_COMMIT.slice(0, 8)}:${ZERO_SCHEMA} of ${zeroDir} (DDL sha256 ${baseDdlSha256} = the freeze)`);
  console.log(`assembled:   ${join(WORK_DIR, 'schema.prisma')}`);
  for (const r of report) console.log(`  ${r}`);
  const count = (re: RegExp) => (body.match(re) ?? []).length;
  console.log(
    `sql: ${sql.split('\n').length} lines; CREATE TABLE ${count(/^CREATE TABLE /gm)}, CREATE TYPE ${count(/^CREATE TYPE /gm)}, ADD COLUMN ${count(/ADD COLUMN /g)}, ALTER COLUMN ${count(/ALTER COLUMN /g)}, ` +
      `CREATE INDEX ${count(/^CREATE (UNIQUE )?INDEX /gm)}, ADD CONSTRAINT ${count(/ADD CONSTRAINT /g)}, DROP ${count(/\bDROP\b/g)}`,
  );
  console.log('destructive statements: 0 (checked: DROP, TRUNCATE, DELETE, RENAME, SET NOT NULL, ALTER TYPE, ALTER COLUMN other than the widening, ADD COLUMN NOT NULL)');
  if (check) {
    const committed = await readFile(DELTA_SQL_PATH, 'utf8');
    if (committed !== sql) throw new Error(`delta-sql --check: ${DELTA_SQL_PATH} differs from the generated SQL`);
    console.log(`check: ${DELTA_SQL_PATH} equals the generated SQL`);
    // phase 2: what the working tree of zero-erp holds must be this delta, nothing else
    const working = await readFile(zeroSchemaPath, 'utf8');
    if (working === base) console.log(`check: ${zeroSchemaPath} is the freeze (the delta is not in zero-erp)`);
    else if (working !== schema) throw new Error(`delta-sql --check: ${zeroSchemaPath} is neither the freeze nor the freeze + schema_delta.prisma (rerun with --write-zero)`);
    else console.log(`check: ${zeroSchemaPath} equals the freeze + schema_delta.prisma`);
    const folders = (await readdir(migrationsDir)).filter((n) => n.endsWith(MIGRATION_SUFFIX));
    if (working === schema && folders.length !== 1) throw new Error(`delta-sql --check: zero-erp holds the delta in its schema and ${folders.length} migrations *${MIGRATION_SUFFIX} (one expected)`);
    for (const folder of folders) {
      const file = join(migrationsDir, folder, 'migration.sql');
      if (statementsOf(await readFile(file, 'utf8')) !== statementsOf(body)) throw new Error(`delta-sql --check: the statements of ${file} differ from the generated SQL`);
      console.log(`check: the statements of ${file} equal the generated SQL`);
    }
  } else if (writeZero) {
    await writeFile(DELTA_SQL_PATH, sql);
    console.log(`written: ${DELTA_SQL_PATH}`);
    await writeFile(zeroSchemaPath, schema);
    console.log(`written: ${zeroSchemaPath}`);
    if (migrationName !== undefined) {
      const dir = join(migrationsDir, migrationName);
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, 'migration.sql'), migrationHeader(deltaSha256) + body);
      console.log(`written: ${join(dir, 'migration.sql')}`);
    }
  } else {
    await writeFile(DELTA_SQL_PATH, sql);
    console.log(`written: ${DELTA_SQL_PATH}`);
  }
}
