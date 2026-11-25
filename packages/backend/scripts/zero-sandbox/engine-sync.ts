/**
 * Phase 2 of the zero-erp integration (§14.3.1, I-013, I-150): the copy of the core into the zero-erp package
 * `packages/royalty-engine`, and its manifest.
 *
 *   npx tsx packages/backend/scripts/zero-sandbox/engine-sync.ts [--zero <zero-erp folder>] [--check]
 *
 * Three classes of files:
 *  - `verbatim`: the file of the ERP byte for byte;
 *  - `imports`: the file of the ERP with only the specifiers `@erp/shared/<x>` rewritten to the relative path of
 *    `src/erp-shared/<x>` (the package has no `@erp/shared`); every other byte is the ERP's;
 *  - `adapted`: a file written in the package from a part of an ERP file (the contract's class Б): this script does
 *    not write it, it only records the hash of its ERP source and of the package file, with the reason.
 * A test file keeps its text; only its name changes (`*.test.ts` → `*.spec.ts`, the zero-erp convention).
 *
 * Without `--check` the verbatim and the import-rewritten files are written and `MANIFEST.json` is rebuilt.
 * With `--check` nothing is written: every copied file must equal its ERP source (after the rewrite), and every
 * adapted file's ERP source must still have the recorded hash; a difference is listed and the exit code is 1.
 *
 * Touches no database and no network; writes only inside `<zero-erp>/packages/royalty-engine`.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, posix, resolve } from 'node:path';

const REPO_ROOT = resolve(import.meta.dirname, '..', '..', '..', '..');

type Mode = 'verbatim' | 'imports' | 'adapted';
interface Entry {
  /** The file in the package, from the package root. */
  path: string;
  /** The ERP file(s) it comes from, from the ERP root. */
  sources: string[];
  mode: Mode;
  reason?: string;
}

const B = 'packages/backend';
const copy = (source: string, path: string): Entry => ({ path, sources: [source], mode: 'verbatim' });
const adapted = (path: string, sources: string[], reason: string): Entry => ({ path, sources, mode: 'adapted', reason });

const LAYERS = ['allocation', 'author-share', 'carve', 'categorise', 'exact', 'index', 'label-of-record', 'off-the-top', 'perimeter', 'publishing-categorise', 'recoup', 'split', 'types', 'writer-parts'];
const FACADE = ['period', 'ads', 'balance', 'payout-gate', 'as-of', 'pubv2-song-artist', 'pubv2-isrc-terms'];
const LAYER_TESTS = ['carve', 'categorise', 'exactness', 'index', 'label-of-record', 'off-the-top', 'perimeter', 'publishing', 'split'];

/** The files copied by this script. A copy whose text has an `@erp/shared/` specifier becomes `imports` on its own. */
const COPIED: Entry[] = [
  copy(`${B}/src/shared/money.ts`, 'src/shared/money.ts'),
  copy(`${B}/src/shared/errors.ts`, 'src/shared/errors.ts'),
  ...LAYERS.map((n) => copy(`${B}/src/facade/layers/${n}.ts`, `src/facade/layers/${n}.ts`)),
  ...FACADE.map((n) => copy(`${B}/src/facade/${n}.ts`, `src/facade/${n}.ts`)),
  copy(`${B}/src/modules/settlements/recoup-types.ts`, 'src/modules/settlements/recoup-types.ts'),
  copy('packages/shared/src/operation-kinds.ts', 'src/erp-shared/operation-kinds.ts'),
  copy('packages/shared/src/document-kinds.ts', 'src/erp-shared/document-kinds.ts'),
  copy(`${B}/tests/layers/world.ts`, 'tests/layers/world.ts'),
  ...LAYER_TESTS.map((n) => copy(`${B}/tests/layers/${n}.test.ts`, `tests/layers/${n}.spec.ts`)),
  copy(`${B}/tests/recoup.test.ts`, 'tests/recoup.spec.ts'),
];

