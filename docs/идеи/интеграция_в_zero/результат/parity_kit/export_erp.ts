/**
 * Parity kit, level 3: the export of the ERP in the shape of `export.sql`.
 *
 *   PARITY_SALT=<secret> npx tsx docs/идеи/интеграция_в_zero/результат/parity_kit/export_erp.ts [--org <id>] [--owner-key name|stub|off] --out <file.csv>
 *
 * Reads the ERP PostgreSQL in one REPEATABLE READ READ ONLY snapshot (SELECT only, every query names the organization)
 * and the ERP ClickHouse (one SELECT: net revenue per ISRC and file). Writes one file, nothing else.
 * The title of a document and the requisite of a payee are never selected. A pseudonym and the name of an owner are
 * read only to be hashed; the file holds their salted hashes, never the text.
 *
 * `--owner-key` chooses what the key of an owner is made of (the section `performers`):
 *   off   (default, I-132) nothing: the name of an owner is not selected at all and owners are compared only as
 *         groups of pseudonyms;
 *   name  the name of the owner and its aliases: what a Performer of a real zero-erp database is called. Only with the
 *         owner's yes, together with `-v owners=on` of export.sql;
 *   stub  the text `owner:<id>`: what the sandbox holds instead of a name (legal names never enter the sandbox).
 *
 * The sections and columns are those of `export.sql`; the values are what the ERP knows, in the form the zero-erp
 * schema would hold them (the rules of `packages/backend/scripts/zero-sandbox/transfer.ts`, journal I-020…I-077).
 * Where the ERP has no label (a split, a contract of any label, a payee) the label is empty: «any label».
 * Three more sections exist only on this side: `weights` (net revenue per label and ISRC, for the thresholds),
 * `erp_only` (what the ERP holds and the zero-erp schema has no place for, as counts) and extra columns of `splits`.
 */
import { writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type pg from 'pg';
import { clickHouseConfigFromEnv, createClickHouse } from '../../../../../packages/backend/src/shared/clickhouse';
import { clickHouseDatabaseNames, connectOrg, takeOrgArgument } from '../../../../../packages/backend/src/connect-sources';
import { aliasHash, csvSection, labelHash, looseHash, ownerHashes, saltCheck, zeroNormalize } from './keys';

const REPO_ROOT = resolve(import.meta.dirname, '..', '..', '..', '..', '..');

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const day = (v: string | Date | null): string => (v === null ? '' : v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10));
const trimDecimal = (text: string) => (text.includes('.') ? text.replace(/0+$/, '').replace(/\.$/, '') : text);
const millionths = (text: string): bigint => {
  const [whole = '0', frac = ''] = text.split('.');
  return BigInt(whole) * 1_000_000n + BigInt(frac.padEnd(6, '0').slice(0, 6));
};
const fromMillionths = (n: bigint) => trimDecimal(`${n / 1_000_000n}.${(n % 1_000_000n).toString().padStart(6, '0')}`);
const fromHundredths = (n: bigint) => `${n / 100n}.${(n % 100n).toString().padStart(2, '0')}`;
const abs = (n: bigint) => (n < 0n ? -n : n);
/** Decimal text with at most twelve decimals → pico units. */
const pico = (text: string): bigint => {
  const negative = text.startsWith('-');
  const [whole = '0', frac = ''] = (negative ? text.slice(1) : text).split('.');
  const n = BigInt(whole) * 1_000_000_000_000n + BigInt(frac.padEnd(12, '0').slice(0, 12));
  return negative ? -n : n;
};
const fromPico = (n: bigint) => `${n < 0n ? '-' : ''}${abs(n) / 1_000_000_000_000n}.${(abs(n) % 1_000_000_000_000n).toString().padStart(12, '0')}`;

/** Follows `merged_into` to the surviving row (D-020). */
function winners(rows: { id: string; merged_into: string | null }[]): Map<string, string> {
  const into = new Map(rows.map((r) => [r.id, r.merged_into]));
  const out = new Map<string, string>();
  for (const r of rows) {
    let id = r.id;
    for (let hops = 0; into.get(id); hops++) {
      if (hops > rows.length) throw new Error(`merge cycle at ${r.id}`);
      id = into.get(id) as string;
    }
    out.set(r.id, id);
  }
  return out;
}

