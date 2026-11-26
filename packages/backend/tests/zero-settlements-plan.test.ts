import { describe, expect, it } from 'vitest';
import {
  ENTITIES,
  KINDS,
  SOURCE_SYSTEM,
  TABLES,
  canonJson,
  centsText,
  contextOf,
  diffRows,
  insertSql,
  paramsOf,
  planAds,
  planAnswers,
  planHolds,
  planOperations,
  planPayees,
  readSql,
  recoveryPercent6,
  rowId,
  scopeText,
  settlementTargets,
  storedRow,
  sumCents,
  updateSql,
  usd,
  type Catalog,
  type ErpAd,
  type ErpArtist,
  type ErpOperation,
  type Pairs,
} from '../scripts/zero-sandbox/real/settlements-plan';
import { OPERATION_KINDS } from '@erp/shared/operation-kinds';

// The loader of operations, holds, payees, answers and ad records into a local copy of zero-erp (positions and
// payouts, stage 2). Pure functions on synthetic values; the refusal of a target is proven here and never by a run
// with another address (I-196). No connection is opened by this file.

const catalog: Catalog = {
  labels: [{ id: 'zl-b', companyId: 'c1' }, { id: 'zl-a', companyId: 'c1' }, { id: 'zl-free', companyId: 'c1' }],
  tracks: [{ labelId: 'zl-a', isrc: 'qz-tst-26-00001' }, { labelId: 'zl-b', isrc: 'QZTST2600002' }, { labelId: 'zl-a', isrc: null }],
  participants: [{ id: 'zp-1', companyId: 'c1' }, { id: 'zp-2', companyId: 'c1' }, { id: 'zp-3', companyId: 'c1' }, { id: 'zp-far', companyId: 'c2' }],
};
const pairs: Pairs = {
  labelOfZero: new Map([['zl-a', 'el-a'], ['zl-b', 'el-b']]),
  zeroOfNick: new Map([['nick-1', 'zp-1'], ['nick-2', 'zp-2'], ['nick-3', 'zp-3'], ['nick-far', 'zp-far']]),
  erpCanon: (id) => (id === 'nick-1-old' ? 'nick-1' : id),
};
const artists: ErpArtist[] = [
  { id: 'nick-1', ownerId: 'owner-a', mergedInto: null },
  { id: 'nick-1-old', ownerId: 'owner-x', mergedInto: 'nick-1' },
  { id: 'nick-2', ownerId: 'owner-a', mergedInto: null },
  { id: 'nick-3', ownerId: 'owner-b', mergedInto: null },
  { id: 'nick-9', ownerId: 'owner-c', mergedInto: null },
  { id: 'nick-far', ownerId: 'owner-far', mergedInto: null },
  { id: 'nick-free', ownerId: null, mergedInto: null },
];
const ctx = contextOf(catalog, pairs, artists);
const TABLE = TABLES.operations.table;

describe('the targets of the loader', () => {
  const erpDb = { host: '127.0.0.1', port: 5432, database: 'erp', user: 'u', password: 'p' };

  it('writes a working copy on the local server only; every other target is refused before a connection', () => {
    const t = settlementTargets(erpDb, 'parity_work_2026_11_25');
    expect([t.erp.database, t.copy.database, t.copy.host, t.copy.port]).toEqual(['erp', 'parity_work_2026_11_25', '127.0.0.1', 5432]);
    for (const database of ['parity_2026_11_25', 'parity_view_2026_11_25', 'erp', 'zero_sandbox', 'postgres', 'parity_work_', 'parity_work_1; DROP']) expect(() => settlementTargets(erpDb, database)).toThrow(/parity_work_\*/);
    for (const port of [15432, 15433, 15532, 25432, 25433, 25434, 5433]) expect(() => settlementTargets({ ...erpDb, port }, 'parity_work_2026_11_25')).toThrow(/port/);
    for (const host of ['10.0.0.4', '10.0.0.5', '77.42.39.110', 'db.example.test', '0to8-prod']) expect(() => settlementTargets({ ...erpDb, host }, 'parity_work_2026_11_25')).toThrow(/not local/);
    expect(() => settlementTargets({ ...erpDb, database: 'parity_work_2026_11_25' }, 'parity_work_2026_11_25')).toThrow(/target itself/);
  });

  it('the viewing copy only when it is asked for by kind, and never the working copy under that kind', () => {
    expect(settlementTargets(erpDb, 'parity_view_2026_11_25', 'view').copy.database).toBe('parity_view_2026_11_25');
    for (const database of ['parity_work_2026_11_25', 'parity_2026_11_25', 'erp', 'royalty_local_aux']) expect(() => settlementTargets(erpDb, database, 'view')).toThrow(/parity_view_\*/);
    for (const port of [15432, 25434, 5433]) expect(() => settlementTargets({ ...erpDb, port }, 'parity_view_2026_11_25', 'view')).toThrow(/port/);
  });
});

