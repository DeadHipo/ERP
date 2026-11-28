/**
 * Royalty screens, stage 4 (spec_экраны_royalty §5.2): the environment of the local stand of zero-erp and the check
 * that refuses a start. Pure functions: no file, no socket, no process is touched here.
 *
 * The stand runs the zero-erp backend and its Vite server on a COPY of the production database. It must not be able
 * to reach anything real. Three layers, all decided here:
 *  1. `standEnvironment` builds the environment of the backend FROM NOTHING: every connection key names 127.0.0.1,
 *     every key that makes the process an owner of workers, decrypts a stored secret or holds a token is the empty
 *     string, every integration flag is `false`, every address of an outside service is a CLOSED local port;
 *  2. `standRefusals` reads that environment back and lists every reason not to start (a host that is not local, a
 *     tunnel port, another database, a non-empty secret, an env file in the worktree, a stale worktree…);
 *  3. `NODE_OPTIONS` preloads `stand-net-guard.cjs`: a connection of Node to an address that is not the loopback is
 *     refused inside the process, before a packet leaves.
 *
 * A refusal is tested by `tests/zero-stand-guard.test.ts` on plain values, NEVER by starting the stand with another
 * address: any local port other than the allowed ones may be a tunnel to a server of zero-erp (I-196).
 */

/** Local ports that are (or may be) tunnels to the servers of zero-erp: never a target. */
export const TUNNEL_PORTS: readonly number[] = [15432, 15433, 15532, 25432, 25433, 25434, 16379, 18123];
/** Ports of the owner's own ERP containers on this machine: the stand never listens on them. */
export const OWNER_PORTS: readonly number[] = [3000, 3001, 5173];

export const STAND = {
  postgresPort: 5432,
  clickhousePort: 8123,
  /** `readonly=2` of ClickHouse: reads and per-query settings, no write and no DDL. The client reads it from the URL. */
  clickhousePortValue: '8123?clickhouse_setting_readonly=2',
  backendPort: 3002,
  frontendPort: 5183,
  redisPort: 6390,
  redisContainer: 'royalty-stand-redis',
  redisImage: 'redis:6.2-alpine',
  /** Nothing listens on the discard port of this machine: an address on it can deliver nothing. */
  closedUrl: 'http://127.0.0.1:9',
  closedPort: '9',
  auxDatabase: 'royalty_local_aux',
  listenHost: '127.0.0.1',
  /** D-304: the ERP API of this machine (the dev API of the ERP), the only address the ERP keys may name. */
  erpUrl: 'http://127.0.0.1:3000',
  /** D-308: the stand's own dataware (the promo rows of the owner's download), on the same local PostgreSQL. */
  datawareDatabase: 'royalty_stand_dataware',
  /** Without `--dataware` the dataware keys name this database on the closed port: nothing answers. */
  noDatawareDatabase: 'royalty_stand_no_database',
} as const;

/** D-308: the dataware keys of the zero-erp code; open only with `--dataware`, else closed / empty like any other. */
export const DATAWARE_KEYS = { host: 'DATAWARE_HOST', port: 'DATAWARE_PORT', database: 'DATAWARE_DATABASE', user: 'DATAWARE_USER', password: 'DATAWARE_PASSWORD' } as const;

/** D-304: the keys of the ERP balance of zero-erp; set only with `--erp`, else closed / empty like any other. */
export const ERP_KEYS = { url: 'ERP_URL', token: 'ERP_READ_TOKEN' } as const;

export const VIEW_DATABASE = /^parity_view_[a-z0-9_]+$/;
const CLICKHOUSE_DATABASE = /^parity_(work|view)_[a-z0-9_]+$/;
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

// ───────────────────────────── the classes of the keys ─────────────────────────────

/** Keys the launcher gives a real local value. Everything else is decided by `classOfKey`. */
export const CONNECTION_KEYS: readonly string[] = [
  'DATABASE_URL', 'DIST_DATABASE_URL', 'DOCS_DATABASE_URL', 'SCOUTS_DATABASE_URL',
  'CLICKHOUSE_HOST', 'CLICKHOUSE_PORT', 'CLICKHOUSE_USER', 'CLICKHOUSE_PASSWORD', 'CLICKHOUSE_DATABASE',
  'REDIS_HOST', 'REDIS_PORT', 'REDIS_DB', 'JWT_SECRET', 'FRONTEND_URL', 'LISTEN_HOST', 'PORT',
];

