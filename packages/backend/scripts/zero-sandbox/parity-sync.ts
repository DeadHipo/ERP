/**
 * Phase 2 of the zero-erp integration (§14.3.4, I-175, I-176): the copy of the parity kit (level 3) in the zero-erp
 * repository, `apps/backend/scripts/earnings-parity/`, and the manifest that keeps the two copies in step.
 *
 *   npx tsx packages/backend/scripts/zero-sandbox/parity-sync.ts [--zero <zero-erp folder>] [--check]
 *
 * The kit lives in `docs/идеи/интеграция_в_zero/результат/parity_kit/` (the master copy). Three of its files are
 * shared byte for byte with zero-erp: `export.sql` (run there), `compare.ts` and `keys.ts`. `export_erp.ts` stays
 * here: it reads the ERP. `README.md` is not copied: zero-erp has its own.
 *
 * Without `--check` the three files are written into zero-erp and `MANIFEST.json` (kit version, sha256 of every
 * shared file and of `export_erp.ts`) is written into both folders, the same bytes.
 * With `--check` nothing is written: the files of both folders, both manifests and the kit version stated in
 * `export.sql`, `compare.ts` and `export_erp.ts` must agree; a difference is listed and the exit code is 1.
 * The zero-erp side has its own test of its copy against its manifest (`src/earnings/parity-kit.spec.ts`).
 *
 * Touches no database and no network; writes only `MANIFEST.json` here and the four files in zero-erp.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const REPO_ROOT = resolve(import.meta.dirname, '..', '..', '..', '..');
const KIT_PATH = 'docs/идеи/интеграция_в_zero/результат/parity_kit';
const KIT = join(REPO_ROOT, KIT_PATH);
const ZERO_PATH = 'apps/backend/scripts/earnings-parity';
/** Byte for byte in both repositories. */
const SHARED = ['export.sql', 'compare.ts', 'keys.ts'];
/** Only here; its hash is recorded so that a change of it without a new manifest is seen. */
const ERP_ONLY = ['export_erp.ts'];

const sha = (content: Buffer) => createHash('sha256').update(content).digest('hex');

const argv = process.argv.slice(2);
const check = argv.includes('--check');
const zeroAt = argv.indexOf('--zero');
const zeroRoot = resolve(zeroAt >= 0 ? (argv[zeroAt + 1] ?? '') : join(REPO_ROOT, '..', 'zero-erp'));
if (!existsSync(join(zeroRoot, 'pnpm-workspace.yaml'))) {
  console.error(`parity-sync: ${zeroRoot} is not the zero-erp repository`);
  process.exit(1);
}
const zeroKit = join(zeroRoot, ZERO_PATH);

const problems: string[] = [];

/** The kit version each file states; they must be one. */
const versionIn = (file: string, pattern: RegExp): string => pattern.exec(readFileSync(join(KIT, file), 'utf8'))?.[1] ?? `? (${file})`;
const versions = new Map([
  ['export.sql', versionIn('export.sql', /\('kit_version', '(\d+)'\)/)],
  ['compare.ts', versionIn('compare.ts', /const KIT_VERSION = '(\d+)'/)],
  ['export_erp.ts', versionIn('export_erp.ts', /\['kit_version', '(\d+)'\]/)],
]);
const kitVersion = versions.get('export.sql') as string;
for (const [file, version] of versions) if (version !== kitVersion) problems.push(`${file} states kit version ${version}, export.sql states ${kitVersion}`);

const git = (...args: string[]) => execFileSync('git', args, { cwd: REPO_ROOT, encoding: 'utf8' }).trim();
const kitFiles = [...SHARED, ...ERP_ONLY].map((f) => `${KIT_PATH}/${f}`);
const dirty = git('status', '--porcelain', '--', ...kitFiles);
/** The last commit that changed a file of the kit; `+dirty` when the working tree differs from it. */
const commit = git('log', '-1', '--format=%H', '--', ...kitFiles) + (dirty ? '+dirty' : '');

const entry = (file: string) => ({ path: file, sha256: sha(readFileSync(join(KIT, file))) });
const manifest =
  JSON.stringify(
    {
      kit: 'earnings-parity (level 3 of the zero-erp integration)',
      kitVersion,
      master: { repository: 'ERP', path: KIT_PATH, commit },
      copy: { repository: 'zero-erp', path: ZERO_PATH },
      note: 'Written by the ERP script packages/backend/scripts/zero-sandbox/parity-sync.ts; never edited by hand. `files` are byte for byte the same in both repositories; `erpOnly` stays in the ERP.',
      files: SHARED.map(entry),
      erpOnly: ERP_ONLY.map(entry),
    },
    null,
    2,
  ) + '\n';

if (check) {
  for (const file of SHARED) {
    const target = join(zeroKit, file);
    if (!existsSync(target)) problems.push(`${ZERO_PATH}/${file}: missing in zero-erp`);
    else if (!readFileSync(target).equals(readFileSync(join(KIT, file)))) problems.push(`${file}: the zero-erp copy differs from the ERP file`);
  }
  // The commit of the manifest is a note, not a fact to compare: only the hashes and the version decide.
  const facts = (text: string): string => {
    const m = JSON.parse(text) as { kitVersion: string; files: unknown; erpOnly: unknown };
    return JSON.stringify([m.kitVersion, m.files, m.erpOnly]);
  };
  for (const [where, path] of [
    ['ERP', join(KIT, 'MANIFEST.json')],
    ['zero-erp', join(zeroKit, 'MANIFEST.json')],
  ] as const) {
    if (!existsSync(path)) problems.push(`MANIFEST.json: missing in ${where}`);
    else if (facts(readFileSync(path, 'utf8')) !== facts(manifest)) problems.push(`MANIFEST.json of ${where}: does not describe the kit files of the ERP as they are now`);
  }
  if (existsSync(join(KIT, 'MANIFEST.json')) && existsSync(join(zeroKit, 'MANIFEST.json')) && !readFileSync(join(KIT, 'MANIFEST.json')).equals(readFileSync(join(zeroKit, 'MANIFEST.json'))))
    problems.push('MANIFEST.json: the two repositories hold different bytes');
} else if (problems.length === 0) {
  if (!existsSync(zeroKit)) {
    console.error(`parity-sync: ${zeroKit} does not exist`);
    process.exit(1);
  }
  for (const file of SHARED) writeFileSync(join(zeroKit, file), readFileSync(join(KIT, file)));
  writeFileSync(join(zeroKit, 'MANIFEST.json'), manifest);
  writeFileSync(join(KIT, 'MANIFEST.json'), manifest);
}

console.log(`parity-sync${check ? ' --check' : ''}: kit version ${kitVersion}, ${SHARED.length} shared files, ${ERP_ONLY.length} ERP-only, ERP commit ${commit.slice(0, 8)}${commit.endsWith('+dirty') ? '+dirty' : ''}; ${problems.length} problems`);
for (const p of problems) console.log(`  ${p}`);
if (problems.length > 0) process.exit(1);