describe('the small helpers', () => {
  it('the kinds are the list of the engine, in its order', () => {
    expect([...KINDS]).toEqual([...OPERATION_KINDS]);
  });

  it('a row id is stable, a version 4 shape, and differs by table, label, participant and record', () => {
    const id = rowId(TABLE, 'zl-a', 'zp-1', 'e1');
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(rowId(TABLE, 'zl-a', 'zp-1', 'e1')).toBe(id);
    expect(new Set([id, rowId('royalty_holds', 'zl-a', 'zp-1', 'e1'), rowId(TABLE, 'zl-b', 'zp-1', 'e1'), rowId(TABLE, 'zl-a', 'zp-2', 'e1'), rowId(TABLE, 'zl-a', 'zp-1', 'e2')]).size).toBe(5);
  });

  it('canonical JSON sorts the keys at every depth', () => {
    expect(canonJson({ b: 1, a: { d: [2, { z: 1, y: null }], c: 'x' } })).toBe('{"a":{"c":"x","d":[2,{"y":null,"z":1}]},"b":1}');
  });

  it('cents are integers; a recovery percent is 0…100 with six decimals', () => {
    expect([centsText('12'), centsText('-0012'), centsText(' 7 '), centsText('1.5'), centsText('abc'), centsText('')]).toEqual(['12', '-12', '7', null, null, null]);
    expect([recoveryPercent6('100.00'), recoveryPercent6('0.00'), recoveryPercent6('0'), recoveryPercent6('12.5'), recoveryPercent6('33.3333330')]).toEqual(['100.000000', '0.000000', '0.000000', '12.500000', '33.333333']);
    expect([recoveryPercent6('100.000001'), recoveryPercent6('101'), recoveryPercent6('-1'), recoveryPercent6('1e2'), recoveryPercent6('12.3456789')]).toEqual([null, null, null, null, null]);
  });

  it('a recoup scope is one of the kinds of the engine, its ISRCs normalised; anything else is not a scope', () => {
    expect(scopeText(null)).toBe('');
    expect(scopeText('')).toBe('');
    expect(scopeText('{"kind":"any"}')).toBe('{"kind":"any"}');
    expect(scopeText('{"isrcs":["qz-tst-26-00001"],"kind":"isrcs","excludeIsrcs":["QZTST2600002"]}')).toBe('{"excludeIsrcs":["QZTST2600002"],"isrcs":["QZTST2600001"],"kind":"isrcs"}');
    for (const bad of ['{', '[]', '"any"', '{"kind":"everything"}', '{"kind":"isrcs","isrcs":"QZTST2600001"}', '{"kind":"isrcs","isrcs":[1]}', '{"kind":"any","more":1}']) expect(scopeText(bad)).toBeNull();
  });

  it('sums cents exactly and prints dollars without a float', () => {
    expect(sumCents([{ k: 'a', c: '9007199254740993' }, { k: 'a', c: '-1' }, { k: 'b', c: '5' }], (x) => x.k, (x) => x.c)).toEqual({ a: '9007199254740992', b: '5' });
    expect([usd('0'), usd('5'), usd('-5'), usd('123456'), usd('-18524408')]).toEqual(['0.00', '0.05', '-0.05', '1234.56', '-185244.08']);
  });
});