/** Must not exist in the environment at all: their code reads «set» as «on». */
export const ABSENT_KEYS: readonly string[] = [
  'CONTRACT_DOCUMENT_WORKER', 'CONTRACT_DOCUMENT_OUTBOUND', 'CONTRACT_DRIVE_INTAKE', 'CONTRACT_DRIVE_RENDER', 'DOCUMENTS_AGENT_INTAKE_ENABLED',
  'ENTITLEMENT_PROJECTOR_AUTHORITATIVE', 'UI_CHANGE_REQUEST_MCP_WRITE', 'VITE_API_PROXY_ALLOW_HETZNER', 'ATTRIBUTION_LIVE_WRITES',
];

/** Read through a name built at run time, so a scan of the code does not find them: always set to the empty string. */
export const ALWAYS_EMPTY_KEYS: readonly string[] = [
  'SYNC_WORKER_OWNER', 'ABUSE_WORKER_OWNER', 'MLC_WORKER_OWNER', 'FAKE_PROBE_WORKER_OWNER', 'AI_WORKER_OWNER', 'SYNC_TOPOLOGY_PHASE',
  'NOTIFICATIONS_TOKEN_PLATFORM', 'NOTIFICATIONS_TOKEN_DOCS', 'NOTIFICATIONS_TOKEN_SUPPORT', 'NOTIFICATIONS_TOKEN_MARKETING', 'NOTIFICATIONS_TOKEN_FAKE',
  'AR_SCOUTS_INTERNAL_NOTIFY_KEY', 'BELIEVE_SECRETS_KEY', 'SENTRIC_SECRETS_KEY', 'PERFORMER_ATTRIBUTES_KEY', 'PERFORMER_ATTRIBUTES_KEY_BACKUP',
  'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY', 'SMTP_USER', 'SMTP_PASS', 'PANDADOC_API_KEY', 'PANDADOC_WEBHOOK_SECRET', 'DEEPSEEK_API_KEY',
  'SPOTIFY_CLIENT_ID', 'SPOTIFY_CLIENT_SECRET', 'VIBERATE_ACCESS_KEY', 'CUBEJS_API_SECRET', 'YOUTUBE_API_KEY', 'YOUTUBE_API_KEYS',
  'GOOGLE_SHEETS_SERVICE_ACCOUNT_FILE', 'TELEGRAM_AI_BOT_TOKEN', 'DIST_API_KEY', 'ERP_BOT_LABELS_API_KEY', 'CABINET_JWT_SECRET',
  'DATAWARE_USER', 'DATAWARE_PASSWORD', 'REDIS_USERNAME', 'REDIS_PASSWORD',
];

/** Addresses of outside services that are a host name, not a URL: the loopback, with their port on the closed one. */
const CLOSED_HOSTS: Readonly<Record<string, string>> = { DATAWARE_HOST: 'DATAWARE_PORT', SMTP_HOST: 'SMTP_PORT', SP_RU_DIGITAL_SFTP_HOST: 'SP_RU_DIGITAL_SFTP_PORT' };

/** Flags of the stand itself: set by hand, not by the rule of the `_ENABLED` suffix. */
const FIXED: Readonly<Record<string, string>> = {
  NODE_ENV: 'development',
  IS_DEV_SERVER: '1',
  SYNC_WORKER_ROLE: 'api',
  ROYALTY_ENGINE_ENABLED: 'true',
  ROYALTY_CACHE_TTL_MS: '300000',
  ROYALTY_CACHE_MAX_LABELS: '4',
  ROYALTY_CACHE_MIN_REFRESH_MS: '10000',
  // The limit of the heavy read of the report lines and the reuse of a fingerprint (the defaults of the code, said aloud).
  ROYALTY_UNITS_TIMEOUT_MS: '180000',
  ROYALTY_FINGERPRINT_REUSE_MS: '5000',
  MAIL_ENABLED: 'false',
  CABINET_ENABLED: 'false',
  ENTITLEMENT_PROJECTOR_DISABLED: 'true',
  IMPORTS_SKIP_CH_BOOTSTRAP: 'true',
  JWT_EXPIRES_IN: '1d',
  S3_ENDPOINT: STAND.closedUrl,
  S3_FORCE_PATH_STYLE: 'true',
  S3_REGION: 'local',
  S3_BUCKET: 'royalty-stand-no-bucket',
  DATAWARE_DATABASE: STAND.noDatawareDatabase,
  // The code has a real shared-drive id as its default: the stand names one that does not exist.
  CONTRACT_DRIVE_ID: 'royalty-stand-no-drive',
  APP_GIT_SHA: 'royalty-stand',
  APP_DB_APPLICATION_NAME: 'royalty-stand',
  HTTP_PROXY: STAND.closedUrl,
  HTTPS_PROXY: STAND.closedUrl,
  NO_PROXY: '127.0.0.1,localhost,::1',
  TURBO_TELEMETRY_DISABLED: '1',
  DO_NOT_TRACK: '1',
  CHECKPOINT_DISABLE: '1',
  PRISMA_HIDE_UPDATE_MESSAGE: '1',
};