/** kind → direction, category, source and the recoupable mark of a FinancialEntry (I-041, I-075); null moves no money. */
const ENTRY_OF_KIND: Record<string, { direction: 'income' | 'expense' | 'signed'; category: string; source: string; recoupable: boolean } | null> = {
  payout: { direction: 'expense', category: 'royalties', source: 'payout', recoupable: false },
  advance: { direction: 'expense', category: 'advance', source: 'advance', recoupable: true },
  deduction: { direction: 'expense', category: 'other', source: 'other', recoupable: true },
  buyout: { direction: 'expense', category: 'other', source: 'other', recoupable: false },
  writeoff: { direction: 'expense', category: 'other', source: 'other', recoupable: false },
  credit: { direction: 'income', category: 'other', source: 'other', recoupable: false },
  return: { direction: 'income', category: 'other', source: 'other', recoupable: false },
  adjustment: { direction: 'signed', category: 'other', source: 'adjustment', recoupable: false },
  forgiveness: null,
};
/** Kinds that share (direction, category, source) with another kind: the kind cannot be read back (I-040). */
const AMBIGUOUS_KINDS = new Set(['deduction', 'buyout', 'writeoff', 'credit', 'return']);
/** The payee channels zero-erp has a payment method type for (I-046). */
const METHOD_OF_CHANNEL: Record<string, string | undefined> = { tipalti: 'tipalti', easystaff: 'easystuff' };

/** The status of a document by the rule of the ERP (owners/service.ts documentStatus). */
const documentStatus = (d: { has_file: boolean; requires_approval: boolean; approved_at: string | Date | null }) =>
  !d.has_file ? 'not_attached' : d.requires_approval && !d.approved_at ? 'not_approved' : 'approved';

function takeValue(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(name);
  if (i < 0) return undefined;
  const v = argv[i + 1];
  if (v === undefined) throw new Error(`${name} needs a value`);
  argv.splice(i, 2);
  return v;
}

const org = takeOrgArgument();
const argv = process.argv.slice(2);
const outPath = takeValue(argv, '--out');
const ownerKeyMode = takeValue(argv, '--owner-key') ?? 'off';
if (!outPath || argv.length > 0 || !['name', 'stub', 'off'].includes(ownerKeyMode))
  throw new Error('usage: export_erp.ts [--org <id>] [--owner-key name|stub|off] --out <file.csv>  (PARITY_SALT in the environment)');
const salt = process.env.PARITY_SALT ?? '';
if (salt.length < 16) throw new Error('PARITY_SALT is required: at least 16 characters, the same value export.sql gets as -v salt=');

const stack = await connectOrg({ dataDir: join(REPO_ROOT, 'data'), ...(org ? { org } : {}) });
const sections: string[] = [];
const erpOnly: string[][] = [];
/** `cause` is the number of the level 1 cause in sandbox.md («По причинам»), '' when the loss moved no result there. */
const only = (entity: string, field: string, n: number, cause: string, ref: string) => {
  if (n > 0) erpOnly.push([entity, field, String(n), cause, ref]);
};

