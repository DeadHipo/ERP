/**
 * Royalty screens, stage 4 (spec_экраны_royalty §5.2): the launcher of the local stand of zero-erp. It is the ONLY
 * allowed way to start the zero-erp application on this machine, and only on the viewing copy `parity_view_*`.
 *
 *   npx tsx packages/backend/scripts/zero-sandbox/real/stand.ts prepare    # the stand worktree: checkout, install, build
 *   npx tsx packages/backend/scripts/zero-sandbox/real/stand.ts start [--node <binary>]   # Redis, backend, Vite; prints the address
 *   npx tsx packages/backend/scripts/zero-sandbox/real/stand.ts status
 *   npx tsx packages/backend/scripts/zero-sandbox/real/stand.ts connections <label>   # one more proof of local-only sockets
 *   npx tsx packages/backend/scripts/zero-sandbox/real/stand.ts stop       # both processes and the Redis container
 *
 * What it is made of (all on 127.0.0.1): the viewing copy and the empty auxiliary database in the PostgreSQL of the
 * ERP stack (5432), the ClickHouse database `parity_work_*` of the ERP stack in a read-only session (8123), one
 * Redis container of its own (6390, no persistence), the backend (3002) and Vite (5183).
 *
 * `prepare` makes a separate git worktree of zero-erp beside the repository on a detached HEAD of the branch,
 * WITHOUT any env file (git tracks four templates: they are left out of the checkout and never read), installs the
 * packages from the local pnpm store only (`--offline --frozen-lockfile`) and builds. Nothing is committed there.
 * Every step has a time limit; no native code is built (the optional native builds are left out, I-335).
 *
 * `start` builds the environment of the two processes FROM NOTHING (`standEnvironment` of `stand-guard.ts`: only PATH
 * and HOME come from the shell), asks `standRefusals` and starts only on an empty list. The refusal is a pure
 * function covered by `tests/zero-stand-guard.test.ts`; it is NEVER tried by a real run with another address. Both
 * processes preload `stand-net-guard.cjs`: a connection to an address that is not the loopback is refused inside the
 * process. After the start the launcher reads the banner, `/health/ready`, the proxy line of Vite and the open
 * sockets of both processes (`lsof`): a socket to another machine stops the stand at once (exit code 2).
 *
 * Records (outside both repositories): `data/mvp-load/integration-zero/2026-11-25-s/stand/` — `environment.json`
 * (secrets masked), `backend.log`, `vite.log`, `connections.txt`, `net-guard.log`, `prepare/*.log`; every command
 * that can reach a database is a line of `commands.log`.
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { appendFileSync, chmodSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { join, resolve } from 'node:path';
import { createPostgres, postgresConfigFromEnv } from '../../../src/shared/postgres';
import { logCommand } from './command-log';
import { NODE_GYP_STUB_FILE, NODE_GYP_STUB_SOURCE, STAND, assertStand, envKeysOfSource, failedBuildsOfInstallLog, foreignHostsInLog, isEnvFileName, maskedEnvironment, nonLocalConnections, nonLocalListeners, standEnvironment, standFrontendEnvironment, toolPath, type StandFacts } from './stand-guard';
import { runStep } from './stand-tool';
import { NET_GUARD_FILE, NET_GUARD_SOURCE } from './stand-net-guard';
import { DEFAULT_VIEW_DATABASE, DEFAULT_WORK_DATABASE, buildTargets } from './work-copy';

const REPO_ROOT = resolve(import.meta.dirname, '..', '..', '..', '..', '..');
const JOB_DIR = join(REPO_ROOT, 'data', 'mvp-load', 'integration-zero', '2026-11-25-s');
const STAND_DIR = join(JOB_DIR, 'stand');
const LOG = join(JOB_DIR, 'commands.log');
const TAG = 'stage 4 stand';
// D-304: `STAND_BRANCH` stands another local branch of zero-erp in its own worktree beside the repository (the default
// branch keeps the worktree of D-299). The checkout of zero-erp must be on that branch, as before.
const DEFAULT_BRANCH = 'feature/royalty-engine-main';
const BRANCH = process.env.STAND_BRANCH?.trim() || DEFAULT_BRANCH;
if (!/^[A-Za-z0-9._/-]+$/.test(BRANCH)) throw new Error(`stand: the branch name "${BRANCH}" is refused`);
const ZERO = resolve(REPO_ROOT, '..', 'zero-erp');
const WORKTREE = resolve(REPO_ROOT, '..', BRANCH === DEFAULT_BRANCH ? 'zero-erp-royalty-stand' : `zero-erp-stand-${BRANCH.replace(/[^A-Za-z0-9]+/g, '-')}`);
const STATE = join(STAND_DIR, 'stand.json');
const GUARD = join(STAND_DIR, NET_GUARD_FILE);
const GUARD_LOG = join(STAND_DIR, 'net-guard.log');
const BACKEND_LOG = join(STAND_DIR, 'backend.log');
const VITE_LOG = join(STAND_DIR, 'vite.log');
const CONNECTIONS = join(STAND_DIR, 'connections.txt');
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', '.turbo']);

interface State {
  backendPid: number;
  vitePid: number;
  startedAt: string;
  head: string;
  view: string;
}

const say = (line: string) => console.log(line);
const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();
const need = (name: string): string => {
  const v = process.env[name];
  if (!v) throw new Error(`stand: ${name} is required (PATH and HOME come from the shell, the rest from .env of the ERP)`);
  return v;
};

// ───────────────────────────── the worktree ─────────────────────────────

/** Names (relative paths) of env files in the stand worktree. Only names are listed; no file is opened. */
function envFilesOf(root: string): string[] {
  const found: string[] = [];
  const walk = (dir: string, rel: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) walk(join(dir, entry.name), join(rel, entry.name));
      } else if (isEnvFileName(entry.name)) found.push(join(rel, entry.name));
    }
  };
  walk(root, '');
  return found.sort();
}