describe('the context', () => {
  it('pairs labels and pseudonyms; an owner has the paired participants of its own surviving pseudonyms', () => {
    expect(ctx.labels.map((l) => l.id)).toEqual(['zl-a', 'zl-b']);
    expect(ctx.labelOf('el-a')?.id).toBe('zl-a');
    expect(ctx.labelOf('el-none')).toBeUndefined();
    expect(ctx.participantOf('nick-1-old')).toBe('zp-1');
    expect(ctx.participantOf('nick-9')).toBeUndefined();
    expect(ctx.participantsOfOwner('owner-a')).toEqual(['zp-1', 'zp-2']);
    // the merged pseudonym does not give its survivor to its old owner
    expect(ctx.participantsOfOwner('owner-x')).toEqual([]);
    expect(ctx.participantsOfOwner('owner-c')).toEqual([]);
    expect(ctx.isTrack('zl-a', 'QZTST2600001')).toBe(true);
    expect(ctx.isTrack('zl-b', 'QZTST2600001')).toBe(false);
  });
});

const operation = (id: string, more: Partial<ErpOperation> = {}): ErpOperation => ({ id, kind: 'payout', direction: 'out', amountCents: '10000', artistId: 'nick-1', date: '2026-03-15', scope: null, documentId: null, operationRef: null, migration: true, active: true, labelId: 'el-a', area: 'master', allocation: null, ...more });

