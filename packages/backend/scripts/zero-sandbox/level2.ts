/**
 * Stage 4.4 of the zero-erp integration: LEVEL 2 from scratch, one command.
 *
 *   1. `delta-sql.ts --check`: `schema_delta.sql` is what the zero-erp Prisma generates from `schema_delta.prisma`
 *      (skipped with a note when the zero-erp repository is not beside this one, or with `--no-check`);
 *   2. `transfer.ts --delta`: drops and rebuilds `zero_sandbox` (the frozen DDL + the delta), moves the ERP data in;
 *   3. `compare.ts --level 2`: the ERP, the control, the adapter over the delta (must be 0 differences) and the
 *      minimality run (every group of the delta left out in turn).
 *
 *   npx tsx packages/backend/scripts/zero-sandbox/level2.ts [--no-check] [--no-minimality] [--zero-migration] [--org <id>] [--out <dir>]
 *
 * `--zero-migration` (phase 2, I-160): step 2 builds the sandbox from the frozen DDL + the migration file of the
 * zero-erp repository (`transfer.ts --zero-migration`), so level 2 is measured on exactly the migrated schema.
 *
 * The exit code is the first failing step's; `compare.ts` fails when level 2 is not 0.
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';

const REPO_ROOT = resolve(import.meta.dirname, '..', '..', '..', '..');
const HERE = join('packages', 'backend', 'scripts', 'zero-sandbox');

function step(script: string, args: string[]): Promise<number> {
  console.log(`\n── ${script} ${args.join(' ')}`);
  return new Promise((done, fail) => {
    const child = spawn('npx', ['tsx', join(HERE, script), ...args], {
      cwd: REPO_ROOT,
      stdio: 'inherit',
      // the comparison holds three results of 748 497 units at once
      env: { ...process.env, NODE_OPTIONS: '--max-old-space-size=12288' },
    });
    child.on('error', fail);
    child.on('exit', (code) => done(code ?? 1));
  });
}

const argv = process.argv.slice(2);
const take = (name: string) => {
  const i = argv.indexOf(name);
  if (i < 0) return false;
  argv.splice(i, 1);
  return true;
};
const noCheck = take('--no-check');
const noMinimality = take('--no-minimality');
const zeroMigration = take('--zero-migration');
const org: string[] = [];
const oi = argv.indexOf('--org');
if (oi >= 0) org.push(...argv.splice(oi, 2));
const out: string[] = [];
const ui = argv.indexOf('--out');
if (ui >= 0) out.push(...argv.splice(ui, 2));
if (argv.length > 0) throw new Error(`Unknown arguments: ${argv.join(' ')}`);

const zero = join(REPO_ROOT, '..', 'zero-erp', 'apps', 'backend', 'node_modules', '.bin', 'prisma');
let code = 0;
if (noCheck) console.log('delta-sql --check skipped (--no-check)');
else if (!existsSync(zero)) console.log(`delta-sql --check skipped: no zero-erp Prisma at ${zero}`);
else code = await step('delta-sql.ts', ['--check']);
if (code === 0) code = await step('transfer.ts', [zeroMigration ? '--zero-migration' : '--delta', ...org]);
if (code === 0) code = await step('compare.ts', ['--level', '2', ...org, ...out, ...(noMinimality ? ['--no-minimality'] : [])]);
process.exitCode = code;