/** The table-state flags keep the default of the code: the screens save their layout into the viewing copy. */
const FREE_FLAGS = new Set(['TABLE_STATE_WRITES_ENABLED', 'TABLE_STATE_FAMILY_FALLBACK_ENABLED']);
/** Not secrets although the name looks like one. */
const NOT_SECRET = new Set(['PASSWORD_RESET_TOKEN_TTL_MINUTES', 'SP_RU_DIGITAL_SFTP_HOST_KEY_SHA256']);
/** Addresses that switch something ON when set: the empty string, not a closed address. */
const EMPTY_ADDRESSES = new Set(['OTEL_EXPORTER_OTLP_ENDPOINT', 'AI_REDIS_VOLATILE_URL', 'REDIS_URL', 'REDIS_TEST_URL', 'TEST_DATABASE_URL', 'TEST_DATAWARE_DATABASE_URL', 'BELIEVE_PROXY_SERVER', 'ABUSE_OUTBOUND_PROXY']);

export type KeyClass = 'connection' | 'fixed' | 'absent' | 'empty' | 'closed_url' | 'closed_host' | 'closed_port' | 'flag_off' | 'free';

const SECRET_NAME = /(_OWNER|_KEY|_KEYS|_KEY_BACKUP|_KEY_ID|_TOKEN|_TOKEN_FILE|_SECRET|_PASSWORD|_PASS|_FILE|_USERNAME|_USER|_CLIENT_ID|_TELEGRAM_IDS?|_GROUP_ID|_THREAD_ID|_USER_IDS?)$|^NOTIFICATIONS_TOKEN_/;
const ADDRESS_NAME = /(_URL|_URI|_ENDPOINT|_PROXY|_PROXY_SERVER)$/;

/** What the stand does with one environment key of the zero-erp code, by its name. */
export function classOfKey(name: string): KeyClass {
  if (CONNECTION_KEYS.includes(name)) return 'connection';
  if (ABSENT_KEYS.includes(name)) return 'absent';
  if (name in FIXED) return 'fixed';
  if (ALWAYS_EMPTY_KEYS.includes(name) || EMPTY_ADDRESSES.has(name)) return 'empty';
  if (name in CLOSED_HOSTS) return 'closed_host';
  if (Object.values(CLOSED_HOSTS).includes(name)) return 'closed_port';
  if (ADDRESS_NAME.test(name)) return 'closed_url';
  if (!NOT_SECRET.has(name) && SECRET_NAME.test(name)) return 'empty';
  if (name.endsWith('_ENABLED') && !FREE_FLAGS.has(name)) return 'flag_off';
  return 'free';
}

// ───────────────────────────── the environment ─────────────────────────────

export interface StandInput {
  /** PATH and HOME of the shell: the only two values inherited. */
  path: string;
  home: string;
  /** The local PostgreSQL of the ERP stack (127.0.0.1:5432): its user and password, the viewing copy. */
  pgUser: string;
  pgPassword: string;
  viewDatabase: string;
  /** The local ClickHouse of the ERP stack (127.0.0.1:8123), read only. */
  clickhouseUser: string;
  clickhousePassword: string;
  clickhouseDatabase: string;
  /** A random secret generated for this start. */
  jwtSecret: string;
  /** Every environment key the zero-erp backend code reads (a scan of the stand worktree). */
  codeKeys: readonly string[];
  /** Absolute path of `stand-net-guard.cjs` and of the file it appends refused connections to. */
  netGuard: string;
  netGuardLog: string;
  /** D-304: the read token of the local ERP API; with it ERP_URL names that API, without it the keys stay closed. */
  erpReadToken?: string;
  /** D-308: the backend reads the marketing tables from the stand's own dataware `STAND.datawareDatabase`. */
  dataware?: boolean;
}