describe('the plan of the operations', () => {
  it('an active operation of the master area is one row on the paired participant and label', () => {
    const { rows, outcomes } = planOperations([operation('e1'), operation('e2', { kind: 'advance', artistId: 'nick-1-old', labelId: 'el-b', scope: '{"kind":"any"}', documentId: 'doc-7', amountCents: '2500' })], ctx);
    expect(outcomes).toEqual([{ erpId: 'e1', reason: 'loaded', detail: '', rows: 1 }, { erpId: 'e2', reason: 'loaded', detail: '', rows: 1 }]);
    expect(rows).toEqual([
      { id: rowId(TABLE, 'zl-a', 'zp-1', 'e1'), label_id: 'zl-a', participant_id: 'zp-1', kind: 'payout', direction: 'out', amount_cents: '10000', occurred_on: '2026-03-15', area: 'master', recoup_scope: null, document_ref: null, ref_operation_id: null, allocation: null, source_object_id: 'e1' },
      { id: rowId(TABLE, 'zl-b', 'zp-1', 'e2'), label_id: 'zl-b', participant_id: 'zp-1', kind: 'advance', direction: 'out', amount_cents: '2500', occurred_on: '2026-03-15', area: 'master', recoup_scope: '{"kind":"any"}', document_ref: 'doc-7', ref_operation_id: null, allocation: null, source_object_id: 'e2' },
    ]);
  });

  it('NO publishing: an operation of the publishing area is never a row, whatever else is true of it', () => {
    const { rows, outcomes } = planOperations([operation('pub', { kind: 'credit', direction: 'in', amountCents: '-500', area: 'publishing' }), operation('pub-unpaired', { area: 'publishing', artistId: 'nick-9' }), operation('pub-off', { area: 'publishing', active: false })], ctx);
    expect(rows).toEqual([]);
    expect(outcomes.map((o) => o.reason)).toEqual(['publishing_area', 'publishing_area', 'inactive']);
  });

  it('every operation that is not loaded has one reason', () => {
    const { rows, outcomes } = planOperations(
      [
        operation('off', { active: false }),
        operation('no-pair', { artistId: 'nick-9' }),
        operation('no-nick', { artistId: null }),
        operation('no-label', { labelId: null }),
        operation('label-no-pair', { labelId: 'el-none' }),
        operation('far', { artistId: 'nick-far' }),
        operation('kind', { kind: 'gift' }),
        operation('direction', { direction: 'in' }),
        operation('sign', { amountCents: '-1' }),
        operation('zero', { amountCents: '0' }),
        operation('credit-plus', { kind: 'credit', direction: 'in', amountCents: '5' }),
        operation('date', { date: '15.03.2026' }),
        operation('scope', { kind: 'advance', scope: '{"kind":"all"}' }),
        operation('live', { migration: false }),
        operation('area', { area: 'other' }),
      ],
      ctx,
    );
    expect(rows).toEqual([]);
    expect(outcomes.map((o) => [o.erpId, o.reason, o.detail])).toEqual([
      ['off', 'inactive', ''],
      ['no-pair', 'unpaired_pseudonym', ''],
      ['no-nick', 'other', 'no_pseudonym'],
      ['no-label', 'other', 'no_label'],
      ['label-no-pair', 'other', 'unpaired_label'],
      ['far', 'other', 'participant_not_in_company'],
      ['kind', 'other', 'kind'],
      ['direction', 'other', 'direction'],
      ['sign', 'other', 'amount_sign'],
      ['zero', 'other', 'amount_sign'],
      ['credit-plus', 'other', 'amount_sign'],
      ['date', 'other', 'date'],
      ['scope', 'other', 'scope'],
      ['live', 'other', 'not_migration'],
      ['area', 'other', 'area'],
    ]);
  });

  it('an adjustment takes either sign; every kind of the engine has a direction and a sign', () => {
    const made = KINDS.map((kind) => {
      const direction = ['payout', 'advance', 'buyout'].includes(kind) ? 'out' : 'in';
      const amountCents = ['credit', 'return'].includes(kind) ? '-100' : '100';
      return operation(`k-${kind}`, { kind, direction, amountCents });
    });
    const { outcomes } = planOperations([...made, operation('adj-minus', { kind: 'adjustment', direction: 'in', amountCents: '-7' })], ctx);
    expect(outcomes.every((o) => o.reason === 'loaded')).toBe(true);
    expect(outcomes).toHaveLength(KINDS.length + 1);
  });

  it('a referring operation is loaded only with the operation it refers to, in the same label, and points at its row', () => {
    const back = (id: string, ref: string, more: Partial<ErpOperation> = {}) => operation(id, { kind: 'return', direction: 'in', amountCents: '-100', operationRef: ref, ...more });
    const { rows, outcomes } = planOperations([back('r1', 'p1'), operation('p1'), back('r-chain', 'r1'), back('r-gone', 'p-gone'), back('r-unloaded', 'p-off'), operation('p-off', { artistId: 'nick-9' }), back('r-other-label', 'p1', { labelId: 'el-b' })], ctx);
    const byId = new Map(outcomes.map((o) => [o.erpId, `${o.reason}:${o.detail}`]));
    expect(Object.fromEntries(byId)).toEqual({ p1: 'loaded:', r1: 'loaded:', 'r-chain': 'loaded:', 'r-gone': 'other:ref_not_loaded', 'r-unloaded': 'other:ref_not_loaded', 'p-off': 'unpaired_pseudonym:', 'r-other-label': 'other:ref_not_loaded' });
    const idOf = (erpId: string) => rows.find((r) => r.source_object_id === erpId);
    expect(idOf('r1')?.ref_operation_id).toBe(idOf('p1')?.id);
    expect(idOf('r-chain')?.ref_operation_id).toBe(idOf('r1')?.id);
    expect(rows).toHaveLength(3);
  });

  it('the allocation of a payout is rewritten to participants; the owner\'s own position cannot be', () => {
    const { rows, outcomes } = planOperations([operation('a1', { allocation: '{"nick-2":300,"nick-1-old":200,"nick-1":100}' }), operation('a-own', { allocation: '{"":100}' }), operation('a-bad', { allocation: '{"nick-1":1.5}' }), operation('a-text', { allocation: 'x' })], ctx);
    expect(rows.map((r) => r.allocation)).toEqual(['{"zp-1":300,"zp-2":300}']);
    expect(outcomes.map((o) => `${o.reason}:${o.detail}`)).toEqual(['loaded:', 'other:allocation', 'other:allocation', 'other:allocation']);
  });
});