try {
  const client: pg.PoolClient = await stack.pool.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const rows = async <R extends pg.QueryResultRow>(sql: string) => (await client.query<R>(sql, [stack.orgId])).rows;
    const count = async (sql: string) => Number((await rows<{ n: string }>(sql))[0]?.n ?? 0);

    const labels = await rows<{ id: string; name: string }>(`SELECT id, name FROM labels.labels WHERE org_id = $1 ORDER BY id`);
    const owners = await rows<{ id: string; kind: string; merged_into: string | null }>(`SELECT id, kind, merged_into FROM owners.owners WHERE org_id = $1 ORDER BY id`);
    // the name of an owner is selected only for `--owner-key name`, and only to be hashed below
    const ownerNames =
      ownerKeyMode === 'name'
        ? await rows<{ owner_id: string; name: string }>(
            `SELECT id AS owner_id, name FROM owners.owners WHERE org_id = $1 UNION ALL SELECT owner_id, alias AS name FROM owners.owner_aliases WHERE org_id = $1`,
          )
        : [];
    const artists = await rows<{ id: string; pseudonym: string; pseudonym_norm: string; owner_id: string | null; merged_into: string | null }>(
      `SELECT id, pseudonym, pseudonym_norm, owner_id, merged_into FROM owners.artists WHERE org_id = $1 ORDER BY id`,
    );
    const pairs = await rows<{ isrc: string | null; upc: string | null }>(`SELECT isrc, upc FROM owners.tracks WHERE org_id = $1 ORDER BY id`);
    const releases = await rows<{ label_id: string; upc: string; released_at: string | null }>(
      `SELECT label_id, upc, released_at::text AS released_at FROM owners.releases WHERE org_id = $1 ORDER BY label_id, upc`,
    );
    // the title and the file reference of a document may hold a legal name: only the facts of its status are read
    const documents = await rows<{ id: string; kind: string; label_id: string | null; has_file: boolean; requires_approval: boolean; approved_at: Date | null }>(
      `SELECT id, kind, label_id, file_ref IS NOT NULL AND file_ref <> '' AS has_file, requires_approval, approved_at FROM owners.documents WHERE org_id = $1 ORDER BY id`,
    );
    const contracts = await rows<{ id: string; document_id: string; has_threshold: boolean }>(
      `SELECT id, document_id, payout_threshold_cents IS NOT NULL AS has_threshold FROM owners.contracts WHERE org_id = $1 ORDER BY id`,
    );
    const contractArtists = await rows<{ contract_id: string; artist_id: string }>(`SELECT contract_id, artist_id FROM owners.contract_artists WHERE org_id = $1 ORDER BY contract_id, artist_id`);
    const splits = await rows<{ id: string; isrc: string; valid_from: string; valid_to: string | null; document_id: string | null }>(
      `SELECT id, isrc, valid_from::text AS valid_from, valid_to::text AS valid_to, document_id FROM splits.splits WHERE org_id = $1 ORDER BY isrc, valid_from, id`,
    );
    const shares = await rows<{ split_id: string; artist_id: string; percent: string; has_document: boolean; is_mc: boolean }>(
      `SELECT split_id, artist_id, percent::text AS percent, document_id IS NOT NULL AS has_document, is_mc FROM splits.split_shares WHERE org_id = $1 ORDER BY split_id, artist_id`,
    );
    const operations = await rows<{
      kind: string; amount_cents: string; owner_id: string | null; artist_id: string | null; label_id: string | null; date: string; period: string | null;
      scope: string | null; has_document: boolean; has_proof: boolean; migration: boolean; deactivated: boolean; area: string; has_allocation: boolean; has_cut: boolean;
    }>(
      `SELECT kind, amount_cents::text AS amount_cents, owner_id, artist_id, label_id, date::text AS date, period::text AS period, scope,
              document_id IS NOT NULL AS has_document, payment_proof_id IS NOT NULL AS has_proof, migration, deactivated_at IS NOT NULL AS deactivated,
              area, allocation IS NOT NULL AS has_allocation, cut_id IS NOT NULL AS has_cut
         FROM settlements.operations WHERE org_id = $1 ORDER BY id`,
    );
    const ads = await rows<{
      has_isrc: boolean; month: string; amount_cents: string; recovery_percent: string; scope: string; artist_id: string | null; label_id: string | null;
      deactivated: boolean; has_bearer: boolean;
    }>(
      `SELECT isrc IS NOT NULL AS has_isrc, month::text AS month, amount_cents::text AS amount_cents, recovery_percent::text AS recovery_percent, scope, artist_id,
              label_id, deactivated_at IS NOT NULL AS deactivated, bearer_sublabel_id IS NOT NULL AS has_bearer
         FROM ads.expenses WHERE org_id = $1 ORDER BY id`,
    );
    // the requisite of a payee (payee_ref) is never selected
    const payees = await rows<{ owner_id: string; channel: string; status: string; valid_from: string; deactivated_at: Date | null }>(
      `SELECT owner_id, channel, status, valid_from::text AS valid_from, deactivated_at FROM settlements.payees WHERE org_id = $1 ORDER BY id`,
    );
    const files = await rows<{ id: string; reporting_month: string; sha256: string; status: string; line_count: string | null; label_id: string | null }>(
      `SELECT id::text AS id, reporting_month::text AS reporting_month, sha256, status, line_count::text AS line_count, label_id
         FROM public.source_files WHERE org_id = $1 AND source = 'believe' ORDER BY id`,
    );

    // ---- what the zero-erp schema has no place for: counts only ----
    only('labels.label_aliases', '*', await count(`SELECT count(*)::text AS n FROM labels.label_aliases WHERE org_id = $1`), '3', 'I-031');
    only('splits.participations', '*', await count(`SELECT count(*)::text AS n FROM splits.participations WHERE org_id = $1`), '5', 'I-024');
    only('settlements.holds', '*', await count(`SELECT count(*)::text AS n FROM settlements.holds WHERE org_id = $1`), '15', 'I-045');
    only('settlements.payout_answers', '*', await count(`SELECT count(*)::text AS n FROM settlements.payout_answers WHERE org_id = $1`), '16', 'I-045');
    only('settlements.cuts', '*', await count(`SELECT count(*)::text AS n FROM settlements.cuts WHERE org_id = $1`), '', 'карта: cuts[]');
    for (const t of ['pubv2.files', 'pubv2.songwriters', 'pubv2.songs', 'pubv2.accruals', 'links.songwriter_owner', 'links.publishing_terms'])
      only(t, '*', await count(`SELECT count(*)::text AS n FROM ${t} WHERE org_id = $1`), '8', 'I-048');
    for (const t of ['links.song_owner', 'links.song_isrc', 'links.song_splits', 'links.song_split_rows'])
      only(t, '*', await count(`SELECT count(*)::text AS n FROM ${t} WHERE org_id = $1`), t === 'links.song_owner' || t === 'links.song_isrc' ? '8' : '9', 'I-049');
    await client.query('COMMIT');

    // ---- the rules of the transfer over the snapshot ----
    const ownerWinner = winners(owners);
    const artistWinner = winners(artists);
    const ownerKind = new Map(owners.map((o) => [o.id, o.kind]));
    const artistOwner = new Map<string, string>();
    const ownerArtists = new Map<string, string[]>();
    for (const a of artists) {
      if (artistWinner.get(a.id) !== a.id || !a.owner_id) continue;
      const owner = ownerWinner.get(a.owner_id) ?? a.owner_id;
      artistOwner.set(a.id, owner);
      ownerArtists.set(owner, [...(ownerArtists.get(owner) ?? []), a.id]);
    }

    // ---- ClickHouse: net revenue per ISRC and loaded file (the same files zero-erp loads) ----
    const fileLabel = new Map(files.filter((f) => f.status === 'loaded' && f.label_id).map((f) => [f.id, f.label_id as string]));
    const weight = new Map<string, bigint>(); // label|isrc → pico
    const isrcLabels = new Map<string, Set<string>>();
    if (fileLabel.size > 0) {
      const { database } = clickHouseDatabaseNames();
      const ch = createClickHouse(clickHouseConfigFromEnv());
      try {
        const result = await ch.query({
          query: `SELECT isrc AS track_isrc, toString(file_id) AS fid, toString(sum(net_revenue)) AS net FROM ${database}.rows WHERE file_id IN ({ids:Array(UUID)}) AND isrc != '' GROUP BY isrc, file_id`,
          query_params: { ids: [...fileLabel.keys()] },
          format: 'JSONEachRow',
        });
        for (const r of await result.json<{ track_isrc: string; fid: string; net: string }>()) {
          const label = fileLabel.get(r.fid);
          if (!label) continue;
          isrcLabels.set(r.track_isrc, (isrcLabels.get(r.track_isrc) ?? new Set<string>()).add(label));
          const key = `${label}|${r.track_isrc}`;
          weight.set(key, (weight.get(key) ?? 0n) + pico(r.net));
        }
      } finally {
        await ch.close();
      }
    }

    sections.push(
      csvSection('meta', ['key', 'value'], [
        ['kit_version', '4'],
        ['side', 'erp'],
        ['company', stack.orgId],
        ['entries', 'on'],
        ['owners', ownerKeyMode === 'off' ? 'off' : 'on'],
        ['owner_key', ownerKeyMode],
        ['salt_check', saltCheck(salt)],
        ['exported_at', new Date().toISOString().slice(0, 19)],
      ]),
    );
    sections.push(
      csvSection('labels', ['label_id', 'company_id', 'name_hash', 'name_hash_lower'],
        labels.map((l) => [l.id, stack.orgId, labelHash(salt, l.name.trim()), labelHash(salt, l.name.trim().toLowerCase())])),
    );

    // a pseudonym → a participant; its owner → the performer (I-026, I-027)
    sections.push(
      csvSection('participants', ['participant_id', 'type', 'merged_into_id', 'payment_delegate_id', 'performer_ids', 'primary_performer_ids'],
        artists.map((a) => {
          const winner = artistWinner.get(a.id) as string;
          const owner = artistOwner.get(winner);
          const own = winner === a.id ? (owner ?? '') : '';
          return [a.id, owner && ownerKind.get(owner) === 'label' ? 'label' : 'artist', winner === a.id ? '' : winner, '', own, own];
        })),
    );
    // the key of an owner: the hashes of its names (its own, its aliases and those of the owners merged into it)
    const namesOfOwner = new Map<string, string[]>();
    if (ownerKeyMode === 'stub') for (const o of owners) if (ownerWinner.get(o.id) === o.id) namesOfOwner.set(o.id, [`owner:${o.id}`]);
    for (const r of ownerNames) {
      const winner = ownerWinner.get(r.owner_id) ?? r.owner_id;
      namesOfOwner.set(winner, [...(namesOfOwner.get(winner) ?? []), r.name]);
    }
    sections.push(
      csvSection('performers', ['performer_id', 'name_hashes'],
        [...namesOfOwner].sort(([a], [b]) => byText(a, b)).map(([id, names]) => [id, ownerHashes(salt, names).join('|')])),
    );
    // a name is one alias with two spellings of its key: the normalization of zero-erp and the stored key of the ERP.
    // The primary alias of a participant is the name of the surviving pseudonym; a name merged into it is not (I-027).
    // zero-erp keeps (company, normalized name, homonym key) unique: of the pseudonyms that share a name one holds it
    // with an empty key and every other carries a key, so `homonym` is true for all holders of a name but one.
    const living = (a: { id: string }) => artistWinner.get(a.id) === a.id;
    const nameHolders = new Map<string, Set<string>>(); // stored name key → the surviving pseudonyms that hold it
    const homonymOf = new Map<string, boolean>(); // survivor | name key → carries a homonym key
    for (const a of [...artists].sort((x, y) => Number(living(y)) - Number(living(x)) || byText(x.id, y.id))) {
      const winner = artistWinner.get(a.id) as string;
      const holders = nameHolders.get(a.pseudonym_norm) ?? new Set<string>();
      if (!holders.has(winner)) homonymOf.set(`${winner}|${a.pseudonym_norm}`, holders.size > 0);
      nameHolders.set(a.pseudonym_norm, holders.add(winner));
    }
    sections.push(
      csvSection('aliases', ['participant_id', 'name_hash', 'loose_hash', 'alt_name_hash', 'alt_loose_hash', 'homonym', 'is_primary', 'valid_from', 'valid_to'],
        artists.map((a) => {
          const norm = zeroNormalize(a.pseudonym);
          const homonym = homonymOf.get(`${artistWinner.get(a.id) as string}|${a.pseudonym_norm}`) ?? false;
          return [a.id, aliasHash(salt, norm), looseHash(salt, norm), aliasHash(salt, a.pseudonym_norm), looseHash(salt, a.pseudonym_norm), String(homonym), String(living(a)), '', ''];
        })),
    );

    // a track is an ISRC under every label whose loaded files hold it; in no file → the label is unknown (I-028, I-073)
    const isrcs = new Set<string>();
    for (const p of pairs) if (p.isrc) isrcs.add(p.isrc);
    for (const s of splits) isrcs.add(s.isrc);
    const trackRows: string[][] = [];
    for (const isrc of [...isrcs].sort(byText)) {
      const own = [...(isrcLabels.get(isrc) ?? [])].sort(byText);
      for (const label of own.length > 0 ? own : ['']) trackRows.push(['', label, isrc, 'true', 'required', '', '']);
    }
    sections.push(csvSection('tracks', ['track_id', 'label_id', 'isrc', 'isrc_canonical', 'split_expectation', 'split_expectation_source', 'recoupable'], trackRows));
    sections.push(
      csvSection('releases', ['release_id', 'label_id', 'upc', 'product_type', 'release_date', 'recoupable'],
        releases.map((r) => ['', r.label_id, r.upc.replace(/\D/g, ''), 'unknown', day(r.released_at), 'true'])),
    );
    const pairRows = new Set<string>();
    for (const p of pairs) {
      if (!p.isrc || !p.upc) continue;
      const own = [...(isrcLabels.get(p.isrc) ?? [])].sort(byText);
      for (const label of own.length > 0 ? own : ['']) pairRows.add(`${label},${p.upc.replace(/\D/g, '')},${p.isrc}`);
    }
    sections.push(csvSection('release_tracks', ['label_id', 'upc', 'isrc'], [...pairRows].sort(byText).map((k) => k.split(','))));

    // contracts: one row per pseudonym; the label of the document or «any» (I-032, I-074)
    const documentOf = new Map(documents.map((d) => [d.id, d]));
    const nicksOf = new Map<string, Set<string>>();
    for (const ca of contractArtists) nicksOf.set(ca.contract_id, (nicksOf.get(ca.contract_id) ?? new Set<string>()).add(artistWinner.get(ca.artist_id) ?? ca.artist_id));
    const contractDocuments = new Map<string, string[]>(); // a document → the contracts on it that have a pseudonym
    const contractRows: string[][] = [];
    let thresholds = 0;
    for (const c of contracts) {
      const d = documentOf.get(c.document_id);
      if (!d) throw new Error(`contract ${c.id}: its document is missing`);
      const status = documentStatus(d);
      const nicks = [...(nicksOf.get(c.id) ?? [])].sort(byText);
      if (nicks.length > 0) contractDocuments.set(d.id, [...(contractDocuments.get(d.id) ?? []), c.id]);
      if (c.has_threshold) thresholds++;
      for (const nick of nicks.length > 0 ? nicks : [''])
        contractRows.push([
          c.id, nick, d.label_id ?? '', status === 'approved' ? 'completed' : 'draft',
          status === 'approved' ? 'completed' : status === 'not_approved' ? 'signature_pending' : 'draft', d.kind, 'false', day(d.approved_at), '', '', 'false', 'false', 'false', 'false',
        ]);
    }
    sections.push(
      csvSection('contracts',
        ['contract_id', 'participant_id', 'label_id', 'pandadoc_status', 'contract_status', 'kind', 'has_contract_type', 'signed_on', 'expires_on', 'contract_date', 'cancelled', 'archived', 'has_parent', 'supersedes'],
        contractRows),
    );
    only('owners.contracts', 'payout_threshold_cents', thresholds, '', 'I-047');
    const contractDocumentIds = new Set(contracts.map((c) => c.document_id));
    only('owners.documents', 'не договор', documents.filter((d) => !contractDocumentIds.has(d.id)).length, '4', 'I-025');

    // splits: a version of an ISRC, any label; the label row is 100 − Σ (I-021, I-022); the last version is current (I-029)
    const sharesOf = new Map<string, typeof shares>();
    for (const s of shares) sharesOf.set(s.split_id, [...(sharesOf.get(s.split_id) ?? []), s]);
    const versions = new Map<string, typeof splits>();
    for (const s of splits) versions.set(s.isrc, [...(versions.get(s.isrc) ?? []), s]);
    const splitRows: string[][] = [];
    const rowRows: string[][] = [];
    let rowDocuments = 0;
    for (const [isrc, list] of versions)
      for (const [n, s] of list.entries()) {
        splitRows.push([
          s.id, '', '', String(n + 1), n === list.length - 1 ? 'current' : 'superseded', 'manual', 'user', `${day(s.valid_from)}T00:00:00`,
          s.valid_to ? `${day(s.valid_to)}T00:00:00` : '', 'false', (s.document_id === null ? [] : (contractDocuments.get(s.document_id) ?? [])).join('|'), isrc, String(s.document_id !== null),
        ]);
        let sum = 0n;
        for (const r of sharesOf.get(s.id) ?? []) {
          sum += millionths(r.percent);
          if (r.has_document) rowDocuments++;
          rowRows.push([s.id, r.artist_id, r.is_mc ? 'mc' : 'artist', trimDecimal(r.percent), 'false', '']);
        }
        const rest = 100_000_000n - sum;
        if (rest > 0n) rowRows.push([s.id, '', 'label', fromMillionths(rest), 'true', '']);
      }
    sections.push(
      csvSection('splits',
        ['split_id', 'track_id', 'release_id', 'version', 'status', 'authority', 'origin', 'effective_from', 'effective_to', 'accepted', 'source_contract_id', 'isrc', 'has_document'],
        splitRows),
    );
    sections.push(csvSection('split_rows', ['split_id', 'participant_id', 'role', 'share_percent', 'is_label_share', 'payee_participant_id'], rowRows));
    only('splits.split_shares', 'document_id', rowDocuments, '4', 'I-025');

    // operations and advertising → the ledger, summed per key (I-041, I-044, I-075)
    const entries = new Map<string, { n: number; cents: bigint }>();
    const addEntry = (key: string[], cents: bigint) => {
      const k = key.join(',');
      const e = entries.get(k) ?? { n: 0, cents: 0n };
      e.n++;
      e.cents += cents;
      entries.set(k, e);
    };
    const lost = { forgiveness: 0, noNick: 0, kind: 0, area: 0, scope: 0, document: 0, proof: 0, migration: 0, deactivated: 0, allocation: 0, cut: 0, owner: 0 };
    for (const o of operations) {
      const map = ENTRY_OF_KIND[o.kind];
      if (map === undefined) throw new Error(`unknown operation kind ${o.kind}`);
      if (map === null) {
        lost.forgiveness++;
        continue;
      }
      if (!o.artist_id || !o.label_id) {
        lost.noNick++;
        continue;
      }
      const cents = BigInt(o.amount_cents);
      const nick = artistWinner.get(o.artist_id) ?? o.artist_id;
      addEntry(
        [
          nick, o.label_id, map.direction === 'signed' ? (cents < 0n ? 'income' : 'expense') : map.direction,
          o.kind === 'payout' && o.area === 'publishing' ? 'publishing' : map.category, map.source, String(map.recoupable), String(!o.deactivated), day(o.date),
          o.period ? `${o.period.slice(0, 7)}-01` : '', 'USD',
        ],
        abs(cents),
      );
      if (AMBIGUOUS_KINDS.has(o.kind)) lost.kind++;
      if (o.kind !== 'payout' && o.area !== 'master') lost.area++;
      if (o.scope !== null) lost.scope++;
      if (o.has_document) lost.document++;
      if (o.has_proof) lost.proof++;
      if (o.migration) lost.migration++;
      if (o.deactivated) lost.deactivated++;
      if (o.has_allocation) lost.allocation++;
      if (o.has_cut) lost.cut++;
      const owner = o.owner_id ? (ownerWinner.get(o.owner_id) ?? o.owner_id) : null;
      if (owner !== (artistOwner.get(nick) ?? null)) lost.owner++;
    }
    only('settlements.operations', 'kind = forgiveness (нет проводки)', lost.forgiveness, '12', 'I-041');
    only('settlements.operations', 'без ника или лейбла (нет проводки)', lost.noNick, '13', 'I-040');
    only('settlements.operations', 'kind (не различить)', lost.kind, '12', 'I-040');
    only('settlements.operations', 'deactivated_at', lost.deactivated, '12', 'I-040');
    only('settlements.operations', 'migration', lost.migration, '11', 'I-042');
    only('settlements.operations', 'document_id', lost.document, '11', 'I-051');
    only('settlements.operations', 'payment_proof_id', lost.proof, '11', 'I-051');
    only('settlements.operations', 'area', lost.area, '13', 'I-040');
    only('settlements.operations', 'scope', lost.scope, '13', 'I-043');
    only('settlements.operations', 'owner_id', lost.owner, '13', 'I-092');
    only('settlements.operations', 'allocation', lost.allocation, '', 'I-040');
    only('settlements.operations', 'cut_id', lost.cut, '', 'карта: operations[].cutId');
    const lostAds = { noNick: 0, isrc: 0, scope: 0, bearer: 0, percent: 0 };
    for (const a of ads) {
      if (!a.artist_id || !a.label_id) {
        lostAds.noNick++;
        continue;
      }
      const cents = BigInt(a.amount_cents);
      const none = trimDecimal(a.recovery_percent) === '0';
      addEntry(
        [artistWinner.get(a.artist_id) ?? a.artist_id, a.label_id, cents < 0n ? 'income' : 'expense', 'advertising', 'ad_expense', String(!none), String(!a.deactivated), day(a.month), day(a.month), 'USD'],
        abs(cents),
      );
      if (a.has_isrc) lostAds.isrc++;
      if (a.scope !== 'any') lostAds.scope++;
      if (a.has_bearer) lostAds.bearer++;
      if (!none && trimDecimal(a.recovery_percent) !== '100') lostAds.percent++;
    }
    only('ads.expenses', 'без ника или лейбла (нет проводки)', lostAds.noNick, '10', 'I-044');
    only('ads.expenses', 'isrc', lostAds.isrc, '10', 'I-044');
    only('ads.expenses', 'scope', lostAds.scope, '10', 'I-044');
    only('ads.expenses', 'bearer_sublabel_id', lostAds.bearer, '10', 'I-044');
    only('ads.expenses', 'recovery_percent (не 0 и не 100)', lostAds.percent, '10', 'I-044');
    sections.push(
      csvSection('entries', ['participant_id', 'label_id', 'direction', 'category', 'source_type', 'recoupable', 'counted', 'occurred_on', 'period_month', 'currency', 'n', 'amount'],
        [...entries].sort(([a], [b]) => byText(a, b)).map(([k, e]) => [...k.split(','), String(e.n), fromHundredths(e.cents)])),
    );

    // a confirmed payee of an owner → a payment method of each of its pseudonyms, any label (I-046, I-076)
    const methodRows: string[][] = [];
    let proposed = 0;
    let otherChannel = 0;
    for (const p of payees) {
      if (p.status !== 'confirmed') {
        proposed++;
        continue;
      }
      const method = METHOD_OF_CHANNEL[p.channel];
      if (!method) {
        otherChannel++;
        continue;
      }
      for (const nick of ownerArtists.get(ownerWinner.get(p.owner_id) ?? p.owner_id) ?? [])
        methodRows.push([nick, '', method, String(p.deactivated_at === null), 'true', day(p.valid_from), day(p.deactivated_at)]);
    }
    sections.push(csvSection('payment_methods', ['participant_id', 'label_id', 'method_type', 'is_active', 'is_primary', 'activated_on', 'deactivated_on'], methodRows));
    only('settlements.payees', 'status ≠ confirmed', proposed, '14', 'I-046');
    only('settlements.payees', 'канал без типа в zero-erp', otherChannel, '14', 'I-046');

    const loaded = files.filter((f) => f.status === 'loaded' && f.label_id);
    sections.push(
      csvSection('import_jobs', ['job_id', 'label_id', 'platform', 'status', 'reporting_month', 'file_hash', 'rows_loaded'],
        loaded.map((f) => [f.id, f.label_id as string, 'believe', 'loaded', day(f.reporting_month), f.sha256, f.line_count ?? '0'])),
    );
    only('public.source_files', 'не загружен или без лейбла', files.length - loaded.length, '17', 'I-030');

    sections.push(
      csvSection('weights', ['label_id', 'isrc', 'net'], [...weight].sort(([a], [b]) => byText(a, b)).map(([k, v]) => [...k.split('|'), fromPico(v)])),
    );
    sections.push(csvSection('erp_only', ['entity', 'field', 'n', 'level1_cause', 'ref'], erpOnly));
    sections.push('#section end\n');
  } catch (e) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    client.release();
  }
} finally {
  await stack.close();
}

await writeFile(resolve(outPath), sections.join(''));
// counters only: no id, no name, no amount
console.log(`export_erp: ${sections.length - 1} sections written to ${resolve(outPath)}`);
for (const line of erpOnly) console.log(`  erp_only ${line[0]} ${line[1]}: ${line[2]}`);
