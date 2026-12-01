import { z } from 'zod';
import * as S from '@erp/shared/api-schemas';
import * as R from '@erp/shared/api-responses';
import type { Ability } from '../auth/abilities';

// The API contract as data: one entry per route of /api/v1. The OpenAPI document is built from it, and the tests
// check that it matches the routes Express really has and that real responses fit the response schemas.

export type HttpMethod = 'get' | 'post' | 'patch';

interface OperationBase {
  method: HttpMethod;
  /** Express style (`/owners/:id`). */
  path: string;
  tag: string;
  summary: string;
  query?: z.ZodObject;
  body?: z.ZodType;
  /** Multipart upload with a single `file` part. */
  upload?: boolean;
  /**
   * A write with a preview mode (`dryRun` in its query, D-172): the preview answers 200 and leaves no audit row. Read
   * only by the contract test; the audit hook knows the route from `RESPONSE_SUMMARY_ROUTES`.
   */
  preview?: boolean;
  /** Success status (default 200). */
  status?: 200 | 201;
  /**
   * D-173: with `format=csv` the operation answers `text/csv` (UTF-8 with BOM) instead of `response`: OpenAPI gives a
   * second content, the contract test calls both and checks the csv header.
   */
  csv?: true;
  response: z.ZodType;
  /**
   * Who may call it (D-170): `public` without a session; `user` any session, no organization (`/auth/me`); `system` a
   * system administrator's session or `X-System-Key`; `org` the organization of the session (or `X-Org` of the system
   * administrator). `X-Operator` is required on every write whose access is not `public`.
   */
  access: 'public' | 'user' | 'system' | 'org';
  /** Request headers the operation reads (`X-Operator` on every write, D-140; `X-Org` on `org`). */
  headers?: { name: string; required: boolean; description: string }[];
  /** Error codes worth knowing, as `status code: meaning`. */
  errors?: string[];
  /** D-178: the money answers: the meaning of the response fields goes into the description, for Claude and the docs. */
  explain?: true;
}

/**
 * Every operation that is not public carries the right it needs (D-171, `auth/abilities.ts`): `action`, `subject`
 * and, on the operations of an organization, one `scope` (`label` / `record` / `org`). `access` still decides the
 * chain (who is authenticated, which router); `ability` decides the right.
 */
export type ApiOperation = OperationBase &
  (
    | { access: 'public'; ability?: undefined; readOnly?: undefined }
    | { access: 'user' | 'system' | 'org'; ability: Ability; readOnly?: undefined }
    | ReadOnlyPost
  );

/**
 * A read sent as a POST (D-246), the one exception to «every POST is a write» (D-140): its input is too long for a
 * query string. It needs no `X-Operator`, leaves no audit row and writes nothing (the service reads in a snapshot);
 * the type allows it only on a `post` whose right is `read` / `read_money`. The list of such operations is frozen in
 * `tests/read-only-operations.test.ts`.
 */
interface ReadOnlyPost {
  readOnly: true;
  method: 'post';
  access: 'user' | 'system' | 'org';
  ability: Ability & { action: 'read' | 'read_money' };
}

const list = <T extends z.ZodType>(item: T) => z.array(item);

const OPERATOR_HEADER = {
  name: 'X-Operator',
  required: true,
  description:
    'Name of the operator, URI-encoded (1-200 characters); a write without it is refused: 400 operator_required',
};

const ORG_HEADER = {
  name: 'X-Org',
  required: false,
  description:
    'Id of the organization, for the system administrator only (required for them: 400 org_required), who works in it only under a live support grant of its administrator (D-171: 403 support_required, support_expired); from a user of an organization 403 forbidden (D-170)',
};