describe('the plan of the records of an owner: holds, payees, answers', () => {
  const hold = (id: string, more: Record<string, unknown> = {}) => ({ id, ownerId: 'owner-a', labelId: 'el-a' as string | null, artistId: 'nick-2' as string | null, kind: 'question', blocks: true, reason: 'a synthetic reason', since: '2026-02-03', status: 'active', releasedAt: null as string | null, releasedReason: null as string | null, ...more });

  it('a hold names its pseudonym and its label: one row', () => {
    const { rows, outcomes } = planHolds([hold('h1'), hold('h2', { blocks: false, kind: 'dispute', status: 'released', releasedAt: '2026-04-01T10:20:30.123', releasedReason: 'settled' })], ctx);
    expect(outcomes.map((o) => [o.reason, o.rows])).toEqual([['loaded', 1], ['loaded', 1]]);
    expect(rows).toEqual([
      { id: rowId('royalty_holds', 'zl-a', 'zp-2', 'h1'), label_id: 'zl-a', participant_id: 'zp-2', kind: 'question', blocks: 'true', reason: 'a synthetic reason', since: '2026-02-03', released_at: null, released_reason: null, source_object_id: 'h1' },
      { id: rowId('royalty_holds', 'zl-a', 'zp-2', 'h2'), label_id: 'zl-a', participant_id: 'zp-2', kind: 'dispute', blocks: 'false', reason: 'a synthetic reason', since: '2026-02-03', released_at: '2026-04-01T10:20:30.123', released_reason: 'settled', source_object_id: 'h2' },
    ]);
  });

  it('a hold without a pseudonym closes every paired pseudonym of the owner; without a label, in every paired label', () => {
    const { rows, outcomes } = planHolds([hold('h-owner', { artistId: null }), hold('h-all', { artistId: null, labelId: null })], ctx);
    expect(outcomes.map((o) => o.rows)).toEqual([2, 4]);
    expect(rows.map((r) => `${r.source_object_id}|${r.label_id}|${r.participant_id}`)).toEqual(['h-owner|zl-a|zp-1', 'h-owner|zl-a|zp-2', 'h-all|zl-a|zp-1', 'h-all|zl-a|zp-2', 'h-all|zl-b|zp-1', 'h-all|zl-b|zp-2']);
    expect(new Set(rows.map((r) => r.id)).size).toBe(6);
  });

  it('a hold that lands nowhere has one reason', () => {
    const { rows, outcomes } = planHolds(
      [hold('no-pair', { artistId: 'nick-9' }), hold('owner-no-pair', { ownerId: 'owner-c', artistId: null }), hold('label', { labelId: 'el-none' }), hold('far', { ownerId: 'owner-far', artistId: 'nick-far' }), hold('kind', { kind: 'whim' }), hold('status', { status: 'paused' }), hold('since', { since: '' }), hold('stamp', { status: 'released', releasedAt: '2026-04-01 10:20' }), hold('half', { status: 'released' }), hold('half2', { releasedAt: '2026-04-01T10:20:30.123' })],
      ctx,
    );
    expect(rows).toEqual([]);
    expect(outcomes.map((o) => `${o.erpId}:${o.reason}:${o.detail}`)).toEqual(['no-pair:unpaired_pseudonym:', 'owner-no-pair:unpaired_pseudonym:', 'label:other:unpaired_label', 'far:other:participant_not_in_company', 'kind:other:kind', 'status:other:status', 'since:other:since', 'stamp:other:released_at', 'half:other:status_without_release_moment', 'half2:other:status_without_release_moment']);
  });

  it('a payee of an owner is a row per paired pseudonym and paired label, with the channel code and the status only', () => {
    const payee = { id: 'p1', ownerId: 'owner-a', channel: 'tipalti', status: 'proposed', deactivatedAt: null, deactivatedReason: null };
    const { rows, outcomes } = planPayees([payee, { ...payee, id: 'p-old', ownerId: 'owner-b', channel: 'easystaff', status: 'confirmed', deactivatedAt: '2026-01-02T03:04:05.006', deactivatedReason: 'replaced' }, { ...payee, id: 'p-none', ownerId: 'owner-c' }, { ...payee, id: 'p-channel', channel: 'bank' }, { ...payee, id: 'p-status', status: 'maybe' }], ctx);
    expect(outcomes.map((o) => `${o.erpId}:${o.reason}:${o.detail}:${o.rows}`)).toEqual(['p1:loaded::4', 'p-old:loaded::2', 'p-none:unpaired_pseudonym::0', 'p-channel:other:channel:0', 'p-status:other:status:0']);
    expect(rows).toHaveLength(6);
    expect(Object.keys(rows[0] ?? {}).sort()).toEqual(['channel', 'deactivated_at', 'deactivated_reason', 'id', 'label_id', 'participant_id', 'source_object_id', 'status']);
    expect(rows[4]).toEqual({ id: rowId('royalty_payees', 'zl-a', 'zp-3', 'p-old'), label_id: 'zl-a', participant_id: 'zp-3', channel: 'easystaff', status: 'confirmed', deactivated_at: '2026-01-02T03:04:05.006', deactivated_reason: 'replaced', source_object_id: 'p-old' });
  });

  it('the columns of the payee table hold no reference and no requisite', () => {
    expect(TABLES.payees.columns.map((c) => c.name)).toEqual(['label_id', 'participant_id', 'channel', 'status', 'deactivated_at', 'deactivated_reason', 'source_object_id']);
  });

  it('an answer of an owner under a label is a row per paired pseudonym, for the same amount', () => {
    const answer = { id: 'a1', ownerId: 'owner-a', labelId: 'el-b' as string | null, dueCents: '123456', decision: 'pay', deactivatedAt: null, deactivatedReason: null };
    const { rows, outcomes } = planAnswers([answer, { ...answer, id: 'a-all', ownerId: 'owner-b', labelId: null, decision: 'pay_task' }, { ...answer, id: 'a-decision', decision: 'wait' }, { ...answer, id: 'a-cents', dueCents: '12.5' }], ctx);
    expect(outcomes.map((o) => `${o.erpId}:${o.reason}:${o.detail}:${o.rows}`)).toEqual(['a1:loaded::2', 'a-all:loaded::2', 'a-decision:other:decision:0', 'a-cents:other:due_cents:0']);
    expect(rows.map((r) => `${r.label_id}|${r.participant_id}|${r.due_cents}|${r.decision}`)).toEqual(['zl-b|zp-1|123456|pay', 'zl-b|zp-2|123456|pay', 'zl-a|zp-3|123456|pay_task', 'zl-b|zp-3|123456|pay_task']);
  });
});