/** Every environment key name the backend code of the worktree reads. Env files are never among the files read. */
function codeKeysOf(root: string): string[] {
  const keys = new Set<string>();
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (isEnvFileName(entry.name)) continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) walk(path);
      } else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.spec.ts')) for (const key of envKeysOfSource(readFileSync(path, 'utf8'))) keys.add(key);
    }
  };
  for (const dir of ['apps/backend/src', 'packages/shared/src', 'packages/royalty-engine/src', 'packages/ui-registry-core/src']) if (existsSync(join(root, dir))) walk(join(root, dir));
  return [...keys].sort();
}

function facts(): StandFacts {
  if (!existsSync(join(WORKTREE, '.git'))) throw new Error(`stand: the stand worktree ${WORKTREE} does not exist: run "prepare" first`);
  const changes = git(WORKTREE, 'status', '--porcelain')
    .split('\n')
    .filter((line) => line !== '')
    .filter((line) => !isEnvFileName(line.slice(3).split('/').pop() ?? ''));
  return { envFiles: envFilesOf(WORKTREE), worktreeHead: git(WORKTREE, 'rev-parse', 'HEAD'), branchHead: git(ZERO, 'rev-parse', BRANCH), worktreeChanges: changes.length };
}

/** The time limit of each step of `prepare`. A healthy install takes two or three minutes, a build under one. */
const STEP_LIMIT_MS: Readonly<Record<string, number>> = { '1-install': 10 * 60_000, '2-build-packages': 10 * 60_000, '3-prisma-generate': 5 * 60_000, '4-build-backend': 10 * 60_000 };

/**
 * A tool of the worktree with a minimal environment: the network guard is preloaded, the proxies point nowhere,
 * PATH is without the `node-gyp-bin` folders (`toolPath`), stdin is closed and the step has a time limit: when it
 * passes, the step and every process it started are stopped and `prepare` stops (`stand-tool.ts`).
 */