const pgUrl = (user: string, password: string, database: string): string => `postgresql://${encodeURIComponent(user)}:${encodeURIComponent(password)}@127.0.0.1:${STAND.postgresPort}/${database}`;

/** The whole environment of the backend process. Nothing of the shell is in it but PATH and HOME. */
export function standEnvironment(input: StandInput): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of [...new Set([...input.codeKeys, ...ALWAYS_EMPTY_KEYS, ...Object.keys(CLOSED_HOSTS), ...Object.values(CLOSED_HOSTS)])].sort()) {
    const kind = classOfKey(key);
    if (kind === 'empty') env[key] = '';
    else if (kind === 'closed_url') env[key] = STAND.closedUrl;
    else if (kind === 'closed_host') env[key] = '127.0.0.1';
    else if (kind === 'closed_port') env[key] = STAND.closedPort;
    else if (kind === 'flag_off') env[key] = 'false';
  }
  Object.assign(env, FIXED, {
    PATH: input.path,
    HOME: input.home,
    DATABASE_URL: pgUrl(input.pgUser, input.pgPassword, input.viewDatabase),
    DIST_DATABASE_URL: pgUrl(input.pgUser, input.pgPassword, STAND.auxDatabase),
    DOCS_DATABASE_URL: pgUrl(input.pgUser, input.pgPassword, STAND.auxDatabase),
    SCOUTS_DATABASE_URL: pgUrl(input.pgUser, input.pgPassword, STAND.auxDatabase),
    CLICKHOUSE_HOST: '127.0.0.1',
    CLICKHOUSE_PORT: STAND.clickhousePortValue,
    CLICKHOUSE_USER: input.clickhouseUser,
    CLICKHOUSE_PASSWORD: input.clickhousePassword,
    CLICKHOUSE_DATABASE: input.clickhouseDatabase,
    REDIS_HOST: '127.0.0.1',
    REDIS_PORT: String(STAND.redisPort),
    REDIS_DB: '0',
    JWT_SECRET: input.jwtSecret,
    PORT: String(STAND.backendPort),
    LISTEN_HOST: STAND.listenHost,
    FRONTEND_URL: `http://127.0.0.1:${STAND.frontendPort}`,
    NODE_OPTIONS: `--max-old-space-size=8192 --require ${input.netGuard}`,
    STAND_NET_GUARD_LOG: input.netGuardLog,
  });
  if (input.erpReadToken) Object.assign(env, { [ERP_KEYS.url]: STAND.erpUrl, [ERP_KEYS.token]: input.erpReadToken });
  if (input.dataware) {
    Object.assign(env, {
      [DATAWARE_KEYS.host]: '127.0.0.1',
      [DATAWARE_KEYS.port]: String(STAND.postgresPort),
      [DATAWARE_KEYS.database]: STAND.datawareDatabase,
      [DATAWARE_KEYS.user]: input.pgUser,
      [DATAWARE_KEYS.password]: input.pgPassword,
    });
  }
  return env;
}

/** The whole environment of the Vite process: the proxy target and nothing of zero-erp. */
export function standFrontendEnvironment(input: Pick<StandInput, 'path' | 'home' | 'netGuard' | 'netGuardLog'>): Record<string, string> {
  return {
    PATH: input.path,
    HOME: input.home,
    VITE_API_PROXY_TARGET: `http://127.0.0.1:${STAND.backendPort}`,
    NODE_OPTIONS: `--require ${input.netGuard}`,
    STAND_NET_GUARD_LOG: input.netGuardLog,
    DO_NOT_TRACK: '1',
  };
}

/** The same environment with every secret hidden, for the record of the start. */
export function maskedEnvironment(env: Readonly<Record<string, string>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value === '') out[key] = '';
    else if (key === 'JWT_SECRET' || key === 'CLICKHOUSE_PASSWORD' || key === ERP_KEYS.token || key === DATAWARE_KEYS.password) out[key] = '***';
    else out[key] = value.replace(/(:\/\/[^:/@\s]+):[^@\s]+@/g, '$1:***@');
  }
  return out;
}

