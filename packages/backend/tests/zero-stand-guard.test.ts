import { spawnSync } from 'node:child_process';
import { scryptSync } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loaderTargets } from '../scripts/zero-sandbox/real/participations-plan';
import {
  ABSENT_KEYS,
  ALWAYS_EMPTY_KEYS,
  NODE_GYP_STUB_SOURCE,
  STAND,
  TUNNEL_PORTS,
  assertStand,
  classOfKey,
  envKeysOfSource,
  failedBuildsOfInstallLog,
  foreignHostsInLog,
  isEnvFileName,
  maskedEnvironment,
  nonLocalConnections,
  nonLocalListeners,
  standEnvironment,
  standFrontendEnvironment,
  standRefusals,
  toolPath,
  type StandFacts,
  type StandInput,
} from '../scripts/zero-sandbox/real/stand-guard';
import { NET_GUARD_SOURCE } from '../scripts/zero-sandbox/real/stand-net-guard';
import { runStep } from '../scripts/zero-sandbox/real/stand-tool';
import { zeroPasswordHash } from '../scripts/zero-sandbox/real/stand-user';
import { assertViewCopy, buildTargets } from '../scripts/zero-sandbox/real/work-copy';

// The guard of the local stand of zero-erp (spec_экраны_royalty §5.2). Every refusal is proven here, on plain values:
// the stand is NEVER started with another address to see it refuse. No socket is opened. The block «the tools of
// prepare» alone starts short-lived local Node processes and writes into a temporary folder of the system.

const CODE_KEYS = [
  'DATABASE_URL', 'DIST_DATABASE_URL', 'REDIS_HOST', 'REDIS_PASSWORD', 'JWT_SECRET', 'PORT', 'SYNC_WORKER_OWNER', 'ABUSE_WORKER_OWNER', 'BELIEVE_SECRETS_KEY', 'S3_ENDPOINT', 'S3_ACCESS_KEY_ID',
  'NOTIFICATIONS_WEBHOOK_URL', 'SUPPORT_NOTIFICATIONS_WEBHOOK_URL', 'DEEPSEEK_BASE_URL', 'ZERO_ERP_API_BASE_URL', 'GOOGLE_SHEETS_SYNC_ENABLED', 'AI_WORKER_ENABLED', 'MAIL_ENABLED', 'ROYALTY_ENGINE_ENABLED',
  'TABLE_STATE_WRITES_ENABLED', 'BELIEVE_SYNC_CRON', 'CONTRACT_DOCUMENT_WORKER', 'DOCUMENTS_AGENT_INTAKE_ENABLED', 'DATAWARE_HOST', 'SMTP_HOST', 'OTEL_EXPORTER_OTLP_ENDPOINT', 'SUPPORT_ASSIGNEE_TELEGRAM_IDS',
  'PASSWORD_RESET_TOKEN_TTL_MINUTES', 'SPOTIFY_FOR_ARTISTS_REFRESH_TOKEN_FILE', 'ERP_URL', 'ERP_READ_TOKEN',
];
const INPUT: StandInput = {
  path: '/usr/bin:/bin',
  home: '/Users/somebody',
  pgUser: 'erp',
  pgPassword: 'local-password',
  viewDatabase: 'parity_view_2026_11_25',
  clickhouseUser: 'erp',
  clickhousePassword: 'ch-password',
  clickhouseDatabase: 'parity_work_2026_11_25',
  jwtSecret: 'x'.repeat(64),
  codeKeys: CODE_KEYS,
  netGuard: '/out/stand/stand-net-guard.cjs',
  netGuardLog: '/out/stand/net-guard.log',
};
const HEAD = 'a'.repeat(40);
const FACTS: StandFacts = { envFiles: [], worktreeHead: HEAD, branchHead: HEAD, worktreeChanges: 0 };
const good = () => ({ env: standEnvironment(INPUT), frontend: standFrontendEnvironment(INPUT) });
const refusals = (change: (e: Record<string, string>, f: Record<string, string>) => void, facts: StandFacts = FACTS): string[] => {
  const { env, frontend } = good();
  change(env, frontend);
  return standRefusals(env, frontend, facts, CODE_KEYS);
};