describe('the plan of the ad records', () => {
  const ad = (id: string, more: Partial<ErpAd> = {}): ErpAd => ({ id, isrc: 'QZTST2600001', month: '2026-05-01', amountCents: '12345', recoveryPercent: '100.00', scope: 'any', artistId: 'nick-1', labelId: 'el-a', active: true, ...more });

  it('an active record is one row under its label; a record without an ISRC needs its pseudonym', () => {
    const { rows, outcomes } = planAds([ad('d1', { isrc: 'qz-tst-26-00001' }), ad('d2', { isrc: null, recoveryPercent: '0.00' }), ad('d3', { artistId: null, scope: 'isrc' })], ctx);
    expect(outcomes.map((o) => o.reason)).toEqual(['loaded', 'loaded', 'loaded']);
    expect(rows).toEqual([
      { id: rowId('royalty_ad_expenses', 'zl-a', 'zp-1', 'd1'), label_id: 'zl-a', isrc: 'QZTST2600001', month: '2026-05-01', amount_cents: '12345', recovery_percent: '100.000000', scope: 'any', participant_id: 'zp-1', source_object_id: 'd1' },
      { id: rowId('royalty_ad_expenses', 'zl-a', 'zp-1', 'd2'), label_id: 'zl-a', isrc: null, month: '2026-05-01', amount_cents: '12345', recovery_percent: '0.000000', scope: 'any', participant_id: 'zp-1', source_object_id: 'd2' },
      { id: rowId('royalty_ad_expenses', 'zl-a', '', 'd3'), label_id: 'zl-a', isrc: 'QZTST2600001', month: '2026-05-01', amount_cents: '12345', recovery_percent: '100.000000', scope: 'isrc', participant_id: null, source_object_id: 'd3' },
    ]);
  });

  it('a record whose ISRC is not a track of its label is loaded all the same (spec_реклама_по_isrc §10.5)', () => {
    const { rows, outcomes } = planAds([ad('not-track', { isrc: 'QZTST2600002' }), ad('not-track-no-nick', { isrc: 'QZTST2600002', artistId: null })], ctx);
    expect(outcomes.map((o) => o.reason)).toEqual(['loaded', 'loaded']);
    expect(rows.map((r) => `${r.isrc}|${r.participant_id}`)).toEqual(['QZTST2600002|zp-1', 'QZTST2600002|null']);
  });

  it('every record that is not loaded has one reason', () => {
    const { rows, outcomes } = planAds(
      [
        ad('off', { active: false }),
        ad('pub', { scope: 'publishing' }),
        ad('no-pair', { artistId: 'nick-9' }),
        ad('no-label', { labelId: null }),
        ad('label', { labelId: 'el-none' }),
        ad('far', { artistId: 'nick-far' }),
        ad('scope', { scope: 'everything' }),
        ad('isrc', { isrc: ' - ' }),
        ad('nothing', { isrc: null, artistId: null }),
        ad('isrc-scope', { isrc: null, scope: 'isrc' }),
        ad('amount', { amountCents: '-5' }),
        ad('percent', { recoveryPercent: '120' }),
        ad('month', { month: '2026-05-15' }),
      ],
      ctx,
    );
    expect(rows).toEqual([]);
    expect(outcomes.map((o) => `${o.erpId}:${o.reason}:${o.detail}`)).toEqual([
      'off:inactive:',
      'pub:publishing_area:',
      'no-pair:unpaired_pseudonym:',
      'no-label:other:no_label',
      'label:other:unpaired_label',
      'far:other:participant_not_in_company',
      'scope:other:scope',
      'isrc:other:isrc',
      'nothing:other:no_isrc_and_no_pseudonym',
      'isrc-scope:other:no_isrc_and_no_pseudonym',
      'amount:other:amount',
      'percent:other:recovery_percent',
      'month:other:month',
    ]);
  });
});

