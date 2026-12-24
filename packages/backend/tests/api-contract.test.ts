import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { join } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import ExcelJS from 'exceljs';
import { randomBytes, randomUUID } from 'node:crypto';
import { createApp } from '../src/api/app';
import { createServerApp } from '../src/api/server-app';
import { API_OPERATIONS, isOrgOperation, needsOperator, operationKey, RELABEL_OPERATIONS, type ApiOperation } from '../src/api/operations';
import { readsWithToken } from '../src/api/openapi';
import { buildOpenApiDocument } from '../src/api/openapi';
import { createAuthService } from '../src/auth/service';
import { createOrgFacades } from '../src/orgs/facades';
import { createOrgsService } from '../src/orgs/service';
import { newFacade, tmpPath, TMP, writeBelieve } from './helpers/fixtures';
import { MANAGER_ANSWER } from './helpers/manager-answers';
import { testStack } from './helpers/test-sources';
import { todayIso } from '../src/shared/dates';

// The API contract (operations list, response schemas, OpenAPI document) must match the real routes and the real
// responses. The scenario below calls every operation of the list once and parses its response with its schema.

const I1 = 'QZTST2600001';
const I2 = 'QZTST2600002';
const I3 = 'QZTST2600003';
const UPC = '1234567890123';

interface RouteLayer {
  route?: { path: string; methods: Record<string, boolean> };
  handle?: { stack?: RouteLayer[] };
}

/** All `METHOD /path` pairs of the Express routers mounted under /api/v1. */
function expressRoutes(app: Express): string[] {
  const out: string[] = [];
  const walk = (stack: RouteLayer[]) => {
    for (const layer of stack) {
      if (layer.route) {
        for (const m of Object.keys(layer.route.methods)) out.push(`${m.toUpperCase()} ${layer.route.path}`);
      } else if (layer.handle?.stack) walk(layer.handle.stack);
    }
  };
  walk((app as unknown as { router: { stack: RouteLayer[] } }).router.stack);
  return out;
}

/** The `erp_session=…` pair of a login's `Set-Cookie`. */
export function sessionCookieOf(res: { headers: Record<string, unknown> }): string {
  const set = res.headers['set-cookie'] as string[] | undefined;
  const pair = set?.find((c) => c.startsWith('erp_session='))?.split(';')[0];
  if (!pair) throw new Error('no session cookie');
  return pair;
}

type Access = ApiOperation['access'];

/**
 * The contract in one mode (D-170). `off`: `createApp(f)` (one organization + the system router), `/orgs*` with
 * `X-System-Key`. `on`: `createServerApp` over every organization, a user of the organization signs in, `/orgs*` under
 * the system administrator's session; the audit operator is the login of the session.
 */