async function tool(name: string, cwd: string, command: string, args: string[], extra: Record<string, string> = {}): Promise<void> {
  mkdirSync(join(STAND_DIR, 'prepare'), { recursive: true });
  writeFileSync(GUARD, NET_GUARD_SOURCE);
  const env = {
    PATH: toolPath(need('PATH')),
    HOME: need('HOME'),
    NODE_OPTIONS: `--max-old-space-size=6144 --require ${GUARD}`,
    STAND_NET_GUARD_LOG: GUARD_LOG,
    HTTP_PROXY: STAND.closedUrl,
    HTTPS_PROXY: STAND.closedUrl,
    npm_config_offline: 'true',
    CI: '1',
    NO_COLOR: '1',
    TURBO_TELEMETRY_DISABLED: '1',
    DO_NOT_TRACK: '1',
    CHECKPOINT_DISABLE: '1',
    PRISMA_HIDE_UPDATE_MESSAGE: '1',
    ...extra,
  };
  const limitMs = STEP_LIMIT_MS[name] ?? 10 * 60_000;
  const r = await runStep(command, args, { cwd, env, logFile: join(STAND_DIR, 'prepare', `${name}.log`), limitMs });
  say(`  ${name}: exit ${r.code} (${r.seconds} s; limit ${limitMs / 1000} s)`);
  if (r.timedOut) throw new Error(`stand: "${command} ${args.join(' ')}" did not end in ${limitMs / 1000} s and was stopped with every process it started (prepare/${name}.log). STOP: nothing is retried and nothing is downloaded.`);
  if (r.code !== 0) throw new Error(`stand: "${command} ${args.join(' ')}" ended with code ${r.code} (prepare/${name}.log). STOP: nothing is downloaded to get round it.`);
}

async function prepare(): Promise<void> {
  mkdirSync(STAND_DIR, { recursive: true });
  if (git(ZERO, 'branch', '--show-current') !== BRANCH) throw new Error(`stand: refused, zero-erp is not on ${BRANCH}`);
  const head = git(ZERO, 'rev-parse', BRANCH);
  // git worktree add / checkout are local operations: nothing is fetched
  const exclude = [':(top,exclude,glob)**/.env', ':(top,exclude,glob)**/.env.*', ':(top,exclude,glob)**/.env-*', ':(top,exclude,glob)**/*.env'];
  if (!existsSync(WORKTREE)) {
    git(ZERO, 'worktree', 'add', '--no-checkout', '--detach', WORKTREE, head);
    git(WORKTREE, 'checkout', head, '--', ':(top)', ...exclude);
    say(`worktree: created at ${WORKTREE}, detached at ${head.slice(0, 8)}, checked out without env files`);
  } else {
    if (!existsSync(join(WORKTREE, '.git'))) throw new Error(`stand: ${WORKTREE} exists and is not a git worktree. Nothing was changed.`);
    if (git(WORKTREE, 'rev-parse', 'HEAD') !== head) {
      git(WORKTREE, 'reset', '--soft', head);
      git(WORKTREE, 'checkout', head, '--', ':(top)', ...exclude);
    }
    say(`worktree: ${WORKTREE} at ${git(WORKTREE, 'rev-parse', 'HEAD').slice(0, 8)}`);
  }
  const f = facts();
  if (f.envFiles.length > 0) throw new Error(`stand: refused, the worktree holds ${f.envFiles.length} env file(s). Nothing was installed.`);
  if (f.worktreeHead !== f.branchHead || f.worktreeChanges !== 0) throw new Error(`stand: the worktree is not a clean checkout of the branch head (${f.worktreeChanges} changed file(s))`);
  say(`worktree: env files 0; HEAD = head of ${BRANCH}; changed files 0`);

  // The install builds no native code: `npm_config_node_gyp` names a node-gyp that refuses at once. The two
  // packages that ask for one are optional (cpu-features; the crypto binding of ssh2) and the stand does not use
  // them; a package that needs its build fails the install and stops `prepare`.
  const noGyp = join(STAND_DIR, 'prepare', NODE_GYP_STUB_FILE);
  mkdirSync(join(STAND_DIR, 'prepare'), { recursive: true });
  writeFileSync(noGyp, NODE_GYP_STUB_SOURCE);
  chmodSync(noGyp, 0o755);
  await tool('1-install', WORKTREE, 'pnpm', ['install', '--offline', '--frozen-lockfile'], { npm_config_node_gyp: noGyp });
  const skipped = failedBuildsOfInstallLog(readFileSync(join(STAND_DIR, 'prepare', '1-install.log'), 'utf8'));
  say(`  1-install: build scripts of packages that failed and were left out (optional packages): ${skipped.length === 0 ? 'none' : skipped.map((line) => line.split(':')[0]).join(', ')}`);
  await tool('2-build-packages', WORKTREE, 'pnpm', ['exec', 'turbo', 'build', '--filter=./packages/*']);
  await tool('3-prisma-generate', WORKTREE, 'pnpm', ['--filter', '@zero-erp/backend', 'db:generate']);
  await tool('4-build-backend', WORKTREE, 'pnpm', ['--filter', '@zero-erp/backend', 'build']);
  if (!existsSync(join(WORKTREE, 'apps/backend/dist/main.js'))) throw new Error('stand: the backend build left no dist/main.js');
  const after = facts();
  if (after.envFiles.length > 0 || after.worktreeChanges !== 0) throw new Error(`stand: after the build the worktree holds ${after.envFiles.length} env file(s) and ${after.worktreeChanges} changed tracked file(s)`);
  const refused = existsSync(GUARD_LOG) ? readFileSync(GUARD_LOG, 'utf8').split('\n').filter((l) => l !== '').length : 0;
  say(`prepare: OK; env files 0, changed tracked files 0; connections the network guard refused so far: ${refused}`);
}