describe('what a run changes', () => {
  const columns = TABLES.operations.columns;
  const row = (id: string, more: Record<string, string | null> = {}) => ({ id, label_id: 'zl-a', participant_id: 'zp-1', kind: 'payout', direction: 'out', amount_cents: '100', occurred_on: '2026-03-15', area: 'master', recoup_scope: null, document_ref: null, ref_operation_id: null, allocation: null, source_object_id: id, ...more });

  it('inserts what is missing, updates what differs, deletes what the plan no longer holds; a second run changes nothing', () => {
    const wanted = [row('a'), row('b', { amount_cents: '200' }), row('c')];
    const d = diffRows(columns, wanted, [row('b'), row('c'), row('gone')]);
    expect([d.insert.map((r) => r.id), d.update.map((r) => r.id), d.unchanged, d.remove]).toEqual([['a'], ['b'], 1, ['gone']]);
    const again = diffRows(columns, wanted, wanted);
    expect([again.insert.length, again.update.length, again.unchanged, again.remove.length]).toEqual([0, 0, 3, 0]);
    expect(() => diffRows(columns, [row('a'), row('a')], [])).toThrow(/one id/);
  });

  it('a row read back equals the row written: jsonb text is made canonical first', () => {
    const written = row('a', { recoup_scope: '{"isrcs":["QZTST2600001"],"kind":"isrcs"}', allocation: '{"zp-1":100}' });
    const read = storedRow(columns, { ...written, recoup_scope: '{"kind": "isrcs", "isrcs": ["QZTST2600001"]}', allocation: '{"zp-1": 100}' });
    expect(read).toEqual(written);
    expect(diffRows(columns, [written], [read]).unchanged).toBe(1);
  });

  it('the statements touch one table each, only the rows of this loader, and never a column outside the list', () => {
    expect(ENTITIES).toEqual(['operations', 'holds', 'payees', 'answers', 'ads']);
    for (const e of ENTITIES) {
      const t = TABLES[e];
      expect(readSql(e)).toContain(`FROM ${t.table} WHERE source_system = $1`);
      expect(insertSql(e).startsWith(`INSERT INTO ${t.table} (id, `)).toBe(true);
      expect(updateSql(e)).toMatch(new RegExp(`^UPDATE ${t.table} SET .* WHERE id = \\$1 AND source_system = \\$${t.columns.length + 2}$`));
      expect(paramsOf(e, { id: 'x' })).toHaveLength(t.columns.length + 2);
      expect(paramsOf(e, { id: 'x' }).at(-1)).toBe(SOURCE_SYSTEM);
    }
    expect(insertSql('answers')).toBe(
      'INSERT INTO royalty_payout_answers (id, "label_id", "participant_id", "due_cents", "decision", "deactivated_at", "deactivated_reason", "source_object_id", source_system, updated_at) VALUES ($1, $2, $3, $4::bigint, $5::"RoyaltyPayoutAnswerDecision", $6::timestamp, $7, $8, $9, now())',
    );
  });
});