/** The files written in the package by hand from a part of the ERP (engine_contract.md §1.1, class Б). */
const ADAPTED: Entry[] = [
  adapted('src/shared/dates.ts', [`${B}/src/shared/dates.ts`], 'only Month, IsoDate, monthStart, monthOf, quarterEndMonth, inMonthRange and assertMonth; the clock (nowIso, todayIso) and the input checks stay in the ERP (I-015)'),
  adapted('src/shared/identifiers.ts', [`${B}/src/shared/identifiers.ts`], 'only normalizeIsrc and normalizeUpc (I-112); newId (node:crypto) and the assert functions stay in the ERP'),
  adapted('src/erp-shared/api-responses.ts', ['packages/shared/src/api-responses.ts'], 'only the list C_REASONS and the eight gate reasons with their types, without zod (I-005)'),
  adapted('src/facade/queue.ts', [`${B}/src/facade/queue.ts`], 'only CItem and cItems (lines 1–68): reconcile() reads them; the grouping of the queue stays in the ERP'),
  adapted('src/facade/calculation.ts', [`${B}/src/facade/calculation.ts`], 'calculate() without its reads: prepare / unitResult / finish / computeCalculation over CalculationInput (I-002); the result types and reconcile() are the ERP text'),
  adapted('src/facade/admission.ts', [`${B}/src/facade/admission.ts`], 'only AdmissionRows, AdmissionIndex, contractThresholds, admissionOf and the pure part of admissionIndex over rows; the API of the admission stays in the ERP'),
  adapted('src/facade/gate.ts', [`${B}/src/facade/context.ts`], 'only PayoutArea, artistPositionIn and gateOf, the threshold a parameter (GateConfig) instead of the facade config'),
  adapted('src/facade/publishing-source.ts', [`${B}/src/facade/publishing-source.ts`], 'the body of snapshotForCalculation after its reads as buildPublishingSnapshot(rows, ref, opts); the statement views stay in the ERP'),
  adapted('src/facade/owner-scope.ts', [`${B}/src/facade/owner-scope.ts`], 'reachOf and its four wrappers as pure functions over rows (I-010)'),
  adapted('src/facade/label-scope.ts', [`${B}/src/facade/label-scope.ts`], 'only underLabel; the book and the visibility read the storage'),
  adapted('src/modules/splits/index.ts', [`${B}/src/modules/splits/service.ts`], 'the shapes FundedFrom, ParticipationBase, ParticipationAtDate, SplitAtDate and the pure rules FUNDED_ORDER, covers and the index (at, participationsAt, documentIds) over rows (I-003)'),
  adapted('src/modules/labels/index.ts', [`${B}/src/modules/labels/service.ts`], 'LabelOfRecord, normalizeLabelString and the index (labelOf, labelName, ownLabels) over rows (I-003)'),
  adapted('src/modules/owners/index.ts', [`${B}/src/modules/owners/service.ts`], 'documentStatus, computeConfirmedOwners, approvedContractLabel, resolve, the pseudonym index, confirmedContracts, approvedContracts and knownPairs over rows (I-003)'),
  adapted('src/modules/settlements/index.ts', [`${B}/src/modules/settlements/service.ts`], 'the shapes the balance and the gate read: OperationView, CutView, PayeeView, HoldView, PayoutAnswerView (I-004)'),
  adapted('src/modules/ads/index.ts', [`${B}/src/modules/ads/service.ts`], 'the shapes AdScope and AdExpense (I-004)'),
  adapted('src/modules/sources/index.ts', [`${B}/src/modules/sources/service.ts`, `${B}/src/modules/sources/believe-format.ts`], 'the shapes SourceUnit and ActiveFile (I-004) and parseBelieveFileName (I-112)'),
  adapted('src/modules/sources/album-lines.ts', [`${B}/src/modules/sources/album-lines.ts`], 'the ERP text of spreadAlbumLines (D-211) with its one import, the type SourceUnit, pointed at ./index: the units reader of an adapter spreads the album lines with it (I-165)'),
  adapted('src/modules/links/index.ts', [`${B}/src/modules/links/repository.ts`, `${B}/src/modules/links/schema.ts`], 'the shape of a publishing term row, as the drizzle schema infers it'),
];

const sha = (text: string | Buffer) => createHash('sha256').update(text).digest('hex');