// ───────────────────────────── processes, ports, sockets ─────────────────────────────

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** True when something accepts a connection on 127.0.0.1:port. */
function listening(port: number): Promise<boolean> {
  return new Promise((done) => {
    const socket = net.connect({ host: '127.0.0.1', port });
    socket.setTimeout(1000);
    socket.once('connect', () => {
      socket.destroy();
      done(true);
    });
    const no = () => {
      socket.destroy();
      done(false);
    };
    socket.once('error', no);
    socket.once('timeout', no);
  });
}

async function http(url: string, timeoutMs = 5000): Promise<{ status: number; body: string } | null> {
  if (!url.startsWith('http://127.0.0.1:')) throw new Error('stand: the launcher asks 127.0.0.1 only');
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    return { status: r.status, body: await r.text() };
  } catch {
    return null;
  }
}

/** A pid and every descendant of it. */
function family(pid: number): number[] {
  const out = [pid];
  const children = spawnSync('pgrep', ['-P', String(pid)], { encoding: 'utf8' }).stdout.split('\n').filter((l) => l !== '');
  for (const child of children) out.push(...family(Number(child)));
  return out;
}

const container = (...args: string[]) => spawnSync('docker', args, { encoding: 'utf8' });
const containerExists = (): boolean => container('ps', '-a', '--filter', `name=^/${STAND.redisContainer}$`, '--format', '{{.Names}}').stdout.trim() === STAND.redisContainer;

/**
 * The open TCP sockets of both process trees, appended to `connections.txt` under a label. Returns what is not
 * local: remote endpoints that are not the loopback, and listeners bound to another address.
 */
function connections(label: string, state: State): { sockets: number; bad: string[] } {
  let text = '';
  for (const [name, pid] of [['backend', state.backendPid], ['vite', state.vitePid]] as const) {
    for (const p of family(pid)) {
      const r = spawnSync('lsof', ['-nP', '-iTCP', '-a', '-p', String(p)], { encoding: 'utf8' });
      text += `# ${name} pid ${p}\n${r.stdout}`;
    }
  }
  const lines = text.split('\n').filter((l) => /\sTCP\s/.test(l));
  const bad = [...nonLocalConnections(text).map((c) => `connection to ${c}`), ...nonLocalListeners(text).map((c) => `listener on ${c}`)];
  appendFileSync(CONNECTIONS, `\n===== ${new Date().toISOString()} ${label}: ${lines.length} TCP sockets, not local: ${bad.length} =====\n${text}`);
  return { sockets: lines.length, bad };
}