function contractSuite(mode: 'off' | 'on') {
describe(`API contract (AUTH_MODE=${mode})`, () => {
  let app: Express;
  let orgId = '';
  const covered = new Set<string>();
  const SYSTEM_KEY = randomBytes(24).toString('hex');
  const SECRET = randomBytes(32).toString('hex');
  const PASSWORD = randomBytes(12).toString('hex');
  const suffix = randomUUID().slice(0, 8);
  const ORG_LOGIN = `contract-a-${suffix}`;
  const SYS_LOGIN = `contract-sys-${suffix}`;
  const cookies: Partial<Record<'org' | 'system', string>> = {};
  let orgs: ReturnType<typeof createOrgFacades>;
  /** The operator the audit records: the header in `off`, the session's login in `on`. */
  const operatorOf = (access: Access) => (mode === 'off' ? OPERATOR : access === 'system' ? SYS_LOGIN : ORG_LOGIN);
  const ORG_OPERATOR = mode === 'off' ? 'contract-test' : ORG_LOGIN;

  /** A supertest request with the credentials of `access`. */
  function authed<T extends request.Test>(t: T, access: Access): T {
    if (access === 'public') return t;
    if (mode === 'off') return (access === 'system' ? t.set('X-System-Key', SYSTEM_KEY) : t) as T;
    const cookie = cookies[access === 'system' ? 'system' : 'org'];
    return (cookie ? t.set('Cookie', cookie) : t) as T;
  }
  /** Requests of the organization (the reads and refusals of the scenario). */
  const R = {
    get: (url: string) => authed(request(app).get(url), 'org'),
    post: (url: string) => authed(request(app).post(url), 'org'),
    patch: (url: string) => authed(request(app).patch(url), 'org'),
  };

  beforeAll(async () => {
    const f = await newFacade();
    orgId = f.orgId;
    const stack = await testStack();
    const dataDir = join(TMP, `contract-${mode}-${suffix}`);
    mkdirSync(dataDir, { recursive: true });
    orgs = createOrgFacades({
      stores: { db: stack.db, pool: stack.pg.pool, columnar: stack.columnar },
      dataDir,
      payoutThresholdCents: 0,
    });
    if (mode === 'off') {
      app = createApp(f, { tmpDir: join(TMP, 'contract-uploads'), auth: { systemKey: SYSTEM_KEY }, orgs });
      return;
    }
    await stack.reset(); // the facades of the server read the sources directly (not through the reset-on-use proxy)
    const auth = createAuthService(stack.db);
    await auth.createUser({ login: ORG_LOGIN, password: PASSWORD, orgId, role: 'org_admin', createdBy: 'tests' });
    await auth.createUser({ login: SYS_LOGIN, password: PASSWORD, system: true, createdBy: 'tests' });
    app = createServerApp({
      orgs,
      auth: { service: auth, config: { mode: 'on', secret: SECRET, systemKey: SYSTEM_KEY } },
    });
    for (const [kind, login] of [['org', ORG_LOGIN], ['system', SYS_LOGIN]] as const) {
      const res = await request(app).post('/api/v1/auth/login').send({ login, password: PASSWORD }).expect(200);
      cookies[kind] = sessionCookieOf(res);
    }
  });

  /** Cents as the dollars string the API takes (no money arithmetic: string slicing). */
const centsText = (cents: number) => {
  const s = String(cents).padStart(3, '0');
  return `${s.slice(0, -2)}.${s.slice(-2)}`;
};
const OPERATOR = 'contract-test';
  let auditRows = 0;
  /** Every successful write leaves exactly one audit row, newest first, with the route template (R5, D-140). */
  async function expectOneAuditRow(
    method: string,
    template: string,
    params?: Record<string, string>,
    /** The label the row must carry (D-169); undefined = not checked. */
    labelId?: string | null,
    operator: string = ORG_OPERATOR,
  ) {
    const res = await R.get('/api/v1/audit').query({ limit: '500' }).expect(200);
    const items = res.body.items as {
      operator: string;
      method: string;
      route: string;
      entityIds: string[];
      labelId: string | null;
    }[];
    expect(items.length, `audit rows after ${method} ${template}`).toBe(auditRows + 1);
    auditRows = items.length;
    expect(items[0]).toMatchObject({ operator, method: method.toUpperCase(), route: template });
    for (const id of Object.values(params ?? {})) expect(items[0]?.entityIds).toContain(id);
    if (labelId !== undefined) expect(items[0]?.labelId, `audit label of ${method} ${template}`).toBe(labelId);
  }

  /** Calls an operation by its template path and checks status and response body against the contract. */
  async function call(
    method: 'get' | 'post' | 'patch',
    template: string,
    o: {
      params?: Record<string, string>;
      query?: Record<string, string>;
      body?: unknown;
      file?: { path: string; fileName: string };
      /** The label the audit row of a write must carry (D-169); undefined = not checked. */
      labelId?: string | null;
    } = {},
  ) {
    const op = API_OPERATIONS.find((x) => x.method === method && x.path === template);
    if (!op) throw new Error(`Operation ${method} ${template} is not in the contract`);
    const url =
      '/api/v1' +
      template.replace(/:([A-Za-z]+)/g, (_m, n: string) => encodeURIComponent(o.params?.[n] ?? ''));
    let req = authed(request(app)[method](url), op.access);
    if (needsOperator(op)) req = req.set('X-Operator', OPERATOR);
    if (o.query) req = req.query(o.query);
    if (o.file) req = req.attach('file', o.file.path, o.file.fileName);
    else if (o.body !== undefined) req = req.send(o.body as object);
    const res = await req;
    // a preview (`dryRun` not 0, D-172) answers 200 and leaves no audit row
    // D-173: an operation with a csv form answers text/csv for format=csv (UTF-8 with BOM, quoted fields)
    if (op.csv && o.query?.format === 'csv') {
      expect(res.status, `${operationKey(op)} csv -> ${res.text}`).toBe(200);
      expect(res.headers['content-type']).toMatch(/^text\/csv; charset=utf-8/);
      expect(res.headers['content-disposition']).toMatch(/^attachment; filename="[^"]+\.csv"/);
      expect(res.text.startsWith('\uFEFF"')).toBe(true);
      covered.add(operationKey(op));
      return { text: res.text, contentDisposition: res.headers['content-disposition'] } as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
    }
    const isPreview = !!op.preview && o.query?.dryRun !== '0';
    expect(res.status, `${operationKey(op)} -> ${JSON.stringify(res.body)}`).toBe(isPreview ? 200 : (op.status ?? 200));
    const parsed = op.response.safeParse(res.body);
    expect(
      parsed.success ? null : parsed.error.issues,
      `${operationKey(op)} response does not fit its schema`,
    ).toBeNull();
    covered.add(operationKey(op));
    // the writes of the organization leave a row in its audit; a system write in the audit of its target
    // organization (here: the users of this one); the own password of a member in the session's one (D-171); login
    // and logout none
    if (isPreview) {
      const after = await R.get('/api/v1/audit').query({ limit: '500' }).expect(200);
      expect((after.body.items as unknown[]).length, `a preview of ${operationKey(op)} leaves no audit row`).toBe(auditRows);
    } else if (needsOperator(op) && (op.access === 'org' || o.params?.id === orgId || (op.access === 'user' && mode === 'on')))
      await expectOneAuditRow(method, template, o.params, o.labelId, operatorOf(op.access));
    return res.body as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  }

  it('every operation answers with a body that fits its schema', async () => {
    await call('get', '/health');

    // the login and the organizations (D-170)
    const me = await call('get', '/auth/me');
    if (mode === 'off') expect(me).toMatchObject({ authMode: 'off', user: null, org: { id: orgId }, role: 'local', allLabels: true });
    else
      expect(me).toMatchObject({
        authMode: 'on',
        user: { login: ORG_LOGIN, isSystemAdmin: false },
        org: { id: orgId },
        role: 'org_admin',
        allLabels: true,
        memberships: [{ orgId, role: 'org_admin' }],
      });
    const userLogin = `contract-u-${suffix}`;
    const createdUser = await call('post', '/orgs/:id/users', {
      params: { id: orgId },
      body: { login: userLogin.toUpperCase(), password: PASSWORD, role: 'org_admin' },
    });
    expect(createdUser).toMatchObject({ login: userLogin, role: 'org_admin', labelIds: [], active: true, disabled: false });
    const signedIn = await call('post', '/auth/login', { body: { login: userLogin, password: PASSWORD } });
    expect(signedIn.user).toMatchObject({ id: createdUser.id, login: userLogin });
    await call('post', '/auth/logout');
    // a manager needs own labels: none, a sublabel, a label of no organization are refused (D-171)
    const refusedMember = (labelIds: string[]) =>
      authed(request(app).post(`/api/v1/orgs/${orgId}/users`), 'system')
        .set('X-Operator', OPERATOR)
        .send({ login: `contract-x-${suffix}`, password: PASSWORD, role: 'label_manager', labelIds });
    expect((await refusedMember([])).body.error?.code).toBe('validation_error');
    expect((await refusedMember([randomUUID()])).body.error?.code).toBe('not_found');
    if (mode === 'on') {
      // several memberships: the login asks to choose (D-171)
      const multi = `contract-m-${suffix}`;
      const second = await createOrgsService((await testStack()).db).createOrganization({
        name: `Contract Multi ${suffix}`,
        createdBy: 'tests',
      });
      const svc = createAuthService((await testStack()).db);
      await svc.createUser({ login: multi, password: PASSWORD, orgId, role: 'org_admin', createdBy: 'tests' });
      await svc.addMembership({ login: multi, orgId: second.id, role: 'org_admin', labelIds: [], createdBy: 'tests' });
      const choose = await request(app).post('/api/v1/auth/login').send({ login: multi, password: PASSWORD }).expect(409);
      expect(choose.body.error).toMatchObject({ code: 'org_choice_required', details: { orgs: expect.any(Array) } });
      expect((choose.body.error.details.orgs as unknown[]).length).toBe(2);
      // the own password (the same one again: the scenario signs in with it later); the other sessions end
      const otherSession = sessionCookieOf(
        await request(app).post('/api/v1/auth/login').send({ login: ORG_LOGIN, password: PASSWORD }).expect(200),
      );
      await call('post', '/auth/password', { body: { current: PASSWORD, next: PASSWORD } });
      await request(app).get('/api/v1/auth/me').set('Cookie', otherSession).expect(401);
      await request(app).get('/api/v1/auth/me').set('Cookie', cookies.org as string).expect(200);
    } else {
      // AUTH_MODE=off has no user whose password could change: 401, the operation is covered by the `on` block
      await authed(request(app).post('/api/v1/auth/password'), 'user')
        .set('X-Operator', OPERATOR)
        .send({ current: PASSWORD, next: PASSWORD })
        .expect(401);
      covered.add('POST /auth/password');
    }
    const newOrg = await call('post', '/orgs', { body: { name: `Contract Org ${mode} ${suffix}` } });
    // a system write is recorded in the audit of its target organization, without the name
    const [orgRow] = await (await orgs.get(newOrg.id as string)).facade.recentActions(5);
    expect(orgRow).toMatchObject({ method: 'POST', route: '/orgs', operator: operatorOf('system'), entityIds: [newOrg.id] });
    expect(JSON.stringify(orgRow)).not.toContain('Contract Org');
    const orgList = await call('get', '/orgs');
    const mine = (orgList as unknown as { id: string; counts: { labels: number; users: number } }[]).find((o) => o.id === orgId);
    expect(mine?.counts.labels).toBeGreaterThanOrEqual(2);
    expect(mine?.counts.users).toBeGreaterThanOrEqual(1); // the active members
    const fresh = await call('get', '/orgs/:id', { params: { id: newOrg.id } });
    expect(fresh.counts).toEqual({ labels: 0, files: 0, statements: 0, owners: 0, users: 0 });
    const users = await call('get', '/orgs/:id/users', { params: { id: orgId } });
    expect((users as unknown as { login: string }[]).map((u) => u.login)).toContain(userLogin);
    expect(JSON.stringify(users)).not.toMatch(/scrypt|passwordHash/);

    // D-171: the members of the organization by its administrator, the system's members and users, support grants
    const memberUser = await call('post', '/users', { body: { login: `contract-mb-${suffix}`, password: PASSWORD, role: 'org_admin' } });
    expect(memberUser).toMatchObject({ login: `contract-mb-${suffix}`, role: 'org_admin', active: true });
    expect(((await call('get', '/users')) as unknown as { id: string }[]).map((u) => u.id)).toContain(memberUser.id);
    await call('patch', '/users/:id', { params: { id: memberUser.id }, body: { active: true } });
    await call('post', '/users/:id/password', { params: { id: memberUser.id }, body: { password: PASSWORD } });
    const elsewhere = await createOrgsService((await testStack()).db).createOrganization({ name: `Contract Else ${mode} ${suffix}`, createdBy: 'tests' });
    const outsider = await createAuthService((await testStack()).db).createUser({
      login: `contract-o-${mode}-${suffix}`,
      password: PASSWORD,
      orgId: elsewhere.id,
      role: 'org_admin',
      createdBy: 'tests',
    });
    const added = await call('post', '/orgs/:id/members', { params: { id: orgId }, body: { login: outsider.login, role: 'org_admin' } });
    expect(added).toMatchObject({ id: outsider.id, role: 'org_admin', active: true });
    const suspended = await call('patch', '/orgs/:id/users/:userId', { params: { id: orgId, userId: outsider.id }, body: { active: false } });
    expect(suspended.active).toBe(false);
    const everyone = (await call('get', '/system/users')) as unknown as { id: string; memberships: { orgId: string }[] }[];
    expect(everyone.find((u) => u.id === outsider.id)?.memberships.map((m) => m.orgId).sort()).toEqual([orgId, elsewhere.id].sort());
    expect(JSON.stringify(everyone)).not.toMatch(/scrypt|passwordHash/);
    expect((await call('patch', '/system/users/:id', { params: { id: outsider.id }, body: { disabled: false } })).disabled).toBe(false);
    await call('post', '/system/users/:id/password', { params: { id: outsider.id }, body: { password: PASSWORD } });
    if (mode === 'off') await createAuthService((await testStack()).db).createUser({ login: SYS_LOGIN, password: PASSWORD, system: true, createdBy: 'tests' });
    const grant = await call('post', '/support', { body: { login: SYS_LOGIN, write: true } });
    expect(grant).toMatchObject({ login: SYS_LOGIN, write: true, active: true });
    if (mode === 'on') {
      const entered = await call('post', '/orgs/:id/support/enter', { params: { id: orgId } });
      expect(entered).toMatchObject({ role: 'support', org: { id: orgId }, support: { orgId, write: true } });
      const asSupport = (path: string) => request(app).get(`/api/v1${path}`).set('Cookie', cookies.system as string).set('X-Org', orgId);
      await asSupport('/owners').expect(200);
      expect((await asSupport('/users')).body.error?.code).toBe('forbidden');
    } else {
      // the system key has no user to grant to: never support (the operation is covered by the `on` block)
      const refusedEnter = await authed(request(app).post(`/api/v1/orgs/${orgId}/support/enter`), 'system').set('X-Operator', OPERATOR);
      expect([refusedEnter.status, refusedEnter.body.error?.code]).toEqual([403, 'support_required']);
      covered.add('POST /orgs/:id/support/enter');
    }
    expect(((await call('get', '/support')) as unknown as { id: string }[]).map((g) => g.id)).toContain(grant.id);
    expect((await call('post', '/support/:id/revoke', { params: { id: grant.id } })).active).toBe(false);
    if (mode === 'on') {
      const after = await request(app).get('/api/v1/owners').set('Cookie', cookies.system as string).set('X-Org', orgId);
      expect([after.status, after.body.error?.code]).toEqual([403, 'support_required']);
    }

    // module 1
    const owner = await call('post', '/owners', { body: { name: 'Ivan Synthetic', kind: 'person' } });
    const other = await call('post', '/owners', { body: { name: 'Petr Synthetic', kind: 'person' } });
    await call('get', '/owners');
    const a1 = await call('post', '/artists', { body: { pseudonym: 'Synth One', ownerId: owner.id } });
    const a2 = await call('post', '/artists', { body: { pseudonym: 'Synth Two' } });
    await call('post', '/artists/:id/owner', { params: { id: a2.id }, body: { ownerId: other.id } });
    await call('get', '/artists');
    await call('get', '/artists/duplicates');
    await call('get', '/search', { query: { q: 'synth', kinds: 'owners,artists' } });
    await call('get', '/artists/:id', { params: { id: a1.id } });
    const card = await call('get', '/artists/:id', { params: { id: a1.id } });
    expect([card.artist.id, card.owner?.id]).toEqual([a1.id, owner.id]);
    await call('get', '/artists/:id/balance', { params: { id: a1.id }, query: { from: '2026-07', to: '2026-07' } });
    const balances = await call('get', '/artists/balances', { query: { ids: `${a1.id},${a2.id}` } });
    expect(balances.items.map((i: { artistId: string }) => i.artistId).sort()).toEqual([a1.id, a2.id].sort());
    // D-336: the pseudonyms page by page, then the master money of the page (scope artists, grain artist)
    const artistPage = await call('get', '/artists/catalog', { query: { q: 'synth', sort: 'owner', dir: 'asc', limit: '100', offset: '0' } });
    expect((artistPage.items as { id: string }[]).map((a) => a.id).sort()).toEqual([a1.id, a2.id].sort());
    expect(artistPage).toMatchObject({ total: 2, limit: 100, offset: 0 });
    await call('post', '/money/master/query', { body: { scope: { kind: 'artists', ids: [a1.id, a2.id] }, grain: 'artist', period: { from: '2026-07' } } });
    const t1 = await call('post', '/tracks', { body: { title: 'Track One', isrc: I1, upc: UPC } });
    await call('post', '/tracks', { body: { title: 'Track Two', isrc: I2, upc: UPC } });
    await call('post', '/tracks', { body: { title: 'Track Three', isrc: I3, upc: UPC } });
    await call('patch', '/tracks/:id', { params: { id: t1.id }, body: { isrc: I1, upc: UPC } });
    await call('get', '/tracks');
    const noted = await call('patch', '/tracks/:id', {
      params: { id: t1.id },
      body: { note: 'check the rights' },
    });
    expect(noted.note).toBe('check the rights');
    const assumption = await call('post', '/documents', {
      body: { kind: 'assumption', title: 'Council decision', requiresApproval: false },
    });

    const contractDoc = await call('post', '/documents', {
      body: { kind: 'contract', title: 'Contract', ownerId: owner.id, requiresApproval: true },
    });
    await call('post', '/documents/:id/attach', {
      params: { id: contractDoc.id },
      body: { fileRef: 'dummy://c.pdf' },
    });
    await call('post', '/documents/:id/approve', { params: { id: contractDoc.id }, body: {} });
    const contract = await call('post', '/contracts', {
      body: { ownerId: owner.id, documentId: contractDoc.id, artistIds: [a1.id] },
    });
    // the admission (D-176): the threshold of the contract, a payee, a hold, an answer, the list, the rollbacks
    expect((await call('patch', '/contracts/:id', { params: { id: contract.id }, body: { payoutThresholdCents: 100 } })).payoutThresholdCents).toBe(100);
    // the rows of `other` (deactivated at once): the organization uses the admission from here on; the owner keeps an active payee
    const payee = await call('post', '/settlements/payees', { body: { ownerId: other.id, channel: 'tipalti', payeeRef: '1', basis: 'contract', validFrom: '2026-01-01' } });
    const hold = await call('post', '/settlements/holds', { body: { ownerId: owner.id, artistId: a1.id, kind: 'question', reason: 'contract', since: '2026-01-01' } });
    // D-362: an answer «pay» names its pseudonym
    const otherArtist = await call('post', '/artists', { body: { pseudonym: 'Synth Other', ownerId: other.id } });
    const answer = await call('post', '/settlements/answers', { body: { ownerId: other.id, artistId: otherArtist.id, due: '1.00', decision: 'pay', why: 'contract', answeredBy: 'contract' } });
    const admission = await call('get', '/settlements/admission', { query: { ownerId: other.id, active: 'false' } });
    expect([admission.active, admission.payees.length, admission.holds.length, admission.answers.length]).toEqual([true, 1, 0, 1]);
    expect((await call('post', '/settlements/holds/:id/release', { params: { id: hold.id }, body: { reason: 'contract' } })).status).toBe('released');
    expect((await call('post', '/settlements/answers/:id/deactivate', { params: { id: answer.id }, body: { reason: 'contract' } })).active).toBe(false);
    expect((await call('post', '/settlements/payees/:id/deactivate', { params: { id: payee.id }, body: { reason: 'contract' } })).active).toBe(false);
    await call('post', '/settlements/payees', { body: { ownerId: owner.id, channel: 'easystaff', basis: 'contract', validFrom: '2026-01-01' } });
    const appendix = await call('post', '/documents', {
      body: { kind: 'appendix', title: 'Appendix', fileRef: 'dummy://a.pdf', requiresApproval: false },
    });
    const buyoutDoc = await call('post', '/documents', {
      body: { kind: 'buyout', title: 'Buyout', fileRef: 'dummy://b.pdf', requiresApproval: false },
    });
    await call('get', '/documents', { query: { ownerId: owner.id } });
    const filtered = await call('get', '/documents', {
      query: { status: 'not_attached', kind: 'buyout', q: 'buy', limit: '5' },
    });
    expect(filtered).toEqual({ total: 0, limit: 5, offset: 0, items: [] }); // `limit` gives a page (D-177)

    // splits
    await call('post', '/splits', {
      body: {
        isrc: I1,
        validFrom: '2026-01-01',
        shares: [{ artistId: a1.id, percent: '50' }],
        documentId: appendix.id,
      },
    });
    await call('post', '/splits/change', {
      body: {
        isrc: I1,
        from: '2026-09-01',
        shares: [{ artistId: a1.id, percent: '40' }],
        documentId: appendix.id,
      },
    });
    const unconfirmed = await call('post', '/splits', {
      body: { isrc: I2, validFrom: '2026-01-01', shares: [{ artistId: a1.id, percent: '10' }] },
    });
    await call('post', '/splits/:id/confirm', {
      params: { id: unconfirmed.id },
      body: { documentId: appendix.id },
    });
    // D-322: a buyout is a deal of the registry (POST /splits/buyout is gone): a1 sells the whole share on I2 from June
    const deal = await call('post', '/buyouts', {
      body: { ownerId: owner.id, documentId: buyoutDoc.id, note: 'contract', items: [{ isrc: I2, artistId: a1.id, buyoutDate: '2026-06-15' }] },
    });
    expect(deal.items.map((i: Record<string, unknown>) => [i.isrc, i.artistId, i.buyoutDate, i.startDate, i.boughtPoints, i.splitPercent, i.state])).toEqual([
      [I2, a1.id, '2026-06-15', '2026-06-15', null, '10', 'active'],
    ]);
    expect([deal.state, deal.warnings]).toEqual(['active', []]);
    // the split reads (section C: the version is not cut): the row of a1 shows the effective 0 with its signed share and the mark
    const marked = (await call('get', '/splits', { query: { isrc: I2 } })).items as { id: string; validFrom: string; shares: Record<string, unknown>[] }[];
    expect(marked.map((x) => [x.id, x.validFrom])).toEqual([[unconfirmed.id, '2026-01-01']]);
    expect(marked[0]?.shares[0]).toMatchObject({ artistId: a1.id, percent: '0', buyout: { dealId: deal.id, signedPercent: '10', startDate: '2026-06-15', state: 'active' } });
    // a second deal without a document («ждёт договора»): an item from the start whose seller has no row (a warning), then the cancels
    const waiting = await call('post', '/buyouts', { body: { ownerId: other.id } });
    expect([waiting.state, waiting.items]).toEqual(['waiting_document', []]);
    const addedItems = await call('post', '/buyouts/:id/items', {
      params: { id: waiting.id },
      body: { items: [{ isrc: I1, artistId: a2.id, buyoutDate: '2026-03-01', startDate: '1970-01-01', boughtPoints: '5' }] },
    });
    expect(addedItems.warnings).toEqual([{ code: 'seller_not_in_split', isrc: I1, artistId: a2.id }]);
    expect(addedItems.items[0]).toMatchObject({ state: 'seller_not_in_split', boughtPoints: '5', startDate: '1970-01-01' });
    expect((await call('patch', '/buyouts/:id', { params: { id: waiting.id }, body: { note: 'checked' } })).note).toBe('checked');
    const listed = await call('get', '/buyouts', { query: { ownerId: other.id } });
    expect(listed.items.map((d: Record<string, unknown>) => [d.id, d.activeItemCount, d.isrcs])).toEqual([[waiting.id, 1, [I1]]]);
    expect((await call('post', '/buyouts/items/:id/cancel', { params: { id: addedItems.items[0].id }, body: { reason: 'wrong pair' } })).items[0].state).toBe('cancelled');
    expect((await call('post', '/buyouts/:id/cancel', { params: { id: waiting.id }, body: { reason: 'no deal' } })).state).toBe('cancelled');
    await call('get', '/splits', { query: { isrc: I1 } });
    await call('get', '/splits', { query: { status: 'unconfirmed', limit: '1', offset: '0' } });
    await call('post', '/splits', {
      body: {
        isrc: I3,
        validFrom: '2026-01-15',
        shares: [{ artistId: a1.id, percent: '20', documentId: assumption.id }],
      },
    });

    // labels
    const own = await call('post', '/labels', { body: { name: 'Own Synthetic' } });
    // D-232: the sublabel rule model removed (a sublabel label, POST /labels/:id/rules and its close, the rules of the list)
    await call('post', '/labels/:id/aliases', { params: { id: own.id }, body: { alias: 'Sub Imprint' } });
    const labelList = await call('get', '/labels');
    // D-168: a Believe account under an own label; the seeded 0to8 is the label of every operation below
    const zero = (labelList as unknown as { id: string; name: string }[]).find((l) => l.name === '0to8') as { id: string };
    // D-169: a document under a label; PATCH sets and clears it; the list under a label adds those without a label
    const labelled = await call('post', '/documents', {
      body: { kind: 'other', title: 'Labelled', requiresApproval: false, labelId: zero.id },
      labelId: zero.id,
    });
    expect(labelled.labelId).toBe(zero.id);
    const moved = await call('patch', '/documents/:id', { params: { id: labelled.id }, body: { labelId: own.id }, labelId: own.id });
    expect(moved.labelId).toBe(own.id);
    expect((await call('get', '/documents', { query: { label: zero.id } })).map((d: { id: string }) => d.id)).toEqual(
      expect.arrayContaining([contractDoc.id]),
    );
    expect((await call('get', '/documents', { query: { label: zero.id } })).map((d: { id: string }) => d.id)).not.toContain(labelled.id);
    const cleared = await call('patch', '/documents/:id', { params: { id: labelled.id }, body: { labelId: null }, labelId: null });
    expect(cleared.labelId).toBeNull();
    // D-232: the sublabel rule model removed (a document under a sublabel label was label_not_own)
    // (1052428 → 0to8 and 1055956 → Echo8 are registered by newFacade, D-169)
    const withAccount = await call('post', '/labels/:id/accounts', { params: { id: own.id }, body: { account: '2799001' } });
    expect(withAccount.accounts).toEqual(['2799001']);
    const withoutAccount = await call('post', '/labels/:id/accounts/:account/remove', {
      params: { id: own.id, account: '2799001' },
    });
    expect(withoutAccount.accounts).toEqual([]);
    // D-425: the books of a label: a new book with a cabinet, renamed, the cabinet detached and attached again
    expect(own.books).toMatchObject([{ labelId: own.id, name: own.name, isMain: true, cabinets: [] }]);
    const withBook = await call('post', '/labels/:id/books', { params: { id: own.id }, body: { name: 'Contract book', cabinets: ['2799003'] } });
    expect(withBook.books.map((b: { name: string; isMain: boolean; cabinets: string[] }) => [b.name, b.isMain, b.cabinets])).toEqual([[own.name, true, []], ['Contract book', false, ['2799003']]]);
    expect(withBook.accounts).toEqual(['2799003']);
    const contractBook = withBook.books[1].id as string;
    expect((await call('patch', '/labels/books/:id', { params: { id: contractBook }, body: { name: 'Contract book 2' } })).books[1].name).toBe('Contract book 2');
    expect((await call('post', '/labels/books/:id/cabinets/:account/remove', { params: { id: contractBook, account: '2799003' } })).books[1].cabinets).toEqual([]);
    expect((await call('post', '/labels/books/:id/cabinets', { params: { id: contractBook }, body: { account: '2799003' } })).books[1].cabinets).toEqual(['2799003']);
    // a label of several books: a write names its book, a read may
    const noBook = await R.post('/api/v1/settlements/cuts').set('X-Operator', OPERATOR).send({ labelId: own.id, name: 'Contract cut', cutDate: '2026-08-15' });
    expect([noBook.status, noBook.body.error.code]).toEqual([400, 'book_required']);
    const foreign = await R.get(`/api/v1/owners/payables?label=${zero.id}&book=${contractBook}`);
    expect([foreign.status, foreign.body.error.code]).toEqual([400, 'book_not_of_label']);
    expect((await R.get('/api/v1/owners/payables?book=nope')).status).toBe(404);

    // participations
    const part = await call('post', '/participations', {
      body: {
        isrc: I1,
        artistId: a2.id,
        percent: '5',
        base: 'net',
        fundedFrom: 'top',
        validFrom: '2026-03-20',
        documentId: appendix.id,
      },
    });
    expect(part.validFrom).toBe('2026-03-01');
    const plist = await call('get', '/participations', { query: { isrc: I1 } });
    expect(plist.total).toBe(1);
    const ppage = await call('get', '/participations', { query: { limit: '1', offset: '1' } });
    expect(ppage.items).toEqual([]);
    // D-285: the search (the ISRC, the title, the pseudonym) and the document filter of P16
    expect((await call('get', '/participations', { query: { q: I1.slice(2, 9) } })).total).toBe(1);
    expect((await call('get', '/participations', { query: { q: a2.pseudonym.toUpperCase() } })).total).toBe(1);
    expect((await call('get', '/participations', { query: { q: 'no such participation' } })).total).toBe(0);
    const partDoc = plist.items[0]?.documentStatus === 'approved' ? 'approved' : plist.items[0]?.documentStatus === 'missing' ? 'none' : 'unconfirmed';
    expect((await call('get', '/participations', { query: { document: partDoc } })).total).toBe(1);
    expect((await call('get', '/participations', { query: { document: partDoc === 'approved' ? 'none' : 'approved' } })).total).toBe(0);
    await call('post', '/participations/:id/close', {
      params: { id: part.id },
      body: { validTo: '2026-09-01' },
    });

    // sources and publishing: a file is loaded under the own label of its account (D-169)
    const refused = async (url: string, query: Record<string, string>, file: { path: string; fileName: string }) =>
      (await R.post(url).set('X-Operator', OPERATOR).query(query).attach('file', file.path, file.fileName))
        .body as { error: { code: string; details?: unknown } };
    const july = writeBelieve('2026-07', [
      { isrc: I1, upc: UPC, net: '300' },
      { isrc: I3, upc: UPC, net: '5' },
    ]);
    expect((await refused('/api/v1/sources/believe', {}, july)).error.code).toBe('label_required');
    // D-232: the sublabel rule model removed (a file under a sublabel label was label_not_own)
    const unregistered = writeBelieve('2026-07', [{ isrc: I1, upc: UPC, net: '1' }], { account: '2799002' });
    expect((await refused('/api/v1/sources/believe', { label: zero.id }, unregistered)).error).toMatchObject({
      code: 'account_unregistered',
      details: { account: '2799002' },
    });
    const echoFile = writeBelieve('2026-07', [{ isrc: I1, upc: UPC, net: '1' }], { account: '1055956' });
    const echoLabel = (labelList as unknown as { id: string; name: string }[]).find((l) => l.name === 'Echo8') as { id: string };
    expect((await refused('/api/v1/sources/believe', { label: zero.id }, echoFile)).error).toMatchObject({
      code: 'account_of_other_label',
      details: { account: '1055956', labelId: echoLabel.id, labelName: 'Echo8' },
    });
    const loaded = await call('post', '/sources/believe', { query: { label: zero.id }, file: july });
    expect([loaded.labelId, loaded.uploadedBy]).toEqual([zero.id, ORG_OPERATOR]);
    // an account with files is not removed
    const blocked = await R
      .post(`/api/v1/labels/${zero.id}/accounts/1052428/remove`)
      .set('X-Operator', OPERATOR);
    expect([blocked.status, blocked.body.error.code, blocked.body.error.details]).toEqual([
      409,
      'account_has_files',
      { account: '1052428', files: 1 },
    ]);
    await call('get', '/sources/files');
    const ofZero = await call('get', '/sources/files', { query: { label: zero.id } });
    expect(ofZero.believe.map((x: { id: string }) => x.id)).toEqual([loaded.id]);
    const ofEcho = await call('get', '/sources/files', { query: { label: echoLabel.id } });
    expect(ofEcho.believe).toEqual([]);
    await call('get', '/sources/lines', { query: { limit: '5' } });
    const echoLines = await call('get', '/sources/lines', { query: { limit: '5', label: echoLabel.id } });
    expect([echoLines.files, echoLines.items]).toEqual([[], []]);
    await call('get', '/sources/lines/facets');
    const zeroFacets = await call('get', '/sources/lines/facets', { query: { label: zero.id } });
    expect(zeroFacets.files.map((x: { id: string }) => x.id)).toEqual([loaded.id]);
    // D-234: the B17 upload and replacement of the old module are gone (publishing is v2 only)
    // publishing v2 (D-182): a report summary as a partition, the list, the removal
    const pubV2Book = new ExcelJS.Workbook();
    pubV2Book.addWorksheet('Songwriter Breakdown').addRows([
      ['SONG', 'GROSS', 'WITHHOLDING', 'TOTAL PAYABLE'],
      ['SONGWRITER: Writer Synthetic', 3, 1, 2],
      ['  Song', 3, 1, 2],
    ]);
    const pubV2Path = tmpPath('contract-pubv2.xlsx');
    await pubV2Book.xlsx.writeFile(pubV2Path);
    const pubV2Upload = { path: pubV2Path, fileName: '0to8_Q22026_Publishing_Statement.xlsx' };
    expect((await refused('/api/v1/publishing-v2/files', {}, pubV2Upload)).error.code).toBe('label_required');
    // D-312: the preview writes nothing and leaves no audit row; the load names the files it expects to replace
    expect((await refused('/api/v1/publishing-v2/files/preview', {}, pubV2Upload)).error.code).toBe('label_required');
    const auditBefore = (await call('get', '/audit', { query: { limit: '1' } }))[0]?.id;
    const pubV2Preview = await call('post', '/publishing-v2/files/preview', { query: { label: zero.id }, file: pubV2Upload });
    expect([pubV2Preview.payable, pubV2Preview.replaces, pubV2Preview.songwriters]).toEqual(['2', [], { total: 1, new: 1, unlinked: 1 }]);
    expect((await call('get', '/audit', { query: { limit: '1' } }))[0]?.id).toBe(auditBefore);
    expect(pubV2Preview.duplicateOf).toBeNull();
    const pubV2File = await call('post', '/publishing-v2/files', { query: { label: zero.id, expectReplaces: '' }, file: pubV2Upload });
    expect(pubV2File.payable).toBe('2');
    expect((await call('get', '/publishing-v2/files')).map((x: { id: string }) => x.id)).toContain(pubV2File.id);
    const pubV2Writers = await call('get', '/publishing-v2/songwriters', { query: { label: zero.id } });
    expect((await call('get', '/publishing-v2/songwriters/:id', { params: { id: pubV2Writers[0].id } })).songs.length).toBe(1);
    const pubV2Owner = await call('post', '/owners', { body: { name: 'Writer Synthetic Owner', kind: 'person' } });
    await call('post', '/publishing-v2/links', { body: { songwriterId: pubV2Writers[0].id, ownerId: pubV2Owner.id } });
    expect((await call('get', '/publishing-v2/links')).find((l: { songwriterId: string }) => l.songwriterId === pubV2Writers[0].id).link.ownerId).toBe(pubV2Owner.id);
    const pubV2Term = await call('post', '/publishing-v2/terms', { body: { ownerId: pubV2Owner.id, percent: '50', validFrom: '2026-01-01' } });
    expect(pubV2Term.percent).toBe('50');
    expect((await call('post', '/publishing-v2/terms/:id/cancel', { params: { id: pubV2Term.id }, body: { reason: 'contract check' } })).reopened).toBeNull();
    // the sublabels (D-217, D-218): the register, a batch of terms (preview, apply), the list, close, cancel, a document later
    const subl = await call('post', '/sublabels', { body: { name: 'Contract Sublabel Synth' } });
    expect((await call('patch', '/sublabels/:id', { params: { id: subl.id }, body: { name: 'Contract Sublabel Synth 2' } })).name).toBe('Contract Sublabel Synth 2');
    const termsBody = { percent: '50', validFrom: '2026-02-15', items: [{ isrc: I1 }, { isrc: 'QZTST2699999', percent: '25' }] };
    const termsPreview = await call('post', '/sublabels/:id/terms', { params: { id: subl.id }, body: termsBody });
    expect([termsPreview.applied, termsPreview.totals.new, termsPreview.rows[0].validFrom, termsPreview.rows[1].notInCatalog]).toEqual([false, 2, '2026-02-01', true]);
    const termsApplied = await call('post', '/sublabels/:id/terms', { params: { id: subl.id }, query: { dryRun: '0' }, body: termsBody });
    expect(termsApplied.termIds).toHaveLength(2);
    const subList = await call('get', '/sublabels');
    expect(subList.find((x: { id: string }) => x.id === subl.id)).toMatchObject({ withoutDocument: 2 });
    const subTerms = await call('get', '/sublabels/terms', { query: { sublabel: subl.id } });
    expect(subTerms.map((t: { isrc: string; title: string | null }) => [t.isrc, t.title])).toEqual([[I1, 'Track One'], ['QZTST2699999', null]]);
    const withDoc = await call('post', '/sublabels/terms/document', { body: { ids: [termsApplied.termIds[0]], documentId: appendix.id } });
    expect(withDoc[0].documentId).toBe(appendix.id);
    expect((await call('post', '/sublabels/terms/:id/close', { params: { id: termsApplied.termIds[1] }, body: { validTo: '2026-06' } })).validTo).toBe('2026-06-01');
    expect((await call('post', '/sublabels/terms/:id/cancel', { params: { id: termsApplied.termIds[1] }, body: { reason: 'contract check' } })).reopened).toBeNull();
    const subReport = await call('get', '/sublabels/:id/report', { params: { id: subl.id } });
    expect(subReport.sublabel.id).toBe(subl.id);
    const subCsv = await call('get', '/sublabels/:id/report', { params: { id: subl.id }, query: { format: 'csv' } });
    expect(subCsv.text.split('\r\n')[0]).toBe('\uFEFF"month";"isrc";"title";"artists";"label_share";"percent";"amount";"status";"reason"');
    expect((await call('get', '/sublabels/suggestions', { query: { month: '2026-07' } })).month).toBe('2026-07');
    expect((await call('get', '/sublabels/suggestions')).month).toBeNull();
    const pubV2Songs = await call('get', '/publishing-v2/songs');
    const pubV2Song = pubV2Songs.find((x: { songwriterId: string }) => x.songwriterId === pubV2Writers[0].id);
    expect((await call('get', '/publishing-v2/songs/:id/candidates', { params: { id: pubV2Song.songId } })).isrcs).toEqual([]);
    expect((await call('post', '/publishing-v2/songs/:id/isrcs', { params: { id: pubV2Song.songId }, body: { isrcs: [] } })).isrcs).toEqual([]);
    // D-279: the owner of one song, then taken away (the songwriter's link decides again)
    const songOwned = await call('post', '/publishing-v2/songs/:id/owner', { params: { id: pubV2Song.songId }, body: { ownerId: owner.id } });
    expect([songOwned.ownerId, songOwned.source]).toEqual([owner.id, 'manual']);
    const ownedView = await call('get', '/publishing-v2/songs/:id/candidates', { params: { id: pubV2Song.songId } });
    expect([ownedView.ownerVia, ownedView.songOwner.ownerId, ownedView.ownerSuggestions.basis]).toEqual(['song', owner.id, 'title']);
    expect((await call('post', '/publishing-v2/songs/:id/owner', { params: { id: pubV2Song.songId }, body: { ownerId: null } })).ownerId).toBeNull();
    // D-287: the split of one song from a month, read back, then removed
    const songSplit = await call('post', '/publishing-v2/songs/:id/split', {
      params: { id: pubV2Song.songId },
      body: { validFrom: '2026-01-15', rows: [{ artistId: a1.id, share: '70' }], note: 'contract check' },
    });
    expect(songSplit.versions.map((v: { validFrom: string; labelShare: string; rows: { artistId: string }[] }) => [v.validFrom, v.labelShare, v.rows.map((r) => r.artistId)])).toEqual([
      ['2026-01-01', '30', [a1.id]],
    ]);
    expect((await call('get', '/publishing-v2/songs/:id/split', { params: { id: pubV2Song.songId } })).versions).toHaveLength(1);
    expect((await call('post', '/publishing-v2/songs/:id/split', { params: { id: pubV2Song.songId }, body: { rows: null } })).versions).toEqual([]);
    // D-317: the source of a song as one decision: a buyout from a month, then nothing of its own; a track only for a registrar
    const bought = await call('post', '/publishing-v2/songs/:id/source', { params: { id: pubV2Song.songId }, body: { kind: 'buyout', validFrom: '2026-01-01' } });
    expect([bought.songId, bought.source.kind]).toEqual([pubV2Song.songId, 'buyout']);
    expect((await call('post', '/publishing-v2/songs/:id/source', { params: { id: pubV2Song.songId }, body: { kind: 'default' } })).source.kind).not.toBe('buyout');
    await call('post', '/publishing-v2/files/:id/remove', { params: { id: pubV2File.id } });
    // the split import (D-172): a refusal, the preview (no audit row), the apply
    const importFile = tmpPath('contract-splits.csv');
    writeFileSync(importFile, 'isrc,pseudonym,percent,from,document\nQZTST2600088,Contract Import Synth,25,2026-02-15,\n');
    const importUpload = { path: importFile, fileName: 'contract-splits.csv' };
    expect((await refused('/api/v1/splits/import', {}, importUpload)).error.code).toBe('label_required');
    const importPreview = await call('post', '/splits/import', { query: { label: zero.id }, file: importUpload });
    expect([importPreview.applied, importPreview.totals.create, importPreview.rows[0].fromFloored]).toEqual([false, 1, '2026-02-01']);
    const imported = await call('post', '/splits/import', { query: { label: zero.id, dryRun: '0' }, file: importUpload, labelId: zero.id });
    expect(imported.result.splitIds).toHaveLength(1);
    // the assumption (D-172): the imported split has no document; one assumption document under the label
    const assumed = await call('post', '/splits/assume', { body: { labelId: zero.id, isrcs: ['QZTST2600088'], reason: 'contract synthetic' }, labelId: zero.id });
    expect([assumed.assigned, assumed.skipped]).toEqual([imported.result.splitIds, []]);
    // D-234: the writers and the typed terms of the old module are gone

    // views
    await call('get', '/owners/:id', { params: { id: owner.id } });
    await call('get', '/owners/:id/balance', {
      params: { id: owner.id },
      query: { from: '2026-07', to: '2026-07' },
    });
    const underLabel = await call('get', '/owners/:id/balance', { params: { id: owner.id }, query: { label: zero.id } });
    expect(underLabel.label).toEqual({ id: zero.id, name: '0to8' });
    await call('get', '/reconciliation', { query: { from: '2026-07', to: '2026-07' } });
    await call('get', '/signals');
    await call('get', '/signals', { query: { label: zero.id } });
    // D-172: the onboarding checklists (reads only); under «Все» the label one is 400 label_required
    const checklist = await call('get', '/onboarding', { query: { label: zero.id } });
    expect(checklist.label).toEqual({ id: zero.id, name: '0to8' });
    expect((checklist.steps as { key: string }[]).map((s) => s.key)).toEqual(['label', 'accounts', 'files', 'unmapped', 'catalog', 'splits', 'owners', 'documents', 'publishing']);
    expect((await R.get('/api/v1/onboarding')).body.error?.code).toBe('label_required');
    const orgChecklist = await call('get', '/onboarding/organization');
    expect(orgChecklist.org).toEqual({ id: orgId });
    const overview = await call('get', '/overview', { query: { from: '2026-07', to: '2026-07' } });
    // D-160: the totals are the backend's sums of the rows (the client never sums); a one-row period equals its row
    const [oneRow] = overview.reconciliation as { A_received: string; account: string; source: string }[];
    if (oneRow && overview.reconciliation.length === 1) {
      expect(overview.totals.all.received).toBe(oneRow.A_received);
      expect(overview.totals.byAccount).toEqual([expect.objectContaining({ source: oneRow.source, account: oneRow.account, received: oneRow.A_received })]);
    }
    expect(overview.totals.all.discrepancy).toBe('0');
    await call('get', '/queue/:reason', { params: { reason: 'split_unconfirmed' }, query: { limit: '10' } });
    await call('get', '/queue/:reason', { params: { reason: 'split_unconfirmed' }, query: { limit: '10', label: zero.id } });
    await call('get', '/queue/:reason', {
      params: { reason: 'writer_unmapped' },
      query: { month: '2026-07' },
    });
    await call('get', '/tracks/:isrc/explain', { params: { isrc: I1 } });
    await call('get', '/owners/payables', { query: { from: '2026-07', to: '2026-07' } });
    await call('get', '/owners/payables', { query: { ids: `${owner.id},${other.id}` } });
    await call('get', '/owners/payables', { query: { label: zero.id } });
    // D-173: asOf and the area of the gate; the payroll of a label, json and one csv sheet
    await call('get', '/owners/payables', { query: { label: zero.id, asOf: '2026-07', area: 'master' } });
    await call('get', '/owners/:id/balance', { params: { id: owner.id }, query: { asOf: '2026-07', area: 'publishing' } });
    const payroll = await call('get', '/owners/payroll', { query: { label: zero.id, asOf: '2026-07', area: 'all' } });
    expect(payroll.label).toEqual({ id: zero.id, name: '0to8' });
    const payrollCsv = await call('get', '/owners/payroll', { query: { label: zero.id, format: 'csv', sheet: 'control' } });
    expect(payrollCsv.text.split('\r\n')[0]).toBe('\uFEFF"source";"account";"month";"A";"B";"C";"ours";"discrepancy"');
    expect(payrollCsv.contentDisposition).toContain('payroll_0to8_all_master_control.csv');
    expect((await R.get('/api/v1/owners/payroll')).body.error?.code).toBe('label_required');
    await call('get', '/owners', { query: { label: zero.id } });
    await call('get', '/artists', { query: { label: zero.id } });
    await call('get', '/artists/balances', { query: { label: zero.id } });
    await call('get', '/artists/:id/balance', { params: { id: a1.id }, query: { label: zero.id } });
    // D-304: the balance by a participant of zero-erp: the numbers of the artist balance; an unknown one is 404
    await (await orgs.get(orgId)).facade.setZeroParticipants([{ zeroParticipantId: 'zp-1', zeroName: 'Synth One', artistId: a1.id, source: 'manual' }], 'tester');
    const zb = await call('get', '/zero/participants/:id/balance', { params: { id: 'zp-1' }, query: { label: zero.id } });
    const ab = await call('get', '/artists/:id/balance', { params: { id: a1.id }, query: { label: zero.id } });
    expect([zb.artistId, zb.position, zb.payout]).toEqual([a1.id, ab.total.position ?? '0', ab.payout]);
    expect((await R.get('/api/v1/zero/participants/zp-none/balance')).body.error?.code).toBe('zero_participant_unmapped');
    // D-307: the breakdown of the same balance
    const zd = await call('get', '/zero/participants/:id/balance', { params: { id: 'zp-1' }, query: { label: zero.id, detail: '1' } });
    expect([zd.position, zd.detail.settlement.total.position ?? zd.position]).toEqual([zb.position, zb.position]);
    expect(zd.detail.tracks.map((t: { isrc: string }) => t.isrc).sort()).toEqual(ab.tracks.map((t: { isrc: string }) => t.isrc).sort());
    expect(zb.detail).toBeUndefined();
    await call('get', '/tracks/summary', { query: { month: '2026-07' } });
    await call('get', '/tracks/summary', { query: { label: zero.id } });
    await call('get', '/tracks/catalog', { query: { label: zero.id } });
    // the label history of an ISRC (D-172): an operator interval, the whole history in the answer
    const history = await call('post', '/tracks/:isrc/label', { params: { isrc: I3 }, body: { labelId: zero.id, from: '2026-07-15' } });
    expect(history).toEqual([expect.objectContaining({ labelId: zero.id, validFrom: '2026-07-01', validTo: null, source: 'operator' })]);
    expect(await call('get', '/tracks/:isrc/labels', { params: { isrc: I3 } })).toEqual(history);
    // the metadata of a recording (D-238): set, a platform entry added, changed and removed
    expect(await call('get', '/tracks/:isrc/meta', { params: { isrc: I3 } })).toEqual({ isrc: I3, meta: null, platforms: [] });
    const meta = await call('patch', '/tracks/:isrc/meta', { params: { isrc: I3 }, body: { title: 'Song - Slowed', version: 'Slowed', durationMs: 123000, coverUrl: 'https://example.com/c.jpg' } });
    expect([meta.title, meta.version, meta.durationMs]).toEqual(['Song - Slowed', 'Slowed', 123000]);
    const platform = await call('post', '/tracks/:isrc/platforms', { params: { isrc: I3 }, body: { platform: 'spotify', platformId: 'sp1', url: 'https://open.spotify.com/track/sp1' } });
    expect((await call('patch', '/tracks/platforms/:id', { params: { id: platform.id }, body: { durationMs: 123000 } })).durationMs).toBe(123000);
    expect((await call('get', '/tracks/:isrc/meta', { params: { isrc: I3 } })).platforms).toHaveLength(1);
    await call('post', '/tracks/platforms/:id/remove', { params: { id: platform.id } });
    // the metadata of a release (D-266): set, a platform entry added, changed and removed; the title is kept as given
    expect(await call('get', '/releases/:upc/meta', { params: { upc: UPC } })).toEqual({ upc: UPC, meta: null, platforms: [] });
    const rmeta = await call('patch', '/releases/:upc/meta', { params: { upc: UPC }, body: { title: 'Record (Slowed)', releaseType: 'single', trackCount: 3, coverUrl: 'https://example.com/r.jpg' } });
    expect([rmeta.title, rmeta.releaseType, rmeta.trackCount]).toEqual(['Record (Slowed)', 'single', 3]);
    const rplatform = await call('post', '/releases/:upc/platforms', { params: { upc: UPC }, body: { platform: 'spotify', platformId: 'al1', url: 'https://open.spotify.com/album/al1' } });
    expect((await call('patch', '/releases/platforms/:id', { params: { id: rplatform.id }, body: { trackCount: 3 } })).trackCount).toBe(3);
    expect((await call('get', '/releases/:upc/meta', { params: { upc: UPC } })).platforms).toHaveLength(1);
    await call('post', '/releases/platforms/:id/remove', { params: { id: rplatform.id } });
    // the track directory (D-245), a read sent as a POST (D-246): no X-Operator, no audit row; an unknown ISRC is absent
    const auditBeforeQuery = ((await R.get('/api/v1/audit').query({ limit: '500' }).expect(200)).body.items as unknown[]).length;
    const directory = await call('post', '/tracks/query', { body: { isrcs: [I3, I1, I3, 'QZTST2699999'] } });
    expect(Object.keys(directory.tracks).sort()).toEqual([I1, I3].sort());
    expect(directory.tracks[I3]).toMatchObject({ isrc: I3, catalogTitle: 'Track Three', meta: { title: 'Song - Slowed', baseTitle: 'Song', version: 'Slowed' }, catalogLabel: { id: zero.id }, upcs: [UPC] });
    expect(directory.releases[UPC]).toMatchObject({ upc: UPC });
    for (const id of directory.tracks[I1].artists as string[]) expect(directory.artists[id]).toMatchObject({ id });
    expect(((await R.get('/api/v1/audit').query({ limit: '500' }).expect(200)).body.items as unknown[]).length, 'POST /tracks/query leaves no audit row').toBe(auditBeforeQuery);
    await call('get', '/releases/:upc', { params: { upc: UPC }, query: { label: zero.id } });
    // the release registry (D-172): the Believe release export of the label (synthetic), the registry read
    const releaseFile = tmpPath('contract-releases.csv');
    writeFileSync(
      releaseFile,
      '\uFEFF"Release Title";Version;Artist;Label;"Release date / Hour / Time zone";"# of track";UPC;"Cat. #";"# of territories";"# of stores"\n' +
        `"Release R-1";;"Synth Artist";SynthLabel;"2026-01-15<br />00:00:00";2;"UPC : ${UPC}";;240;23\n`,
    );
    const releaseUpload = { path: releaseFile, fileName: 'contract-releases.csv' };
    expect((await refused('/api/v1/releases/preview', {}, releaseUpload)).error.code).toBe('label_required');
    const releasePreview = await call('post', '/releases/preview', { query: { label: zero.id, source: 'believe' }, file: releaseUpload });
    expect(releasePreview.totals).toMatchObject({ rows: 1, create: 1 });
    const releaseChanges = (releasePreview.items as { upc: string; action: string; release: unknown; before: unknown }[]).map((i) => ({
      upc: i.upc,
      action: i.action,
      release: i.release,
      before: i.before,
    }));
    const releasesApplied = await call('post', '/releases/preview/apply', { query: { label: zero.id }, body: { changes: releaseChanges }, labelId: zero.id });
    expect([releasesApplied.created, releasesApplied.updated]).toEqual([1, 0]);
    const registry = await call('get', '/releases/registry', { query: { label: zero.id } });
    expect(registry.items.map((r: { upc: string }) => r.upc)).toEqual([UPC]);
    await call('get', '/releases/registry', { query: { q: 'r-1' } });
    await call('get', '/tracks/summary', { query: { isrcs: `${I1},${I2}` } });
    // D-262: one page of ISRCs; a pseudonym of a split row finds its ISRC (the split row of a1)
    // the catalog and the directory of the releases (D-271): a page of UPCs, then their entries; no audit row for the read
    const releasePage = await call('get', '/releases/catalog', { query: { q: '', sort: 'title', dir: 'asc', limit: '100', offset: '0' } });
    expect(releasePage.upcs).toContain(UPC);
    const releaseDir = await call('post', '/releases/query', { body: { upcs: [UPC, UPC] } });
    expect(Object.keys(releaseDir.releases)).toEqual([UPC]);
    const catalogPage = await call('get', '/tracks/catalog', { query: { q: 'synth one', sort: 'title', dir: 'desc', limit: '100', offset: '0' } });
    expect(catalogPage).toMatchObject({ limit: 100, offset: 0 });
    expect(catalogPage.isrcs).toContain(I1);
    expect(catalogPage.total).toBe(catalogPage.isrcs.length);
    // D-283: the ISRCs of P15 page by page, then the splits of some of them (a read sent as a POST); an ISRC without a
    // split or a participation is absent
    const splitPage = await call('get', '/splits/catalog', { query: { state: 'split', sort: 'isrc', dir: 'asc', limit: '100', offset: '0' } });
    expect(splitPage.isrcs).toContain(I1);
    const splitDir = await call('post', '/splits/query', { body: { isrcs: [I1, I1, 'QZTST2699999'] } });
    expect((splitDir.items as { isrc: string; splits: unknown[] }[]).map((i) => i.isrc)).toEqual([I1]);
    expect((splitDir.items as { splits: unknown[] }[])[0]?.splits.length).toBeGreaterThan(0);
    await call('get', '/tracks/:isrc/money', { params: { isrc: I1 } });
    await call('get', '/tracks/:isrc/breakdown/:month', { params: { isrc: I1, month: '2026-07' } });
    await call('get', '/releases/:upc', { params: { upc: UPC } });
    const releaseAnswer = await call('get', '/releases/:upc', { params: { upc: UPC } });
    // the master money as rows (D-248), a read sent as a POST (D-246): the money of the release and of a list, no audit row
    const auditBeforeMoney = ((await R.get('/api/v1/audit').query({ limit: '500' }).expect(200)).body.items as unknown[]).length;
    type MoneyRow = { isrc?: string; month?: string; sums: Record<string, unknown>; months?: unknown };
    const byIsrc = await call('post', '/money/master/query', { body: { scope: { kind: 'release', upc: UPC }, grain: 'isrc' } });
    expect((byIsrc.rows as MoneyRow[]).length).toBeGreaterThan(0);
    // D-257: the card of the release has no money (no sums on a track, no months); a track without units has no row,
    // every row is a track of the card, and the rows are the rows of the facade, character for character
    for (const t of releaseAnswer.tracks as Record<string, unknown>[]) expect(Object.keys(t)).toEqual(['isrc', 'title', 'artists']);
    expect(releaseAnswer).not.toHaveProperty('months');
    const cardIsrcs = (releaseAnswer.tracks as { isrc: string }[]).map((t) => t.isrc);
    for (const r of byIsrc.rows as MoneyRow[]) expect(cardIsrcs).toContain(r.isrc);
    expect(byIsrc.rows).toEqual(JSON.parse(JSON.stringify((await (await orgs.get(orgId)).facade.masterRows({ scope: { kind: 'release', upc: UPC }, grain: 'isrc' })).rows)));
    const byMonth = await call('post', '/money/master/query', { query: { label: zero.id }, body: { scope: { kind: 'release', upc: UPC }, grain: 'month', period: { from: '2026-01' } } });
    for (const r of byMonth.rows as MoneyRow[]) expect([typeof r.month, r.isrc, r.months]).toEqual(['string', undefined, undefined]);
    const byBoth = await call('post', '/money/master/query', { body: { scope: { kind: 'isrcs', isrcs: [I2, I1, I1] }, grain: 'isrc,month', period: { from: '2026-07', to: '2026-07' } } });
    expect([...new Set((byBoth.rows as MoneyRow[]).map((r) => r.month))]).toEqual(['2026-07']);
    expect(await call('post', '/money/master/query', { body: { scope: { kind: 'isrcs', isrcs: [] }, grain: 'isrc' } })).toMatchObject({
      rows: [],
      totals: { net: '0', B: '0', C: '0', ours: '0', cByReason: {} },
    });
    await call('post', '/money/master/query', { body: { scope: { kind: 'isrcs' }, grain: 'month' } });
    expect(((await R.get('/api/v1/audit').query({ limit: '500' }).expect(200)).body.items as unknown[]).length, 'POST /money/master/query leaves no audit row').toBe(auditBeforeMoney);
    await call('get', '/documents/:id/uses', { params: { id: contractDoc.id } });

    // settlements: the first payout of the owner needs an answer «pay» for its amount (D-176)
    const beforePayout = await call('get', '/owners/:id/balance', { params: { id: owner.id }, query: { label: zero.id, area: 'all' } });
    expect(beforePayout.payout.reason).toBeNull(); // D-425: no answer «pay» is asked
    // D-362: the payout and its answer name the pseudonym; the amount is the position of that pseudonym
    const artistBefore = await call('get', '/artists/:id/balance', { params: { id: a1.id }, query: { label: zero.id } });
    expect(artistBefore.payout.reason).toBeNull();
    await call('post', '/settlements/answers', { body: { ownerId: owner.id, artistId: a1.id, labelId: zero.id, due: centsText(artistBefore.payout.amountCents), decision: 'pay', why: 'contract', answeredBy: 'contract' } });
    const payout = await call('post', '/owners/:id/payouts', { params: { id: owner.id }, body: { labelId: zero.id, area: 'all', artistId: a1.id }, labelId: zero.id });
    expect(payout.labelId).toBe(zero.id);
    await call('get', '/settlements/operations/:id/snapshot', { params: { id: payout.id } });
    await call('post', '/settlements/operations/:id/deferred', {
      params: { id: payout.id },
      body: { deferred: true },
      labelId: zero.id, // from the response (D-169)
    });
    await call('post', '/settlements/operations/:id/proof', {
      params: { id: payout.id },
      body: { fileRef: 'dummy://p.pdf' },
      labelId: zero.id,
    });
    const deduction = await call('post', '/settlements/operations', {
      body: { direction: 'in', amount: '1.00', artistId: a1.id, date: '2026-08-01', comment: 'penalty', labelId: zero.id },
      labelId: zero.id,
    });
    // the relabel needs a reason (D-173): the label source becomes operator, the previous label is in the answer
    const noReason = await R.patch(`/api/v1/settlements/operations/${deduction.id as string}`).set('X-Operator', OPERATOR).send({ labelId: own.id });
    expect([noReason.status, noReason.body.error?.code]).toEqual([400, 'reason_required']);
    const relabelled = await call('patch', '/settlements/operations/:id', {
      params: { id: deduction.id },
      body: { labelId: own.id, bookId: contractBook, reason: 'paid by the other book' },
      labelId: own.id,
    });
    expect([relabelled.labelId, relabelled.labelSource, relabelled.fromLabelId, relabelled.kind]).toEqual([own.id, 'operator', zero.id, 'deduction']);
    await call('post', '/settlements/operations/:id/deactivate', {
      params: { id: deduction.id },
      body: { reason: 'mistake' },
      labelId: own.id,
    });
    await call('post', '/settlements/operations/:id/return', {
      params: { id: payout.id },
      body: { fileRef: 'dummy://r.pdf', date: '2099-12-31', comment: 'bounced' },
      labelId: zero.id,
    });
    // the kinds of the payroll (D-173 commit 2): a buyout, an adjustment, a write-off refused above the publishing, the
    // forgiveness of a counted advance
    const adjustBasis = await call('post', '/documents', {
      body: { kind: 'adjustment_basis', title: 'Adjustment', ownerId: owner.id, fileRef: 'dummy://adj.pdf', requiresApproval: false },
    });
    const buyoutOp = await call('post', '/settlements/operations', {
      body: { kind: 'buyout', direction: 'out', amount: '10.00', artistId: a1.id, date: '2026-08-01', documentId: buyoutDoc.id, comment: 'buyout', labelId: zero.id },
      labelId: zero.id,
    });
    expect([buyoutOp.kind, buyoutOp.area]).toEqual(['buyout', 'master']);
    // D-322: the price of the deal is the operation of kind buyout citing its document
    const priced = await call('get', '/buyouts/:id', { params: { id: deal.id } });
    expect([priced.priceCents, priced.priceOperations.map((o: { id: string }) => o.id)]).toEqual([1000, [buyoutOp.id]]);
    // D-335: the closing of the deal: the recommendation per seller and book, a set and its removal (0)
    const closing = await call('get', '/buyouts/:id/closing', { params: { id: deal.id } });
    expect(closing.sellers.map((x: { artistId: string }) => x.artistId)).toEqual([a1.id]);
    const closed = await call('post', '/buyouts/:id/closing', { params: { id: deal.id }, body: { artistId: a1.id, bookLabelId: zero.id, amount: '2.00' } });
    expect(closed.sellers[0].books.find((b: { labelId: string | null }) => b.labelId === zero.id)?.closing?.amount).toBe('2.00');
    const reopened = await call('post', '/buyouts/:id/closing', { params: { id: deal.id }, body: { artistId: a1.id, bookLabelId: zero.id, amount: '0' } });
    expect(reopened.sellers[0].books.every((b: { closing: unknown }) => b.closing === null)).toBe(true);
    const adjustmentOp = await call('post', '/settlements/operations', {
      body: { kind: 'adjustment', direction: 'in', amount: '-1.50', artistId: a1.id, date: '2026-08-01', documentId: adjustBasis.id, comment: 'adjustment', labelId: zero.id },
      labelId: zero.id,
    });
    expect([adjustmentOp.kind, adjustmentOp.amountCents]).toEqual(['adjustment', -150]);
    const writeoffRefused = await R.post('/api/v1/settlements/operations')
      .set('X-Operator', OPERATOR)
      .send({ kind: 'writeoff', direction: 'in', amount: '1000000.00', artistId: a1.id, date: '2026-08-01', documentId: adjustBasis.id, comment: 'write-off', labelId: zero.id });
    expect([writeoffRefused.status, writeoffRefused.body.error?.code]).toEqual([422, 'writeoff_exceeds']);
    const advanceBasis = await call('post', '/documents', {
      body: { kind: 'advance_basis', title: 'Advance', ownerId: owner.id, fileRef: 'dummy://adv.pdf', requiresApproval: false },
    });
    const advanceOp = await call('post', '/settlements/operations', {
      // D-423: an advance for publishing still waits for the income from its month on, so nothing recoups it here
      body: { kind: 'advance', direction: 'out', amount: '5.00', artistId: a1.id, date: '2026-12-01', scope: { kind: 'publishing' }, documentId: advanceBasis.id, comment: 'advance', labelId: zero.id },
      labelId: zero.id,
    });
    await call('post', '/settlements/operations/:id/proof', { params: { id: advanceOp.id }, body: { fileRef: 'dummy://adv-proof.pdf' }, labelId: zero.id });
    const forgiven = await call('post', '/settlements/operations/:id/forgive', {
      params: { id: advanceOp.id },
      body: { amount: '1.00', date: '2026-12-15', documentId: adjustBasis.id, comment: 'forgiven' },
      labelId: zero.id,
    });
    expect([forgiven.kind, forgiven.operationRef, forgiven.labelId, forgiven.amountCents]).toEqual(['forgiveness', advanceOp.id, zero.id, 100]);
    const tooMuch = await R.post(`/api/v1/settlements/operations/${advanceOp.id as string}/forgive`)
      .set('X-Operator', OPERATOR)
      .send({ amount: '4.01', date: '2026-12-15', documentId: adjustBasis.id, comment: 'more' });
    expect([tooMuch.status, tooMuch.body.error?.code, tooMuch.body.error?.details]).toEqual([422, 'forgiveness_exceeds', { unrecouped: '4' }]);
    // the operation import (D-173 §1.5): a refusal, the preview (no audit row), the apply (migrated payouts)
    const opsFile = tmpPath('contract-operations.csv');
    writeFileSync(opsFile, `pseudonym,date,amount,kind,external_id,channel\n${a1.id as string},2026-08-02,2.50,payout,contract-cash-1,Synthetic cash\n`);
    const opsUpload = { path: opsFile, fileName: 'contract-operations.csv' };
    expect((await refused('/api/v1/settlements/operations/import', {}, opsUpload)).error.code).toBe('label_required');
    const opsPreview = await call('post', '/settlements/operations/import', { query: { label: zero.id }, file: opsUpload });
    expect([opsPreview.applied, opsPreview.totals.create]).toEqual([false, 1]);
    const opsImported = await call('post', '/settlements/operations/import', { query: { label: zero.id, dryRun: '0' }, file: opsUpload, labelId: zero.id });
    expect(opsImported.result.operationIds).toHaveLength(1);
    await call('get', '/settlements/admission', { query: { label: zero.id } });
    // the cuts (D-198): create, list, state, change, delete
    const cut = await call('post', '/settlements/cuts', { body: { labelId: zero.id, name: 'Contract cut', cutDate: '2026-07-15' } });
    expect(cut.masterTo).toBe('2026-07-01');
    expect((await call('get', '/settlements/cuts', { query: { label: zero.id } })).items).toHaveLength(1);
    const cutState = await call('get', '/settlements/cuts/:id/state', { params: { id: cut.id }, query: { all: 'true' } });
    expect(cutState.cut.id).toBe(cut.id);
    expect((await call('patch', '/settlements/cuts/:id', { params: { id: cut.id }, body: { name: 'Contract cut 2' } })).name).toBe('Contract cut 2');
    expect((await call('post', '/settlements/cuts/:id/delete', { params: { id: cut.id } })).id).toBe(cut.id);
    // stage 2: an operation attributed to a cut and back; a transfer of a position past the cut
    // the cut must hold the payout of the button above, dated `todayIso()`: never before today, or the position at the
    // cut is the unpaid one and the scenario depends on the day it runs (it failed from 2026-12-02)
    const cutBDate = todayIso() > '2026-12-01' ? todayIso() : '2026-12-01';
    const cutB = await call('post', '/settlements/cuts', { body: { labelId: zero.id, name: 'Contract cut B', cutDate: cutBDate } });
    expect((await call('post', '/settlements/operations/:id/cut', { params: { id: adjustmentOp.id }, body: { cutId: cutB.id } })).cutId).toBe(cutB.id);
    expect((await call('post', '/settlements/operations/:id/cut', { params: { id: adjustmentOp.id }, body: { cutId: null } })).cutId).toBeNull();
    const transfer = await call('post', '/settlements/cuts/:id/transfer', {
      params: { id: cutB.id },
      body: { ownerId: owner.id, artistId: a1.id, documentId: adjustBasis.id },
    });
    expect([transfer.atCut.cutId, transfer.after.amountCents + transfer.atCut.amountCents, transfer.atCut.amountCents === 0]).toEqual([cutB.id, 0, false]);
    // stage 3 (D-200): the owner's cuts and the signal
    const ownerCuts = await call('get', '/owners/:id/cuts', { params: { id: owner.id }, query: { label: zero.id } });
    expect(ownerCuts.labels[0]?.cuts[0]?.operations.map((o: { id: string }) => o.id)).toEqual([transfer.atCut.id]);
    await call('get', '/settlements/operations');
    await call('get', '/settlements/operations', { query: { label: zero.id } });
    const needing = await call('get', '/settlements/operations', {
      query: { ownerId: owner.id, meaning: 'payout', direction: 'out', needsProof: 'true', active: 'true', from: '2000-01-01', to: '2100-01-01' },
    });
    expect(Array.isArray(needing)).toBe(true);
    // the stored kind and the label source (D-173); `meaning` stays the alias
    const deductions = await call('get', '/settlements/operations', { query: { kind: 'deduction', labelSource: 'operator' } });
    expect(deductions.map((o: { id: string }) => o.id)).toContain(deduction.id);

    // advertising expenses (D-156, D-340, D-342): a batch of facts through preview / apply, the list with the
    // allocation, the catalog of the ISRCs, the money as rows, the no-recoup rules; every record carries its payer (D-169)
    const adItems = [
      { isrc: I1, month: '2026-07', amount: '12.50', labelId: zero.id },
      { isrc: I1, month: '2026-07', amount: '3.000000000001', comment: 'agency', labelId: zero.id },
    ];
    const strictRefused = (await R.post('/api/v1/ads/preview').set('X-Operator', OPERATOR).send({ items: [{ ...adItems[0], recoveryPercent: '50' }] }))
      .body as { error: { code: string } };
    expect(strictRefused.error.code).toBe('validation_error'); // a field of the old record (D-340)
    const adPreview = await call('post', '/ads/preview', { body: { items: [...adItems, { isrc: I1, month: '2026-07', amount: '1' }] } });
    expect(adPreview.rows.map((r: { class: string; error: { code: string } | null }) => [r.class, r.error?.code ?? null])).toEqual([
      ['new', null],
      ['new', null],
      ['error', 'label_required'],
    ]);
    const adRefused = (await R.post('/api/v1/ads/apply').set('X-Operator', OPERATOR).send({ items: [{ isrc: I1, month: '2026-07', amount: '1' }] }))
      .body as { error: { code: string; details: { rows: { index: number; error: { code: string } }[] } } };
    expect([adRefused.error.code, adRefused.error.details.rows[0]?.error.code]).toEqual(['ads_invalid', 'label_required']);
    const ads = await call('post', '/ads/apply', { body: { items: adItems }, labelId: zero.id }); // the one label of the items
    expect(ads.created).toHaveLength(2);
    const adAgain = await call('post', '/ads/preview', { body: { items: [adItems[0]] } });
    expect(adAgain.rows[0].warnings.map((w: { code: string; adId: string | null }) => [w.code, w.adId])).toContainEqual(['same_as', ads.created[0].id]);
    const adList = await call('get', '/ads', { query: { isrc: I1, limit: '10' } });
    expect(adList.items[0].allocation.status).toBe('allocated');
    await call('get', '/ads', { query: { label: zero.id } });
    const adCatalog = await call('get', '/ads/catalog', { query: { q: I1.slice(0, 8), sort: 'spend', dir: 'desc', hasTerm: 'false', from: '2026-01', to: '2026-12' } });
    expect(adCatalog.items.map((i: { isrc: string; expenses: number }) => [i.isrc, i.expenses])).toEqual([[I1, 2]]);
    await call('get', '/ads/catalog', { query: { label: zero.id, artistId: a1.id, limit: '10' } });
    for (const grain of ['isrc', 'month', 'isrc,month', 'artist', 'artist,isrc', 'artist,isrc,month', 'bearer'])
      await call('post', '/money/ads/query', { body: { isrcs: [I1], grain, from: '2026-01', to: '2026-12' } });
    const adMoney = await call('post', '/money/ads/query', { query: { label: zero.id }, body: { grain: 'artist', artistIds: [a1.id] } });
    expect(adMoney.rows.every((r: { artistId: string | null }) => r.artistId === a1.id)).toBe(true);
    // the no-recoup rules (D-342): preview, apply with the classes seen, a changed class refused, the comment
    const termSet = { action: 'set', artistId: a1.id, isrc: I1, recoveryPercent: '0', from: '2026-01', comment: 'contract' };
    const termPreview = await call('post', '/ads/recoup-terms/preview', { body: { items: [termSet] } });
    expect(termPreview.rows[0].class).toBe('new');
    const termApplied = await call('post', '/ads/recoup-terms/apply', { body: { items: [termSet], expected: ['new'] } });
    expect(termApplied.created).toHaveLength(1);
    const changed = (await R.post('/api/v1/ads/recoup-terms/apply').set('X-Operator', OPERATOR).send({ items: [termSet], expected: ['new'] }))
      .body as { error: { code: string } };
    expect(changed.error.code).toBe('recoup_terms_changed'); // now `unchanged`
    const termList = await call('get', '/ads/recoup-terms', { query: { artistId: a1.id, isrc: I1, at: '2026-07', includeCancelled: 'true', limit: '10' } });
    expect(termList.items.map((t: { id: string }) => t.id)).toEqual(termApplied.created);
    const termComment = await call('patch', '/ads/recoup-terms/:id', { params: { id: termApplied.created[0] }, body: { comment: 'checked' } });
    expect(termComment.comment).toBe('checked');
    const oneAd = await call('get', '/ads/:id', { params: { id: ads.created[0].id } });
    expect(oneAd.allocation.isrc).toBe(I1);
    const patched = await call('patch', '/ads/:id', { params: { id: ads.created[0].id }, body: { comment: 'checked' } });
    expect(patched.comment).toBe('checked');
    const echoPayer = (labelList as unknown as { id: string; name: string }[]).find((l) => l.name === 'Echo8') as { id: string };
    const repaid = await call('patch', '/ads/:id', { params: { id: ads.created[0].id }, body: { labelId: echoPayer.id }, labelId: echoPayer.id });
    expect(repaid.labelId).toBe(echoPayer.id);
    await call('post', '/ads/:id/deactivate', { params: { id: ads.created[1].id }, body: { reason: 'contract test' }, labelId: zero.id });
    await call('get', '/owners/:id/balance', { params: { id: owner.id } });

    // the trail of one entity: the deactivation of the ad, newest first, with ids and no free text
    const trail = await call('get', '/audit', { query: { entityId: ads.created[1].id, limit: '3' } });
    expect(trail.items[0]).toMatchObject({ method: 'POST', route: '/ads/:id/deactivate', operator: ORG_OPERATOR });
    expect(trail.items[0].entityIds).toEqual(expect.arrayContaining([ads.created[1].id]));
    expect(JSON.stringify(trail.items[0].summary)).not.toContain('contract test'); // the free-text reason is not kept (D-150)
    expect(trail.items.length).toBeLessThanOrEqual(3);
    // under a label: strictly the rows recorded under it (D-169)
    const underZero = await call('get', '/audit', { query: { label: zero.id, limit: '500' } });
    expect(underZero.items.length).toBeGreaterThan(5);
    expect(new Set(underZero.items.map((i: { labelId: string | null }) => i.labelId))).toEqual(new Set([zero.id]));
  });

  it('a write without the X-Operator header is refused and leaves no trace', async () => {
    const before = await R.get('/api/v1/audit').query({ limit: '500' }).expect(200);
    for (const header of [undefined, '', '   ', 'x'.repeat(201)]) {
      let req = R.post('/api/v1/owners');
      if (header !== undefined) req = req.set('X-Operator', header);
      const res = await req.send({ name: 'No Operator Synthetic', kind: 'person' });
      expect(res.status).toBe(400);
      expect(res.body.error).toMatchObject({ code: 'operator_required', statusCode: 400 });
    }
    const after = await R.get('/api/v1/audit').query({ limit: '500' }).expect(200);
    expect(after.body.items.length).toBe(before.body.items.length);
    const owners = await R.get('/api/v1/owners').expect(200);
    expect(JSON.stringify(owners.body)).not.toContain('No Operator Synthetic');
  });

  it('the scenario touched every operation of the contract', async () => {
    const missing = API_OPERATIONS.map(operationKey).filter((k) => !covered.has(k));
    expect(missing).toEqual([]);
  });

  it.runIf(mode === 'off')('the contract lists exactly the routes Express has', async () => {
    const real = expressRoutes(app)
      .filter((r) => r !== 'GET /openapi.json')
      .sort();
    const documented = API_OPERATIONS.map(operationKey).sort();
    expect(real).toEqual(documented);
  });

  it.runIf(mode === 'off')('serves the OpenAPI document with every operation and the Swagger UI', async () => {
    const doc = await request(app).get('/api/v1/openapi.json').expect(200);
    expect(doc.body.openapi).toBe('3.1.0');
    const built = buildOpenApiDocument();
    const count = (d: { paths?: Record<string, object> }) =>
      Object.values(d.paths ?? {}).reduce((n: number, p) => n + Object.keys(p).length, 0);
    expect(count(doc.body)).toBe(API_OPERATIONS.length);
    expect(count(built)).toBe(API_OPERATIONS.length);
    expect(doc.body.paths['/owners/{id}/balance'].get.parameters.length).toBeGreaterThan(1);
    const header = (
      doc.body.paths['/owners'].post.parameters as { name: string; in: string; required: boolean }[]
    ).find((p) => p.in === 'header');
    expect(header).toMatchObject({ name: 'X-Operator', required: true });
    expect(doc.body.paths['/health'].get.parameters ?? []).toEqual([]);
    expect((doc.body.paths['/owners'].get.parameters as { name: string }[]).map((p) => p.name)).toEqual(['label', 'limit', 'offset', 'X-Org']); // D-168, D-170, D-177
    // D-170: the two ways in, X-Org on the operations of an organization, X-Operator exactly on the non-public writes
    expect(doc.body.components.securitySchemes).toEqual({
      session: { type: 'apiKey', in: 'cookie', name: 'erp_session' },
      systemKey: { type: 'apiKey', in: 'header', name: 'X-System-Key' },
      readToken: { type: 'http', scheme: 'bearer' }, // D-177
    });
    for (const op of API_OPERATIONS) {
      const p = doc.body.paths[op.path.replace(/:([A-Za-z]+)/g, '{$1}')][op.method] as {
        parameters?: { name: string; in: string; required?: boolean }[];
        security: Record<string, string[]>[];
        responses: Record<string, unknown>;
      };
      const headers = (p.parameters ?? []).filter((x) => x.in === 'header');
      const key = operationKey(op);
      expect(headers.some((h) => h.name === 'X-Operator' && h.required), `${key} X-Operator`).toBe(needsOperator(op)); // D-246: not on a read sent as a POST
      expect(headers.some((h) => h.name === 'X-Org' && !h.required), `${key} X-Org`).toBe(op.access === 'org');
      expect(p.security.flatMap((x) => Object.keys(x)).sort(), `${key} security`).toEqual(
        [
          ...{ public: [], user: ['session'], system: ['session', 'systemKey'], org: ['session', 'systemKey'] }[op.access],
          ...(readsWithToken(op) ? ['readToken'] : []),
        ].sort(),
      );
      expect(Object.keys(p.responses).includes('401'), `${key} 401`).toBe(op.access !== 'public');
      // D-171: the right of the operation
      expect((p as { 'x-ability'?: unknown })['x-ability'], `${key} x-ability`).toEqual(op.ability);
    }
    expect(API_OPERATIONS.filter((o) => o.access === 'public').map(operationKey).sort()).toEqual([
      'GET /health',
      'POST /auth/login',
      'POST /auth/logout',
    ]);
    const ui = await request(app).get('/api/v1/docs/').expect(200);
    expect(ui.text).toContain('swagger');
  });

  it.runIf(mode === 'on')('a label manager: every operation answers as the frozen literal; another label 403, none 400 (D-171)', async () => {
    const labels = (await R.get('/api/v1/labels').expect(200)).body as { id: string; name: string; kind: string }[];
    const mine = labels.find((l) => l.name === '0to8')?.id as string; // A: the manager's label
    const other = labels.find((l) => l.name === 'Echo8')?.id as string; // B: a label of the organization, not theirs
    const login = `contract-mgr-${suffix}`;
    await createAuthService((await testStack()).db).createUser({
      login,
      password: PASSWORD,
      orgId,
      role: 'label_manager',
      labelIds: [mine],
      createdBy: 'tests',
    });
    const cookie = sessionCookieOf(await request(app).post('/api/v1/auth/login').send({ login, password: PASSWORD }).expect(200));
    const me = (await request(app).get('/api/v1/auth/me').set('Cookie', cookie).expect(200)).body as {
      role: string;
      allLabels: boolean;
      labels: { id: string }[];
      abilities: string[];
    };
    expect([me.role, me.allLabels, me.labels.map((l) => l.id)]).toEqual(['label_manager', false, [mine]]);
    expect(me.abilities.filter((k) => MANAGER_ANSWER[k] !== undefined).sort()).toEqual(
      Object.keys(MANAGER_ANSWER).filter((k) => MANAGER_ANSWER[k] !== 'x').sort(),
    );

    /** The operation as the manager, with the label `label` in the query and the body (or none). */
    const asManager = (o: ApiOperation, label: string | undefined) => {
      const url = '/api/v1' + o.path.replace(/:([A-Za-z]+)/g, 'contract-missing');
      let t = request(app)[o.method](url).set('Cookie', cookie);
      if (o.method !== 'get') t = t.set('X-Operator', OPERATOR);
      if (label) t = t.query({ label });
      if (o.method === 'get') return t;
      return t.send(label ? { labelId: label, items: [{ labelId: label }] } : {});
    };
    const answer = (res: { status: number; body: { error?: { code?: string } } }) => `${res.status} ${res.body.error?.code ?? ''}`.trim();
    for (const o of API_OPERATIONS.filter(isOrgOperation)) {
      const key = operationKey(o);
      const expected = MANAGER_ANSWER[key];
      const withMine = answer(await asManager(o, mine));
      const withNone = answer(await asManager(o, undefined));
      const withOther = answer(await asManager(o, other));
      if (expected === 'x') {
        expect([withMine, withNone, withOther], key).toEqual(['403 forbidden', '403 forbidden', '403 forbidden']);
        continue;
      }
      // allowed: whatever the route answers (a stub body, an unknown id), never a refusal of the right
      expect(withMine, `${key} under the manager's label`).not.toMatch(/^403|label_required/);
      if (expected === 'L') expect(withNone, `${key} without a label`).toBe('400 label_required');
      else expect(withNone, `${key} without a label`).not.toMatch(/^403|label_required/);
      expect(withOther, `${key} under another label`).toBe('403 label_forbidden');
    }
    // the record decides (the facade's Viewer): a record of the other label reads as unknown (404), a write on it is 403
    const adB = ((await R.post('/api/v1/ads/apply').set('X-Operator', OPERATOR)
      .send({ items: [{ isrc: 'QZTST2600077', month: '2026-03', amount: '1', labelId: other }] }).expect(201)).body as { created: { id: string }[] }).created[0]?.id as string;
    const docB = ((await R.post('/api/v1/documents').set('X-Operator', OPERATOR)
      .send({ kind: 'appendix', title: 'contract doc B', requiresApproval: true, labelId: other }).expect(201)).body as { id: string }).id;
    const asMgr = (method: 'get' | 'post', path: string, body: object = {}) =>
      method === 'get' ? request(app).get(`/api/v1${path}`).set('Cookie', cookie) : request(app).post(`/api/v1${path}`).set('Cookie', cookie).set('X-Operator', OPERATOR).send(body);
    expect(answer(await asMgr('get', `/ads/${adB}`))).toBe('404 not_found');
    expect(answer(await asMgr('post', `/ads/${adB}/deactivate`, { reason: 'x' }))).toBe('403 label_forbidden');
    expect(answer(await asMgr('get', `/documents/${docB}/uses`))).toBe('404 not_found');
    expect(answer(await asMgr('post', `/documents/${docB}/attach`, { fileRef: 'dummy://x.pdf' }))).toBe('403 label_forbidden');
    // the path is matched as Express matches it: another case or a trailing slash is the same operation; none = 404
    for (const path of ['/api/v1/Documents/x1/approve', '/api/v1/documents/x1/approve/', '/api/v1/OVERVIEW'])
      expect(answer(await request(app)[path.endsWith('OVERVIEW') ? 'get' : 'post'](path).set('Cookie', cookie).set('X-Operator', OPERATOR).send({})), path).toBe(
        '403 forbidden',
      );
    expect(answer(await request(app).get('/api/v1/no-such-route').set('Cookie', cookie))).toBe('404 not_found');
    expect(answer(await request(app).delete('/api/v1/owners/x').set('Cookie', cookie).set('X-Operator', OPERATOR))).toBe('404 not_found');
    // a refusal leaves no audit row
    const rows = (await R.get('/api/v1/audit').query({ limit: '500' }).expect(200)).body.items as { operator: string }[];
    expect(rows.filter((r) => r.operator === login)).toEqual([]);
  });

  it.runIf(mode === 'on')('the system administrator in the organization: without a grant 403 support_required; under a write grant the users and support operations 403 forbidden (D-171)', async () => {
    const answer = (res: { status: number; body: { error?: { code?: string } } }) => `${res.status} ${res.body.error?.code ?? ''}`.trim();
    const asSystem = (o: ApiOperation) => {
      const t = request(app)[o.method]('/api/v1' + o.path.replace(/:([A-Za-z]+)/g, 'contract-missing'))
        .set('Cookie', cookies.system as string)
        .set('X-Org', orgId);
      return o.method === 'get' ? t : t.set('X-Operator', OPERATOR).send({});
    };
    const admin = API_OPERATIONS.filter((o) => /^\/(users|support)\b/.test(o.path));
    expect(admin.map(operationKey).sort()).toEqual(
      ['GET /support', 'GET /users', 'PATCH /users/:id', 'POST /support', 'POST /support/:id/revoke', 'POST /users', 'POST /users/:id/password'],
    );
    for (const o of admin) expect(answer(await asSystem(o)), operationKey(o)).toBe('403 support_required');
    const grant = await R.post('/api/v1/support').set('X-Operator', OPERATOR).send({ login: SYS_LOGIN, write: true }).expect(201);
    for (const o of admin) expect(answer(await asSystem(o)), operationKey(o)).toBe('403 forbidden');
    await R.post(`/api/v1/support/${grant.body.id as string}/revoke`).set('X-Operator', OPERATOR).expect(200);
  });

  it.runIf(mode === 'on')('access: public without a cookie, org and user without one 401, system under a user 403', async () => {
    const url = (o: ApiOperation) => '/api/v1' + o.path.replace(/:([A-Za-z]+)/g, 'x');
    for (const o of API_OPERATIONS) {
      const key = operationKey(o);
      if (o.access === 'public') continue;
      const anonymous = await request(app)[o.method](url(o)).set('X-Operator', OPERATOR).send({});
      expect([anonymous.status, anonymous.body.error?.code], `${key} without a cookie`).toEqual([401, 'unauthenticated']);
      if (o.access === 'system') {
        const asUser = await authed(request(app)[o.method](url(o)), 'org').set('X-Operator', OPERATOR).send({});
        expect([asUser.status, asUser.body.error?.code], `${key} under a user`).toEqual([403, 'forbidden']);
      }
    }
    await request(app).get('/api/v1/health').expect(200);
    await request(app).post('/api/v1/auth/logout').expect(200);
    await request(app).post('/api/v1/auth/login').send({ login: ORG_LOGIN, password: PASSWORD }).expect(200);
    await request(app).get('/api/v1/openapi.json').expect(200);
  });
});
}