const operations: ApiOperation[] = [
  {
    method: 'get',
    path: '/health',
    access: 'public',
    tag: 'system',
    summary: 'Liveness check',
    response: z.object({ ok: z.boolean() }),
  },

  // ---- the login and the organizations (D-170) ----
  {
    method: 'post',
    path: '/auth/login',
    access: 'public',
    tag: 'auth',
    summary:
      'Sign in (D-171): opens a session of one organization and sets the session cookie (erp_session; __Host-erp_session with AUTH_COOKIE_SECURE=1; HttpOnly, SameSite=Strict, 12 h). Several memberships: orgId chooses one',
    body: S.loginBody,
    response: R.meSchema,
    errors: [
      '400 validation_error: also a malformed JSON body or a body that is not JSON',
      '401 invalid_credentials: an unknown login, a wrong password or a disabled user',
      '403 no_membership: the password is right, the user is a member of no organization',
      '403 csrf: an Origin of another site',
      '409 org_choice_required: several memberships and no orgId of them; details.orgs = [{ id, name, role }] (only after a right password)',
      '429 too_many_attempts: too many failed attempts for the login or the address; Retry-After in seconds',
    ],
  },
  {
    method: 'post',
    path: '/auth/logout',
    access: 'public',
    tag: 'auth',
    summary: 'Sign out: revokes the session of the cookie and clears it (idempotent, 200 without a session too)',
    response: R.okSchema,
  },
  {
    method: 'get',
    path: '/auth/me',
    access: 'user',
    ability: { action: 'self', subject: 'session' },
    tag: 'auth',
    summary:
      'The session: the mode, the user, the organization, the role, the labels and the memberships (AUTH_MODE=off: no user, the default organization, role local)',
    response: R.meSchema,
    errors: ['401 unauthenticated: also a revoked or expired session, a suspended membership'],
  },
  {
    method: 'post',
    path: '/auth/password',
    access: 'user',
    ability: { action: 'self', subject: 'session' },
    tag: 'auth',
    summary:
      "Change the user's own password; every other session of the user is revoked, this one stays (a member's write is in the audit of the session's organization, without values)",
    body: S.changeOwnPasswordBody,
    response: R.okSchema,
    errors: ['401 invalid_credentials: a wrong current password', '401 unauthenticated: no session (also AUTH_MODE=off)'],
  },
  {
    method: 'get',
    path: '/orgs',
    access: 'system',
    ability: { action: 'system', subject: 'orgs' },
    tag: 'orgs',
    summary:
      "The organizations with their counts (labels, loaded files, statements, owners, users; no money) and the asking system administrator's live support grant (D-171)",
    response: list(R.orgSummarySchema),
    errors: ['401 unauthenticated', '403 forbidden: not a system administrator'],
  },
  {
    method: 'post',
    path: '/orgs',
    access: 'system',
    ability: { action: 'system', subject: 'orgs' },
    tag: 'orgs',
    summary: 'Create an organization (the id comes from the server)',
    body: S.createOrgBody,
    status: 201,
    response: R.orgSchema,
    errors: ['401 unauthenticated', '403 forbidden', '409 org_name_taken: the name exists (any case)'],
  },
  {
    method: 'get',
    path: '/orgs/:id',
    access: 'system',
    ability: { action: 'system', subject: 'orgs' },
    tag: 'orgs',
    summary: 'One organization with its counts',
    response: R.orgSummarySchema,
    errors: ['404 org_not_found'],
  },
  {
    method: 'get',
    path: '/orgs/:id/users',
    access: 'system',
    ability: { action: 'system', subject: 'users' },
    tag: 'orgs',
    summary: 'The members of an organization with their role and labels (never a password hash; D-171)',
    response: list(R.memberSchema),
    errors: ['404 org_not_found'],
  },
  {
    method: 'post',
    path: '/orgs/:id/users',
    access: 'system',
    ability: { action: 'system', subject: 'users' },
    tag: 'orgs',
    summary:
      'Create a user as a member of an organization with a role (org_admin; label_manager with own labels; D-171). A system administrator is created only by scripts/create-user.ts',
    body: S.createMemberUserBody,
    status: 201,
    response: R.memberSchema,
    errors: [
      '404 org_not_found',
      '404 not_found: a label that is not of the organization',
      '400 validation_error: a label_manager without labels, an org_admin with labels',
      '409 login_taken: the login exists (any case)',
    ],
  },
  {
    method: 'post',
    path: '/orgs/:id/members',
    access: 'system',
    ability: { action: 'system', subject: 'users' },
    tag: 'orgs',
    summary: 'Add an existing user (by login) to an organization with a role and, for a manager, own labels (D-171)',
    body: S.addMemberBody,
    status: 201,
    response: R.memberSchema,
    errors: [
      '404 org_not_found',
      '404 not_found: an unknown login, or a label that is not of the organization',
      '400 validation_error: a system administrator (never a member), a label_manager without labels, an org_admin with labels',
      '409 already_member',
    ],
  },
  {
    method: 'patch',
    path: '/orgs/:id/users/:userId',
    access: 'system',
    ability: { action: 'system', subject: 'users' },
    tag: 'orgs',
    summary:
      "Change a membership: the role, a manager's labels (replaced), active (false suspends it and ends the user's sessions in this organization; D-171)",
    body: S.updateMemberBody,
    response: R.memberSchema,
    errors: [
      '404 org_not_found',
      '404 not_found: not a member, or a label that is not of the organization',
      '409 last_org_admin: the organization would keep no active administrator',
    ],
  },
  {
    method: 'post',
    path: '/orgs/:id/support/enter',
    access: 'system',
    ability: { action: 'system', subject: 'support' },
    tag: 'orgs',
    summary:
      'The system administrator enters an organization as support under a live grant of its administrator (D-171): the session as role support there (then X-Org); a row in the audit of the organization (summary.support = true)',
    response: R.meSchema,
    errors: [
      '404 org_not_found',
      '403 support_required: no grant (also the system key, which has no user)',
      '403 support_expired: the grants ran out',
    ],
  },
  {
    method: 'get',
    path: '/system/users',
    access: 'system',
    ability: { action: 'system', subject: 'users' },
    tag: 'orgs',
    summary: 'Every user with the memberships (never a password hash; D-171)',
    response: list(R.systemUserSchema),
  },
  {
    method: 'patch',
    path: '/system/users/:id',
    access: 'system',
    ability: { action: 'system', subject: 'users' },
    tag: 'orgs',
    summary: 'Disable or enable a user everywhere; disabling ends every session (D-171). No audit row (no organization): the server log',
    body: S.updateSystemUserBody,
    response: R.systemUserSchema,
    errors: ['404 not_found'],
  },
  {
    method: 'post',
    path: '/system/users/:id/password',
    access: 'system',
    ability: { action: 'system', subject: 'users' },
    tag: 'orgs',
    summary: "Set a user's password; every session ends (D-171). No audit row (no organization): the server log",
    body: S.setPasswordBody,
    response: R.okSchema,
    errors: ['404 not_found'],
  },

  // ---- the users of an organization and the support grants (D-171): its org_admin only ----
  {
    method: 'get',
    path: '/users',
    access: 'org',
    ability: { action: 'admin', subject: 'users', scope: 'org' },
    tag: 'users',
    summary: 'The members of the organization with their role and labels (never a password hash)',
    response: list(R.memberSchema),
    errors: ['403 forbidden: not an organization administrator'],
  },
  {
    method: 'post',
    path: '/users',
    access: 'org',
    ability: { action: 'admin', subject: 'users', scope: 'org' },
    tag: 'users',
    summary: 'Create a user as a member of the organization with a role (a label_manager with own labels of the organization)',
    body: S.createMemberUserBody,
    status: 201,
    response: R.memberSchema,
    errors: [
      '403 forbidden',
      '404 not_found: a label that is not of the organization',
      '400 validation_error: a label_manager without labels, an org_admin with labels',
      '409 login_taken: the login exists (any case, any organization)',
    ],
  },
  {
    method: 'patch',
    path: '/users/:id',
    access: 'org',
    ability: { action: 'admin', subject: 'users', scope: 'org' },
    tag: 'users',
    summary:
      "Change a member: the role, a manager's labels (replaced), active (false suspends the membership and ends the user's sessions here)",
    body: S.updateMemberBody,
    response: R.memberSchema,
    errors: [
      '403 forbidden',
      '404 not_found: not a member of the organization, or a label that is not of it',
      '409 last_org_admin: the organization would keep no active administrator',
    ],
  },
  {
    method: 'post',
    path: '/users/:id/password',
    access: 'org',
    ability: { action: 'admin', subject: 'users', scope: 'org' },
    tag: 'users',
    summary: "Set a member's password; every session of the user ends",
    body: S.setPasswordBody,
    response: R.okSchema,
    errors: [
      '403 forbidden: not an organization administrator, or the user is also a member of another organization (the system administrator resets it then)',
      '404 not_found: not a member',
    ],
  },
  {
    method: 'get',
    path: '/support',
    access: 'org',
    ability: { action: 'admin', subject: 'support', scope: 'org' },
    tag: 'users',
    summary: 'The support grants of the organization, the 50 newest (expired and revoked too)',
    response: list(R.supportGrantSchema),
    errors: ['403 forbidden'],
  },
  {
    method: 'post',
    path: '/support',
    access: 'org',
    ability: { action: 'admin', subject: 'support', scope: 'org' },
    tag: 'users',
    summary:
      'Grant a system administrator (by login) support access to the organization until expiresAt (default 24 h, at most 7 days): read and read money; write too with write: true (never approve, pay or admin)',
    body: S.grantSupportBody,
    status: 201,
    response: R.supportGrantSchema,
    errors: [
      '403 forbidden',
      '404 not_found: the login is not an active system administrator (the same answer as an unknown one)',
      '400 validation_error: expiresAt in the past or more than 7 days ahead',
    ],
  },
  {
    method: 'post',
    path: '/support/:id/revoke',
    access: 'org',
    ability: { action: 'admin', subject: 'support', scope: 'org' },
    tag: 'users',
    summary: 'Revoke a support grant at once (idempotent)',
    response: R.supportGrantSchema,
    errors: ['403 forbidden', '404 not_found: not a grant of the organization'],
  },

  {
    method: 'get',
    path: '/search',
    access: 'org',
    ability: { action: 'read', subject: 'catalog', scope: 'record' },
    tag: 'system',
    summary:
      'Global search: owners (name, aliases), pseudonyms, tracks, documents, labels; at most 10 per kind (17 N10)',
    query: S.searchQuery,
    response: R.searchResultSchema,
    errors: ['400 validation_error: q is empty or kinds has an unknown kind'],
  },

  // ---- owners ----
  {
    method: 'get',
    path: '/owners',
    access: 'org',
    ability: { action: 'read', subject: 'owners', scope: 'label' },
    tag: 'owners',
    summary: 'Owners (merged ones are hidden); under a label (`label=`) those visible under it (D-168)',
    query: S.ownersQuery,
    response: R.listOrPage(R.ownerSchema),
    errors: ['404 not_found: label'],
  },
  {
    method: 'post',
    path: '/owners',
    access: 'org',
    ability: { action: 'write', subject: 'owners', scope: 'org' },
    tag: 'owners',
    summary: 'Create an owner',
    body: S.createOwnerBody,
    status: 201,
    response: R.ownerSchema,
    errors: ['409 possible_duplicate: records with the same name exist; repeat with force=true'],
  },
  {
    method: 'post',
    path: '/owners/merge',
    access: 'org',
    ability: { action: 'approve', subject: 'owners', scope: 'org' },
    tag: 'owners',
    summary: 'Merge an unconfirmed owner into the confirmed one',
    body: S.mergeOwnersBody,
    response: R.ownerSchema,
  },
  {
    method: 'get',
    path: '/owners/payables',
    explain: true,
    access: 'org',
    ability: { action: 'read_money', subject: 'owners', scope: 'label' },
    tag: 'owners',
    summary: 'Payables of every owner from one calculation: the balance fields, the payout gate, counts (17 N4), or for a list of owner ids (their reach only, D-163); under a label the book of that label of the owners visible under it (D-168); asOf: the cut at the end of a month, area: the gate of an area only (D-173)',
    query: S.payablesAsOfQuery,
    response: R.payablesSchema,
  },
  {
    method: 'get',
    path: '/owners/:id',
    access: 'org',
    ability: { action: 'read', subject: 'owners', scope: 'record' },
    tag: 'owners',
    summary: 'Owner with artists, tracks, documents, contracts and publishing terms',
    response: R.ownerDetailSchema,
  },
  {
    method: 'get',
    path: '/owners/:id/cuts',
    access: 'org',
    ability: { action: 'read_money', subject: 'owners', scope: 'label' },
    tag: 'owners',
    summary:
      'The cuts of an owner (D-200): per label with cuts (label=, or every label the owner has a book in), per cut by date its positions at the cut (D-181), the operations of the owner attributed to it and the movement of the book since the previous cut (earned, paid, ads, the rest, payable); last «after the last cut» = now less the last cut. calculate() and payable are unchanged',
    query: S.cutListQuery,
    response: R.ownerCutsSchema,
    errors: ['404 not_found: the owner or the label'],
  },
  {
    method: 'get',
    path: '/owners/:id/balance',
    explain: true,
    access: 'org',
    ability: { action: 'read_money', subject: 'owners', scope: 'label' },
    tag: 'owners',
    summary: 'Owner balance: earned, recouped, paid, payable, with the book of every label; under a label (`label=`) the book of that label alone (D-168); asOf: the cut at the end of a month, area: the gate of an area only (D-173); cut: the balance at a cut of a label (D-208, the book of its label; the payout is always of today)',
    query: S.balanceQuery,
    response: R.balanceSchema,
    errors: ['404 not_found: the owner or the cut', '400 cut_with_as_of: cut and asOf together (D-208)', '409 cut_label_mismatch: label= is not the label of the cut (D-208)'],
  },
  {
    method: 'post',
    path: '/owners/:id/payouts',
    access: 'org',
    ability: { action: 'pay', subject: 'settlements', scope: 'label' },
    tag: 'owners',
    summary: 'Payout button: pays the payable of the label\'s book (labelId), with a snapshot (D-168); area (master by default) pays min(payable of the area, payable of the book), the snapshot stores it (D-173). With artistId (D-291) it pays one pseudonym of the owner: its position in the book (both areas unless area is named), recorded on the pseudonym; the checks of the owner apply, the threshold to this amount',
    body: S.createPayoutBody,
    status: 201,
    response: R.operationSchema,
    errors: [
      '400 label_required: no labelId',
      '422 payout_blocked: a previous payout has no payment proof yet',
      '422 no_contract_for_label: the owner has an approved contract, but none with this label (D-169)',
      '400 artist_not_of_owner | 404 not_found: artistId is not a pseudonym of this owner (D-291)',
    ],
  },

  // ---- artists ----
  {
    method: 'get',
    path: '/artists',
    access: 'org',
    ability: { action: 'read', subject: 'artists', scope: 'label' },
    tag: 'artists',
    summary:
      'Artists (merged ones are folded into the survivor), each with its owner, the ids merged into it, its tracks, open split rows and participations, contracts and open rows without a document (P11, D-167); no money; under a label those visible under it (D-168)',
    query: S.artistsQuery,
    response: R.listOrPage(R.artistListItemSchema),
  },
  {
    method: 'get',
    path: '/artists/balances',
    explain: true,
    access: 'org',
    ability: { action: 'read_money', subject: 'artists', scope: 'label' },
    tag: 'artists',
    summary:
      'The money of a list of pseudonyms (the visible rows of P11, D-167): one calculation over the union of their reaches, then the artist row of each; ids (at most 200) filters the answer, without it every pseudonym from the full calculation',
    query: S.artistBalancesQuery,
    response: R.artistBalancesSchema,
    errors: ['400 validation_error: more than 200 ids'],
  },
  {
    method: 'get',
    path: '/artists/duplicates',
    access: 'org',
    ability: { action: 'read', subject: 'artists', scope: 'record' },
    tag: 'artists',
    summary:
      'Groups of artists with the same normalised pseudonym, with usage and ISRCs without a split (17 N11)',
    response: R.duplicatesSchema,
  },
  {
    method: 'post',
    path: '/artists',
    access: 'org',
    ability: { action: 'write', subject: 'artists', scope: 'org' },
    tag: 'artists',
    summary: 'Create an artist',
    body: S.createArtistBody,
    status: 201,
    response: R.artistSchema,
    errors: ['409 possible_duplicate: artists with this pseudonym exist; repeat with force=true'],
  },
  {
    method: 'get',
    path: '/artists/:id',
    access: 'org',
    ability: { action: 'read', subject: 'artists', scope: 'record' },
    tag: 'artists',
    summary:
      'The card of a pseudonym (P12, D-165): owner, the ids merged into it, tracks, contracts, split rows and participations by every id, the documents they cite; a merged id answers for the survivor',
    response: R.artistDetailSchema,
  },
  {
    method: 'get',
    path: '/artists/:id/balance',
    explain: true,
    access: 'org',
    ability: { action: 'read_money', subject: 'artists', scope: 'label' },
    tag: 'artists',
    summary:
      'The money of one pseudonym from the units of its reach (D-165): the artist row of the owner balance (earned, waiting by reason, recouped, unrecouped, tracks), its advertising, payouts and positions; the period shapes the per-period fields as in the owner balance; under a label its book (D-168)',
    query: S.labelPeriodQuery,
    response: R.artistBalanceSchema,
  },
  {
    method: 'get',
    path: '/zero/participants/:id/balance',
    access: 'org',
    ability: { action: 'read_money', subject: 'artists', scope: 'label' },
    tag: 'artists',
    summary:
      'D-304: the balance of the pseudonym a participant of zero-erp maps to (links.zero_participant, D-302): its position and the payout gate, the numbers of GET /artists/:id/balance; 404 zero_participant_unmapped without a map row. Read by the artist card of zero-erp with the read token; detail=1 adds the breakdown: tracks, publishing lines, operations, advances, ads (D-307)',
    query: S.zeroBalanceQuery,
    response: R.zeroParticipantBalanceSchema,
  },
  {
    method: 'post',
    path: '/artists/:id/owner',
    access: 'org',
    ability: { action: 'approve', subject: 'artists', scope: 'org' },
    tag: 'artists',
    summary: 'Assign an owner to an artist',
    body: S.assignOwnerBody,
    response: R.artistSchema,
  },

  // ---- tracks ----
  { method: 'get', path: '/tracks', access: 'org', ability: { action: 'read', subject: 'tracks', scope: 'org' }, tag: 'tracks', summary: 'Tracks', query: S.pageQuery, response: R.listOrPage(R.trackSchema) },
  {
    method: 'post',
    path: '/tracks',
    access: 'org',
    ability: { action: 'write', subject: 'tracks', scope: 'org' },
    tag: 'tracks',
    summary: 'Create a track',
    body: S.createTrackBody,
    status: 201,
    response: R.trackSchema,
  },
  {
    method: 'patch',
    path: '/tracks/:id',
    access: 'org',
    ability: { action: 'write', subject: 'tracks', scope: 'record' },
    tag: 'tracks',
    summary: 'Set the ISRC and UPC of a track and/or its free note (null or empty clears the note)',
    body: S.updateTrackBody,
    response: R.trackSchema,
  },
  {
    method: 'get',
    path: '/tracks/summary',
    explain: true,
    access: 'org',
    ability: { action: 'read_money', subject: 'tracks', scope: 'label' },
    tag: 'tracks',
    summary:
      'Every track with B, C, ours and net from one calculation, optionally for one account and report month, or for a list of ISRCs (17 N5, D-162)',
    query: S.trackSummaryQuery,
    response: R.trackSummarySchema,
  },
  {
    method: 'get',
    path: '/tracks/catalog',
    access: 'org',
    ability: { action: 'read', subject: 'tracks', scope: 'label' },
    tag: 'tracks',
    summary:
      'One page of the ISRCs of the catalog (D-262): every ISRC that earns or is registered (D-162), under a label the ISRCs of its units (D-168); found by `q` in the meta title, a pseudonym of a split row or participation, or the ISRC; sorted by ISRC or by the shown title; always paged (50 by default, at most 500). Only the ISRCs: their names come from POST /tracks/query, their money from POST /money/master/query. No money, no calculation',
    query: S.trackCatalogQuery,
    response: R.trackCatalogPageSchema,
  },
  {
    method: 'get',
    path: '/releases/catalog',
    access: 'org',
    ability: { action: 'read', subject: 'releases', scope: 'label' },
    tag: 'releases',
    summary:
      'One page of the UPCs of the catalog of the releases (D-271): under a label the UPCs of its files, its registry rows and the catalog rows of its ISRCs; under «Все» every one; found by `q` in the shown title or the UPC; sorted by UPC, shown title or release date; always paged (50 by default, at most 500). Only the UPCs: their names come from POST /releases/query, their money from POST /money/master/query. No money, no calculation',
    query: S.releaseCatalogQuery,
    response: R.releaseCatalogPageSchema,
  },
  {
    method: 'post',
    path: '/releases/query',
    access: 'org',
    ability: { action: 'read', subject: 'releases', scope: 'record' },
    readOnly: true,
    tag: 'releases',
    summary:
      "The release directory (D-271), a read sent as a POST (D-246): by UPC the release meta (open to all), the titles of the registry and of the reports, its tracks and pseudonyms and the registry rows of the labels the user sees; another book's UPC is absent unless it has a release meta (then only that). No money",
    body: S.releasesQueryBody,
    response: R.releasesQueryResponseSchema,
    errors: ['400 validation_error: not a UPC (11 to 14 digits), or more than 1000'],
  },
  {
    method: 'post',
    path: '/tracks/query',
    access: 'org',
    ability: { action: 'read', subject: 'tracks', scope: 'record' },
    readOnly: true,
    tag: 'tracks',
    summary:
      'The track directory of some ISRCs (D-245, D-246): the tracks by ISRC with every title as it is stored, and the releases (by UPC) and pseudonyms (by id) those tracks name, each once. A read sent as a POST: no X-Operator, no audit row, nothing written. No money. An ISRC the organization does not know is absent from the answer. A manager of some labels gets the catalog side of any ISRC (catalogTitle, meta, catalogLabel) and the report side (reportTitle, upcs, artists) only of an ISRC of its labels: on another one they are null, and its releases and pseudonyms are not in the maps',
    body: S.tracksQueryBody,
    response: R.tracksQueryResponseSchema,
    errors: ['400 validation_error: no ISRC, more than 1000 ISRCs, or a string that is not an ISRC'],
  },
  {
    method: 'post',
    path: '/money/master/query',
    explain: true,
    access: 'org',
    ability: { action: 'read_money', subject: 'tracks', scope: 'label' },
    readOnly: true,
    tag: 'tracks',
    summary:
      'The master money as rows (D-248): B, C (by reason), ours and net of one release (the lines of a UPC that carry an ISRC) or of a list of ISRCs, one row per ISRC, per report month or per both, with the sums of all of them, from one calculation of those units alone. A read sent as a POST (D-246): no X-Operator, no audit row, nothing written. Under a label (?label=) only the units of its files and, for a list, only the ISRCs of those files; a key without units has no row. The same money as GET /tracks/summary?isrcs=, without names; the money of a release is read only here since D-257 (GET /releases/:upc gives the tracks without money)',
    query: S.masterQueryQuery,
    body: S.masterQueryBody,
    response: R.masterRowsSchema,
    errors: ['400 validation_error: more than 5000 ISRCs, a string that is not an ISRC, a month that is not YYYY-MM, an unknown grain or scope, a key the body does not have (the label is named in the query only)', '404 not_found: the label is unknown'],
  },
  {
    method: 'get',
    path: '/tracks/:isrc/money',
    explain: true,
    access: 'org',
    ability: { action: 'read_money', subject: 'tracks', scope: 'org' },
    tag: 'tracks',
    summary: 'Whose money of one ISRC by month: allocations with labels, the state after every layer (17 N6)',
    response: R.trackMoneySchema,
  },
  {
    method: 'get',
    path: '/tracks/:isrc/breakdown/:month',
    access: 'org',
    ability: { action: 'read_money', subject: 'tracks', scope: 'org' },
    tag: 'tracks',
    summary: 'Platform and country rows of one report month of an ISRC, loaded files only (17 N7)',
    response: R.trackBreakdownSchema,
  },
  {
    method: 'get',
    path: '/releases/:upc',
    access: 'org',
    ability: { action: 'read_money', subject: 'releases', scope: 'label' },
    tag: 'releases',
    summary:
      'One release: its header, tracks (ISRC, title, pseudonyms), cover and registry rows (17 N9); no money and no calculation since D-257: the money of the tracks and of the report months is POST /money/master/query (scope release). Under a label the tracks of the pairs (ISRC, UPC) of its files and its visible tracks (D-168); 404 when the UPC has none of them and no registry row',
    query: S.releaseQuery,
    response: R.releaseSchema,
  },
  {
    method: 'get',
    path: '/documents/:id/uses',
    access: 'org',
    ability: { action: 'read_money', subject: 'documents', scope: 'record' },
    tag: 'documents',
    summary: 'Where a document is used and the category C money that waits for it (17 N13)',
    response: R.documentUsesSchema,
  },
  {
    method: 'get',
    path: '/tracks/:isrc/explain',
    access: 'org',
    ability: { action: 'read_money', subject: 'tracks', scope: 'org' },
    tag: 'tracks',
    summary: 'Explain the money of one ISRC: lines, split, participations, the state after every layer',
    response: R.explainSchema,
  },

  // ---- documents and contracts ----
  {
    method: 'get',
    path: '/documents',
    access: 'org',
    ability: { action: 'read', subject: 'documents', scope: 'label' },
    tag: 'documents',
    summary:
      'Documents, filtered by owner, status, kind and a title substring (17 N12); under a label (`label=`) those of the label and those without a label (D-169)',
    query: S.documentsQuery,
    response: R.listOrPage(R.documentSchema),
    errors: ['404 not_found: label'],
  },
  {
    method: 'post',
    path: '/documents',
    access: 'org',
    ability: { action: 'write', subject: 'documents', scope: 'label' },
    tag: 'documents',
    summary: 'Create a document, optionally under an own label (D-169: a contract opens the label of its document; none = any label)',
    body: S.createDocumentBody,
    status: 201,
    response: R.documentSchema,
    errors: ['404 not_found: label'],
  },
  {
    method: 'patch',
    path: '/documents/:id',
    access: 'org',
    ability: { action: 'approve', subject: 'documents', scope: 'org' },
    tag: 'documents',
    summary: 'Set or clear (null = any label) the own label of a document (D-169)',
    body: S.setDocumentLabelBody,
    response: R.documentSchema,
    errors: ['404 not_found: label or document'],
  },
  {
    method: 'post',
    path: '/documents/:id/attach',
    access: 'org',
    ability: { action: 'write', subject: 'documents', scope: 'record' },
    tag: 'documents',
    summary: 'Attach the file of a document',
    body: S.attachFileBody,
    response: R.documentSchema,
  },
  {
    method: 'post',
    path: '/documents/:id/approve',
    access: 'org',
    ability: { action: 'approve', subject: 'documents', scope: 'org' },
    tag: 'documents',
    summary: 'Approve a document',
    body: S.approveBody,
    response: R.documentSchema,
  },
  {
    method: 'post',
    path: '/contracts',
    access: 'org',
    ability: { action: 'write', subject: 'documents', scope: 'record' },
    tag: 'documents',
    summary: 'Create a contract of an owner for artists',
    body: S.createContractBody,
    status: 201,
    response: R.createdContractSchema,
  },

  // ---- splits ----
  {
    method: 'get',
    path: '/splits/catalog',
    access: 'org',
    ability: { action: 'read', subject: 'splits', scope: 'label' },
    tag: 'splits',
    summary:
      'One page of the ISRCs of the splits page (D-283, P15): the ISRCs of the catalog of P5 (under a label the same set) and, under «Все», every ISRC with a split or a participation; found by `q` as GET /tracks/catalog, filtered by `artistId` (a split row or a participation of the pseudonym) and `state` (split, unconfirmed, none, participation), sorted by ISRC or by the shown title; always paged (50 by default, at most 500). Only the ISRCs: their splits come from POST /splits/query, their names from POST /tracks/query. No money, no calculation',
    query: S.splitCatalogQuery,
    response: R.trackCatalogPageSchema,
  },
  {
    method: 'post',
    path: '/splits/query',
    access: 'org',
    ability: { action: 'read', subject: 'splits', scope: 'record' },
    readOnly: true,
    tag: 'splits',
    summary:
      'The splits and participations of some ISRCs (D-283), a read sent as a POST (D-246): one entry per asked ISRC in ISRC order with every split (any period, oldest first, the pseudonyms and document status) and every participation; an ISRC without either is absent; another book\'s ISRC is absent for a manager of some labels. No money',
    body: S.splitsQueryBody,
    response: R.splitsQueryResponseSchema,
    errors: ['400 validation_error: no ISRC, more than 1000 ISRCs, or a string that is not an ISRC'],
  },
  {
    method: 'get',
    path: '/splits',
    access: 'org',
    ability: { action: 'read', subject: 'splits', scope: 'record' },
    tag: 'splits',
    summary: 'Splits with artist names and document status',
    query: S.listQuery,
    response: R.splitListSchema,
  },
  {
    method: 'post',
    path: '/splits',
    access: 'org',
    ability: { action: 'write', subject: 'splits', scope: 'record' },
    tag: 'splits',
    summary: 'Create a split for a period',
    body: S.createSplitBody,
    status: 201,
    response: R.splitSchema,
  },
  {
    method: 'post',
    path: '/splits/change',
    access: 'org',
    ability: { action: 'approve', subject: 'splits', scope: 'org' },
    tag: 'splits',
    summary: 'Change a split from a date (the previous one is closed)',
    body: S.changeSplitBody,
    status: 201,
    response: R.splitSchema,
  },
  {
    method: 'post',
    path: '/splits/import',
    access: 'org',
    ability: { action: 'write', subject: 'splits', scope: 'label' },
    tag: 'splits',
    summary:
      'Import splits from a csv or xlsx (D-172, columns of SPLIT_IMPORT_COLUMNS) under an own label: dryRun=1 (default) is the preview (200, every row classified, nothing written, no audit row); dryRun=0 applies all or nothing in one transaction (201, the created split, pseudonym and owner ids). A label manager may only create: a change or an owner assignment is a forbidden row. The label is checked before the body is received',
    query: S.splitImportQuery,
    upload: true,
    preview: true,
    status: 201,
    response: R.splitImportSchema,
    errors: [
      '400 label_required: no label=',
      '404 not_found: label',
      '400 import_header: a required column is missing or a column is unknown (details { missing, unknown })',
      '400 validation_error: not a .csv or .xlsx',
      '413 import_too_large: more than 5000 rows or 10 MB',
      '422 import_invalid: the apply with error rows (details { rows: [{ line, code }] (first 200), errors }) or a refusal of the facade while writing (details { group, cause }); nothing is written',
    ],
  },
  {
    method: 'post',
    path: '/splits/buyout',
    access: 'org',
    ability: { action: 'approve', subject: 'splits', scope: 'org' },
    tag: 'splits',
    summary: 'Buyout: the seller share becomes zero on the listed ISRCs',
    body: S.buyoutBody,
    status: 201,
    response: list(R.splitSchema),
  },
  {
    method: 'post',
    path: '/splits/:id/confirm',
    access: 'org',
    ability: { action: 'approve', subject: 'splits', scope: 'org' },
    tag: 'splits',
    summary: 'Confirm a split with a document',
    body: S.confirmSplitBody,
    response: R.splitSchema,
  },

  // ---- participations ----
  {
    method: 'get',
    path: '/participations',
    access: 'org',
    ability: { action: 'read', subject: 'splits', scope: 'record' },
    tag: 'splits',
    summary: 'Participations (top, pool, artist share, label share) with pseudonyms and document status',
    query: S.participationsQuery,
    response: R.participationListSchema,
  },
  {
    method: 'post',
    path: '/participations',
    access: 'org',
    ability: { action: 'write', subject: 'splits', scope: 'record' },
    tag: 'splits',
    summary: 'Create a participation; its start is floored to the month start',
    body: S.createParticipationBody,
    status: 201,
    response: R.participationSchema,
    errors: ['400 validation_error: invalid base/funded_from combination or period'],
  },
  {
    method: 'post',
    path: '/participations/:id/close',
    access: 'org',
    ability: { action: 'approve', subject: 'splits', scope: 'org' },
    tag: 'splits',
    summary: 'End a participation at a date (exclusive)',
    body: S.closeValidToBody,
    response: R.participationSchema,
  },

  // ---- labels ----
  {
    method: 'get',
    path: '/labels',
    access: 'org',
    ability: { action: 'read', subject: 'labels', scope: 'org' },
    tag: 'labels',
    summary: 'Own labels with their Believe strings and accounts (no sublabel since D-232: the register is GET /sublabels)',
    response: list(R.labelListItemSchema),
  },
  {
    method: 'post',
    path: '/labels',
    access: 'org',
    ability: { action: 'admin', subject: 'labels', scope: 'org' },
    tag: 'labels',
    summary: 'Create an own label',
    body: S.createLabelBody,
    status: 201,
    response: R.labelSchema,
    errors: ['409 label_name_taken: a label with this name exists in the organization'],
  },
  {
    method: 'post',
    path: '/labels/:id/accounts',
    access: 'org',
    ability: { action: 'admin', subject: 'labels', scope: 'org' },
    tag: 'labels',
    summary: 'Register a Believe account under an own label (D-168): the units of the account that lead to another own label are the signal labelOutsideAccount',
    body: S.addAccountBody,
    status: 201,
    response: R.labelSchema,
    errors: ['409 account_taken: the account already belongs to a label'],
  },
  {
    method: 'post',
    path: '/labels/:id/accounts/:account/remove',
    access: 'org',
    ability: { action: 'admin', subject: 'labels', scope: 'org' },
    tag: 'labels',
    summary: 'Remove a Believe account from an own label (D-169), only while no file of the account is loaded or being loaded',
    response: R.labelSchema,
    errors: [
      '404 not_found: the label is unknown or the account is not registered under it',
      '409 account_has_files: the account has files loaded or being loaded (details { account, files })',
    ],
  },
  {
    method: 'post',
    path: '/labels/:id/aliases',
    access: 'org',
    ability: { action: 'admin', subject: 'labels', scope: 'org' },
    tag: 'labels',
    summary: 'Register a Believe label string as an alias of the label',
    body: S.addAliasBody,
    status: 201,
    response: R.labelSchema,
    errors: ['409 alias_taken: the string already belongs to a label'],
  },

  // ---- the sublabels (D-217, D-218): a register of names and the terms on a track; the money does not read them yet ----
  {
    method: 'get',
    path: '/sublabels',
    access: 'org',
    ability: { action: 'read', subject: 'labels', scope: 'org' },
    tag: 'labels',
    summary: 'The sublabels (D-217): the register of names, with the tracks of a term in force this month and the live terms without a document',
    response: list(R.sublabelListItemSchema),
  },
  {
    method: 'post',
    path: '/sublabels',
    access: 'org',
    ability: { action: 'admin', subject: 'labels', scope: 'org' },
    tag: 'labels',
    summary: 'A new sublabel (D-217): a name only, unique in the organization without case',
    body: S.sublabelNameBody,
    status: 201,
    response: R.sublabelSchema,
    errors: ['409 sublabel_name_taken: a sublabel with this name exists'],
  },
  {
    method: 'patch',
    path: '/sublabels/:id',
    access: 'org',
    ability: { action: 'admin', subject: 'labels', scope: 'org' },
    tag: 'labels',
    summary: 'Rename a sublabel (D-217)',
    body: S.sublabelNameBody,
    response: R.sublabelSchema,
    errors: ['404 not_found: sublabel', '409 sublabel_name_taken: another sublabel has this name'],
  },
  {
    method: 'get',
    path: '/sublabels/terms',
    access: 'org',
    ability: { action: 'read', subject: 'labels', scope: 'org' },
    tag: 'labels',
    summary:
      'The terms of the sublabels on tracks (D-217): of one sublabel, of one ISRC (its history), in force in a month, without a document; with the title of the track, the status of the document and the state today. No money',
    query: S.sublabelTermsQuery,
    response: list(R.sublabelTermListItemSchema),
  },
  {
    method: 'get',
    path: '/sublabels/:id/report',
    access: 'org',
    ability: { action: 'read_money', subject: 'labels', scope: 'org' },
    tag: 'labels',
    summary:
      'The report of a sublabel by its terms (D-219): track × report month, the label share after the artists and the participations, the percent of the term, the part of the sublabel, confirmed or waiting with the reason; months and the total; currentAmount = what the sublabel rules in force give today (the money is still paid by them). Its own part only: no gross of a track, no artists, nothing of ours. format=csv: one sheet (UTF-8 with BOM, `;`, every field quoted)',
    query: S.sublabelReportQuery,
    csv: true,
    response: R.sublabelReportSchema,
    errors: ['404 not_found: sublabel'],
    explain: true,
  },
  {
    method: 'get',
    path: '/sublabels/suggestions',
    access: 'org',
    ability: { action: 'read_money', subject: 'labels', scope: 'org' },
    tag: 'labels',
    summary:
      'Hints (D-219, D-224): per sublabel, the tracks whose Believe label string is an alias of the sublabel in report months no term covers (every loaded month, or `month`), with the strings, the first and last such month and their net. A hint only: the money never reads the label string of a sublabel term',
    query: S.sublabelSuggestionsQuery,
    response: R.sublabelSuggestionsSchema,
  },
  {
    method: 'post',
    path: '/sublabels/:id/terms',
    access: 'org',
    ability: { action: 'approve', subject: 'labels', scope: 'org' },
    tag: 'labels',
    summary:
      'Terms of a sublabel on tracks (D-218): the percent of the label share after the artists and the participations from a month, for every track or per track, on one document (none = the money waits). dryRun=1 (default) is the preview (200, every row classified: new, closes the open term at its start, unchanged, or an error; nothing written, no audit row); dryRun=0 writes all or nothing (201). A term is never edited',
    query: S.sublabelTermsAddQuery,
    body: S.sublabelTermsBody,
    preview: true,
    status: 201,
    response: R.sublabelTermsResultSchema,
    errors: [
      '404 not_found: sublabel or document',
      '400 document_kind: the document is not of a split kind',
      '400 too_many_terms: more than 5000 tracks',
      '422 terms_invalid: the apply with error rows (details { rows: [{ line, isrc, code }] (first 200), errors }); nothing is written',
    ],
  },
  {
    method: 'post',
    path: '/sublabels/terms/:id/close',
    access: 'org',
    ability: { action: 'approve', subject: 'labels', scope: 'org' },
    tag: 'labels',
    summary: 'Close an open term from a month (D-218): the track is not the sublabel\'s from then on (floored to the month, exclusive)',
    body: S.sublabelTermCloseBody,
    response: R.sublabelTermSchema,
    errors: ['404 not_found: term', '409 term_closed: the term is closed already', '400 empty_period: the end is not after the start'],
  },
  {
    method: 'post',
    path: '/sublabels/terms/:id/cancel',
    access: 'org',
    ability: { action: 'approve', subject: 'labels', scope: 'org' },
    tag: 'labels',
    summary: 'Cancel a mistaken term (D-218): only the latest of its ISRC; the term it had closed is open again; the row stays with who, when and why',
    body: S.sublabelTermCancelBody,
    response: R.sublabelTermCancelSchema,
    errors: ['404 not_found: term', '409 term_not_last: a later term of the ISRC exists', '400 validation_error: no reason'],
  },
  {
    method: 'post',
    path: '/sublabels/terms/document',
    access: 'org',
    ability: { action: 'approve', subject: 'labels', scope: 'org' },
    tag: 'labels',
    summary: 'Attach a document to terms that have none (D-218): the one allowed change of a term',
    body: S.sublabelTermsDocumentBody,
    response: list(R.sublabelTermSchema),
    errors: ['404 not_found: term or document', '400 document_kind: the document is not of a split kind', '409 term_has_document: a term has a document already'],
  },
  // ---- sources and publishing ----
  {
    method: 'get',
    path: '/sources/files',
    access: 'org',
    ability: { action: 'read', subject: 'sources', scope: 'label' },
    tag: 'sources',
    summary: 'Believe files and B17 statements, each with its label; under a label (`label=`) those loaded under it (D-169)',
    query: S.sourceFilesQuery,
    response: R.sourceFilesSchema,
    errors: ['404 not_found: label'],
  },
  {
    method: 'get',
    path: '/sources/lines',
    access: 'org',
    ability: { action: 'read_money', subject: 'sources', scope: 'label' },
    tag: 'sources',
    summary: 'Lines of the Believe reports with filters, sorting and totals; under a label (`label=`) over its files only (D-169)',
    query: S.sourceLinesQuery,
    response: R.sourceLinesPageSchema,
    errors: ['404 not_found: label'],
  },
  {
    method: 'get',
    path: '/sources/lines/facets',
    access: 'org',
    ability: { action: 'read', subject: 'sources', scope: 'label' },
    tag: 'sources',
    summary: 'Values for the filters of the lines page; under a label (`label=`) over its files only (D-169)',
    query: S.sourceFacetsQuery,
    response: R.sourceFacetsSchema,
    errors: ['404 not_found: label'],
  },
  {
    method: 'post',
    path: '/sources/believe',
    access: 'org',
    ability: { action: 'write', subject: 'sources', scope: 'label' },
    tag: 'sources',
    summary:
      'Upload a Believe report (csv or zip, streamed) under an own label (D-169): the account of the file name must be registered under that label. The label is checked before the body is received',
    query: S.uploadLabelQuery,
    upload: true,
    status: 201,
    response: R.sourceFileSchema,
    errors: [
      '400 label_required: no label=',
      '404 not_found: label',
      '400 validation_error: the file name is not <reportId>_<account>_<from>_<to>.csv[.zip]',
      '422 account_unregistered: the account of the file is registered under no label (details { account })',
      '422 account_of_other_label: the account belongs to another own label (details { account, labelId, labelName })',
      '409 duplicate_period: a file for this account and month is already loaded (details { existingFileId })',
      '409 duplicate_file: the same file (sha256) is already loaded (details { existingFileId })',
    ],
  },

  // ---- reports ----
  {
    method: 'get',
    path: '/reconciliation',
    explain: true,
    access: 'org',
    ability: { action: 'read_money', subject: 'reports', scope: 'org' },
    tag: 'reports',
    summary: 'Completeness check per source and month',
    query: S.periodQuery,
    response: list(R.reconciliationRowSchema),
  },
  {
    method: 'get',
    path: '/signals',
    access: 'org',
    ability: { action: 'read_money', subject: 'reports', scope: 'label' },
    tag: 'reports',
    summary: 'Money without a recipient, ISRCs without a split, ambiguous writers, operations without a label, label strings outside their account, ads without a label or outside their book (D-169); under a label (`label=`) the units of that label (D-168)',
    query: S.listQuery.extend(S.labelPeriodQuery.shape),
    response: R.signalsSchema,
  },
  {
    method: 'get',
    path: '/overview',
    explain: true,
    access: 'org',
    ability: { action: 'read_money', subject: 'reports', scope: 'org' },
    tag: 'reports',
    summary: 'Overview in one calculation: reconciliation, its totals (all, per source, per account), C queue summary, signal counts, file counts',
    query: S.periodQuery,
    response: R.overviewSchema,
  },
  {
    method: 'get',
    path: '/queue/:reason',
    explain: true,
    access: 'org',
    ability: { action: 'read_money', subject: 'reports', scope: 'label' },
    tag: 'reports',
    summary: 'One reason of the waiting money (category C) grouped by what to fix',
    query: S.queueQuery,
    response: R.queuePageSchema,
    errors: ['400 validation_error: unknown reason'],
  },

  // ---- settlements ----
  {
    method: 'get',
    path: '/settlements/operations',
    access: 'org',
    ability: { action: 'read_money', subject: 'settlements', scope: 'label' },
    tag: 'settlements',
    summary:
      'Operations with the owner name, pseudonym and label name, filtered (17 N14); under a label (`label=`) those of it (D-168); by the stored kind (`kind`, or its alias `meaning`) and the label source (`labelSource=default`: the history put under 0to8 by default, D-173)',
    query: S.operationsQuery,
    response: R.listOrPage(R.operationSchema),
  },
  {
    method: 'post',
    path: '/settlements/operations',
    access: 'org',
    ability: { action: 'pay', subject: 'settlements', scope: 'label' },
    tag: 'settlements',
    summary:
      'Record an advance, a deduction or a credit (or a migrated payout) under a label (labelId, D-168), of an explicit kind or of the kind its fields give (D-173); the label source is operator',
    body: S.createOperationBody,
    status: 201,
    response: R.operationSchema,
    errors: [
      '400 label_required: no labelId',
      '404 not_found: label',
      '400 kind_direction: the direction is not the kind\'s (details { kind, expected })',
      '400 kind_sign: the sign of the amount is not the kind\'s (details { kind, sign })',
      '422 use_payout_button: a payout that is not migrated',
      '400 use_return_action | use_forgive_action: a return or a forgiveness through this operation',
      '400 owner_required | artist_required: a payout without an owner; an advance, deduction or credit without a pseudonym',
      '400 scope_required: an advance without a recoup scope',
      '400 scope_forbidden: a recoup scope on a kind that has none (an explicit kind)',
      '422 document_required: an advance without a basis document',
      '400 document_kind: the basis document is of a kind the operation does not accept (details { allowed })',
      '422 document_owner_mismatch',
      '422 owner_not_confirmed | payout_blocked: the gate of an advance',
      '422 no_contract_for_label: an advance under a label the owner has no approved contract with (D-169)',
      '400 writeoff_area: a write-off of an area other than publishing (D-173)',
      '422 document_required: a buyout, write-off or adjustment without a basis document (D-173)',
      '422 writeoff_exceeds: a write-off above the publishing the book has (details { available }, D-173)',
      '404 not_found: the cut (cutId); 409 cut_label_mismatch: a cut of another label (D-198)',
    ],
  },
  {
    method: 'patch',
    path: '/settlements/operations/:id',
    access: 'org',
    ability: { action: 'approve', subject: 'settlements', scope: 'org' },
    tag: 'settlements',
    summary:
      'Set the label of an existing operation (the history before the split, D-168) with a reason (D-173): the label source becomes operator; the reason and the previous label (`fromLabelId`, also in the answer) go into the audit summary',
    body: S.setOperationLabelBody,
    response: R.operationSchema,
    errors: ['400 reason_required: no reason', '404 not_found', '409 cut_transfer_pair: a row of a transfer of a cut (D-199)'],
  },
  {
    method: 'post',
    path: '/settlements/operations/:id/proof',
    access: 'org',
    ability: { action: 'pay', subject: 'settlements', scope: 'org' },
    tag: 'settlements',
    summary: 'Attach the payment proof: the payout then counts',
    body: S.proofBody,
    response: R.operationSchema,
  },
  {
    method: 'post',
    path: '/settlements/operations/:id/deferred',
    access: 'org',
    ability: { action: 'pay', subject: 'settlements', scope: 'org' },
    tag: 'settlements',
    summary: 'Mark a payout as deferred at the payment service',
    body: S.deferredBody,
    response: R.operationSchema,
  },
  {
    method: 'post',
    path: '/settlements/operations/:id/deactivate',
    access: 'org',
    ability: { action: 'pay', subject: 'settlements', scope: 'org' },
    tag: 'settlements',
    summary: 'Soft rollback of an operation',
    body: S.deactivateBody,
    response: R.operationSchema,
    errors: ['409 payout_paid | payout_sent: a payout only (D-173) | has_returns: a payout with an active return | has_forgiveness: an advance with an active forgiveness'],
  },
  {
    method: 'post',
    path: '/settlements/operations/:id/return',
    access: 'org',
    ability: { action: 'pay', subject: 'settlements', scope: 'org' },
    tag: 'settlements',
    summary: 'Return of a payout that did not arrive',
    body: S.returnBody,
    status: 201,
    response: R.operationSchema,
  },
  {
    method: 'post',
    path: '/settlements/operations/:id/forgive',
    access: 'org',
    ability: { action: 'pay', subject: 'settlements', scope: 'org' },
    tag: 'settlements',
    summary:
      'Forgive an advance from a date (D-173): a forgiveness operation referring to the advance; the income of the months from the date on is no longer taken by it (payable does not move at the moment)',
    body: S.forgiveBody,
    status: 201,
    response: R.operationSchema,
    errors: [
      '422 operation_ref_not_advance: not an active advance',
      '422 forgiveness_before_advance: the date is before the advance',
      '422 forgiveness_exceeds: above the unrecouped part (details.unrecouped)',
      '400 document_kind | kind_sign',
    ],
  },
  {
    method: 'post',
    path: '/settlements/operations/import',
    access: 'org',
    ability: { action: 'pay', subject: 'settlements', scope: 'label' },
    tag: 'settlements',
    summary:
      'Import operations from a csv of the cash register (D-173 §1.5, columns of OPERATION_IMPORT_COLUMNS) under an own label: every row goes through createOperation as migration: true (paid outside the ERP, counted at once; D-051 extended), label source operator. dryRun=1 (default) is the preview (200, every row classified, nothing written, no audit row); dryRun=0 applies all or nothing in one transaction (201, the created operation and payment proof ids). external_id is required for a payout and a buyout; a row whose content (kind, owner, pseudonym, date, amount, channel, external id) is an active operation already is unchanged. The label is checked before the body is received',
    query: S.operationImportQuery,
    upload: true,
    preview: true,
    status: 201,
    response: R.operationImportSchema,
    errors: [
      '400 label_required: no label=',
      '404 not_found: label',
      '400 import_header: a required column is missing or a column is unknown (details { missing, unknown })',
      '400 validation_error: not a .csv',
      '413 import_too_large: more than 5000 rows or 10 MB',
      '422 import_invalid: the apply with error rows (details { rows: [{ line, code }] (first 200), errors }) or a refusal of createOperation while writing (details { line, cause }); nothing is written',
    ],
  },
  {
    method: 'get',
    path: '/settlements/operations/:id/snapshot',
    access: 'org',
    ability: { action: 'read_money', subject: 'settlements', scope: 'record' },
    tag: 'settlements',
    summary: 'Snapshot stored with a payout (per-artist breakdown, file hashes)',
    response: R.payoutSnapshotSchema,
  },

  {
    method: 'get',
    path: '/audit',
    access: 'org',
    ability: { action: 'read', subject: 'audit', scope: 'label' },
    tag: 'system',
    summary:
      'The trail of writes that touched an entity (newest first); without entityId the latest writes; `label=` only the writes recorded under that label (D-169)',
    query: S.auditQuery,
    response: R.auditListSchema,
    errors: ['404 not_found: label'],
  },

  {
    method: 'get',
    path: '/ads',
    access: 'org',
    ability: { action: 'read_money', subject: 'ads', scope: 'label' },
    tag: 'ads',
    summary: 'Advertising expenses with who bears them (split of the month, recovered and unrecovered parts), newest first; under a label (`label=`) those it pays (the record label, D-169)',
    query: S.adsQuery,
    response: R.adListSchema,
  },
  {
    method: 'post',
    path: '/ads',
    access: 'org',
    ability: { action: 'write', subject: 'ads', scope: 'label' },
    tag: 'ads',
    summary: 'Record a batch of advertising expenses (every arrival is a new record; a known external ref is skipped)',
    body: S.createAdsBody,
    status: 201,
    response: R.adsCreatedSchema,
    errors: ['404 not_found: an artistId or the label', '400 validation_error: item N', '400 label_required: item N (the payer, D-169)'],
  },
  {
    method: 'get',
    path: '/ads/summary',
    access: 'org',
    ability: { action: 'read_money', subject: 'ads', scope: 'label' },
    tag: 'ads',
    summary: 'Advertising per month and payer: total, returned from artists, borne by sublabels, borne by us; under a label (`label=`) the records it pays (D-169)',
    query: S.adsSummaryQuery,
    response: R.adSummarySchema,
  },
  {
    method: 'get',
    path: '/ads/:id',
    access: 'org',
    ability: { action: 'read_money', subject: 'ads', scope: 'record' },
    tag: 'ads',
    summary: 'One advertising expense with who bears it (allocation null when it is deactivated)',
    response: R.adViewSchema,
    errors: ['404 not_found'],
  },
  {
    method: 'patch',
    path: '/ads/:id',
    access: 'org',
    ability: { action: 'write', subject: 'ads', scope: 'record' },
    tag: 'ads',
    summary: 'Change the recovery percent, the scope (at any time, D-155) and/or the payer label (D-169) of an expense',
    body: S.updateAdBody,
    response: R.adExpenseSchema,
    errors: ['404 not_found: the expense or the label'],
  },
  {
    method: 'post',
    path: '/ads/:id/deactivate',
    access: 'org',
    ability: { action: 'write', subject: 'ads', scope: 'record' },
    tag: 'ads',
    summary: 'Deactivate an expense (it takes part in nothing)',
    body: S.deactivateAdBody,
    response: R.adExpenseSchema,
  },
  // ---- the label history of an ISRC (D-172, stage 4 commit 4): navigation, not money ----
  {
    method: 'get',
    path: '/tracks/:isrc/labels',
    access: 'org',
    ability: { action: 'read', subject: 'tracks', scope: 'org' },
    tag: 'tracks',
    summary: 'The label history of one ISRC by validFrom (D-172): intervals derived from the loaded files (`files`) and the operator corrections (`operator`); the author of a correction is in the audit. Navigation only: the calculation never reads it',
    response: R.trackLabelsSchema,
    errors: ['400 validation_error: not an ISRC'],
  },
  {
    method: 'post',
    path: '/tracks/:isrc/label',
    access: 'org',
    ability: { action: 'write', subject: 'tracks', scope: 'label' },
    tag: 'tracks',
    summary: 'Sets an operator interval [from, to) of the label history of an ISRC (D-172), both floored to the month start (M52), `to` empty = open; the same `from` as an operator interval replaces it (label, end, note; the way to close it). The operator interval wins only its own months: the `files` intervals of the ISRC are rebuilt in the same transaction. Answers the whole history',
    body: S.setTrackLabelBody,
    status: 201,
    response: R.trackLabelsSchema,
    errors: [
      '400 validation_error: not an ISRC or a bad date',
      '404 not_found: label',
      '400 empty_period: the period is empty after flooring',
      '409 catalog_overlap: overlaps another operator interval of the ISRC (details { interval })',
      '409 catalog_same_label: the replacement changes nothing (details { interval })',
      '403 label_forbidden: a label manager names another label or touches an interval of another label',
    ],
  },
  // ---- the metadata of a recording (D-238): navigation, not money ----
  {
    method: 'get',
    path: '/tracks/:isrc/meta',
    access: 'org',
    ability: { action: 'read', subject: 'tracks', scope: 'org' },
    tag: 'tracks',
    summary: 'The metadata of an ISRC (D-238): the shown values (title with the version, artists, duration, cover…; null before the first edit) and the entries of the platforms. Navigation only: the calculation never reads it',
    response: R.trackMetaViewSchema,
    errors: ['400 validation_error: not an ISRC'],
  },
  {
    method: 'patch',
    path: '/tracks/:isrc/meta',
    access: 'org',
    ability: { action: 'write', subject: 'tracks', scope: 'record' },
    tag: 'tracks',
    summary: 'Sets the metadata of an ISRC (D-238): the fields sent are set, null clears one, the fields left out keep their value; no history. A label manager writes only an ISRC of its labels\' files or in no loaded file',
    body: S.trackMetaBody,
    response: R.trackMetaSchema,
    errors: ['400 validation_error: not an ISRC, a bad date, link or duration', '403 label_forbidden: an ISRC of another label'],
  },
  {
    method: 'post',
    path: '/tracks/:isrc/platforms',
    access: 'org',
    ability: { action: 'write', subject: 'tracks', scope: 'record' },
    tag: 'tracks',
    summary: 'Adds what was found on a platform for an ISRC (D-238): one entry per platform and platform id',
    body: S.trackPlatformBody,
    status: 201,
    response: R.trackPlatformSchema,
    errors: ['409 platform_taken: the same platform and platform id is on the ISRC already', '403 label_forbidden: an ISRC of another label'],
  },
  {
    method: 'patch',
    path: '/tracks/platforms/:id',
    access: 'org',
    ability: { action: 'write', subject: 'tracks', scope: 'record' },
    tag: 'tracks',
    summary: 'Changes a platform entry of an ISRC (D-238): the fields sent change, null clears one',
    body: S.trackPlatformPatchBody,
    response: R.trackPlatformSchema,
    errors: ['404 not_found: the entry', '409 platform_taken', '403 label_forbidden: an ISRC of another label'],
  },
  {
    method: 'post',
    path: '/tracks/platforms/:id/remove',
    access: 'org',
    ability: { action: 'write', subject: 'tracks', scope: 'record' },
    tag: 'tracks',
    summary: 'Removes a platform entry of an ISRC (D-238; no history)',
    response: R.trackPlatformSchema,
    errors: ['404 not_found: the entry', '403 label_forbidden: an ISRC of another label'],
  },
  // ---- the metadata of a release (D-265, D-266): navigation, not money ----
  {
    method: 'get',
    path: '/releases/:upc/meta',
    access: 'org',
    ability: { action: 'read', subject: 'releases', scope: 'org' },
    tag: 'releases',
    summary: 'The metadata of a UPC (D-266): the shown values (the title as given, artists, type, track count, date, cover…; null before the first edit) and the entries of the platforms. Open to every user, as the track meta. Navigation only: the calculation never reads it',
    response: R.releaseMetaViewSchema,
    errors: ['400 validation_error: not a UPC (11 to 14 digits)'],
  },
  {
    method: 'patch',
    path: '/releases/:upc/meta',
    access: 'org',
    ability: { action: 'write', subject: 'releases', scope: 'record' },
    tag: 'releases',
    summary: "Sets the metadata of a UPC (D-266): the fields sent are set, null clears one, the fields left out keep their value; no history. A label manager writes only a UPC of its labels' files or registry, or one nobody holds yet",
    body: S.releaseMetaBody,
    response: R.releaseMetaSchema,
    errors: ['400 validation_error: not a UPC, a bad date, link or track count', '403 label_forbidden: a UPC of another label'],
  },
  {
    method: 'post',
    path: '/releases/:upc/platforms',
    access: 'org',
    ability: { action: 'write', subject: 'releases', scope: 'record' },
    tag: 'releases',
    summary: 'Adds what was found on a platform for a release (D-266): one entry per platform and platform id',
    body: S.releasePlatformBody,
    status: 201,
    response: R.releasePlatformSchema,
    errors: ['409 platform_taken: the same platform and platform id is on the UPC already', '403 label_forbidden: a UPC of another label'],
  },
  {
    method: 'patch',
    path: '/releases/platforms/:id',
    access: 'org',
    ability: { action: 'write', subject: 'releases', scope: 'record' },
    tag: 'releases',
    summary: 'Changes a platform entry of a release (D-266): the fields sent change, null clears one',
    body: S.releasePlatformPatchBody,
    response: R.releasePlatformSchema,
    errors: ['404 not_found: the entry', '409 platform_taken', '403 label_forbidden: a UPC of another label'],
  },
  {
    method: 'post',
    path: '/releases/platforms/:id/remove',
    access: 'org',
    ability: { action: 'write', subject: 'releases', scope: 'record' },
    tag: 'releases',
    summary: 'Removes a platform entry of a release (D-266; no history)',
    response: R.releasePlatformSchema,
    errors: ['404 not_found: the entry', '403 label_forbidden: a UPC of another label'],
  },
  // ---- the assumption (D-172, stage 4 commit 3) ----
  {
    method: 'post',
    path: '/splits/assume',
    access: 'org',
    ability: { action: 'approve', subject: 'splits', scope: 'label' },
    tag: 'splits',
    summary:
      'Accept as an assumption (D-172): ONE document of kind assumption under the own label labelId (title from the reason, no file, never approved) is set as the split document of every split of the group (every version of the isrcs, or the splitIds) that has no split document, a non-empty period and a row without its own document; those rows inherit it, so their money waits in C assumption. The other splits are reported in skipped. Removing it = POST /splits/change with a real document',
    body: S.assumeSplitsBody,
    status: 201,
    response: R.assumeResultSchema,
    errors: [
      '400 label_required: no labelId',
      '404 not_found: label or split',
      '400 validation_error: not an ISRC, or not exactly one of isrcs / splitIds',
      '422 nothing_to_assume: no split of the group is without a document (details { skipped }); nothing is written',
      '403 label_forbidden: an ISRC of another book',
    ],
  },
  // ---- the release registry (D-172, stage 4 commit 5) ----
  {
    method: 'post',
    path: '/releases/preview',
    access: 'org',
    ability: { action: 'write', subject: 'releases', scope: 'label' },
    tag: 'releases',
    summary:
      'Preview a release export against the release registry of an own label (D-195): nothing is written. source=believe reads the Believe export (csv: BOM, «;», quoted cells, `UPC : <digits>`, `date<br />time`). Each line: create (new UPC), update (the fields that differ, with the registry row as before), error (its codes), duplicate (a repeated equal line, ignored); unchanged UPCs only counted; missing = registry UPCs the file does not list (they stay). Navigation, no money. The label is checked before the body is received',
    query: S.releasePreviewQuery,
    upload: true,
    preview: true,
    response: R.releasePreviewSchema,
    errors: [
      '400 label_required: no label=',
      '404 not_found: label',
      '400 release_import_header: a column of the export is missing (details { missing })',
      '413 import_too_large: more than 20000 rows or 10 MB',
      '403 label_forbidden: a label manager names another label',
    ],
  },
  {
    method: 'post',
    path: '/releases/preview/apply',
    access: 'org',
    ability: { action: 'write', subject: 'releases', scope: 'label' },
    tag: 'releases',
    summary:
      'Apply the changes of a release preview the operator accepted (D-195): one transaction, all or nothing; a create needs the UPC absent from the registry of the label, an update needs the row equal to its before. The body may be up to 20 MB',
    query: S.uploadLabelQuery,
    body: S.releaseApplyBody,
    status: 201,
    response: R.releaseApplySchema,
    errors: [
      '400 label_required: no label=',
      '404 not_found: label',
      '400 duplicate_upc: a UPC is listed twice',
      '409 release_changed: the registry changed since the preview (details { upcs }): preview again',
      '403 label_forbidden: a label manager names another label',
    ],
  },
  {
    method: 'get',
    path: '/releases/registry',
    access: 'org',
    ability: { action: 'read', subject: 'releases', scope: 'label' },
    tag: 'releases',
    summary:
      'The release registry (D-172), no money: under a label its rows, under «Все» the rows of every label (a moved UPC is a row per label); isrcsInUnits = the distinct ISRCs of the UPC in the loaded files of the row label; q filters UPC, title, version, artist, catalog number',
    query: S.releaseRegistryQuery,
    response: R.releaseRegistrySchema,
    errors: ['404 not_found: label'],
  },
  // ---- the onboarding checklists (D-172, stage 4 commit 6): reads only, no calculation ----
  {
    method: 'get',
    path: '/onboarding',
    access: 'org',
    ability: { action: 'read', subject: 'reports', scope: 'label' },
    tag: 'reports',
    summary:
      'The onboarding checklist of one own label (D-172): label, accounts, files (months and gaps per account), label strings without an alias, catalog (label history, release registry), ISRCs without a split, pseudonyms without an owner, rows without an approved document and owners without a contract under the label, publishing statements. Each step: key, state (done / todo / info, decided by the backend), count, counts, link. No calculation: at most three ClickHouse reads over the files of the label',
    query: S.onboardingQuery,
    response: R.onboardingSchema,
    errors: ['400 label_required: no label (under «Все»)', '404 not_found: label', '403 label_forbidden: a label manager names another label'],
  },
  {
    method: 'get',
    path: '/onboarding/organization',
    access: 'org',
    ability: { action: 'admin', subject: 'users', scope: 'org' },
    tag: 'users',
    summary:
      'The onboarding checklist of the organization (D-172), its administrator\'s: the organization, own labels (and sublabels), active members (and organization administrators), Believe accounts (own labels without one)',
    response: R.orgOnboardingSchema,
    errors: ['403 forbidden: not an organization administrator'],
  },
  // the replacement of a B17 statement (D-173): approve, its own operation (the upload stays write)
  // the payroll export (D-173 §1.4): read_money under a label (a manager under its own label)
  // ---- the cuts (D-198): the state of a label's book at a moment ----
  {
    method: 'get',
    path: '/settlements/cuts',
    access: 'org',
    ability: { action: 'read', subject: 'settlements', scope: 'label' },
    tag: 'settlements',
    summary: 'The cuts (D-198) of a book (label=) or of every book (no money: a manager reads the cuts of its labels), by label and date: the name, the moment and the bounds per source (first days, «before it is inside»)',
    query: S.cutListQuery,
    response: R.cutListSchema,
    errors: ['404 not_found: label'],
  },
  {
    method: 'post',
    path: '/settlements/cuts',
    access: 'org',
    ability: { action: 'approve', subject: 'settlements', scope: 'label' },
    tag: 'settlements',
    summary:
      'Create a cut of a book (D-198, labelId): name, cutDate and the bounds masterTo / publishingTo / adsTo (floored to the first day of the month; default the month of cutDate, adsTo default masterTo). The cuts of a label are cumulative: a later cut never has an earlier bound',
    body: S.createCutBody,
    status: 201,
    response: R.cutSchema,
    errors: ['404 not_found: label', '400 validation_error', '409 cut_name_taken', '409 cut_order: two cuts on one day or a later cut with an earlier bound (details { cutIds, bound })'],
  },
  {
    method: 'patch',
    path: '/settlements/cuts/:id',
    access: 'org',
    ability: { action: 'approve', subject: 'settlements', scope: 'org' },
    tag: 'settlements',
    summary: 'Change the name, the date, the bounds or the comment of a cut (D-198); the label never changes; a new date does not re-derive the bounds (send them too); the order rule of the create',
    body: S.updateCutBody,
    response: R.cutSchema,
    errors: ['404 not_found: the cut', '400 validation_error', '409 cut_name_taken', '409 cut_order', '409 cut_in_use: a new date while operations are attributed to the cut'],
  },
  {
    method: 'post',
    path: '/settlements/cuts/:id/delete',
    access: 'org',
    ability: { action: 'approve', subject: 'settlements', scope: 'org' },
    tag: 'settlements',
    summary: 'Delete a cut no operation is attributed to (D-198); answers the deleted cut',
    response: R.cutSchema,
    errors: ['404 not_found: the cut', '409 cut_in_use: operations are attributed to it (details { operations })'],
  },
  {
    method: 'get',
    path: '/settlements/cuts/:id/state',
    access: 'org',
    ability: { action: 'read_money', subject: 'settlements', scope: 'org' },
    tag: 'settlements',
    summary:
      'The state of a cut (D-198): the position of every pseudonym of the book (and the owner\'s own) at the cut — the balance of the book over the inputs before the bounds and the operations dated up to cutDate or attributed to this or an earlier cut; by default only |balance| ≥ 0.01 (all=true: every position); ids= (≤ 200 owner ids, D-206) = only those owners of the book, from a calculation of the units of their reach (the visible rows of P35), total and unsettled of them. calculate() and the total payable are unchanged',
    query: S.cutStateQuery,
    response: R.cutStateSchema,
    errors: ['404 not_found: the cut', '400 validation_error: more than 200 ids'],
  },
  {
    method: 'post',
    path: '/settlements/cuts/:id/transfer',
    access: 'org',
    ability: { action: 'approve', subject: 'settlements', scope: 'org' },
    tag: 'settlements',
    summary:
      'Transfer a position\'s balance at the cut to after it (D-198): two adjustments of the cut\'s label with one basis document and one external reference `cut-transfer:<uuid>` — the first attributed to the cut takes `amount` off the position there, the second (not attributed) gives it back; both are dated the day after the cut, so every later cut holds both; deactivating one deactivates both',
    body: S.cutTransferBody,
    status: 201,
    response: R.cutTransferSchema,
    errors: ['404 not_found: the cut, the owner, the pseudonym or the document', '400 transfer_zero: the position at the cut is zero', '422 document_required', '400 document_kind', '422 document_owner_mismatch'],
  },
  {
    method: 'post',
    path: '/settlements/operations/:id/cut',
    access: 'org',
    ability: { action: 'approve', subject: 'settlements', scope: 'org' },
    tag: 'settlements',
    summary: 'Attribute an operation to a cut of its label (D-198), e.g. a payout of the button made after the cut, or take it back (cutId null): it then enters that cut and every later one whatever its date',
    body: S.setOperationCutBody,
    response: R.operationSchema,
    errors: ['404 not_found: the operation or the cut', '409 cut_label_mismatch: the cut is of another label (details { cutLabelId, labelId })', '400 operation_inactive', '409 cut_transfer_pair: a row of a transfer keeps its cut'],
  },
  // ---- the admission (D-176) ----
  {
    method: 'get',
    path: '/settlements/admission',
    access: 'org',
    ability: { action: 'read_money', subject: 'settlements', scope: 'label' },
    tag: 'settlements',
    summary:
      'The admission rows (D-176): the payees (channel, reference), the holds and the answers «pay» of the owners of a book (label=; a manager must name one of its labels), of one owner (ownerId=) or of every owner; active=false lists the deactivated and released rows too; active = the organization uses the admission (a payee row exists)',
    query: S.admissionQuery,
    response: R.admissionListSchema,
    errors: ['400 label_required: a manager without a label', '403 label_forbidden', '404 not_found: the label or the owner'],
  },
  {
    method: 'post',
    path: '/settlements/payees',
    access: 'org',
    ability: { action: 'pay', subject: 'settlements', scope: 'org' },
    tag: 'settlements',
    summary: 'Set the payee of an owner (D-176): the channel (tipalti, easystaff, other) and its reference, with the basis; the previous active payee is replaced (deactivated with the reason «replaced»). The first payee row of the organization turns the checks no_payee / needs_answer of the gate on',
    body: S.setPayeeBody,
    status: 201,
    response: R.payeeSchema,
    errors: ['404 not_found: the owner', '400 channel_unknown', '400 basis_required'],
  },
  {
    method: 'post',
    path: '/settlements/payees/:id/deactivate',
    access: 'org',
    ability: { action: 'pay', subject: 'settlements', scope: 'org' },
    tag: 'settlements',
    summary: 'Deactivate the payee of an owner with a reason (D-176): the owner has no payee until a new one is set',
    body: S.reasonBody,
    response: R.payeeSchema,
    errors: ['404 not_found', '409 already_inactive'],
  },
  {
    method: 'post',
    path: '/settlements/holds',
    access: 'org',
    ability: { action: 'pay', subject: 'settlements', scope: 'label' },
    tag: 'settlements',
    summary: 'Put a hold on the payouts of an owner (D-176): a decision, an artist\'s request, a question or a disputed history item (amount, period), in a book (labelId) or in every book; blocks by default (a dispute does not unless blocks is true); the condition of the release and a review date',
    body: S.createHoldBody,
    status: 201,
    response: R.holdSchema,
    errors: ['404 not_found: the owner or the label', '400 kind_unknown', '400 reason_required'],
  },
  {
    method: 'post',
    path: '/settlements/holds/:id/release',
    access: 'org',
    ability: { action: 'pay', subject: 'settlements', scope: 'org' },
    tag: 'settlements',
    summary: 'Release a hold with a reason (D-176): the row stays, released',
    body: S.reasonBody,
    response: R.holdSchema,
    errors: ['404 not_found', '409 already_released'],
  },
  {
    method: 'post',
    path: '/settlements/answers',
    access: 'org',
    ability: { action: 'pay', subject: 'settlements', scope: 'label' },
    tag: 'settlements',
    summary: 'Record an answer «pay» (or «pay, with a task») to the check of a payout of an owner (D-176): valid for exactly the amount due; the first payout of an owner without one is needs_answer',
    body: S.createAnswerBody,
    status: 201,
    response: R.payoutAnswerSchema,
    errors: ['404 not_found: the owner or the label', '400 decision_unknown', '400 amount_invalid', '400 reason_required'],
  },
  {
    method: 'post',
    path: '/settlements/answers/:id/deactivate',
    access: 'org',
    ability: { action: 'pay', subject: 'settlements', scope: 'org' },
    tag: 'settlements',
    summary: 'Deactivate an answer with a reason (D-176)',
    body: S.reasonBody,
    response: R.payoutAnswerSchema,
    errors: ['404 not_found', '409 already_inactive'],
  },
  {
    method: 'patch',
    path: '/contracts/:id',
    access: 'org',
    ability: { action: 'pay', subject: 'settlements', scope: 'org' },
    tag: 'documents',
    summary: 'Set the payout threshold of a contract in cents (D-176); null = the organization\'s default (PAYOUT_THRESHOLD_CENTS, $50)',
    body: S.contractThresholdBody,
    response: R.contractThresholdSchema,
    errors: ['404 not_found', '400 threshold_invalid'],
  },
  {
    method: 'get',
    path: '/owners/payroll',
    explain: true,
    access: 'org',
    ability: { action: 'read_money', subject: 'owners', scope: 'label' },
    tag: 'owners',
    summary:
      'The payroll of the book of one own label (D-173) from one calculation: a row per owner × pseudonym (recoupedFromMaster), the owner row (publishing, the operations), the total row of the area with the payout gate (payout_blocked by another label without its amount, below the threshold), the contract column (by decision = a label decision without a contract); the sheets waiting (by reason, with the already paid), buyouts and control (A = B + C + ours by account and month of the book). asOf: the cut at the end of a month; area: master by default. format=csv: one sheet (`sheet=`) as text/csv (UTF-8 with BOM, `;`, every field quoted), file payroll_<label>_<asOf|all>_<area>_<sheet>.csv',
    query: S.payrollQuery,
    csv: true,
    response: R.payrollSchema,
    errors: ['400 label_required: no label=', '404 not_found: label', '403 label_forbidden: a label of another manager'],
  },
  {
    method: 'get',
    path: '/publishing-v2/files',
    access: 'org',
    ability: { action: 'read_money', subject: 'publishing', scope: 'label' },
    tag: 'publishing',
    summary: 'Publishing v2 (D-182): the files of the report summaries, each a partition, with the sum read and the total the file names',
    query: S.labelQuery,
    response: list(R.pubV2FileSchema),
  },
  {
    method: 'post',
    path: '/publishing-v2/files',
    access: 'org',
    ability: { action: 'approve', subject: 'publishing', scope: 'label' },
    tag: 'publishing',
    summary: 'Publishing v2 (D-182): load a report (xlsx) under an own label: its summary becomes songwriters, songs and accruals. Money is not touched',
    query: S.pubV2UploadQuery,
    upload: true,
    status: 201,
    response: R.pubV2FileSchema,
    errors: [
      '400 label_required: no label=',
      '404 not_found: label',
      '400 validation_error: no summary in the file, or its quarter is unknown',
      '409 duplicate_file: the same bytes are already loaded',
      '409 period_loaded: a quarter is held by a loaded file of the label (details { files }); replace=1 takes it over',
      '409 preview_stale: expectReplaces differs from the loaded files of the quarter (details { files }): preview again',
    ],
  },
  {
    method: 'post',
    path: '/publishing-v2/files/preview',
    access: 'org',
    ability: { action: 'approve', subject: 'publishing', scope: 'label' },
    tag: 'publishing',
    summary:
      'Publishing v2 (D-312): what POST /publishing-v2/files would do with a report (xlsx) under an own label; nothing is written, no audit row. The summary read (rows, sum against the declared total), the file of the same bytes, the loaded files of the quarter it replaces, and per songwriter: new or known, its owner link, its rows, songs (new) and payable, with the part that would wait without an owner (the song\'s own owner, a song split in force, else the songwriter\'s link). The label is checked before the body is received',
    query: S.uploadLabelQuery,
    upload: true,
    preview: true,
    response: R.pubV2PreviewSchema,
    errors: [
      '400 label_required: no label=',
      '404 not_found: label',
      '400 validation_error: no summary in the file, or its quarter is unknown',
    ],
  },
  {
    method: 'post',
    path: '/publishing-v2/files/:id/remove',
    access: 'org',
    ability: { action: 'approve', subject: 'publishing', scope: 'org' },
    tag: 'publishing',
    summary: 'Publishing v2 (D-182): remove the partition of a file; the files it had replaced count again, songwriters and songs stay',
    response: R.pubV2RemovedSchema,
    errors: ['404 not_found: file'],
  },
  {
    method: 'get',
    path: '/publishing-v2/links',
    access: 'org',
    ability: { action: 'read_money', subject: 'publishing', scope: 'label' },
    tag: 'publishing',
    summary: 'Publishing v2 (D-183): every songwriter with its confirmed owner and a recommendation; the ones without a link first',
    query: S.labelQuery,
    response: list(R.pubV2LinkSchema),
  },
  {
    method: 'post',
    path: '/publishing-v2/links',
    access: 'org',
    ability: { action: 'approve', subject: 'publishing', scope: 'org' },
    tag: 'publishing',
    summary: 'Publishing v2 (D-183): the operator confirms that a songwriter is an owner; a new decision replaces the old one. Money is not touched',
    body: S.pubV2LinkBody,
    response: R.pubV2LinkResultSchema,
    errors: ['404 not_found: songwriter, owner or pseudonym', '409 owner_is_label: the owner is a label', '409 artist_of_other_owner: the pseudonym is not of this owner'],
  },
  {
    method: 'get',
    path: '/publishing-v2/songs',
    access: 'org',
    ability: { action: 'read_money', subject: 'publishing', scope: 'label' },
    tag: 'publishing',
    summary: 'Publishing v2 (D-184): every song with its confirmed ISRCs and the number of candidates; the ones without an ISRC first',
    query: S.labelQuery,
    response: list(R.pubV2SongSchema),
  },
  {
    method: 'get',
    path: '/publishing-v2/songs/:id/candidates',
    access: 'org',
    ability: { action: 'read_money', subject: 'publishing', scope: 'label' },
    tag: 'publishing',
    summary: 'Publishing v2 (D-184): the tracks of the catalog with the title of a song, those of the linked owner first',
    query: S.labelQuery,
    response: R.pubV2SongCandidatesSchema,
    errors: ['404 not_found: song'],
  },
  {
    method: 'post',
    path: '/publishing-v2/songs/:id/isrcs',
    access: 'org',
    ability: { action: 'approve', subject: 'publishing', scope: 'org' },
    tag: 'publishing',
    summary: 'Publishing v2 (D-184): the operator sets the whole set of ISRCs of a song. Money is not touched',
    body: S.pubV2SongIsrcsBody,
    response: R.pubV2SongIsrcsResultSchema,
    errors: [
      '404 not_found: song, or an ISRC outside the catalog',
      '400 validation_error: not an ISRC',
      '409 isrc_on_songwriter_song: another song of the same songwriter has this ISRC (D-190)',
    ],
  },
  {
    method: 'post',
    path: '/publishing-v2/songs/:id/owner',
    access: 'org',
    ability: { action: 'approve', subject: 'publishing', scope: 'org' },
    tag: 'publishing',
    summary:
      'Publishing v2 (D-279): the operator sets the owner of one song, taking the place of its songwriter\'s link for this song only (a song registered for an artist under another songwriter); null takes it away. A new decision replaces the old one',
    body: S.pubV2SongOwnerBody,
    response: R.pubV2SongOwnerResultSchema,
    errors: ['404 not_found: song or owner', '409 owner_is_label: the owner is a label'],
  },
  {
    method: 'post',
    path: '/publishing-v2/songs/:id/source',
    access: 'org',
    ability: { action: 'approve', subject: 'publishing', scope: 'org' },
    tag: 'publishing',
    summary:
      'Publishing v2 (D-317): the operator sets the source of the shares of one song as one decision: track (a registrar\'s song follows the master split of this one ISRC; its stored splits and own owner go), manual (a song split from a month), buyout (the whole song is the label\'s from a month), default (nothing of its own: the songwriter\'s link, or the label for a registrar\'s song)',
    body: S.pubV2SongSourceBody,
    response: R.pubV2SongSourceResultSchema,
    errors: [
      '404 not_found: song, track or pseudonym',
      '400 isrc_required | rows_required | valid_from_required | share_invalid | artist_twice | shares_over_100',
      '409 not_registrar_song: a track decides only for a song of a registrar',
      '409 isrc_on_songwriter_song | song_split_overlap | artist_without_owner | owner_is_label',
    ],
  },
  {
    method: 'get',
    path: '/publishing-v2/songs/:id/split',
    access: 'org',
    ability: { action: 'read_money', subject: 'publishing', scope: 'label' },
    tag: 'publishing',
    summary: 'Publishing v2 (D-287): the versions of the split of a song (the pseudonyms and their shares of the song), oldest first',
    query: S.labelQuery,
    response: R.pubV2SongSplitSchema,
    errors: ['404 not_found: song'],
  },
  {
    method: 'post',
    path: '/publishing-v2/songs/:id/split',
    access: 'org',
    ability: { action: 'approve', subject: 'publishing', scope: 'org' },
    tag: 'publishing',
    summary:
      'Publishing v2 (D-287): the operator sets the split of one song from a month: the pseudonyms and their shares of the song (the rest, and a song without rows, is the label\'s). The author percent stays the owner\'s own. The version in force closes, one of the same month is replaced; rows null removes every version. While a version is in force it takes the place of the song\'s owner and of its songwriter\'s link',
    body: S.pubV2SongSplitBody,
    response: R.pubV2SongSplitSchema,
    errors: [
      '404 not_found: song or pseudonym',
      '400 valid_from_required | share_invalid | artist_twice | shares_over_100',
      '409 song_split_overlap: a version starts later',
      '409 artist_without_owner | owner_is_label',
    ],
  },
  {
    method: 'post',
    path: '/publishing-v2/terms',
    access: 'org',
    ability: { action: 'approve', subject: 'publishing', scope: 'org' },
    tag: 'publishing',
    summary:
      'Publishing v2 (D-185): a new author percent of an owner from a date: the open term closes, a term is never edited. With `isrc` (D-192) the term of one track, winning over the owner\'s own on the songs linked to it',
    body: S.pubV2TermBody,
    status: 201,
    response: R.pubV2TermSchema,
    errors: [
      '404 not_found: owner, document, or an ISRC outside the catalog',
      '409 owner_is_label: the owner is a label',
      '409 document_owner_mismatch: the document belongs to another owner',
      '409 terms_overlap: a term already starts on or after this date',
    ],
  },
  {
    method: 'post',
    path: '/publishing-v2/terms/:id/cancel',
    access: 'org',
    ability: { action: 'approve', subject: 'publishing', scope: 'org' },
    tag: 'publishing',
    summary: 'Publishing v2 (D-188): cancel a mistaken term (only the latest of its owner); the term it had closed is open again; the row stays with who, when and why',
    body: S.pubV2TermCancelBody,
    response: R.pubV2TermCancelSchema,
    errors: ['404 not_found: term', '409 term_not_last: a later term of the owner exists', '400 validation_error: no reason'],
  },
  {
    method: 'get',
    path: '/publishing-v2/songwriters',
    access: 'org',
    ability: { action: 'read_money', subject: 'publishing', scope: 'label' },
    tag: 'publishing',
    summary: 'Publishing v2 (D-182): the songwriters of the reports with their songs and sums, largest first; no owner link',
    query: S.labelQuery,
    response: list(R.pubV2SongwriterSchema),
  },
  {
    method: 'get',
    path: '/publishing-v2/songwriters/:id',
    access: 'org',
    ability: { action: 'read_money', subject: 'publishing', scope: 'label' },
    tag: 'publishing',
    summary: 'Publishing v2 (D-182): one songwriter: spellings, accruals per quarter, songs',
    query: S.labelQuery,
    response: R.pubV2SongwriterDetailSchema,
    errors: ['404 not_found: songwriter'],
  },
];