describe('the environment of the stand is built from nothing', () => {
  const { env, frontend } = good();

  it('inherits only PATH and HOME', () => {
    expect(env.PATH).toBe(INPUT.path);
    expect(env.HOME).toBe(INPUT.home);
    expect(Object.keys(frontend).sort()).toEqual(['DO_NOT_TRACK', 'HOME', 'NODE_OPTIONS', 'PATH', 'STAND_NET_GUARD_LOG', 'VITE_API_PROXY_TARGET']);
  });

  it('names 127.0.0.1 in every connection key: the viewing copy, the auxiliary database, the stand Redis, ClickHouse read only', () => {
    expect(env.DATABASE_URL).toBe('postgresql://erp:local-password@127.0.0.1:5432/parity_view_2026_11_25');
    for (const key of ['DIST_DATABASE_URL', 'DOCS_DATABASE_URL', 'SCOUTS_DATABASE_URL']) expect(env[key]).toBe('postgresql://erp:local-password@127.0.0.1:5432/royalty_local_aux');
    expect([env.CLICKHOUSE_HOST, env.CLICKHOUSE_PORT, env.CLICKHOUSE_DATABASE]).toEqual(['127.0.0.1', '8123?clickhouse_setting_readonly=2', 'parity_work_2026_11_25']);
    expect([env.REDIS_HOST, env.REDIS_PORT, env.REDIS_DB]).toEqual(['127.0.0.1', '6390', '0']);
    expect([env.PORT, env.LISTEN_HOST, env.FRONTEND_URL]).toEqual(['3002', '127.0.0.1', 'http://127.0.0.1:5183']);
    expect(frontend.VITE_API_PROXY_TARGET).toBe('http://127.0.0.1:3002');
  });

  it('sets every owner, token and secret key to the empty string, whether the code scan found it or not', () => {
    for (const key of ALWAYS_EMPTY_KEYS) expect(env[key], key).toBe('');
    for (const key of ['SYNC_WORKER_OWNER', 'ABUSE_WORKER_OWNER', 'MLC_WORKER_OWNER', 'FAKE_PROBE_WORKER_OWNER', 'AI_WORKER_OWNER', 'NOTIFICATIONS_TOKEN_PLATFORM', 'BELIEVE_SECRETS_KEY', 'SENTRIC_SECRETS_KEY', 'PERFORMER_ATTRIBUTES_KEY', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY', 'REDIS_PASSWORD', 'SUPPORT_ASSIGNEE_TELEGRAM_IDS', 'SPOTIFY_FOR_ARTISTS_REFRESH_TOKEN_FILE', 'OTEL_EXPORTER_OTLP_ENDPOINT'])
      expect(env[key], key).toBe('');
  });

  it('points every address of an outside service at the closed local port and turns every integration flag off', () => {
    for (const key of ['NOTIFICATIONS_WEBHOOK_URL', 'SUPPORT_NOTIFICATIONS_WEBHOOK_URL', 'DEEPSEEK_BASE_URL', 'ZERO_ERP_API_BASE_URL', 'S3_ENDPOINT', 'HTTP_PROXY', 'HTTPS_PROXY']) expect(env[key], key).toBe('http://127.0.0.1:9');
    expect([env.DATAWARE_HOST, env.DATAWARE_PORT, env.SMTP_HOST, env.SMTP_PORT]).toEqual(['127.0.0.1', '9', '127.0.0.1', '9']);
    expect([env.GOOGLE_SHEETS_SYNC_ENABLED, env.AI_WORKER_ENABLED, env.MAIL_ENABLED, env.CABINET_ENABLED]).toEqual(['false', 'false', 'false', 'false']);
    expect([env.ROYALTY_ENGINE_ENABLED, env.ENTITLEMENT_PROJECTOR_DISABLED, env.IMPORTS_SKIP_CH_BOOTSTRAP, env.SYNC_WORKER_ROLE]).toEqual(['true', 'true', 'true', 'api']);
    // The royalty tuning the stand says aloud: the limit of the heavy read and the reuse of a fingerprint.
    expect([env.ROYALTY_UNITS_TIMEOUT_MS, env.ROYALTY_FINGERPRINT_REUSE_MS]).toEqual(['180000', '5000']);
  });

  it('leaves the keys that mean «on» when set, and the tuning keys, out of the environment', () => {
    for (const key of [...ABSENT_KEYS, 'BELIEVE_SYNC_CRON', 'TABLE_STATE_WRITES_ENABLED', 'PASSWORD_RESET_TOKEN_TTL_MINUTES']) expect(key in env, key).toBe(false);
  });

  it('preloads the network guard into both processes', () => {
    expect(env.NODE_OPTIONS).toContain('--require /out/stand/stand-net-guard.cjs');
    expect(frontend.NODE_OPTIONS).toBe('--require /out/stand/stand-net-guard.cjs');
  });

  it('the record of the start hides the passwords and the secret', () => {
    const shown = JSON.stringify(maskedEnvironment(env));
    expect(shown).not.toContain('local-password');
    expect(shown).not.toContain('ch-password');
    expect(shown).not.toContain(INPUT.jwtSecret);
    expect(maskedEnvironment(env).DATABASE_URL).toBe('postgresql://erp:***@127.0.0.1:5432/parity_view_2026_11_25');
  });

  it('classifies a key by its name', () => {
    expect(classOfKey('DATABASE_URL')).toBe('connection');
    expect(classOfKey('SYNC_WORKER_OWNER')).toBe('empty');
    expect(classOfKey('SOME_NEW_API_KEY')).toBe('empty');
    expect(classOfKey('SOME_NEW_WEBHOOK_URL')).toBe('closed_url');
    expect(classOfKey('SOME_NEW_SYNC_ENABLED')).toBe('flag_off');
    expect(classOfKey('CONTRACT_DOCUMENT_WORKER')).toBe('absent');
    expect(classOfKey('BELIEVE_SYNC_CRON')).toBe('free');
  });
});

describe('the refusal before the start', () => {
  it('accepts the environment the launcher builds', () => {
    expect(refusals(() => undefined)).toEqual([]);
    const { env, frontend } = good();
    expect(() => assertStand(env, frontend, FACTS, CODE_KEYS)).not.toThrow();
  });

  it('refuses an env file in the worktree, a stale worktree and a changed one', () => {
    expect(refusals(() => undefined, { ...FACTS, envFiles: ['.env.example'] })).toEqual([expect.stringMatching(/env file/)]);
    expect(refusals(() => undefined, { ...FACTS, envFiles: ['apps/frontend/.env.development.local'] })).toHaveLength(1);
    expect(refusals(() => undefined, { ...FACTS, worktreeHead: 'b'.repeat(40) })).toEqual([expect.stringMatching(/not at the head/)]);
    expect(refusals(() => undefined, { ...FACTS, worktreeHead: '', branchHead: '' })).toEqual([expect.stringMatching(/not at the head/)]);
    expect(refusals(() => undefined, { ...FACTS, worktreeChanges: 2 })).toEqual([expect.stringMatching(/differs from its HEAD/)]);
  });

  it('refuses a database address that is not 127.0.0.1:5432 with a parity_view_* name', () => {
    const url = (host: string, port: number | string, db: string) => `postgresql://erp:pw@${host}:${port}/${db}`;
    expect(refusals((e) => (e.DATABASE_URL = url('db.example.test', 5432, 'parity_view_2026_11_25')))).toEqual(expect.arrayContaining([expect.stringMatching(/DATABASE_URL: the host "db.example.test" is not local/)]));
    expect(refusals((e) => (e.DATABASE_URL = url('10.0.0.5', 5432, 'parity_view_2026_11_25'))).length).toBeGreaterThan(0);
    for (const port of [...TUNNEL_PORTS, 5433, 6432]) expect(refusals((e) => (e.DATABASE_URL = url('127.0.0.1', port, 'parity_view_2026_11_25'))), String(port)).toEqual(expect.arrayContaining([expect.stringMatching(/DATABASE_URL: the port/)]));
    for (const db of ['parity_2026_11_25', 'parity_work_2026_11_25', 'erp', 'zero_erp', 'postgres', 'royalty_local_aux', 'parity_view_', 'xparity_view_1'])
      expect(refusals((e) => (e.DATABASE_URL = url('127.0.0.1', 5432, db))), db).toEqual([expect.stringMatching(/DATABASE_URL: the database .* is not a parity_view_\* copy/)]);
    expect(refusals((e) => (e.DATABASE_URL = 'mysql://erp:pw@127.0.0.1:5432/parity_view_1'))).toEqual([expect.stringMatching(/protocol/)]);
    expect(refusals((e) => (e.DATABASE_URL = `${url('127.0.0.1', 5432, 'parity_view_1')}?host=db.example.test`))).toEqual([expect.stringMatching(/parameters/)]);
    expect(refusals((e) => (e.DATABASE_URL = 'nonsense'))).toEqual([expect.stringMatching(/not a URL/)]);
    expect(refusals((e) => delete e.DATABASE_URL)).toEqual([expect.stringMatching(/DATABASE_URL is not set/)]);
  });

  it('refuses DIST / DOCS / SCOUTS addresses that are not the empty auxiliary database', () => {
    for (const key of ['DIST_DATABASE_URL', 'DOCS_DATABASE_URL', 'SCOUTS_DATABASE_URL']) {
      expect(refusals((e) => (e[key] = 'postgresql://erp:pw@127.0.0.1:5432/parity_view_2026_11_25')), key).toEqual([expect.stringMatching(/is not royalty_local_aux/)]);
      expect(refusals((e) => (e[key] = 'postgresql://erp:pw@127.0.0.1:15433/royalty_local_aux')), key).toEqual(expect.arrayContaining([expect.stringMatching(/port/)]));
      expect(refusals((e) => (e[key] = 'postgresql://erp:pw@dataware.example.test:5432/royalty_local_aux')), key).toEqual(expect.arrayContaining([expect.stringMatching(/not local/)]));
    }
  });

  it('refuses a ClickHouse that is not the read-only session of the local server on a parity copy', () => {
    expect(refusals((e) => (e.CLICKHOUSE_HOST = 'ch.example.test'))).toEqual(expect.arrayContaining([expect.stringMatching(/CLICKHOUSE_HOST .* is not local/)]));
    expect(refusals((e) => (e.CLICKHOUSE_PORT = '8123'))).toEqual([expect.stringMatching(/read-only session/)]);
    expect(refusals((e) => (e.CLICKHOUSE_PORT = '18123?clickhouse_setting_readonly=2'))).toEqual(expect.arrayContaining([expect.stringMatching(/read-only session/), expect.stringMatching(/tunnel port/)]));
    for (const db of ['believe', 'default', 'default_db', 'zero_sandbox', 'parity_2026_11_25']) expect(refusals((e) => (e.CLICKHOUSE_DATABASE = db)), db).toEqual([expect.stringMatching(/CLICKHOUSE_DATABASE/)]);
    expect(refusals((e) => (e.CLICKHOUSE_DATABASE = 'parity_view_2026_11_25'))).toEqual([]);
  });

  it('refuses a Redis that is not the stand container', () => {
    expect(refusals((e) => (e.REDIS_HOST = 'redis.example.test'))).toEqual(expect.arrayContaining([expect.stringMatching(/REDIS_HOST/)]));
    for (const port of ['16379', '6379', '16381']) expect(refusals((e) => (e.REDIS_PORT = port)), port).toEqual(expect.arrayContaining([expect.stringMatching(/REDIS_PORT is not 6390/)]));
    expect(refusals((e) => (e.REDIS_DB = '1'))).toEqual([expect.stringMatching(/REDIS_DB/)]);
  });

  it('refuses when any key of the «must be empty» list holds a value, or is missing', () => {
    for (const key of ALWAYS_EMPTY_KEYS) {
      expect(refusals((e) => (e[key] = 'something')), key).toEqual([expect.stringContaining(`${key} must be the empty string`)]);
      expect(refusals((e) => delete e[key]), key).toEqual([expect.stringContaining(`${key} must be the empty string (it is not set)`)]);
    }
    expect(refusals((e) => (e.SYNC_WORKER_OWNER = 'production-hetzner'))).toHaveLength(1);
    expect(refusals((e) => (e.SUPPORT_ASSIGNEE_TELEGRAM_IDS = '1,2'))).toHaveLength(1);
    // a key that is in the environment only (not found by the scan) is judged by its name as well
    expect(refusals((e) => (e.BRAND_NEW_API_KEY = 'k'))).toEqual([expect.stringContaining('BRAND_NEW_API_KEY must be the empty string')]);
  });

  it('refuses an integration flag that is on, and a key that must not exist', () => {
    expect(refusals((e) => (e.GOOGLE_SHEETS_SYNC_ENABLED = 'true'))).toEqual([expect.stringMatching(/GOOGLE_SHEETS_SYNC_ENABLED must be "false"/)]);
    expect(refusals((e) => (e.AI_WORKER_ENABLED = '1'))).toHaveLength(1);
    expect(refusals((e) => (e.MAIL_ENABLED = 'true')).length).toBeGreaterThan(0);
    expect(refusals((e) => (e.CABINET_ENABLED = 'true')).length).toBeGreaterThan(0);
    expect(refusals((e) => (e.ENTITLEMENT_PROJECTOR_DISABLED = 'false'))).toEqual([expect.stringMatching(/ENTITLEMENT_PROJECTOR_DISABLED/)]);
    expect(refusals((e) => (e.IMPORTS_SKIP_CH_BOOTSTRAP = ''))).toEqual([expect.stringMatching(/IMPORTS_SKIP_CH_BOOTSTRAP/)]);
    expect(refusals((e) => (e.ROYALTY_ENGINE_ENABLED = 'false')).length).toBeGreaterThan(0);
    expect(refusals((e) => (e.SYNC_WORKER_ROLE = 'worker'))).toEqual([expect.stringMatching(/SYNC_WORKER_ROLE/)]);
    for (const key of ABSENT_KEYS) expect(refusals((e) => (e[key] = '')), key).toEqual([expect.stringContaining(`${key} must not be set at all`)]);
    expect(refusals((_e, f) => (f.VITE_API_PROXY_ALLOW_HETZNER = '1'))).toEqual(expect.arrayContaining([expect.stringMatching(/VITE_API_PROXY_ALLOW_HETZNER must not be set/)]));
  });

  it('refuses an outside address that is not the closed local port', () => {
    expect(refusals((e) => (e.NOTIFICATIONS_WEBHOOK_URL = 'https://bots.example.test/webhook/notifications'))).toEqual(expect.arrayContaining([expect.stringMatching(/NOTIFICATIONS_WEBHOOK_URL must be the closed local address/), expect.stringMatching(/not local/)]));
    expect(refusals((e) => (e.S3_ENDPOINT = 'https://fsn1.example.test')).length).toBeGreaterThan(0);
    expect(refusals((e) => (e.DEEPSEEK_BASE_URL = ''))).toEqual([expect.stringMatching(/DEEPSEEK_BASE_URL/)]);
    expect(refusals((e) => (e.DATAWARE_HOST = '10.0.0.3'))).toEqual(expect.arrayContaining([expect.stringMatching(/DATAWARE_HOST/)]));
    expect(refusals((e) => (e.DATAWARE_PORT = '15433'))).toEqual(expect.arrayContaining([expect.stringMatching(/DATAWARE_PORT must be the closed port/), expect.stringMatching(/tunnel port/)]));
    // any value at all that names another machine or a tunnel port
    expect(refusals((e) => (e.SOMETHING_ELSE = 'redis://cache.example.test:6379'))).toEqual([expect.stringMatching(/SOMETHING_ELSE: the host "cache.example.test" is not local/)]);
    expect(refusals((e) => (e.SOMETHING_ELSE = 'http://127.0.0.1:18123'))).toEqual([expect.stringMatching(/tunnel port/)]);
  });

  it('refuses another port, another listen address, another origin, a weak secret, a missing network guard', () => {
    expect(refusals((e) => (e.PORT = '3000'))).toEqual([expect.stringMatching(/PORT is not "3002"/)]);
    expect(refusals((e) => (e.LISTEN_HOST = '0.0.0.0'))).toEqual(expect.arrayContaining([expect.stringMatching(/LISTEN_HOST is not "127.0.0.1"/)]));
    expect(refusals((e) => delete e.LISTEN_HOST)).toEqual([expect.stringMatching(/LISTEN_HOST/)]);
    expect(refusals((e) => (e.FRONTEND_URL = 'http://localhost:5173'))).toEqual([expect.stringMatching(/FRONTEND_URL/)]);
    expect(refusals((e) => (e.JWT_SECRET = 'short'))).toEqual([expect.stringMatching(/JWT_SECRET/)]);
    expect(refusals((e) => (e.NODE_OPTIONS = '--max-old-space-size=8192'))).toEqual([expect.stringMatching(/backend/)]);
    expect(refusals((_e, f) => delete f.NODE_OPTIONS)).toEqual([expect.stringMatching(/frontend/)]);
  });

  it('refuses a Vite proxy that is not the stand backend, and any extra key of the Vite environment', () => {
    expect(refusals((_e, f) => (f.VITE_API_PROXY_TARGET = 'http://127.0.0.1'))).toEqual([expect.stringMatching(/proxy target/)]);
    expect(refusals((_e, f) => (f.VITE_API_PROXY_TARGET = 'http://127.0.0.1:3001'))).toEqual([expect.stringMatching(/proxy target/)]);
    expect(refusals((_e, f) => (f.VITE_API_PROXY_TARGET = 'http://dev.example.test'))).toEqual(expect.arrayContaining([expect.stringMatching(/not local/), expect.stringMatching(/proxy target/)]));
    expect(refusals((_e, f) => (f.VITE_AG_LICENSE_KEY = 'x'))).toEqual([expect.stringMatching(/extra key VITE_AG_LICENSE_KEY/)]);
  });

  it('assertStand throws with every reason', () => {
    const { env, frontend } = good();
    env.SYNC_WORKER_OWNER = 'production-hetzner';
    env.REDIS_PORT = '16379';
    expect(() => assertStand(env, frontend, { ...FACTS, envFiles: ['.env'] }, CODE_KEYS)).toThrow(/nothing was started[\s\S]*env file[\s\S]*REDIS_PORT[\s\S]*SYNC_WORKER_OWNER/);
  });

  it('the stand ports are not the owner\'s and not tunnels', () => {
    for (const port of [STAND.backendPort, STAND.frontendPort, STAND.redisPort]) {
      expect(TUNNEL_PORTS).not.toContain(port);
      expect([3000, 3001, 5173, 5432, 8123, 6379]).not.toContain(port);
    }
  });
});

describe('the ERP balance keys of the stand (D-304)', () => {
  const withErp = () => ({ env: standEnvironment({ ...INPUT, erpReadToken: 'read-token-of-the-erp' }), frontend: standFrontendEnvironment(INPUT) });

  it('closes them without --erp, like any outside service', () => {
    const { env } = good();
    expect([env.ERP_URL, env.ERP_READ_TOKEN]).toEqual([STAND.closedUrl, '']);
  });

  it('names the local ERP API with its token with --erp, accepted, and hides the token in the record', () => {
    const { env, frontend } = withErp();
    expect([env.ERP_URL, env.ERP_READ_TOKEN]).toEqual([STAND.erpUrl, 'read-token-of-the-erp']);
    expect(standRefusals(env, frontend, FACTS, CODE_KEYS)).toEqual([]);
    expect(maskedEnvironment(env).ERP_READ_TOKEN).toBe('***');
  });

  it('refuses another ERP address, a token without the address, and the address without a token', () => {
    const { env, frontend } = withErp();
    expect(standRefusals({ ...env, ERP_URL: 'https://erp.example.test' }, frontend, FACTS, CODE_KEYS)).toEqual(
      expect.arrayContaining([expect.stringMatching(/ERP_URL must be the closed local address/), expect.stringMatching(/ERP_READ_TOKEN must be the empty string/), expect.stringMatching(/not local/)]),
    );
    expect(standRefusals({ ...env, ERP_URL: 'http://127.0.0.1:3001' }, frontend, FACTS, CODE_KEYS)).toEqual(expect.arrayContaining([expect.stringMatching(/ERP_URL must be the closed local address/)]));
    expect(refusals((e) => (e.ERP_READ_TOKEN = 'leaked'))).toEqual([expect.stringMatching(/ERP_READ_TOKEN must be the empty string/)]);
    expect(standRefusals({ ...env, ERP_READ_TOKEN: '' }, frontend, FACTS, CODE_KEYS)).toEqual([expect.stringMatching(/ERP_URL names the ERP without ERP_READ_TOKEN/)]);
  });
});

describe('the dataware keys of the stand (D-308)', () => {
  const withDw = () => ({ env: standEnvironment({ ...INPUT, dataware: true }), frontend: standFrontendEnvironment(INPUT) });

  it('closes them without --dataware: no database on the closed port, no user, no password', () => {
    const { env } = good();
    expect([env.DATAWARE_HOST, env.DATAWARE_PORT, env.DATAWARE_DATABASE, env.DATAWARE_USER, env.DATAWARE_PASSWORD]).toEqual(['127.0.0.1', STAND.closedPort, STAND.noDatawareDatabase, '', '']);
  });

  it("names the stand's own dataware on the local PostgreSQL with --dataware, accepted, and hides the password", () => {
    const { env, frontend } = withDw();
    expect([env.DATAWARE_HOST, env.DATAWARE_PORT, env.DATAWARE_DATABASE, env.DATAWARE_USER, env.DATAWARE_PASSWORD]).toEqual(['127.0.0.1', '5432', STAND.datawareDatabase, 'erp', 'local-password']);
    expect(standRefusals(env, frontend, FACTS, CODE_KEYS)).toEqual([]);
    expect(maskedEnvironment(env).DATAWARE_PASSWORD).toBe('***');
  });

  it('refuses another host, a tunnel port, another user, another database, and an open port or user without the database', () => {
    const { env, frontend } = withDw();
    const r = (change: Record<string, string>) => standRefusals({ ...env, ...change }, frontend, FACTS, CODE_KEYS);
    expect(r({ DATAWARE_HOST: '10.0.0.3' })).toEqual(expect.arrayContaining([expect.stringMatching(/DATAWARE_HOST must be 127.0.0.1/), expect.stringMatching(/not local/)]));
    expect(r({ DATAWARE_PORT: '15432' })).toEqual(expect.arrayContaining([expect.stringMatching(/DATAWARE_PORT is not 5432/), expect.stringMatching(/tunnel port/)]));
    expect(r({ DATAWARE_PORT: '5433' })).toEqual([expect.stringMatching(/DATAWARE_PORT is not 5432/)]);
    expect(r({ DATAWARE_USER: 'zero_erp' })).toEqual([expect.stringMatching(/DATAWARE_USER is not the user of DATABASE_URL/)]);
    expect(r({ DATAWARE_PASSWORD: '' })).toEqual([expect.stringMatching(/DATAWARE_PASSWORD is not the password of DATABASE_URL/)]);
    expect(r({ DATAWARE_DATABASE: 'default_db' })).toEqual(
      expect.arrayContaining([expect.stringMatching(/DATAWARE_DATABASE is neither/), expect.stringMatching(/DATAWARE_PORT must be the closed port/), expect.stringMatching(/DATAWARE_USER must be the empty string/)]),
    );
    expect(refusals((e) => (e.DATAWARE_PORT = '5432'))).toEqual([expect.stringMatching(/DATAWARE_PORT must be the closed port/)]);
    expect(refusals((e) => (e.DATAWARE_PASSWORD = 'leaked'))).toEqual([expect.stringMatching(/DATAWARE_PASSWORD must be the empty string/)]);
  });
});

describe('helpers of the launcher', () => {
  it('finds the environment keys in source text', () => {
    const text = `const a = process.env.SYNC_WORKER_OWNER; process.env['BELIEVE_SECRETS_KEY']; config.get<string>('S3_ENDPOINT'); config.getOrThrow('JWT_SECRET'); config.get('CLICKHOUSE_PORT', 8123); env.NODE_ENV; envFlag('AI_WORKER_ENABLED'); get('lowercase')`;
    expect(envKeysOfSource(text)).toEqual(['AI_WORKER_ENABLED', 'BELIEVE_SECRETS_KEY', 'CLICKHOUSE_PORT', 'JWT_SECRET', 'NODE_ENV', 'S3_ENDPOINT', 'SYNC_WORKER_OWNER']);
  });

  it('finds a key read through a helper with a numeric or boolean parse, on one line or the next', () => {
    const text = [
      "const a = numEnv('BELIEVE_RATE_CATALOG_RPS', 4);",
      "const b = this.numEnv(\n  'BELIEVE_SPOTIFY_STATS_EWMA_MS_PER_TRACK',\n  4000,\n);",
      "const c = boolEnv(\"SOME_SWITCH_ON\") && intFromEnv('SOME_LIMIT_PER_RUN', 5) && readEnvNumber<number>('SOME_TUNING_VALUE');",
      "const d = envInt(`SOME_BACKOFF_MS`, 100);",
    ].join('\n');
    expect(envKeysOfSource(text)).toEqual(['BELIEVE_RATE_CATALOG_RPS', 'BELIEVE_SPOTIFY_STATS_EWMA_MS_PER_TRACK', 'SOME_BACKOFF_MS', 'SOME_LIMIT_PER_RUN', 'SOME_SWITCH_ON', 'SOME_TUNING_VALUE']);
  });

  it('finds a secret, an address or a flag by its name whatever helper reads it, and so sets it safe', () => {
    const text = "const k = secretOf('NEW_VENDOR_API_KEY'); const u = lookup(\"NEW_VENDOR_BASE_URL\"); const f = isOn('NEW_VENDOR_SYNC_ENABLED'); const o = pick('NEW_WORKER_OWNER'); const code = 'NOT_FOUND'; const n = tune('NEW_VENDOR_BATCH_SIZE');";
    const keys = envKeysOfSource(text);
    expect(keys).toEqual(['NEW_VENDOR_API_KEY', 'NEW_VENDOR_BASE_URL', 'NEW_VENDOR_SYNC_ENABLED', 'NEW_WORKER_OWNER']);
    const env = standEnvironment({ ...INPUT, codeKeys: keys });
    expect([env.NEW_VENDOR_API_KEY, env.NEW_VENDOR_BASE_URL, env.NEW_VENDOR_SYNC_ENABLED, env.NEW_WORKER_OWNER]).toEqual(['', STAND.closedUrl, 'false', '']);
    expect(standRefusals(env, standFrontendEnvironment(INPUT), FACTS, keys)).toEqual([]);
  });

  it('knows the name of an env file', () => {
    for (const name of ['.env', '.env.example', '.env.cabinet-local', '.env.development.local', 'overrides.env', '.env-old']) expect(isEnvFileName(name), name).toBe(true);
    for (const name of ['vite-env.d.ts', 'ai-agent-env.ts', 'environment.json', 'env.ts', '.envrc.md']) expect(isEnvFileName(name), name).toBe(false);
  });

  it('reads lsof: remote endpoints and listeners that are not the loopback', () => {
    const lsof = [
      'COMMAND   PID USER   FD   TYPE DEVICE SIZE/OFF NODE NAME',
      'node    4242 me     21u  IPv4 0x1      0t0  TCP 127.0.0.1:3002 (LISTEN)',
      'node    4242 me     22u  IPv4 0x2      0t0  TCP 127.0.0.1:51000->127.0.0.1:5432 (ESTABLISHED)',
      'node    4242 me     23u  IPv6 0x3      0t0  TCP [::1]:51001->[::1]:6390 (ESTABLISHED)',
    ].join('\n');
    expect(nonLocalConnections(lsof)).toEqual([]);
    expect(nonLocalListeners(lsof)).toEqual([]);
    const bad = `${lsof}\nnode    4242 me     24u  IPv4 0x4      0t0  TCP 192.168.1.5:51002->203.0.113.7:443 (ESTABLISHED)\nnode    4242 me     25u  IPv4 0x5      0t0  TCP *:3002 (LISTEN)\nnode    4242 me     26u  IPv6 0x6      0t0  TCP [fe80::1]:5000->[2001:db8::1]:443 (ESTABLISHED)`;
    expect(nonLocalConnections(bad)).toEqual(['203.0.113.7:443', '[2001:db8::1]:443']);
    expect(nonLocalListeners(bad)).toEqual(['*:3002']);
  });

  it('finds host names in a log that are not local', () => {
    expect(foreignHostsInLog('Server running on http://127.0.0.1:3002\nredis://localhost:6390 ok\n[vite] /api proxy → http://127.0.0.1:3002')).toEqual([]);
    expect(foreignHostsInLog('POST https://bots.example.test/webhook failed; connect 203.0.113.7:443; pg postgresql://u:p@db.example.test:5432/x')).toEqual(['203.0.113.7', 'bots.example.test', 'db.example.test']);
  });
});

describe('the tools of prepare: no native build, a time limit', () => {
  it('names a drive that does not exist, and refuses another one', () => {
    expect(good().env.CONTRACT_DRIVE_ID).toBe('royalty-stand-no-drive');
    expect(refusals((e) => (e.CONTRACT_DRIVE_ID = '0AbCdEfGhIjKlMnOpQ'))).toContain('CONTRACT_DRIVE_ID is not "royalty-stand-no-drive"');
    expect(refusals((e) => delete e.CONTRACT_DRIVE_ID)).toContain('CONTRACT_DRIVE_ID is not "royalty-stand-no-drive"');
  });

  it('takes the node-gyp-bin folders of npm and pnpm out of PATH and keeps the rest in order', () => {
    const path = ['/Users/x/proj/node_modules/.bin', '/Users/x/.nvm/versions/node/v24/lib/node_modules/npm/node_modules/@npmcli/run-script/lib/node-gyp-bin', '/Users/x/.nvm/versions/node/v24/bin', '', '/Users/x/.nvm/versions/node/v24/lib/node_modules/pnpm/dist/node-gyp-bin/', '/usr/bin', '/opt/node-gyp-bin-tools'].join(':');
    expect(toolPath(path)).toBe('/Users/x/proj/node_modules/.bin:/Users/x/.nvm/versions/node/v24/bin:/usr/bin:/opt/node-gyp-bin-tools');
    expect(toolPath('/usr/bin:/bin')).toBe('/usr/bin:/bin');
  });

  it('the node-gyp of the install builds nothing: it refuses at once and says so', () => {
    const r = spawnSync(process.execPath, ['-e', NODE_GYP_STUB_SOURCE.replace(/^#!.*\n/, ''), '--', 'rebuild'], { encoding: 'utf8', timeout: 20_000 });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('native builds are skipped');
    expect(NODE_GYP_STUB_SOURCE.startsWith('#!/usr/bin/env node\n')).toBe(true);
  });

  it('reads from an install log which build scripts failed', () => {
    const log = [
      '.../node_modules/cpu-features install$ node buildcheck.js > buildcheck.gypi && node-gyp rebuild',
      '.../node_modules/sharp install: Done',
      '.../node_modules/cpu-features install: stand: native builds are skipped (no node-gyp on the stand): rebuild',
      '.../node_modules/cpu-features install: Failed',
      '.../.pnpm/ssh2@1.17.0/node_modules/ssh2 install: Failed to build optional crypto binding',
      '.../.pnpm/ssh2@1.17.0/node_modules/ssh2 install: Done',
      '.../node_modules/@prisma/client postinstall: Done',
    ].join('\n');
    expect(failedBuildsOfInstallLog(log)).toEqual(['cpu-features: Failed', 'ssh2: Failed to build optional crypto binding']);
    expect(failedBuildsOfInstallLog('.../node_modules/@scope/pkg postinstall: Failed')).toEqual(['@scope/pkg: Failed']);
  });

  it('a step that ends in time gives its exit code and its output', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'stand-step-'));
    try {
      const env = { PATH: process.env.PATH ?? '' };
      const ok = await runStep(process.execPath, ['-e', 'console.log("built")'], { cwd: dir, env, logFile: join(dir, 'ok.log'), limitMs: 20_000 });
      expect(ok).toMatchObject({ code: 0, timedOut: false });
      expect(readFileSync(join(dir, 'ok.log'), 'utf8')).toBe('built\n');
      const bad = await runStep(process.execPath, ['-e', 'process.exit(3)'], { cwd: dir, env, logFile: join(dir, 'bad.log'), limitMs: 20_000 });
      expect(bad).toMatchObject({ code: 3, timedOut: false });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a step that hangs is stopped at its limit together with the child it started', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'stand-step-'));
    try {
      // The parent starts a child that waits on a pipe for ever (the hang of I-328), prints its pid and waits too.
      const script = 'const c = require("node:child_process").spawn(process.execPath, ["-e", "process.stdin.resume()"], { stdio: ["pipe", "inherit", "inherit"] }); console.log(c.pid); setInterval(() => {}, 1000);';
      const started = Date.now();
      const r = await runStep(process.execPath, ['-e', script], { cwd: dir, env: { PATH: process.env.PATH ?? '' }, logFile: join(dir, 'hang.log'), limitMs: 1500, graceMs: 1000 });
      expect(r.timedOut).toBe(true);
      expect(r.code).not.toBe(0);
      expect(Date.now() - started).toBeLessThan(15_000);
      const childPid = Number(readFileSync(join(dir, 'hang.log'), 'utf8').trim());
      expect(childPid).toBeGreaterThan(0);
      expect(() => process.kill(childPid, 0)).toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);
});

describe('the network guard preloaded into the stand processes', () => {
  interface FakeSocket { destroyed: Error | null; destroy(e: Error): void }
  function load() {
    const calls: unknown[][] = [];
    const reports: { kind: string; host: string; port: string | null }[] = [];
    const lookups: string[] = [];
    const sent: unknown[][] = [];
    class Socket {
      destroyed: Error | null = null;
      connect(...args: unknown[]) {
        calls.push(args);
        return this;
      }
      destroy(e: Error) {
        this.destroyed = e;
      }
    }
    class Udp {
      send(...args: unknown[]) {
        sent.push(args);
      }
      connect(...args: unknown[]) {
        sent.push(args);
      }
    }
    const lookup = (host: string, cb: (e: Error | null, address?: string) => void) => {
      lookups.push(host);
      cb(null, '127.0.0.1');
    };
    const dns = { lookup, resolve4: lookup, promises: { lookup: (host: string) => (lookups.push(host), Promise.resolve({ address: '127.0.0.1' })) }, Resolver: class {} };
    const netModule = { Socket };
    const dgram = { Socket: Udp };
    const module = { exports: {} as { isLocal(h: unknown): boolean; install(n: unknown, d: unknown, g: unknown, r: (e: { kind: string; host: string; port: string | null }) => void): void } };
    const ticks: (() => void)[] = [];
    const fakeProcess = { env: { STAND_NET_GUARD_NO_INSTALL: '1' }, nextTick: (fn: () => void) => ticks.push(fn), pid: 1, stderr: { write: () => true } };
    // the text of the preload file, run with fakes: nothing of Node's network is touched
    new Function('module', 'require', 'process', NET_GUARD_SOURCE)(module, () => {
      throw new Error('the guard must not require anything when it is not installing');
    }, fakeProcess);
    module.exports.install(netModule, dns, dgram, (e) => reports.push(e));
    const flush = () => {
      for (const t of ticks.splice(0)) t();
    };
    return { isLocal: module.exports.isLocal, Socket, Udp, dns, calls, reports, lookups, sent, flush };
  }

  it('knows the loopback', () => {
    const g = load();
    for (const host of [undefined, null, '', 'localhost', 'LOCALHOST', '127.0.0.1', '127.1.2.3', '::1', '[::1]', '::ffff:127.0.0.1']) expect(g.isLocal(host), String(host)).toBe(true);
    for (const host of ['0.0.0.0', '10.0.0.3', '192.168.1.5', '203.0.113.7', 'bots.example.test', 'localhost.example.test', '127.0.0.1.example.test', '1127.0.0.1', '::', '2001:db8::1']) expect(g.isLocal(host), String(host)).toBe(false);
  });

  it('lets a local connection through in every form of the arguments', () => {
    const g = load();
    const s = new g.Socket();
    s.connect({ host: '127.0.0.1', port: 5432 });
    s.connect({ port: 6390 });
    s.connect([{ host: 'localhost', port: 8123 }, null]);
    s.connect(3002, '127.0.0.1');
    s.connect(3002);
    s.connect({ path: '/tmp/some.sock' });
    s.connect('/tmp/some.sock');
    expect(g.calls).toHaveLength(7);
    expect(g.reports).toEqual([]);
  });

  it('refuses a connection to another machine before the real connect, in every form of the arguments', () => {
    const g = load();
    const forms: unknown[][] = [[{ host: 'bots.example.test', port: 443 }], [[{ host: '203.0.113.7', port: 5432 }, null]], [443, 'storage.example.test'], ['443', '10.0.0.3'], [{ host: '0.0.0.0', port: 80 }]];
    for (const args of forms) {
      const s = new g.Socket() as unknown as FakeSocket & { connect(...a: unknown[]): unknown };
      expect(s.connect(...args)).toBe(s);
      g.flush();
      expect(s.destroyed?.message).toMatch(/stand-net-guard: refused/);
      expect((s.destroyed as (Error & { code?: string }) | null)?.code).toBe('ESTANDGUARD');
    }
    expect(g.calls).toEqual([]); // the real connect was never reached
    expect(g.reports.map((r) => `${r.kind} ${r.host}:${r.port}`)).toEqual(['connect bots.example.test:443', 'connect 203.0.113.7:5432', 'connect storage.example.test:443', 'connect 10.0.0.3:443', 'connect 0.0.0.0:80']);
  });

  it('refuses a name lookup and a UDP packet for another machine', async () => {
    const g = load();
    let error: Error | null = null;
    g.dns.lookup('bots.example.test', (e) => (error = e));
    g.dns.resolve4('bots.example.test', (e) => (error = e));
    g.flush();
    expect((error as Error | null)?.message).toMatch(/refused/);
    await expect(g.dns.promises.lookup('db.example.test')).rejects.toThrow(/refused/);
    g.dns.lookup('localhost', () => undefined);
    await g.dns.promises.lookup('localhost');
    expect(g.lookups).toEqual(['localhost', 'localhost']);
    const udp = new g.Udp();
    expect(() => udp.send(Buffer.from('x'), 53, '203.0.113.7')).toThrow(/refused/);
    expect(() => udp.connect(53, '203.0.113.7')).toThrow(/refused/);
    udp.send(Buffer.from('x'), 53, '127.0.0.1');
    expect(g.sent).toHaveLength(1);
    expect(g.reports.map((r) => r.kind)).toEqual(['dns lookup', 'dns resolve4', 'dns lookup', 'udp send', 'udp connect']);
  });
});

describe('the viewing copy and the throwaway user', () => {
  const ok = { host: '127.0.0.1', port: 5432, database: 'parity_view_2026_11_25' };
  const env = { host: '127.0.0.1', port: 5432, user: 'erp', password: 'pw' };

  it('accepts a local host, the port 5432 and a database parity_view_*', () => {
    expect(() => assertViewCopy(ok)).not.toThrow();
    expect(() => assertViewCopy({ ...ok, host: 'localhost' })).not.toThrow();
  });

  it('refuses another host, every other port and every other database', () => {
    expect(() => assertViewCopy({ ...ok, host: '10.0.0.5' })).toThrow(/not local/);
    for (const port of [...TUNNEL_PORTS, 5433]) expect(() => assertViewCopy({ ...ok, port })).toThrow(/port/);
    for (const database of ['parity_2026_11_25', 'parity_work_2026_11_25', 'erp', 'zero_sandbox', 'postgres', 'royalty_local_aux', 'parity_view_', 'xparity_view_1', 'parity_view_1; DROP']) expect(() => assertViewCopy({ ...ok, database }), database).toThrow(/parity_view_\*/);
  });

  it('a build or a loader touches the viewing copy only when it is asked for by kind, and never the other copy', () => {
    expect(buildTargets(env, 'parity_view_2026_11_25', 'view').work.database).toBe('parity_view_2026_11_25');
    expect(() => buildTargets(env, 'parity_view_2026_11_25')).toThrow(/parity_work_\*/);
    expect(() => buildTargets(env, 'parity_work_2026_11_25', 'view')).toThrow(/parity_view_\*/);
    expect(() => buildTargets(env, 'parity_2026_11_25', 'view')).toThrow(/parity_view_\*/);
    expect(() => buildTargets({ ...env, port: 15432 }, 'parity_view_2026_11_25', 'view')).toThrow(/port/);
    const erp = { ...env, database: 'erp' };
    expect(loaderTargets(erp, 'parity_view_2026_11_25', 'view').work.database).toBe('parity_view_2026_11_25');
    expect(() => loaderTargets(erp, 'parity_view_2026_11_25')).toThrow(/parity_work_\*/);
    expect(() => loaderTargets(erp, 'parity_work_2026_11_25', 'view')).toThrow(/parity_view_\*/);
  });

  it('hashes a password in the stored form of zero-erp: salt:hash, scrypt over the salt text, 64 bytes', () => {
    const stored = zeroPasswordHash('a password', '00112233445566778899aabbccddeeff');
    const [salt, hash] = stored.split(':');
    expect(salt).toBe('00112233445566778899aabbccddeeff');
    expect(hash).toBe(scryptSync('a password', '00112233445566778899aabbccddeeff', 64).toString('hex'));
    expect(hash).toHaveLength(128);
    const random = zeroPasswordHash('a password');
    expect(random).toMatch(/^[0-9a-f]{32}:[0-9a-f]{128}$/);
    expect(random).not.toBe(zeroPasswordHash('a password'));
  });
});
