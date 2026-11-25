/**
 * Stage 4.4 of the zero-erp integration (docs/идеи/интеграция_в_zero): `schema_delta.sql` from `schema_delta.prisma`.
 *
 * 1. Reads the zero-erp schema (read only) and `результат/schema_delta.prisma`.
 * 2. Writes two files into a scratch directory outside both repositories' tracked files
 *    (`data/mvp-load/integration-zero/2026-11-24/work/schema/`): `base.prisma` (the zero-erp schema as is) and
 *    `schema.prisma` (the same with the delta applied).
 * 3. Runs the Prisma binary of zero-erp, `migrate diff … --script` only (it writes nothing and needs no database):
 *    first `--from-empty --to-schema-datamodel base.prisma` (its sha256 must be the frozen DDL: the base is the frozen
 *    schema), then `--from-schema-datamodel base.prisma --to-schema-datamodel schema.prisma` (the delta SQL).
 * 4. Refuses a result with a DROP or a destructive ALTER and writes `результат/schema_delta.sql`.
 *
 *   npx tsx packages/backend/scripts/zero-sandbox/delta-sql.ts [--zero <zero-erp dir>] [--check]
 *
 * `--check` writes nothing into the repository: it fails when the generated SQL differs from the committed file.
 * The binary runs with the scratch directory as its working directory (no `.env` of zero-erp is read) and with
 * DATABASE_URL pointing at 127.0.0.1 / zero_sandbox in its environment.
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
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
      current = { kind: open[1] as Block['kind'], name: open[2] as string, extend: doc.some((d) => d.trim() === '/// @extend'), head: doc.filter((d) => d.trim() !== '/// @extend'), body: [] };
      doc = [];
    } else if (line.startsWith('///')) doc.push(line);
    else doc = [];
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
    const close = lines.findIndex((l, i) => i > start && l === '}');
    lines.splice(close, 0, ...attributes);
    const firstAttribute = lines.findIndex((l, i) => i > start && i <= close && l.trim().startsWith('@@'));
    const insertAt = firstAttribute >= 0 ? firstAttribute : close;
    if (added.length > 0) lines.splice(insertAt, 0, '  // ── schema delta (royalty engine) ──', ...added, '');
  }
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

export async function generateDeltaSql(zeroDir: string): Promise<{ sql: string; body: string; report: string[]; baseDdlSha256: string }> {
  const backend = join(zeroDir, 'apps', 'backend');
  const base = await readFile(join(backend, 'prisma', 'schema.prisma'), 'utf8');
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
  return { sql: header + body, body, report, baseDdlSha256 };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2);
  const zi = argv.indexOf('--zero');
  const zeroDir = resolve(zi >= 0 ? (argv[zi + 1] ?? '') : join(REPO_ROOT, '..', 'zero-erp'));
  const check = argv.includes('--check');
  const { sql, body, report, baseDdlSha256 } = await generateDeltaSql(zeroDir);
  console.log(`base schema: ${join(zeroDir, 'apps', 'backend', 'prisma', 'schema.prisma')} (DDL sha256 ${baseDdlSha256} = the freeze)`);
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
  } else {
    await writeFile(DELTA_SQL_PATH, sql);
    console.log(`written: ${DELTA_SQL_PATH}`);
  }
}