// ───────────────────────────── the refusal ─────────────────────────────

export interface StandFacts {
  /** Names of `.env*` / `*.env` files found in the stand worktree (outside node_modules and .git). */
  envFiles: readonly string[];
  /** HEAD of the stand worktree and the head of the branch it must stand on. */
  worktreeHead: string;
  branchHead: string;
  /** Files of the worktree that differ from HEAD, the env files (deliberately absent) aside. */
  worktreeChanges: number;
}

const isLocal = (host: string): boolean => LOCAL_HOSTS.has(host.toLowerCase());
const isTunnel = (port: number): boolean => TUNNEL_PORTS.includes(port);

function postgresRefusal(key: string, value: string | undefined, database: (name: string) => boolean, expected: string): string[] {
  if (!value) return [`${key} is not set`];
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return [`${key} is not a URL`];
  }
  const out: string[] = [];
  if (url.protocol !== 'postgresql:' && url.protocol !== 'postgres:') out.push(`${key}: the protocol is not postgresql`);
  if (!isLocal(url.hostname)) out.push(`${key}: the host "${url.hostname}" is not local`);
  if (url.port !== String(STAND.postgresPort)) out.push(`${key}: the port "${url.port}" is not ${STAND.postgresPort} (another local port may be a tunnel)`);
  const name = decodeURIComponent(url.pathname.replace(/^\//, ''));
  if (!database(name)) out.push(`${key}: the database "${name}" is not ${expected}`);
  if (url.search !== '') out.push(`${key}: connection parameters are not allowed`);
  return out;
}

/**
 * Every reason the stand must not start with this environment and these facts; an empty list = it may start.
 * `frontend` is the environment of the Vite process.
 */
export function standRefusals(env: Readonly<Record<string, string>>, frontend: Readonly<Record<string, string>>, facts: StandFacts, codeKeys: readonly string[]): string[] {
  const out: string[] = [];

  // the worktree
  if (facts.envFiles.length > 0) out.push(`the stand worktree holds ${facts.envFiles.length} env file(s): the application would read them`);
  if (!/^[0-9a-f]{40}$/.test(facts.worktreeHead) || facts.worktreeHead !== facts.branchHead) out.push('the stand worktree is not at the head of the branch');
  if (facts.worktreeChanges !== 0) out.push(`the stand worktree differs from its HEAD in ${facts.worktreeChanges} file(s)`);

  // PostgreSQL
  out.push(...postgresRefusal('DATABASE_URL', env.DATABASE_URL, (n) => VIEW_DATABASE.test(n), 'a parity_view_* copy'));
  for (const key of ['DIST_DATABASE_URL', 'DOCS_DATABASE_URL', 'SCOUTS_DATABASE_URL']) out.push(...postgresRefusal(key, env[key], (n) => n === STAND.auxDatabase, STAND.auxDatabase));

  // ClickHouse
  if (!isLocal(env.CLICKHOUSE_HOST ?? '')) out.push(`CLICKHOUSE_HOST "${env.CLICKHOUSE_HOST ?? ''}" is not local`);
  if (env.CLICKHOUSE_PORT !== STAND.clickhousePortValue) out.push(`CLICKHOUSE_PORT is not "${STAND.clickhousePortValue}" (the read-only session of the local server)`);
  if (!CLICKHOUSE_DATABASE.test(env.CLICKHOUSE_DATABASE ?? '')) out.push(`CLICKHOUSE_DATABASE "${env.CLICKHOUSE_DATABASE ?? ''}" is not a parity_work_* / parity_view_* copy`);

  // Redis
  if (!isLocal(env.REDIS_HOST ?? '')) out.push(`REDIS_HOST "${env.REDIS_HOST ?? ''}" is not local`);
  if (env.REDIS_PORT !== String(STAND.redisPort)) out.push(`REDIS_PORT is not ${STAND.redisPort}, the port of the stand's own Redis`);
  if (env.REDIS_DB !== '0') out.push('REDIS_DB is not 0');

  // the stand itself
  const exact: Record<string, string> = {
    PORT: String(STAND.backendPort),
    LISTEN_HOST: STAND.listenHost,
    FRONTEND_URL: `http://127.0.0.1:${STAND.frontendPort}`,
    ROYALTY_ENGINE_ENABLED: 'true',
    MAIL_ENABLED: 'false',
    CABINET_ENABLED: 'false',
    ENTITLEMENT_PROJECTOR_DISABLED: 'true',
    IMPORTS_SKIP_CH_BOOTSTRAP: 'true',
    SYNC_WORKER_ROLE: 'api',
    S3_ENDPOINT: STAND.closedUrl,
    CONTRACT_DRIVE_ID: FIXED.CONTRACT_DRIVE_ID ?? '',
  };
  for (const [key, value] of Object.entries(exact)) if (env[key] !== value) out.push(`${key} is not "${value}"`);
  if ((env.JWT_SECRET ?? '').length < 48) out.push('JWT_SECRET is not a generated secret of this start');
  if (!/(^| )--require \S*stand-net-guard\.cjs( |$)/.test(env.NODE_OPTIONS ?? '')) out.push('NODE_OPTIONS does not preload stand-net-guard.cjs (backend)');
  if (!/(^| )--require \S*stand-net-guard\.cjs( |$)/.test(frontend.NODE_OPTIONS ?? '')) out.push('NODE_OPTIONS does not preload stand-net-guard.cjs (frontend)');

  // every key, by its class
  for (const key of ABSENT_KEYS) if (key in env || key in frontend) out.push(`${key} must not be set at all`);
  // D-304: the ERP keys are either closed (as their class says) or name the local ERP API with a token, together
  const erpOn = env[ERP_KEYS.url] === STAND.erpUrl;
  if (erpOn && !env[ERP_KEYS.token]) out.push(`${ERP_KEYS.url} names the ERP without ${ERP_KEYS.token}`);
  // D-308: the dataware keys are either closed (no database on the closed port) or name the stand's own dataware on
  // the local PostgreSQL with the same user as DATABASE_URL, all five together
  const dwOn = env[DATAWARE_KEYS.database] === STAND.datawareDatabase;
  if (dwOn) {
    let pgUser = '';
    let pgPassword = '';
    try {
      const url = new URL(env.DATABASE_URL ?? '');
      pgUser = decodeURIComponent(url.username);
      pgPassword = decodeURIComponent(url.password);
    } catch {
      // refused above as «not a URL»
    }
    if (env[DATAWARE_KEYS.host] !== '127.0.0.1') out.push(`${DATAWARE_KEYS.host} must be 127.0.0.1`);
    if (env[DATAWARE_KEYS.port] !== String(STAND.postgresPort)) out.push(`${DATAWARE_KEYS.port} is not ${STAND.postgresPort} (another local port may be a tunnel)`);
    if (!env[DATAWARE_KEYS.user] || env[DATAWARE_KEYS.user] !== pgUser) out.push(`${DATAWARE_KEYS.user} is not the user of DATABASE_URL`);
    if (!env[DATAWARE_KEYS.password] || env[DATAWARE_KEYS.password] !== pgPassword) out.push(`${DATAWARE_KEYS.password} is not the password of DATABASE_URL`);
  } else if (env[DATAWARE_KEYS.database] !== STAND.noDatawareDatabase) out.push(`${DATAWARE_KEYS.database} is neither ${STAND.noDatawareDatabase} nor ${STAND.datawareDatabase}`);
  const dwOpen = new Set<string>([DATAWARE_KEYS.port, DATAWARE_KEYS.user, DATAWARE_KEYS.password]);
  for (const key of new Set([...codeKeys, ...ALWAYS_EMPTY_KEYS, ...Object.keys(env)])) {
    if (erpOn && (key === ERP_KEYS.url || key === ERP_KEYS.token)) continue;
    if (dwOn && dwOpen.has(key)) continue;
    const kind = classOfKey(key);
    const value = env[key];
    if (kind === 'empty' && value !== '') out.push(`${key} must be the empty string${value === undefined ? ' (it is not set)' : ''}`);
    if (kind === 'flag_off' && value !== 'false') out.push(`${key} must be "false"`);
    if (kind === 'closed_url' && value !== STAND.closedUrl) out.push(`${key} must be the closed local address`);
    if (kind === 'closed_host' && value !== '127.0.0.1') out.push(`${key} must be 127.0.0.1`);
    if (kind === 'closed_port' && value !== STAND.closedPort) out.push(`${key} must be the closed port ${STAND.closedPort}`);
  }

  // whatever the class: no value may name another machine or a tunnel port
  for (const [key, value] of [...Object.entries(env), ...Object.entries(frontend).map(([k, v]) => [`frontend ${k}`, v] as [string, string])]) {
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
      try {
        const url = new URL(value);
        if (!isLocal(url.hostname)) out.push(`${key}: the host "${url.hostname}" is not local`);
        if (url.port !== '' && isTunnel(Number(url.port))) out.push(`${key}: the port ${url.port} is a tunnel port`);
      } catch {
        out.push(`${key} is not a URL`);
      }
    } else if (/(^|_)HOST$/.test(key) && value !== '' && !isLocal(value)) out.push(`${key}: the host "${value}" is not local`);
    else if (/(^|_)PORT$/.test(key) && isTunnel(Number.parseInt(value, 10))) out.push(`${key}: the port ${value} is a tunnel port`);
  }

  // the frontend
  if (frontend.VITE_API_PROXY_TARGET !== `http://127.0.0.1:${STAND.backendPort}`) out.push(`the proxy target of Vite is not http://127.0.0.1:${STAND.backendPort}`);
  const allowed = new Set(['PATH', 'HOME', 'VITE_API_PROXY_TARGET', 'NODE_OPTIONS', 'STAND_NET_GUARD_LOG', 'DO_NOT_TRACK']);
  for (const key of Object.keys(frontend)) if (!allowed.has(key)) out.push(`the Vite environment holds an extra key ${key}`);
  for (const port of [STAND.backendPort, STAND.frontendPort, STAND.redisPort]) if (OWNER_PORTS.includes(port) || isTunnel(port)) out.push(`the stand port ${port} belongs to somebody else`);

  return [...new Set(out)];
}

