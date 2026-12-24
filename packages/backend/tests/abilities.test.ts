import { describe, expect, it } from 'vitest';
import {
  ACTIONS,
  allowedOperations,
  can,
  localPrincipal,
  principalOfUser,
  RULES,
  SCOPES,
  systemKeyPrincipal,
  type Principal,
} from '../src/auth/abilities';
import { API_OPERATIONS, isOrgOperation, operationKey, operationOf } from '../src/api/operations';
import { MANAGER_ANSWER } from './helpers/manager-answers';

// The abilities table (D-171). The expected answers to a label manager are a FROZEN literal (plan «этап3_роли.md» §1,
// column «Мен.»), not derived from RULES: a wrong class on an operation (`/documents/:id/approve` as `write`) fails here.

const A = 'label-a';
const A2 = 'label-a2';
const B = 'label-b';

const manager = (labels: string[] = [A]): Principal =>
  principalOfUser({ id: 'u', login: 'm', isSystemAdmin: false, orgId: 'o', role: 'label_manager', labelIds: labels, sessionId: 's' });
const orgAdmin = principalOfUser({ id: 'u', login: 'a', isSystemAdmin: false, orgId: 'o', role: 'org_admin', labelIds: [], sessionId: 's' });
const sysAdmin = principalOfUser({ id: 'u', login: 's', isSystemAdmin: true, orgId: null, role: null, labelIds: [], sessionId: 's' });
const support = (write: boolean): Principal => ({ ...orgAdmin, kind: 'support', supportWrite: write });

const orgOps = API_OPERATIONS.filter(isOrgOperation);
const systemOps = API_OPERATIONS.filter((o) => o.access === 'system');
const decide = (p: Principal, key: string, labelIds: string[], itemWithout = false) => {
  const op = API_OPERATIONS.find((o) => operationKey(o) === key);
  if (!op?.ability) throw new Error(`no ability: ${key}`);
  const d = can(p, op.ability, { labelIds, itemWithout });
  return d.ok ? 'ok' : `${d.status} ${d.code}`;
};

