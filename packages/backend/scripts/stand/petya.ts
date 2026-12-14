/**
 * The stand «Петя» (D-335): a private store for experiments with the buyouts on one synthetic artist, never the live
 * store. `npx tsx packages/backend/scripts/stand/petya.ts [name]` (default `petya`) drops and creates PostgreSQL
 * `erp_<name>` and ClickHouse `believe_<name>` (+ `_stage`) with all migrations and builds the owner's example:
 *
 *   Петя (50 % of each of three songs), per report month 2026-01 … 2026-04, his money:
 *     Песня A 25 / 30 / 20 / 25, Песня B 25 / 30 / 20 / 25, Песня C 50 / 60 / 60 / 60
 *   paid by the button after January, February and March: 100 / 120 / 100;
 *   Песня C bought «from the start» by a deal with a buyout contract, buyout date 2026-04-10.
 *
 * Without a closing Петя shows −120.00 (A and B 200 − paid 320); the tab «Закрытие» of the deal recommends 170.00
 * (C before April) and with it Петя has 50.00 (April A + B). An MC (`МС Тест`, its own owner and contract) exists to be
 * added on Песня C from the card of the track. The closing is left to the operator on purpose.
 *
 * It also creates the login `petya-operator` (`org_admin`, a random password) and writes the keys and the command
 * that starts the API on this store to `data/test-tmp/stand-<name>.json`. Drop it with
 * `npx tsx packages/backend/scripts/e2e/drop.ts <name>`. Synthetic data only.
 */
import { randomBytes } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openFacade } from '../../src/facade';
import { createBelieveColumnar, createSourceFilesRegistry, createSourcesService } from '../../src/modules/sources';
import { BUYOUT_FROM_START } from '../../src/modules/buyouts';
import { createPrivateStores } from '../../src/shared/private-stores';
import { orgScope } from '../../src/shared/org-scope';
import { orgFilesDir } from '../../src/connect-sources';
import { createAuthService } from '../../src/auth/service';
import { Seed } from '../e2e/lib';
import { shared } from '../e2e/scenarios/shared';

try {
  process.loadEnvFile(join(import.meta.dirname, '..', '..', '..', '..', '.env'));
} catch {
  // no .env: the variables may come from the environment
}
// the stand reads only its own splits: the splits of zero-erp (D-302) stay off
process.env.ZERO_SPLITS_FILE = '';

const name = process.argv[2] ?? 'petya';
if (!/^[a-z0-9_]+$/.test(name) || name === 'e2e') {
  console.error('usage: tsx scripts/stand/petya.ts [name]   (name: a-z, 0-9, _; not e2e)');
  process.exit(1);
}

const repoRoot = join(import.meta.dirname, '..', '..', '..', '..');
const testTmp = join(repoRoot, 'data', 'test-tmp');
const dataDir = join(testTmp, `stand-data-${name}`);
const tmpDir = join(dataDir, 'seed-tmp');
rmSync(dataDir, { recursive: true, force: true });
mkdirSync(dataDir, { recursive: true });

const SONGS = [
  { key: 'A', isrc: 'QZTST2690001', upc: '260000000001', title: 'Песня A', money: ['25', '30', '20', '25'] },
  { key: 'B', isrc: 'QZTST2690002', upc: '260000000002', title: 'Песня B', money: ['25', '30', '20', '25'] },
  { key: 'C', isrc: 'QZTST2690003', upc: '260000000003', title: 'Песня C', money: ['50', '60', '60', '60'] },
] as const;
const MONTHS = ['2026-01', '2026-02', '2026-03', '2026-04'] as const;
const ACCOUNT = '2600000';
const OPERATOR = 'stand-petya';
/** Петя has 50 %: the net of a line is twice his money. */
const net = (money: string) => String(BigInt(money) * 2n);