/** Throws with every refusal, or returns. */
export function assertStand(env: Readonly<Record<string, string>>, frontend: Readonly<Record<string, string>>, facts: StandFacts, codeKeys: readonly string[]): void {
  const refusals = standRefusals(env, frontend, facts, codeKeys);
  if (refusals.length > 0) throw new Error(`stand: refused, nothing was started:\n  - ${refusals.join('\n  - ')}`);
}

// ───────────────────────────── helpers of the launcher that are worth a test ─────────────────────────────

/** Classes whose keys the stand must set (empty, off, or a closed address): missing one of them is what matters. */
const GUARDED_CLASSES: ReadonlySet<KeyClass> = new Set(['empty', 'closed_url', 'closed_host', 'closed_port', 'flag_off']);

/**
 * Environment key names the zero-erp backend code reads, from the text of its source files.
 *
 * Two nets:
 *  1. the known ways of reading: `process.env.X`, `process.env['X']`, `config.get('X')` / `getOrThrow('X')`,
 *     `env.X`, and a call of ANY helper whose name holds «env» with the key as its first argument
 *     (`envInt('X')`, `numEnv('X', 5)`, `this.boolEnv('X')`, the argument on the next line too);
 *  2. whatever the way of reading: every string literal shaped like a key (`UPPER_SNAKE`) whose NAME is of a
 *     guarded class (a secret, a token, an owner, an address, an `_ENABLED` flag). A key read through a helper
 *     this scan does not know is still set to its safe value; a literal that is no key at all (an error code that
 *     ends with `_TOKEN`) only adds an unused empty variable.
 */
