/**
 * The one approved document the splits of zero-erp carry (D-303, «документы не нужны»): a `label_decision` titled
 * «Сплиты из zero-erp», created and approved once; a second run finds it and changes nothing.
 *
 *   npx tsx packages/backend/scripts/zero-sync/create-splits-document.ts [--operator <login>] [--org <id>]
 */
import { join, resolve } from 'node:path';
import { openFacade } from '../../src/facade';
import { ZERO_SPLITS_DOCUMENT_TITLE } from '../../src/facade/zero-splits-source';
import { connectOrg, takeOrgArgument } from '../../src/connect-sources';

const args = process.argv.slice(2);
const ORG = takeOrgArgument(args);
const at = args.indexOf('--operator');
const operator = at >= 0 ? (args[at + 1] as string) : 'loader';
const FILE_REF = 'zero-erp:/api/splits';
const dataDir = join(resolve(import.meta.dirname, '..', '..', '..', '..'), 'data');

const stack = await connectOrg({ dataDir, org: ORG });
const f = openFacade({ db: stack.db, orgId: stack.orgId, dataDir, payoutThresholdCents: 5000, sources: stack.sources, defaultBook: stack.book });
try {
  const owners = f.modules.owners;
  const found = (await owners.listDocuments({ kind: 'label_decision', q: ZERO_SPLITS_DOCUMENT_TITLE })).find((d) => d.title === ZERO_SPLITS_DOCUMENT_TITLE);
  const created = found ?? (await owners.createDocument({ kind: 'label_decision', title: ZERO_SPLITS_DOCUMENT_TITLE, requiresApproval: true, fileRef: FILE_REF }));
  // the decision has no paper: the reference names the source (an approval needs a file reference)
  const doc = created.fileRef ? created : await owners.attachFile(created.id, FILE_REF);
  const approved = doc.status === 'approved' ? doc : await owners.approveDocument(doc.id, operator);
  console.log(JSON.stringify({ id: approved.id, title: approved.title, status: approved.status, created: !found }));
} finally {
  await stack.close();
}