async function stop(quiet = false): Promise<void> {
  const state = existsSync(STATE) ? (JSON.parse(readFileSync(STATE, 'utf8')) as State) : null;
  if (state) {
    const pids = [...family(state.vitePid), ...family(state.backendPid)].filter(alive);
    for (const pid of pids) {
      try {
        process.kill(pid, 'SIGTERM');
      } catch {
        // already gone
      }
    }
    for (let i = 0; i < 40 && pids.some(alive); i++) await sleep(500);
    for (const pid of pids.filter(alive)) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // already gone
      }
    }
    rmSync(STATE);
  }
  if (containerExists()) container('rm', '-f', STAND.redisContainer);
  await sleep(500);
  const left = [];
  for (const port of [STAND.backendPort, STAND.frontendPort, STAND.redisPort]) if (await listening(port)) left.push(port);
  if (!quiet || left.length > 0 || containerExists()) say(`stop: processes ${state ? 'stopped' : 'were not running'}; the container ${STAND.redisContainer} ${containerExists() ? 'IS STILL THERE' : 'is gone'}; stand ports still open: ${left.length === 0 ? 'none' : left.join(', ')}`);
  if (left.length > 0 || containerExists()) process.exitCode = 1;
}

// ───────────────────────────── start ─────────────────────────────