/** A write needs `X-Operator` unless it is public (login, logout: D-170); a read sent as a POST is not a write (D-246). */
export const needsOperator = (o: Pick<ApiOperation, 'method' | 'access' | 'readOnly'>) =>
  o.method !== 'get' && o.access !== 'public' && !o.readOnly;

/**
 * Every write (post, patch) that is not public declares the `X-Operator` header (D-140, D-170); every `org` operation
 * declares the optional `X-Org` of the system administrator.
 */
export const API_OPERATIONS: ApiOperation[] = operations.map((o) => {
  const headers = [
    ...(needsOperator(o) ? [OPERATOR_HEADER] : []),
    ...(o.access === 'org' ? [ORG_HEADER] : []),
    ...(o.headers ?? []),
  ];
  return headers.length ? { ...o, headers } : o;
});

export const operationKey = (o: Pick<ApiOperation, 'method' | 'path'>) =>
  `${o.method.toUpperCase()} ${o.path}`;

/**
 * The operations whose `labelId` in the body is the target of a move between books, not the label the request acts
 * under (D-171 plan §2 rule (b)): their scope is not `label`.
 */
export const RELABEL_OPERATIONS: ReadonlySet<string> = new Set([
  'PATCH /documents/:id',
  'PATCH /settlements/operations/:id',
  'PATCH /ads/:id',
]);

