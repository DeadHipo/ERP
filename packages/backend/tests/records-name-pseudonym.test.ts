import { afterAll, describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import { createPostgres, postgresConfigFromEnv } from '../src/shared/postgres';
import { postgresMigrations } from '../src/shared/private-stores';
import { approvedDoc, confirmedOwner, newFacade } from './helpers/fixtures';
import { postgresUp } from './helpers/stack';

// D-362: every financial record (an operation of any kind, a hold, an answer «pay») names its pseudonym; the owner is
// derived from it and stays the legal side. The rule sits in the facade, the service and the database (migration 0049).
// Synthetic names only.

describe.runIf(postgresUp)('migration 0049_records_name_pseudonym', () => {
  const config = postgresConfigFromEnv();
  const admin = createPostgres({ ...config, max: 1 });
  afterAll(() => admin.close());
  const m49 = () => postgresMigrations().find((m) => m.version === 49)?.text as string;

  async function database() {
    const name = `erp_t_m49_${randomBytes(4).toString('hex')}`;
    await admin.pool.query(`CREATE DATABASE ${name}`);
    const pg = createPostgres({ ...config, database: name, max: 1 });
    for (const m of postgresMigrations()) if (m.version <= 48) await pg.pool.query(m.text);
    const q = (text: string, values?: unknown[]) => pg.pool.query(text, values);
    // one owner with one pseudonym, one owner with two
    for (const id of ['one', 'two']) await q(`INSERT INTO owners.owners (org_id, id, name, name_norm, kind, origin) VALUES ('o1', $1, $1, $1, 'person', 'manual')`, [id]);
    for (const [id, owner] of [['a1', 'one'], ['b1', 'two'], ['b2', 'two']] as const)
      await q(`INSERT INTO owners.artists (org_id, id, pseudonym, pseudonym_norm, owner_id, origin) VALUES ('o1', $1, $1, $1, $2, 'manual')`, [id, owner]);
    return {
      q,
      payout: (id: string, owner: string, artist: string | null) =>
        q(
          `INSERT INTO settlements.operations (org_id, id, kind, direction, amount_cents, owner_id, artist_id, date, migration, comment)
           VALUES ('o1', $1, 'payout', 'out', 1000, $2, $3, '2026-01-01', true, 'synthetic')`,
          [id, owner, artist],
        ),
      async drop() {
        await pg.close();
        await admin.pool.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      },
    };
  }

  it('fills the only pseudonym of the owner and the pseudonym of the referenced payout, then forbids NULL; a second run changes nothing', async () => {
    const d = await database();
    try {
      await d.payout('p1', 'one', null);
      await d.payout('p2', 'two', 'b2');
      await d.q(
        `INSERT INTO settlements.operations (org_id, id, kind, direction, amount_cents, owner_id, date, operation_ref, document_id, comment)
         VALUES ('o1', 'r2', 'return', 'in', -1000, 'two', '2026-02-01', 'p2', 'doc', 'synthetic')`,
      );
      await d.q(
        `INSERT INTO settlements.holds (org_id, id, owner_id, kind, blocks, reason, since, status)
         VALUES ('o1', 'h1', 'one', 'question', true, 'synthetic', '2026-01-01', 'active')`,
      );
      await d.q(
        `INSERT INTO settlements.payout_answers (org_id, id, owner_id, due_cents, decision, why, about, answered_by)
         VALUES ('o1', 'n1', 'one', 100, 'pay', 'synthetic', 'synthetic', 'synthetic')`,
      );
      await d.q(m49());
      await d.q(m49());
      expect((await d.q('SELECT id, artist_id FROM settlements.operations ORDER BY id')).rows).toEqual([
        { id: 'p1', artist_id: 'a1' },
        { id: 'p2', artist_id: 'b2' },
        { id: 'r2', artist_id: 'b2' },
      ]);
      expect((await d.q('SELECT artist_id FROM settlements.holds')).rows).toEqual([{ artist_id: 'a1' }]);
      expect((await d.q('SELECT artist_id FROM settlements.payout_answers')).rows).toEqual([{ artist_id: 'a1' }]);
      await expect(d.payout('p3', 'one', null)).rejects.toThrow(/artist_id/);
    } finally {
      await d.drop();
    }
  });

  it('refuses while a record has no pseudonym and its owner has several: the operator names it first', async () => {
    const d = await database();
    try {
      await d.payout('p1', 'two', null);
      await expect(d.q(m49())).rejects.toThrow(/records without a pseudonym: 1 operations, 0 holds, 0 answers/);
      await d.q(`UPDATE settlements.operations SET artist_id = 'b1' WHERE id = 'p1'`);
      await d.q(m49());
      await expect(d.payout('p2', 'two', null)).rejects.toThrow(/artist_id/);
    } finally {
      await d.drop();
    }
  });
});

describe('every financial record names its pseudonym (D-362)', () => {
  it('an operation of any kind, a payout, a hold and an answer «pay» are refused without one; the owner is derived from the pseudonym', async () => {
    const f = await newFacade();
    const L = f.testLabels['0to8'] as string;
    const a = await confirmedOwner(f, 'Record Owner Synth', ['Record Synth One', 'Record Synth Two']);
    const [one, two] = a.artists as { id: string }[];
    const other = await confirmedOwner(f, 'Other Owner Synth', ['Other Synth']);
    const stranger = (other.artists[0] as { id: string }).id;
    const basis = (await approvedDoc(f, 'adjustment_basis', a.owner.id)).id;
    const adjustment = { kind: 'adjustment' as const, direction: 'in' as const, amount: '-5.00', date: '2026-02-01', documentId: basis, comment: 'synthetic', labelId: L };
    // the owner alone is not enough, for any kind
    await expect(f.createOperation({ ...adjustment, ownerId: a.owner.id })).rejects.toMatchObject({ statusCode: 400, code: 'artist_required' });
    await expect(f.createOperation({ kind: 'payout', direction: 'out', amount: '5', date: '2026-02-01', comment: 'synthetic', labelId: L, ownerId: a.owner.id, migration: true })).rejects.toMatchObject({
      code: 'artist_required',
    });
    // the pseudonym alone is enough: the owner is its owner
    const op = await f.createOperation({ ...adjustment, artistId: (one as { id: string }).id });
    expect([op.ownerId, op.artistId]).toEqual([a.owner.id, (one as { id: string }).id]);
    // the payout button
    await expect(f.createPayout(a.owner.id, { labelId: L })).rejects.toMatchObject({ statusCode: 400, code: 'artist_required' });
    await expect(f.createPayout(a.owner.id, { labelId: L, artistId: stranger })).rejects.toMatchObject({ code: 'artist_not_of_owner' });
    const paid = await f.createPayout(a.owner.id, { labelId: L, artistId: (one as { id: string }).id });
    expect([paid.amountCents, paid.artistId, paid.allocation]).toEqual([500, (one as { id: string }).id, { [(one as { id: string }).id]: 500 }]);
    // a hold and an answer «pay»
    await expect(f.createHold({ ownerId: a.owner.id, kind: 'question', reason: 'synthetic' })).rejects.toMatchObject({ statusCode: 400, code: 'artist_required' });
    await expect(f.createHold({ ownerId: a.owner.id, artistId: stranger, kind: 'question', reason: 'synthetic' })).rejects.toMatchObject({ code: 'artist_not_of_owner' });
    const answer = { ownerId: a.owner.id, due: '1.00', decision: 'pay' as const, why: 'synthetic', about: 'synthetic', answeredBy: 'synthetic' };
    await expect(f.createAnswer(answer)).rejects.toMatchObject({ statusCode: 400, code: 'artist_required' });
    await expect(f.createAnswer({ ...answer, artistId: stranger })).rejects.toMatchObject({ code: 'artist_not_of_owner' });
    const said = await f.createAnswer({ ...answer, artistId: (two as { id: string }).id });
    expect(said.artistId).toBe((two as { id: string }).id);
    expect((await f.listAdmission({ ownerId: a.owner.id })).answers.map((x) => [x.artistId, x.pseudonym])).toEqual([[(two as { id: string }).id, 'Record Synth Two']]);
  });

  it('an answer «pay» opens the first payout of its own pseudonym only', async () => {
    const f = await newFacade();
    const L = f.testLabels['0to8'] as string;
    const a = await confirmedOwner(f, 'Answer Owner Synth', ['Answer Synth One', 'Answer Synth Two']);
    const [one, two] = (a.artists as { id: string }[]).map((x) => x.id) as [string, string];
    const basis = (await approvedDoc(f, 'adjustment_basis', a.owner.id)).id;
    for (const artistId of [one, two])
      await f.createOperation({ kind: 'adjustment', direction: 'in', amount: '-70.00', artistId, date: '2026-02-01', documentId: basis, comment: 'synthetic', labelId: L });
    // the admission is in use once the organization has a payee row
    await f.setPayee({ ownerId: a.owner.id, channel: 'other', basis: 'synthetic', validFrom: '2026-01-01', status: 'confirmed' });
    expect((await f.artistBalance(one, {}, L)).payout).toMatchObject({ allowed: false, reason: 'needs_answer', amountCents: 7000 });
    await f.createAnswer({ ownerId: a.owner.id, artistId: one, labelId: L, due: '70.00', decision: 'pay', why: 'synthetic', about: 'synthetic', answeredBy: 'synthetic' });
    expect((await f.artistBalance(one, {}, L)).payout).toMatchObject({ allowed: true, amountCents: 7000 });
    // the same amount on the other pseudonym is not answered by it
    expect((await f.artistBalance(two, {}, L)).payout).toMatchObject({ allowed: false, reason: 'needs_answer' });
    await expect(f.createPayout(a.owner.id, { labelId: L, artistId: two })).rejects.toMatchObject({ code: 'needs_answer' });
  });
});
