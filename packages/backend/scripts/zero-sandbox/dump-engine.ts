/**
 * Phase 2 of the zero-erp integration (§14.3.1, I-009, I-152): the recorded cases of the engine package.
 *
 *   npx tsx packages/backend/scripts/zero-sandbox/dump-engine.ts [--zero <zero-erp folder>] [--out <dir>]
 *
 * Runs the ERP tests `golden`, `scope`, `position` and `catalog` as they are, on the private test databases they
 * create and drop themselves (the normal mechanism of the ERP tests, `REQUIRE_STACK=1`), with the functions of the
 * facade wrapped by a recorder. For every test it writes the input the core was given (plain rows) and what the real
 * facade answered, into `<zero-erp>/packages/royalty-engine/tests/recorded/<file>.json.gz`. The package replays each
 * record without storage and compares byte for byte.
 *
 * The worlds are synthetic (`tests/helpers`). Ids are random per run: a new run rewrites the files whole.
 * A red test stops nothing here, but the exit code is the one of vitest: record only from a green run.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { join, resolve } from 'node:path';

const REPO_ROOT = resolve(import.meta.dirname, '..', '..', '..', '..');
const BACKEND = join(REPO_ROOT, 'packages', 'backend');
const TESTS = ['golden', 'scope', 'position', 'catalog'];

const argv = process.argv.slice(2);
const value = (name: string) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const zeroRoot = resolve(value('--zero') ?? join(REPO_ROOT, '..', 'zero-erp'));
const out = resolve(value('--out') ?? join(zeroRoot, 'packages', 'royalty-engine', 'tests', 'recorded'));
if (!value('--out') && !existsSync(join(zeroRoot, 'packages', 'royalty-engine', 'package.json'))) {
  console.error(`dump-engine: ${zeroRoot} has no packages/royalty-engine`);
  process.exit(1);
}
for (const t of TESTS) rmSync(join(out, `${t}.json.gz`), { force: true });

const run = spawnSync(
  'npx',
  ['vitest', 'run', '--root', '.', '--config', 'scripts/zero-sandbox/dump-engine.vitest.config.ts', ...TESTS.map((t) => `tests/${t}.test.ts`)],
  { cwd: BACKEND, stdio: 'inherit', env: { ...process.env, REQUIRE_STACK: '1', ENGINE_DUMP_DIR: out } },
);

for (const t of TESTS) {
  const path = join(out, `${t}.json.gz`);
  if (!existsSync(path)) {
    console.log(`${t}: nothing recorded`);
    continue;
  }
  const packed = readFileSync(path);
  const text = gunzipSync(packed).toString('utf8');
  const body = JSON.parse(text) as { tests: unknown[]; calcs: object; balances: object; gates: object; layouts: object; reaches: object; counters: Record<string, number> };
  const n = (o: object) => Object.keys(o).length;
  console.log(
    `${t}: ${body.tests.length} tests, unique records: ${n(body.calcs)} calculations, ${n(body.balances)} balances, ${n(body.gates)} gate calls, ${n(body.layouts)} layouts, ${n(body.reaches)} reaches; ` +
      `calls: ${JSON.stringify(body.counters)}; ${(text.length / 1024).toFixed(0)} KiB of JSON, ${(packed.length / 1024).toFixed(0)} KiB packed`,
  );
}
process.exit(run.status ?? 1);