contractSuite('off');
contractSuite('on');

/** The keys of an object schema (through a pipe, an optional or a default); undefined when it is not one. */
function shapeOf(t: unknown): Record<string, unknown> | undefined {
  const z = t as { shape?: Record<string, unknown>; def?: { in?: unknown; innerType?: unknown } } | undefined;
  if (z?.shape) return z.shape;
  if (z?.def?.in) return shapeOf(z.def.in);
  if (z?.def?.innerType) return shapeOf(z.def.innerType);
  return undefined;
}

/** Does the request schema of an operation carry a label (`?label=`, `body.labelId`, `body.items[].labelId`)? */
function namesLabel(o: ApiOperation): boolean {
  if (o.query && 'label' in o.query.shape) return true;
  const body = shapeOf(o.body);
  if (!body) return false;
  if ('labelId' in body) return true;
  const items = body.items as { def?: { element?: unknown } } | undefined;
  return !!shapeOf(items?.def?.element)?.labelId;
}

describe('API contract: the ability of every operation (D-171)', () => {
  it('(a) every operation but the public ones has an ability; (c) system ⇔ action system; user ⇔ self; org has one scope', () => {
    for (const o of API_OPERATIONS) {
      const key = operationKey(o);
      if (o.access === 'public') {
        expect(o.ability, key).toBeUndefined();
        continue;
      }
      expect(o.ability, key).toBeDefined();
      expect(o.ability.action === 'system', `${key} system`).toBe(o.access === 'system');
      expect(o.ability.action === 'self', `${key} self`).toBe(o.access === 'user');
      expect(o.ability.scope !== undefined, `${key} scope`).toBe(o.access === 'org');
    }
  });

  it('(b) a label scope names a label in its schema; any other operation naming one is a relabel', () => {
    for (const o of API_OPERATIONS.filter(isOrgOperation)) {
      const key = operationKey(o);
      if (o.ability.scope === 'label') expect(namesLabel(o), `${key} label scope without a label`).toBe(true);
      else if (namesLabel(o)) expect(RELABEL_OPERATIONS.has(key), `${key} names a label but is ${o.ability.scope}`).toBe(true);
    }
    for (const key of RELABEL_OPERATIONS) {
      const o = API_OPERATIONS.find((x) => operationKey(x) === key);
      expect([o?.ability?.scope, o && namesLabel(o)], key).toEqual([key === 'PATCH /ads/:id' ? 'record' : 'org', true]);
    }
  });

  it('a preview mode (D-172) only on the imports (splits; operations, D-173) and the terms of a sublabel (D-218), with dryRun in its query; the release preview (D-195), the B17 preview (D-312) and the advertising previews (D-342) are routes of their own', () => {
    const previews = API_OPERATIONS.filter((o) => o.preview);
    const ownRoutes = ['/releases/preview', '/publishing-v2/files/preview', '/ads/preview', '/ads/recoup-terms/preview'];
    expect(previews.map(operationKey).sort()).toEqual([
      'POST /ads/preview', // D-342: the advertising previews are routes of their own
      'POST /ads/recoup-terms/preview',
      'POST /publishing-v2/files/preview',
      'POST /releases/preview',
      'POST /settlements/operations/import',
      'POST /splits/import',
      'POST /sublabels/:id/terms',
    ]);
    for (const o of previews.filter((x) => !ownRoutes.includes(x.path))) expect(o.query && 'dryRun' in o.query.shape, operationKey(o)).toBe(true);
  });

  it('(d) a GET never writes, approves, pays or administers; only reading the users, the support grants and the organization checklist is admin', () => {
    const adminReads = ['GET /support', 'GET /users', 'GET /onboarding/organization']; // D-171: the organization's users are the administrator's to see
    for (const o of API_OPERATIONS.filter((x) => x.method === 'get' && x.ability))
      expect(adminReads.includes(operationKey(o)) ? ['admin'] : ['read', 'read_money', 'self', 'system'], operationKey(o)).toContain(o.ability?.action);
  });
});
