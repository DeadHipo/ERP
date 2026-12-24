/**
 * The owner's working assumption (2026-12-15): every agreement exists, even where there is no real document yet.
 * Approved `label_decision` documents named by TITLE stand for the missing documents (one without an owner for the
 * splits, one per owner for its contract):
 *  - every owner that no approved contract confirms gets a contract on it (through the owners module);
 *  - every split without a document, every participation without a document or on an `assumption` gets it.
 * The previous document of each changed participation is written to <out>/previous.json, so the step can be undone:
 * what was changed is exactly what points at this document.
 *
 *   npx tsx packages/backend/scripts/owners/assume-confirmed.ts --out <dir> [--apply] [--org <id>]
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { openFacade } from '../../src/facade';
import { connectOrg, takeOrgArgument } from '../../src/connect-sources';

const TITLE = 'Допущение владельца 15.12.2026: договор есть (без реального договора)';
const ORG = takeOrgArgument();
const args = process.argv.slice(2);
const apply = args.includes('--apply');
const out = args[args.indexOf('--out') + 1];
if (!args.includes('--out') || !out) {
  console.error('usage: assume-confirmed.ts --out <dir> [--apply] [--org <id>]');
  process.exit(1);
}
const dataDir = join(resolve(import.meta.dirname, '..', '..', '..', '..'), 'data');
const stack = await connectOrg({ dataDir, org: ORG });
const f = openFacade({ db: stack.db, orgId: stack.orgId, dataDir, payoutThresholdCents: 5000, sources: stack.sources, defaultBook: stack.book });
const owners = f.modules.owners;
class Rollback extends Error {}
try {
  await stack.db.transaction(async () => {
    const q = async <T extends Record<string, unknown>>(sql: string, params: unknown[]) => (await stack.db.query<T>(sql, params)).rows;
    let doc = (await owners.listDocuments()).find((d) => d.title === TITLE && d.kind === 'label_decision' && !d.ownerId);
    if (!doc) {
      doc = await owners.createDocument({ kind: 'label_decision', title: TITLE, fileRef: 'decision://owner/2026-12-15-assume-confirmed', ownerId: null, requiresApproval: true, labelId: null });
      await owners.approveDocument(doc.id, 'the owner\'s working assumption of 2026-12-15');
    }
    const confirmed = await owners.confirmedOwnerIds();
    const all = await owners.listOwners();
    let contracts = 0;
    for (const o of all) {
      if (confirmed.has(o.id)) continue;
      const artists = await owners.listArtistsOfOwner(o.id);
      // a contract's document belongs to its owner: one decision per owner, the same title
      const own = await owners.createDocument({ kind: 'label_decision', title: TITLE, fileRef: 'decision://owner/2026-12-15-assume-confirmed', ownerId: o.id, requiresApproval: true, labelId: null });
      await owners.approveDocument(own.id, 'the owner\'s working assumption of 2026-12-15');
      await owners.createContract({ ownerId: o.id, documentId: own.id, number: 'допущение 15.12.2026', artistIds: artists.map((a) => a.id) });
      contracts++;
    }
    const prev = await q<{ id: string; document_id: string | null }>(
      `SELECT p.id, p.document_id FROM splits.participations p LEFT JOIN owners.documents d ON d.id = p.document_id AND d.org_id = p.org_id
        WHERE p.org_id = $1 AND (p.document_id IS NULL OR d.kind = 'assumption')`, [stack.orgId]);
    const parts = await q<{ id: string }>(`UPDATE splits.participations SET document_id = $2 WHERE org_id = $1 AND id = ANY($3) RETURNING id`, [stack.orgId, doc.id, prev.map((p) => p.id)]);
    const splits = await q<{ id: string }>(`UPDATE splits.splits SET document_id = $2 WHERE org_id = $1 AND document_id IS NULL RETURNING id`, [stack.orgId, doc.id]);
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, 'previous.json'), JSON.stringify({ documentId: doc.id, participations: prev }, null, 1));
    console.log(`document ${doc.id}; contracts for ${contracts} owners of ${all.length}; participations ${parts.length}; splits ${splits.length}`);
    if (!apply) throw new Rollback();
  });
  console.log('APPLIED');
} catch (e) {
  if (!(e instanceof Rollback)) throw e;
  console.log('dry run: rolled back');
} finally {
  await stack.close();
}