const stores = await createPrivateStores(name, { dropFirst: true });
try {
  const sources = createSourcesService({
    registry: createSourceFilesRegistry(stores.pg.pool, orgScope(stores.orgId)),
    columnar: createBelieveColumnar(stores.ch, { database: stores.names.ch, stageDatabase: stores.names.chStage }),
    storageDir: orgFilesDir(dataDir, stores.orgId, 'sources'),
  });
  const f = openFacade({ db: stores.db, orgId: stores.orgId, dataDir, payoutThresholdCents: 0, sources });
  const seed = new Seed(f, dataDir, tmpDir);
  // the own labels 0to8 / Echo8 with their aliases (the shared scenario of the e2e seed)
  for (const s of shared) await s.run(f, { names: stores.names, dataDir, seed });
  const zero = seed.label('0to8');
  await f.modules.labels.addAccount(zero, ACCOUNT);
  const o = f.modules.owners;

  /** A confirmed person: owner, pseudonym, an approved contract. */
  const person = async (ownerName: string, pseudonym: string) => {
    const owner = await o.createOwner({ name: ownerName, kind: 'person' });
    const artist = await o.createArtist({ pseudonym, ownerId: owner.id });
    const doc = await o.createDocument({ kind: 'contract', title: `Договор ${pseudonym}`, fileRef: `dummy://contract-${artist.id}.pdf`, ownerId: owner.id, requiresApproval: false });
    await o.createContract({ ownerId: owner.id, documentId: doc.id, artistIds: [artist.id] });
    return { ownerId: owner.id, artistId: artist.id };
  };
  const petya = await person('Петя Тестовый', 'Петя');
  const mc = await person('МС Тестовый', 'МС Тест');

  const appendix = await o.createDocument({ kind: 'appendix', title: 'Приложение Петя', fileRef: 'dummy://appendix-petya.pdf', ownerId: petya.ownerId, requiresApproval: false });
  for (const s of SONGS) {
    await o.createTrack({ title: s.title, isrc: s.isrc, upc: s.upc });
    await f.createSplit({ isrc: s.isrc, validFrom: '2025-01-01', validTo: null, shares: [{ artistId: petya.artistId, percent: '50' }], documentId: appendix.id });
  }

  const load = async (k: number) => {
    const month = MONTHS[k] as string;
    const rows = SONGS.map((s) => ({ isrc: s.isrc, upc: s.upc, net: net(s.money[k] as string), label: '0to8', artist: 'Петя' }));
    const file = await seed.writeBelieveFile(month, ACCOUNT, rows);
    await f.ingestBelieve(file, zero);
  };
  const paid: string[] = [];
  for (let k = 0; k < 3; k++) {
    await load(k);
    const op = await f.createPayout(petya.ownerId, { labelId: zero, area: 'master', artistId: petya.artistId, comment: `Выплата за ${MONTHS[k]}` });
    await f.attachPaymentProof(op.id, { fileRef: 'dummy://proof.pdf' });
    paid.push((op.amountCents / 100).toFixed(2));
  }

  const buyoutDoc = await o.createDocument({ kind: 'buyout', title: 'Договор выкупа Песни C', fileRef: 'dummy://buyout-petya.pdf', ownerId: petya.ownerId, requiresApproval: false });
  const deal = await f.createBuyout(
    {
      ownerId: petya.ownerId,
      labelId: zero,
      documentId: buyoutDoc.id,
      note: 'Стенд «Петя»: Песня C выкуплена с самого начала',
      items: [{ isrc: SONGS[2].isrc, artistId: petya.artistId, buyoutDate: '2026-04-10', startDate: BUYOUT_FROM_START }],
    },
    OPERATOR,
  );
  await load(3);

  const balance = await f.artistBalance(petya.artistId);
  const closing = await f.getBuyoutClosing(deal.id);

  const password = `stand-${randomBytes(12).toString('hex')}`;
  await createAuthService(stores.db).createUser({ login: 'petya-operator', password, orgId: stores.orgId, role: 'org_admin', createdBy: OPERATOR });

  const port = 3160;
  const keys = {
    stores: stores.names,
    orgId: stores.orgId,
    dataDir,
    login: { login: 'petya-operator', password },
    labels: { '0to8': zero, Echo8: seed.label('Echo8') },
    petya: { ...petya, appendixId: appendix.id, buyoutDocumentId: buyoutDoc.id },
    mc,
    songs: SONGS.map((s) => ({ key: s.key, isrc: s.isrc, title: s.title })),
    dealId: deal.id,
    paid,
    start: `DB_DATABASE=${stores.names.pg} CLICKHOUSE_DATABASE=${stores.names.ch} ERP_DEFAULT_ORG=${stores.orgId} PAYOUT_THRESHOLD_CENTS=0 AUTH_MODE=on AUTH_SECRET=$(openssl rand -hex 32) PORT=${port} ERP_DATA_DIR=${dataDir} ZERO_SPLITS_FILE= npx tsx packages/backend/src/main.ts ${dataDir}`,
    url: `http://127.0.0.1:${port}/buyouts/${deal.id}?tab=closing`,
  };
  const keysPath = join(testTmp, `stand-${name}.json`);
  writeFileSync(keysPath, JSON.stringify(keys, null, 2));
  rmSync(tmpDir, { recursive: true, force: true });

  console.log(`stores: ${stores.names.pg} / ${stores.names.ch}`);
  console.log(`paid: ${paid.join(' / ')}`);
  console.log(`Петя without a closing: ${balance.settlement.total.position.toFixed(2)}`);
  for (const s of closing.sellers) for (const b of s.books) console.log(`recommended closing ${s.pseudonym} · ${b.labelName ?? '—'}: ${b.recommended}`);
  console.log(`keys and the start command: ${keysPath}`);
} finally {
  await stores.close();
}