async function start(view: string, clickhouse: string, backendNode: string, withErp: boolean, withDataware: boolean): Promise<void> {
  if (!existsSync(backendNode)) throw new Error(`stand: the Node binary ${backendNode} does not exist`);
  const nodeVersion = execFileSync(backendNode, ['--version'], { encoding: 'utf8' }).trim();
  mkdirSync(STAND_DIR, { recursive: true });
  if (existsSync(STATE)) throw new Error('stand: a stand is recorded as running (stand.json): run "stop" first');
  try {
    process.loadEnvFile(join(REPO_ROOT, '.env')); // the ERP's own file: the local PostgreSQL and ClickHouse credentials
  } catch {
    // no .env: the variables may come from the environment
  }

  // 1. the environment, from nothing, and the refusal
  const pg = postgresConfigFromEnv();
  buildTargets(pg, view, 'view'); // host, port 5432, parity_view_*: throws otherwise
  const codeKeys = codeKeysOf(WORKTREE);
  writeFileSync(GUARD, NET_GUARD_SOURCE);
  const shared = { path: need('PATH'), home: need('HOME'), netGuard: GUARD, netGuardLog: GUARD_LOG };
  const env = standEnvironment({ ...shared, pgUser: pg.user, pgPassword: pg.password, viewDatabase: view, clickhouseUser: need('CLICKHOUSE_USERNAME'), clickhousePassword: process.env.CLICKHOUSE_PASSWORD ?? '', clickhouseDatabase: clickhouse, jwtSecret: randomBytes(48).toString('base64url'), codeKeys, erpReadToken: withErp ? need('MCP_READ_TOKEN') : undefined, dataware: withDataware });
  const frontend = standFrontendEnvironment(shared);
  const f = facts();
  assertStand(env, frontend, f, codeKeys);
  if (envFilesOf(join(WORKTREE, 'apps/frontend')).length > 0) throw new Error('stand: refused, the frontend folder holds an env file');
  if (!existsSync(join(WORKTREE, 'apps/backend/dist/main.js')) || !existsSync(join(WORKTREE, 'apps/frontend/node_modules/vite/bin/vite.js'))) throw new Error('stand: the worktree is not built: run "prepare" first');
  writeFileSync(join(STAND_DIR, 'environment.json'), JSON.stringify({ backend: maskedEnvironment(env), frontend: maskedEnvironment(frontend), keysOfTheCode: codeKeys.length, keysSet: Object.keys(env).length, emptyKeys: Object.values(env).filter((v) => v === '').length, worktreeHead: f.worktreeHead, backendNode: nodeVersion, launcherNode: process.version }, null, 2) + '\n');
  say(`guard: OK. ${Object.keys(env).length} keys set (${Object.values(env).filter((v) => v === '').length} empty) for ${codeKeys.length} keys the code reads; worktree at ${f.worktreeHead.slice(0, 8)}, env files 0`);

  // 2. the two databases exist; nothing of ours is running
  const at = `127.0.0.1:${STAND.postgresPort}`;
  const needed = withDataware ? [view, STAND.auxDatabase, STAND.datawareDatabase] : [view, STAND.auxDatabase];
  logCommand(LOG, TAG, `pg ${pg.user}@${at}/postgres: do ${needed.join(', ')} exist  [read only]`, `${at}/postgres`);
  const maintenance = createPostgres({ ...pg, database: 'postgres', max: 1 });
  try {
    const have = (await maintenance.pool.query<{ datname: string }>('SELECT datname FROM pg_database WHERE datname = ANY($1::text[])', [needed])).rows.map((r) => r.datname);
    if (!have.includes(view) || !have.includes(STAND.auxDatabase)) throw new Error(`stand: ${view} or ${STAND.auxDatabase} does not exist: run build-view.ts first`);
    if (withDataware && !have.includes(STAND.datawareDatabase)) throw new Error(`stand: ${STAND.datawareDatabase} does not exist: run load-dataware-promo.ts --apply first`);
  } finally {
    await maintenance.close();
  }
  for (const port of [STAND.backendPort, STAND.frontendPort, STAND.redisPort]) if (await listening(port)) throw new Error(`stand: the port ${port} is already in use. Nothing was started.`);
  if (containerExists()) throw new Error(`stand: the container ${STAND.redisContainer} already exists: run "stop" first`);

  // 3. the one Redis container, from the image that is already here (never pulled)
  if (container('image', 'inspect', STAND.redisImage, '--format', '{{.Id}}').status !== 0) throw new Error(`stand: the image ${STAND.redisImage} is not on this machine. STOP: it is not pulled.`);
  logCommand(LOG, TAG, `docker run -d --pull=never --name ${STAND.redisContainer} -p 127.0.0.1:${STAND.redisPort}:6379 ${STAND.redisImage} redis-server --save "" --appendonly no`, `redis 127.0.0.1:${STAND.redisPort} (the stand's own, empty)`);
  const ran = container('run', '-d', '--pull=never', '--name', STAND.redisContainer, '-p', `127.0.0.1:${STAND.redisPort}:6379`, STAND.redisImage, 'redis-server', '--save', '', '--appendonly', 'no');
  if (ran.status !== 0) throw new Error(`stand: the Redis container did not start: ${ran.stderr.trim().split('\n')[0] ?? ''}`);

  try {
    for (let i = 0; i < 40 && !(await listening(STAND.redisPort)); i++) await sleep(250);
    if (!(await listening(STAND.redisPort))) throw new Error('stand: Redis does not answer');
    const keys = container('exec', STAND.redisContainer, 'redis-cli', 'dbsize').stdout.trim();
    say(`redis: ${STAND.redisContainer} on 127.0.0.1:${STAND.redisPort}, keys at start: ${keys}`);

    // 4. the backend
    writeFileSync(GUARD_LOG, '');
    logCommand(LOG, TAG, `node dist/main.js (zero-erp backend of the stand worktree; DATABASE_URL=${maskedEnvironment(env).DATABASE_URL}, DIST_/DOCS_/SCOUTS_DATABASE_URL=…/${STAND.auxDatabase}, CLICKHOUSE read only, REDIS 127.0.0.1:${STAND.redisPort}${withDataware ? `, DATAWARE ${at}/${STAND.datawareDatabase}` : ''})  [WRITE: ${view}, ${STAND.auxDatabase}${withDataware ? `, ${STAND.datawareDatabase}` : ''}, the stand's Redis]`, `${at}/${view} + ${at}/${STAND.auxDatabase}${withDataware ? ` + ${at}/${STAND.datawareDatabase}` : ''} + clickhouse 127.0.0.1:${STAND.clickhousePort}/${clickhouse} (read only) + redis 127.0.0.1:${STAND.redisPort}`);
    const backendOut = openSync(BACKEND_LOG, 'w');
    const backend = spawn(backendNode, ['dist/main.js'], { cwd: join(WORKTREE, 'apps/backend'), env, detached: true, stdio: ['ignore', backendOut, backendOut] });
    backend.unref();
    closeSync(backendOut);
    if (!backend.pid) throw new Error('stand: the backend did not start');
    const state: State = { backendPid: backend.pid, vitePid: 0, startedAt: new Date().toISOString(), head: f.worktreeHead, view };
    writeFileSync(STATE, JSON.stringify(state, null, 2) + '\n');

    let ready: { status: number; body: string } | null = null;
    for (let i = 0; i < 240; i++) {
      if (!alive(backend.pid)) throw new Error('stand: the backend exited during the start (backend.log)');
      ready = await http(`http://127.0.0.1:${STAND.backendPort}/health/ready`, 3000);
      if (ready?.status === 200) break;
      await sleep(1000);
    }
    if (ready?.status !== 200) throw new Error(`stand: /health/ready did not answer 200 (last: ${ready?.status ?? 'no answer'})`);
    const log = readFileSync(BACKEND_LOG, 'utf8');
    const banner = { ownerEmpty: log.includes('SYNC_WORKER_OWNER empty'), abuseOff: log.includes('ABUSE_WORKER_OWNER unset'), mlcOff: log.includes('MLC_WORKER_OWNER unset'), fakeOff: log.includes('FAKE_PROBE_WORKER_OWNER unset'), mailOff: log.includes('mail=false'), listen: log.includes(`Server running on http://${STAND.listenHost}:${STAND.backendPort}`) };
    if (Object.values(banner).some((v) => !v)) throw new Error(`stand: the banner of the backend is not the expected one: ${JSON.stringify(banner)}`);
    say(`backend: pid ${backend.pid}, Node ${nodeVersion}; /health/ready ${ready.body}; banner: sync, abuse, MLC and fake-probe workers OFF, mail=false; listening on ${STAND.listenHost}:${STAND.backendPort}`);

    // 5. Vite
    const viteOut = openSync(VITE_LOG, 'w');
    const vite = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', String(STAND.frontendPort), '--strictPort'], { cwd: join(WORKTREE, 'apps/frontend'), env: frontend, detached: true, stdio: ['ignore', viteOut, viteOut] });
    vite.unref();
    closeSync(viteOut);
    if (!vite.pid) throw new Error('stand: Vite did not start');
    state.vitePid = vite.pid;
    writeFileSync(STATE, JSON.stringify(state, null, 2) + '\n');
    const proxyLine = `[vite] /api proxy → http://127.0.0.1:${STAND.backendPort}`;
    for (let i = 0; i < 120 && !(readFileSync(VITE_LOG, 'utf8').includes(proxyLine) && (await listening(STAND.frontendPort))); i++) {
      if (!alive(vite.pid)) throw new Error('stand: Vite exited during the start (vite.log)');
      await sleep(500);
    }
    if (!readFileSync(VITE_LOG, 'utf8').includes(proxyLine)) throw new Error('stand: the log of Vite does not name the proxy target of the stand');
    say(`vite: pid ${vite.pid}; ${proxyLine}; listening on 127.0.0.1:${STAND.frontendPort}`);

    // 6. the sockets
    const c = connections('start', state);
    if (c.bad.length > 0) throw new Error(`BREACH: a socket of the stand is not local (${c.bad.length}); see connections.txt`);
    say(`sockets at start: ${c.sockets} TCP, not local: 0 (connections.txt)`);
    say(`\nThe stand is up: http://127.0.0.1:${STAND.frontendPort}   (API: http://127.0.0.1:${STAND.backendPort}; stop: stand.ts stop)`);
  } catch (e) {
    say('start failed: stopping what was started');
    await stop(true);
    if (String(e).includes('BREACH')) process.exitCode = 2;
    throw e;
  }
}