/** `@erp/shared/<x>` → the relative path from the package file to `src/erp-shared/<x>`. */
function rewrite(text: string, path: string): { text: string; rewrites: string[] } {
  const rewrites: string[] = [];
  const out = text.replace(/(['"])@erp\/shared\/([a-z-]+)\1/g, (_all, quote: string, name: string) => {
    let rel = posix.relative(posix.dirname(path), `src/erp-shared/${name}`);
    if (!rel.startsWith('.')) rel = `./${rel}`;
    rewrites.push(`@erp/shared/${name} -> ${rel}`);
    return `${quote}${rel}${quote}`;
  });
  return { text: out, rewrites };
}

const argv = process.argv.slice(2);
const check = argv.includes('--check');
const zeroAt = argv.indexOf('--zero');
const zeroRoot = resolve(zeroAt >= 0 ? (argv[zeroAt + 1] ?? '') : join(REPO_ROOT, '..', 'zero-erp'));
const pkg = join(zeroRoot, 'packages', 'royalty-engine');
if (!existsSync(join(zeroRoot, 'pnpm-workspace.yaml'))) {
  console.error(`engine-sync: ${zeroRoot} is not the zero-erp repository`);
  process.exit(1);
}

const git = (...args: string[]) => execFileSync('git', args, { cwd: REPO_ROOT, encoding: 'utf8' }).trim();
const sourcesOf = [...COPIED, ...ADAPTED].flatMap((e) => e.sources);
/** The commit the sources are read at: HEAD, when none of them differs from it in the working tree. */
const dirty = git('status', '--porcelain', '--', ...sourcesOf);
const erpCommit = git('rev-parse', 'HEAD') + (dirty ? '+dirty' : '');

const problems: string[] = [];
const files: Record<string, unknown>[] = [];
const previous = existsSync(join(pkg, 'MANIFEST.json'))
  ? (JSON.parse(readFileSync(join(pkg, 'MANIFEST.json'), 'utf8')) as { files: { path: string; sources: { path: string; sha256: string }[] }[] })
  : undefined;

for (const e of COPIED) {
  const source = readFileSync(join(REPO_ROOT, e.sources[0] as string), 'utf8');
  const { text, rewrites } = rewrite(source, e.path);
  const target = join(pkg, e.path);
  if (check) {
    if (!existsSync(target) || readFileSync(target, 'utf8') !== text) problems.push(`${e.path}: differs from ${e.sources[0]}`);
  } else {
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, text);
  }
  files.push({
    path: e.path,
    mode: rewrites.length > 0 ? 'imports' : 'verbatim',
    sources: [{ path: e.sources[0], sha256: sha(source) }],
    sha256: sha(text),
    ...(rewrites.length > 0 ? { rewrites } : {}),
    ...(e.path.endsWith('.spec.ts') ? { renamed: 'the ERP names its tests *.test.ts, zero-erp *.spec.ts' } : {}),
  });
}
for (const e of ADAPTED) {
  const target = join(pkg, e.path);
  if (!existsSync(target)) {
    problems.push(`${e.path}: the adapted file is missing in the package`);
    continue;
  }
  const sources = e.sources.map((s) => ({ path: s, sha256: sha(readFileSync(join(REPO_ROOT, s))) }));
  if (check) {
    const before = previous?.files.find((f) => f.path === e.path);
    for (const s of sources) if (before?.sources.find((x) => x.path === s.path)?.sha256 !== s.sha256) problems.push(`${e.path}: its ERP source ${s.path} changed since the manifest`);
  }
  files.push({ path: e.path, mode: 'adapted', sources, sha256: sha(readFileSync(target)), reason: e.reason });
}

if (check) {
  for (const p of problems) console.error(p);
  console.log(`engine-sync --check: ${COPIED.length} copied, ${ADAPTED.length} adapted, ${problems.length} problem(s)`);
  process.exit(problems.length > 0 ? 1 : 0);
}
if (problems.length > 0) {
  for (const p of problems) console.error(p);
  process.exit(1);
}
const manifest = {
  what: 'The files of this package that come from the royalty ERP (engine_contract.md §1.1). Rebuilt by packages/backend/scripts/zero-sandbox/engine-sync.ts of the ERP; never edited by hand.',
  erpCommit,
  modes: {
    verbatim: 'the ERP file byte for byte',
    imports: 'the ERP file with only the listed import specifiers rewritten',
    adapted: 'written in the package from a part of the ERP file(s); the reason says which part',
  },
  files,
};
writeFileSync(join(pkg, 'MANIFEST.json'), JSON.stringify(manifest, null, 2) + '\n');
const count = (m: Mode) => files.filter((f) => f.mode === m).length;
console.log(`engine-sync: ${count('verbatim')} verbatim, ${count('imports')} imports, ${count('adapted')} adapted; ERP ${erpCommit}; manifest written`);