interface Matcher {
  op: ApiOperation;
  method: string;
  /** Static segments in lower case; null = a parameter. */
  segments: (string | null)[];
}

const MATCHERS: Matcher[] = API_OPERATIONS.map((op) => ({
  op,
  method: op.method.toUpperCase(),
  segments: op.path
    .split('/')
    .slice(1)
    .map((s) => (s.startsWith(':') ? null : s.toLowerCase())),
}));

/** -1 when `a` is the more specific (a static segment where `b` has a parameter, first difference from the left). */
function bySpecificity(a: Matcher, b: Matcher): number {
  for (let i = 0; i < a.segments.length; i++) {
    const sa = a.segments[i] !== null;
    const sb = b.segments[i] !== null;
    if (sa !== sb) return sa ? -1 : 1;
  }
  return 0;
}

/**
 * The operation a request reaches (D-171), matched like the Express 5 router does (`caseSensitive: false`,
 * `strict: false`): the method in upper case (HEAD = GET), one trailing `/` dropped, static segments compared in lower
 * case, a parameter is one non-empty segment; a static segment beats a parameter (`/owners/payables` before
 * `/owners/:id`, as the routes are registered). `path` is relative to /api/v1. Undefined = no operation.
 */
export function operationOf(method: string, path: string): ApiOperation | undefined {
  const m = method.toUpperCase() === 'HEAD' ? 'GET' : method.toUpperCase();
  const p = path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path;
  if (!p.startsWith('/')) return undefined;
  const segs = p.split('/').slice(1);
  const found = MATCHERS.filter(
    (x) =>
      x.method === m &&
      x.segments.length === segs.length &&
      x.segments.every((s, i) => {
        const seg = segs[i] as string;
        return s === null ? seg !== '' : seg.toLowerCase() === s;
      }),
  ).sort(bySpecificity);
  return found[0]?.op;
}

/** An operation of an organization (its `ability` has a scope). */
export type OrgOperation = ApiOperation & { access: 'org'; ability: Ability };
export const isOrgOperation = (o: ApiOperation): o is OrgOperation => o.access === 'org';