async function status(): Promise<void> {
  const state = existsSync(STATE) ? (JSON.parse(readFileSync(STATE, 'utf8')) as State) : null;
  say(`recorded: ${state ? `started ${state.startedAt}, worktree ${state.head.slice(0, 8)}, ${state.view}` : 'no stand is recorded'}`);
  if (state) say(`backend pid ${state.backendPid}: ${alive(state.backendPid) ? 'alive' : 'gone'}; vite pid ${state.vitePid}: ${alive(state.vitePid) ? 'alive' : 'gone'}`);
  for (const [name, port] of [['backend', STAND.backendPort], ['vite', STAND.frontendPort], ['redis', STAND.redisPort]] as const) say(`port ${port} (${name}): ${(await listening(port)) ? 'open' : 'closed'}`);
  say(`container ${STAND.redisContainer}: ${containerExists() ? 'exists' : 'absent'}`);
  if (state && alive(state.backendPid)) say(`/health/ready: ${(await http(`http://127.0.0.1:${STAND.backendPort}/health/ready`))?.body ?? 'no answer'}`);
  if (existsSync(GUARD_LOG)) say(`connections the network guard refused since the start: ${readFileSync(GUARD_LOG, 'utf8').split('\n').filter((l) => l !== '').length}`);
  if (existsSync(BACKEND_LOG)) say(`host names in backend.log that are not local: ${foreignHostsInLog(readFileSync(BACKEND_LOG, 'utf8')).length} (size ${statSync(BACKEND_LOG).size} bytes)`);
}

// ───────────────────────────── the command line ─────────────────────────────

const [command, ...rest] = process.argv.slice(2);
if (command === 'prepare') await prepare();
else if (command === 'start') {
  // `--node <binary>`: the Node the BACKEND runs on (default: the Node of this launcher). zero-erp production runs
  // Node 22; on Node 24 the actor a guard binds through AsyncLocalStorage.enterWith does not reach the handler (I-330).
  // The royalty routes do not depend on it since I-332; the routes of main that narrow by that actor still do.
  const at = rest.indexOf('--node');
  const node = at >= 0 ? rest.splice(at, 2)[1] : undefined;
  // `--erp` (D-304): the backend reads the artist balance from the ERP API of this machine (STAND.erpUrl) with the
  // read token of the ERP's .env; without it the ERP keys stay closed like any outside service
  const erpAt = rest.indexOf('--erp');
  if (erpAt >= 0) rest.splice(erpAt, 1);
  // `--dataware` (D-308): the marketing screens read the stand's own dataware (STAND.datawareDatabase on the local
  // PostgreSQL, filled by load-dataware-promo.ts from the owner's download); without it the dataware stays closed
  const dwAt = rest.indexOf('--dataware');
  if (dwAt >= 0) rest.splice(dwAt, 1);
  await start(rest[0] ?? DEFAULT_VIEW_DATABASE, DEFAULT_WORK_DATABASE, resolve(node ?? process.execPath), erpAt >= 0, dwAt >= 0);
}
else if (command === 'stop') await stop();
else if (command === 'status') await status();
else if (command === 'connections') {
  if (!existsSync(STATE)) throw new Error('stand: no stand is running');
  const state = JSON.parse(readFileSync(STATE, 'utf8')) as State;
  const c = connections(rest[0] ?? 'check', state);
  say(`sockets (${rest[0] ?? 'check'}): ${c.sockets} TCP, not local: ${c.bad.length}`);
  if (c.bad.length > 0) {
    say('BREACH: a socket of the stand is not local; stopping the stand');
    await stop();
    process.exitCode = 2;
  }
} else {
  console.error('usage: [STAND_BRANCH=<branch>] stand.ts prepare | start [parity_view_…] [--node <node binary of the backend>] [--erp] [--dataware] | status | connections <label> | stop');
  process.exitCode = 64;
}