export function envKeysOfSource(text: string): string[] {
  const found = new Set<string>();
  const patterns = [
    /process\.env\.([A-Z][A-Z0-9_]+)/g,
    /process\.env\[\s*['"]([A-Z][A-Z0-9_]+)['"]\s*\]/g,
    /\b(?:get|getOrThrow)(?:<[^>()]*>)?\(\s*['"]([A-Z][A-Z0-9_]{2,})['"]/g,
    /\benv\.([A-Z][A-Z0-9_]{3,})\b/g,
    /[A-Za-z0-9_$]*[eE]nv[A-Za-z0-9_$]*(?:<[^>()]*>)?\(\s*['"`]([A-Z][A-Z0-9_]{2,})['"`]/g,
  ];
  for (const pattern of patterns) for (const m of text.matchAll(pattern)) if (m[1]) found.add(m[1]);
  for (const m of text.matchAll(/['"`]([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)['"`]/g)) if (m[1] && GUARDED_CLASSES.has(classOfKey(m[1]))) found.add(m[1]);
  return [...found].sort();
}

/**
 * PATH for the tools of `prepare`, without the `node-gyp-bin` folders npm and pnpm put there.
 *
 * `npx` (how the launcher is started) adds npm's `node-gyp-bin` to PATH and names the real node-gyp in
 * `npm_config_node_gyp`. The launcher passes PATH on and nothing else, so the shim of that folder ran
 * `node "" rebuild`: Node with an empty script name reads the program from stdin, and pnpm gives an install script
 * a pipe that never closes. That was the hang of two optional native builds (I-328, found in I-335).
 */
export function toolPath(path: string): string {
  return path
    .split(':')
    .filter((entry) => entry !== '' && !/(^|\/)node-gyp-bin\/?$/.test(entry))
    .join(':');
}

/**
 * What `npm_config_node_gyp` names during the offline install of the stand: a node-gyp that builds nothing and
 * says so. An optional native build (cpu-features, the crypto binding of ssh2) fails at once and the install goes
 * on without it; a package that cannot live without its build fails the install, and `prepare` stops.
 */
export const NODE_GYP_STUB_FILE = 'stand-no-node-gyp.cjs';
export const NODE_GYP_STUB_SOURCE = `#!/usr/bin/env node
console.error('stand: native builds are skipped (no node-gyp on the stand): ' + process.argv.slice(2).join(' '));
process.exit(1);
`;

/** Lines of a pnpm install log that say a build script of a package failed, as `package: reason`. */
export function failedBuildsOfInstallLog(text: string): string[] {
  const found = new Set<string>();
  for (const line of text.split('\n')) {
    const m = /node_modules\/((?:@[^/\s]+\/)?[^/\s]+) (?:pre|post)?install: (Failed.*)$/.exec(line.trim());
    if (m?.[1] && m[2]) found.add(`${m[1]}: ${m[2]}`);
  }
  return [...found].sort();
}

/** True for the name of an env file of zero-erp: `.env`, `.env.anything`, `anything.env`. */
export const isEnvFileName = (name: string): boolean => name === '.env' || name.startsWith('.env.') || name.startsWith('.env-') || name.endsWith('.env');

/** Remote endpoints of `lsof -nP -iTCP` lines that are not the loopback (`a->b` pairs; listeners have no arrow). */
export function nonLocalConnections(lsof: string): string[] {
  const bad: string[] = [];
  for (const line of lsof.split('\n')) {
    const m = /\s(\S+)->(\S+)(\s|$)/.exec(line);
    if (!m?.[2]) continue;
    const remote = m[2];
    const host = remote.startsWith('[') ? remote.slice(0, remote.indexOf(']') + 1) : remote.slice(0, remote.lastIndexOf(':'));
    if (!isLocal(host)) bad.push(remote);
  }
  return bad;
}

/** Listening addresses of `lsof -nP -iTCP -sTCP:LISTEN` lines that are not bound to the loopback. */
export function nonLocalListeners(lsof: string): string[] {
  const bad: string[] = [];
  for (const line of lsof.split('\n')) {
    const m = /\sTCP\s(\S+)\s\(LISTEN\)/.exec(line);
    if (!m?.[1]) continue;
    const host = m[1].startsWith('[') ? m[1].slice(0, m[1].indexOf(']') + 1) : m[1].slice(0, m[1].lastIndexOf(':'));
    if (!isLocal(host)) bad.push(m[1]);
  }
  return bad;
}

/** Host names in a log text that are not the loopback (from URLs and `host:port` pairs of dotted names). */
export function foreignHostsInLog(text: string): string[] {
  const found = new Set<string>();
  for (const m of text.matchAll(/\b[a-z][a-z0-9+.-]*:\/\/(?:[^\s/@]*@)?(\[[0-9a-f:]+\]|[A-Za-z0-9.-]+)/g)) {
    const host = (m[1] ?? '').toLowerCase();
    if (host !== '' && !isLocal(host)) found.add(host);
  }
  for (const m of text.matchAll(/\b((?:\d{1,3}\.){3}\d{1,3}):\d{2,5}\b/g)) if (m[1] && !isLocal(m[1])) found.add(m[1]);
  return [...found].sort();
}