describe('abilities (D-171)', () => {
  it('the frozen literal names exactly the operations of an organization; the counts of the plan', () => {
    expect(Object.keys(MANAGER_ANSWER).sort()).toEqual(orgOps.map(operationKey).sort());
    const count = (c: string) => Object.values(MANAGER_ANSWER).filter((v) => v === c).length;
    // D-174 added and D-205 removed GET /settlements/start (L), the start import and the deactivation (x)
    // D-176: + GET /settlements/admission (L), six admission writes and PATCH /contracts/:id (x)
    // D-198: + seven cut operations (the list L, six x); D-200: + GET /owners/:id/cuts (L)
    // D-218: + eight sublabel operations (the two lists O, six writes x)
    expect([orgOps.length, count('L'), count('R'), count('O'), count('x')]).toEqual([164, 46, 27, 10, 81]); // D-427: + the four book operations (admin, x); D-342: − POST /ads, GET /ads/summary (L), + GET /ads/catalog, POST /ads/preview, POST /ads/apply, POST /money/ads/query (L), + the four no-recoup rule operations (x); D-339: − POST /owners/merge (approve, x); D-336: + GET /artists/catalog (read, L); D-335: + GET /buyouts/:id/closing (read_money, x), POST /buyouts/:id/closing (approve, x); D-322: − POST /splits/buyout (x), + the seven operations of the buyout registry (two read_money, five approve: x); D-317: + POST /publishing-v2/songs/:id/source (approve, x); D-312: + POST /publishing-v2/files/preview (approve, x); D-304: + GET /zero/participants/:id/balance (read_money, L); D-287: + GET /publishing-v2/songs/:id/split (read_money, L), POST /publishing-v2/songs/:id/split (approve, x); D-283: + GET /splits/catalog (read, L), POST /splits/query (read, R); D-279: + POST /publishing-v2/songs/:id/owner (x); D-274: − GET /releases (read_money, L); D-271: + GET /releases/catalog (read, L), POST /releases/query (read, R); D-266: + the release metadata (GET O, four writes R); D-248: + POST /money/master/query (read_money, L); D-246: + POST /tracks/query (read, R); D-238: + the track metadata (GET O, four writes R); D-234: − the six routes of the old publishing (L b17, O writers, x resolve / map / terms / replace); D-232: − the two label rule routes (x); D-219: + report, suggestions (x)
    const byAction = (a: string) => orgOps.filter((o) => o.ability.action === a).length;
    expect(['read', 'read_money', 'write', 'approve', 'pay', 'admin'].map(byAction)).toEqual([29, 40, 26, 36, 15, 18]); // D-427: + 4 admin (the books); D-342: + 3 read_money − 1 (the summary), + 2 write − 1 (POST /ads), + 3 approve (the rules); D-339: − 1 approve; D-336: + 1 read; D-335: + 1 read_money, + 1 approve; D-322: + 2 read_money, + 5 approve, − 1 approve (POST /splits/buyout); D-317: + 1 approve; D-312: + 1 approve; D-304: + 1 read_money; D-287: + 1 read_money, + 1 approve; D-283: + 2 read; D-279: + 1 approve; D-274: − 1 read_money; D-271: + 2 read; D-266: + 1 read, + 4 write (the release metadata); D-248: + POST /money/master/query (read_money, L); D-246: + POST /tracks/query (read, R); D-238: + 1 read, + 4 write (the track metadata); D-234: − 1 read, 1 write, 4 approve (the old publishing); D-232: − 2 admin (the label rule routes); D-219: + 2 read_money; // D-218: + 2 read (the lists), + 4 approve (the terms), + 2 admin (the register); D-205: − 1 read_money, − 2 pay (the start); D-200: + 1 read_money (the owner's cuts); D-198: + 1 read (the list), + 1 read_money (the state), + 5 approve
  });

  it('a label manager gets exactly the literal on every operation of an organization', () => {
    const m = manager();
    for (const o of orgOps) {
      const key = operationKey(o);
      const expected = {
        L: { mine: 'ok', none: '400 label_required', other: '403 label_forbidden' },
        R: { mine: 'ok', none: 'ok', other: '403 label_forbidden' },
        O: { mine: 'ok', none: 'ok', other: '403 label_forbidden' },
        x: { mine: '403 forbidden', none: '403 forbidden', other: '403 forbidden' },
      }[MANAGER_ANSWER[key] as 'L' | 'R' | 'O' | 'x'];
      expect(
        { mine: decide(m, key, [A]), none: decide(m, key, []), other: decide(m, key, [B]) },
        key,
      ).toEqual(expected);
    }
    // two labels named, one of them another's: refused; an item of a batch without a label: label_required
    expect(decide(manager([A, A2]), 'GET /owners', [A, A2])).toBe('ok');
    expect(decide(manager([A, A2]), 'POST /ads/apply', [A, B])).toBe('403 label_forbidden');
    expect(decide(m, 'POST /ads/apply', [A], true)).toBe('400 label_required');
    expect(decide(orgAdmin, 'POST /ads/apply', [], true)).toBe('ok'); // the facade answers the administrator
  });

  it('org_admin and local may call every operation of an organization under any label, and no system one', () => {
    for (const p of [orgAdmin, localPrincipal('o')]) {
      for (const o of orgOps) for (const labels of [[], [A], [B]]) expect(decide(p, operationKey(o), labels), operationKey(o)).toBe('ok');
      for (const o of systemOps) expect(decide(p, operationKey(o), [])).toBe('403 forbidden');
    }
    expect(RULES.local).toEqual(RULES.org_admin);
  });

  it('the system administrator and the key: the system operations only; an organization needs support', () => {
    for (const p of [sysAdmin, systemKeyPrincipal()]) {
      expect(p.kind).toBe('system');
      for (const o of systemOps) expect(decide(p, operationKey(o), [])).toBe('ok');
      for (const o of orgOps) expect(decide(p, operationKey(o), [])).toBe('403 support_required');
    }
  });

  it('support: reads with money, writes only with a write grant, never approve, pay or admin', () => {
    for (const o of orgOps) {
      const key = operationKey(o);
      const a = o.ability.action;
      const read = a === 'read' || a === 'read_money';
      expect(decide(support(false), key, []), key).toBe(read ? 'ok' : a === 'write' ? '403 support_read_only' : '403 forbidden');
      expect(decide(support(true), key, []), key).toBe(read || a === 'write' ? 'ok' : '403 forbidden');
    }
  });

  it('the pure table: every kind × action × scope × label (own / another / none)', () => {
    const kinds: Principal[] = [orgAdmin, localPrincipal('o'), manager(), support(false), support(true), sysAdmin];
    const expected = (p: Principal, action: string, scope: string, labels: 'own' | 'other' | 'none'): string => {
      // a label the principal does not have is refused whatever the action (the system ones have none)
      const foreign = p.labelIds !== 'all' && (labels === 'other' || (labels === 'own' && p.kind === 'system'));
      if (action === 'self') return foreign ? '403 label_forbidden' : 'ok';
      if (p.kind === 'system') return action === 'system' ? (foreign ? '403 label_forbidden' : 'ok') : '403 support_required';
      if (action === 'system') return '403 forbidden';
      if (p.kind === 'org_admin' || p.kind === 'local') return 'ok';
      if (p.kind === 'support') {
        if (action === 'read' || action === 'read_money') return 'ok';
        if (action === 'write') return p.supportWrite ? 'ok' : '403 support_read_only';
        return '403 forbidden';
      }
      // label_manager
      if (!['read', 'read_money', 'write'].includes(action)) return '403 forbidden';
      if (action === 'read_money' && scope === 'org') return '403 forbidden';
      if (labels === 'other') return '403 label_forbidden';
      if (scope === 'label' && labels === 'none') return '400 label_required';
      return 'ok';
    };
    for (const p of kinds)
      for (const action of ACTIONS)
        for (const scope of SCOPES)
          for (const labels of ['own', 'other', 'none'] as const) {
            const ids = labels === 'own' ? [A] : labels === 'other' ? [B] : [];
            const d = can(p, { action, subject: 'owners', scope }, { labelIds: ids });
            expect(d.ok ? 'ok' : `${d.status} ${d.code}`, `${p.kind}${p.supportWrite ? '+w' : ''} ${action} ${scope} ${labels}`).toBe(
              expected(p, action, scope, labels),
            );
          }
  });

  it('allowedOperations: the manager none of approve / pay / admin / money of the organization; the administrator every org operation', () => {
    const ops = API_OPERATIONS.map((o) => ({ key: operationKey(o), ability: o.ability }));
    const m = allowedOperations(manager(), ops);
    const orgAllowed = m.filter((k) => MANAGER_ANSWER[k] !== undefined).sort();
    expect(orgAllowed).toEqual(
      Object.entries(MANAGER_ANSWER)
        .filter(([, v]) => v !== 'x')
        .map(([k]) => k)
        .sort(),
    );
    expect(orgAllowed).toHaveLength(83); // D-342: − POST /ads, GET /ads/summary, + GET /ads/catalog, POST /ads/preview, POST /ads/apply, POST /money/ads/query; D-336: + GET /artists/catalog; D-304: + GET /zero/participants/:id/balance; D-287: + GET /publishing-v2/songs/:id/split; D-283: + GET /splits/catalog, POST /splits/query; D-274: − GET /releases; D-271: + the catalog and the directory of the releases; D-266: + the five release metadata operations; D-248: + POST /money/master/query (read_money, L); D-246: + POST /tracks/query (read, R); D-238: + the five track metadata operations; D-234: − POST /publishing/b17, GET /publishing/writers; // D-218: + GET /sublabels, GET /sublabels/terms; D-205: − GET /settlements/start; D-198: + GET /settlements/cuts; D-200: + GET /owners/:id/cuts
    // D-174: + GET /settlements/start; D-176: + GET /settlements/admission; D-195: the release preview and apply instead of the import
    expect(m).toEqual(expect.arrayContaining(['GET /auth/me', 'POST /auth/password']));
    expect(m.filter((k) => k.startsWith('GET /orgs') || k.startsWith('POST /orgs'))).toEqual([]);
    // a manager without labels: no label operation
    const bare = allowedOperations(manager([]), ops);
    expect(bare.filter((k) => MANAGER_ANSWER[k] === 'L')).toEqual([]);
    const admin = allowedOperations(orgAdmin, ops);
    expect(admin.sort()).toEqual(API_OPERATIONS.filter((o) => o.access === 'org' || o.access === 'user').map(operationKey).sort());
    expect(allowedOperations(localPrincipal('o'), ops).sort()).toEqual(admin);
    expect(allowedOperations(sysAdmin, ops).sort()).toEqual(
      API_OPERATIONS.filter((o) => o.access === 'system' || o.access === 'user').map(operationKey).sort(),
    );
  });

  it('operationOf finds every operation on its own path, as Express matches (case, trailing slash), and nothing else', () => {
    for (const o of API_OPERATIONS) {
      const concrete = o.path.replace(/:([A-Za-z]+)/g, 'x1');
      expect(operationOf(o.method, concrete), operationKey(o)).toBe(o);
      expect(operationOf(o.method.toUpperCase(), concrete.toUpperCase().replace(/X1/g, 'x1') + '/'), operationKey(o)).toBe(o);
    }
    const key = (m: string, p: string) => {
      const op = operationOf(m, p);
      return op ? operationKey(op) : undefined;
    };
    expect(key('POST', '/Documents/x1/approve')).toBe('POST /documents/:id/approve');
    expect(key('post', '/documents/x1/approve/')).toBe('POST /documents/:id/approve');
    expect(key('POST', '/owners/merge')).toBeUndefined(); // D-339: the merge is gone
    expect(key('GET', '/owners/payables')).toBe('GET /owners/payables');
    expect(key('GET', '/owners/some-id')).toBe('GET /owners/:id');
    expect(key('GET', '/artists/duplicates')).toBe('GET /artists/duplicates');
    expect(key('GET', '/ads/catalog')).toBe('GET /ads/catalog'); // D-342: a static path before /ads/:id
    expect(key('PATCH', '/ads/recoup-terms/x1')).toBe('PATCH /ads/recoup-terms/:id');
    // D-232: the sublabel rule model removed (POST /labels/rules/:id/close before POST /labels/:id/rules)
    expect(key('HEAD', '/owners')).toBe('GET /owners');
    expect(key('GET', '/owners/merge')).toBe('GET /owners/:id'); // the GET route Express would serve
    for (const [m, p] of [
      ['GET', '/nothing'],
      ['DELETE', '/owners/x'],
      ['POST', '/owners/merge//'],
      ['GET', '/owners//'],
      ['GET', '/owners/x/y/z'],
      ['OPTIONS', '/owners'],
      ['GET', ''],
    ] as const)
      expect(key(m, p), `${m} ${p}`).toBeUndefined();
  });
});
