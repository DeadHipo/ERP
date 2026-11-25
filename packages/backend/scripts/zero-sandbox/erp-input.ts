/**
 * Stage 4.3 of the zero-erp integration: the input of the core read from the ERP itself, in the shape of `input.ts`.
 *
 * Not part of the adapter: `adapter.ts` never reads the ERP PostgreSQL. This reader serves `compare.ts` only:
 *  - the control run: these rows through `core.ts` must give the result of `calculate()` of the ERP byte for byte,
 *    which proves that the contract's input is complete and that the rules restated in `core.ts` are the ERP's;
 *  - the cause analysis of level 1: what the sandbox input lacks is put back group by group from these rows.
 *
 * Read only: SELECTs of the module tables and the reading services of the ERP modules, each in a REPEATABLE READ READ
 * ONLY snapshot, every statement of the organization. Legal names are never selected. The name of a songwriter is
 * replaced by its id on read: the money does not read it. The title of a song stays: `publishing-source.ts` carries it
 * to the publishing lines of a balance, and the comparison walks those lines by period and work (I-130). It lives in
 * memory and in the files of differences outside the repository, as in the sandbox (`publishing_songs.title`).
 */
import type pg from 'pg';
import { isDocumentKind } from '@erp/shared/document-kinds';
import { Decimal } from '../../src/shared/money';
import type { Db } from '../../src/shared/pg-db';
import type { FundedFrom, ParticipationBase } from '../../src/modules/splits';
import type { SourceFilesRegistry } from '../../src/modules/sources';
import type { OrgModules } from '../../src/facade/modules';
import type { CoreInput } from './input';

/** PostgreSQL pads numeric(9,6) with zeros; the repositories of the ERP hand the percent without them. */
const canonical = (percent: string) => new Decimal(percent).toFixed();
/** A timestamp as the ERP reads it (`isoTimestamp`: ISO 8601 in UTC, milliseconds). */
const ISO = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;

/** The rows of the module tables that have no reading service: SELECT only, one snapshot, every statement of the organization. */
async function readTables(pool: pg.Pool, orgId: string) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const rows = async <R extends pg.QueryResultRow>(sql: string) => (await client.query<R>(sql, [orgId])).rows;
    const out = {
      labels: await rows<{ id: string; name: string }>(`SELECT id, name FROM labels.labels WHERE org_id = $1 ORDER BY name`),
      aliases: await rows<{ alias_norm: string; label_id: string }>(`SELECT alias_norm, label_id FROM labels.label_aliases WHERE org_id = $1 ORDER BY alias_norm`),
      // the legal name of an owner is never selected
      owners: await rows<{ id: string; kind: 'label' | 'person'; merged_into: string | null }>(`SELECT id, kind, merged_into FROM owners.owners WHERE org_id = $1 ORDER BY id`),
      artists: await rows<{ id: string; pseudonym: string; owner_id: string | null; merged_into: string | null }>(
        `SELECT id, pseudonym, owner_id, merged_into FROM owners.artists WHERE org_id = $1 ORDER BY id`,
      ),
      // the title of a document may hold a legal name: only the facts the status needs are read
      documents: await rows<{ id: string; kind: string; file_ref: string | null; requires_approval: boolean; approved_at: string | null; label_id: string | null }>(
        `SELECT id, kind, CASE WHEN file_ref IS NULL OR file_ref = '' THEN NULL ELSE 'file' END AS file_ref, requires_approval,
                to_char(approved_at AT TIME ZONE 'UTC', ${ISO}) AS approved_at, label_id
           FROM owners.documents WHERE org_id = $1 ORDER BY id`,
      ),
      contracts: await rows<{ id: string; owner_id: string; document_id: string; threshold: string | null }>(
        `SELECT id, owner_id, document_id, payout_threshold_cents::text AS threshold FROM owners.contracts WHERE org_id = $1 ORDER BY id`,
      ),
      pairs: await rows<{ isrc: string; upc: string }>(`SELECT DISTINCT isrc, upc FROM owners.tracks WHERE org_id = $1 AND isrc IS NOT NULL AND upc IS NOT NULL ORDER BY isrc, upc`),
      splits: await rows<{ id: string; isrc: string; valid_from: string; valid_to: string | null; document_id: string | null }>(
        `SELECT id, isrc, valid_from::text AS valid_from, valid_to::text AS valid_to, document_id FROM splits.splits WHERE org_id = $1 ORDER BY isrc, valid_from, id`,
      ),
      shares: await rows<{ split_id: string; artist_id: string; percent: string; document_id: string | null; is_mc: boolean }>(
        `SELECT split_id, artist_id, percent::text AS percent, document_id, is_mc FROM splits.split_shares WHERE org_id = $1 ORDER BY split_id, artist_id`,
      ),
      participations: await rows<{
        id: string; isrc: string; artist_id: string; percent: string; base: string; funded_from: string; from_artist_id: string | null; valid_from: string; valid_to: string | null; document_id: string | null;
      }>(
        `SELECT id, isrc, artist_id, percent::text AS percent, base, funded_from, from_artist_id, valid_from::text AS valid_from, valid_to::text AS valid_to, document_id
           FROM splits.participations WHERE org_id = $1 ORDER BY isrc, valid_from, id`,
      ),
    };
    await client.query('COMMIT');
    return out;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    client.release();
  }
}

export async function readErpInput(pool: pg.Pool, db: Db, orgId: string, modules: OrgModules, registry: SourceFilesRegistry): Promise<CoreInput> {
  // the registry of the files is not a module table: it is read first, as `calculate()` does (calculation.ts:143)
  const files = await registry.loaded();
  const t = await readTables(pool, orgId);
  const foreign = t.documents.filter((d) => !isDocumentKind(d.kind));
  if (foreign.length > 0) throw new Error(`erp-input: ${foreign.length} document(s) of an unknown kind`);
  return db.snapshot(async () => {
    const lines = await modules.pubv2.linesForCalculation();
    return {
      files: files.map((f) => ({ id: f.id, account: f.account, labelId: f.labelId, sha256: f.sha256, reportingMonth: f.reportingMonth, fileName: f.fileName })),
      labels: t.labels,
      labelAliases: t.aliases.map((a) => ({ aliasNorm: a.alias_norm, labelId: a.label_id })),
      artists: t.artists.map((a) => ({ id: a.id, pseudonym: a.pseudonym, ownerId: a.owner_id, mergedInto: a.merged_into })),
      owners: t.owners.map((o) => ({ id: o.id, kind: o.kind, mergedInto: o.merged_into })),
      documents: t.documents.flatMap((d) => (isDocumentKind(d.kind) ? [{ id: d.id, kind: d.kind, fileRef: d.file_ref, requiresApproval: d.requires_approval, approvedAt: d.approved_at, labelId: d.label_id }] : [])),
      contracts: t.contracts.map((c) => ({ id: c.id, ownerId: c.owner_id, documentId: c.document_id, payoutThresholdCents: c.threshold === null ? null : Number(c.threshold) })),
      knownPairs: t.pairs,
      splits: t.splits.map((s) => ({ id: s.id, isrc: s.isrc, validFrom: s.valid_from, validTo: s.valid_to, documentId: s.document_id })),
      splitShares: t.shares.map((s) => ({ splitId: s.split_id, artistId: s.artist_id, percent: canonical(s.percent), documentId: s.document_id, isMc: s.is_mc })),
      participations: t.participations.map((p) => ({
        id: p.id, isrc: p.isrc, artistId: p.artist_id, percent: canonical(p.percent), base: p.base as ParticipationBase, fundedFrom: p.funded_from as FundedFrom, fromArtistId: p.from_artist_id,
        validFrom: p.valid_from, validTo: p.valid_to, documentId: p.document_id,
      })),
      publishing: {
        songwriters: (await modules.pubv2.listSongwriters()).map((w) => ({ id: w.id, name: `songwriter:${w.id}` })),
        songwriterOwners: await modules.links.songwriterOwners(),
        songOwners: await modules.links.songOwners(),
        songIsrcs: await modules.links.songIsrcs(),
        ownerTerms: await modules.links.ownerTerms(),
        isrcTerms: await modules.links.isrcTerms(),
        songSplits: await modules.links.songSplits(),
        // the order of the lines is the order of the ERP (by quarter, songwriter and title); the name of the songwriter is dropped
        accruals: lines.map((l) => ({ ...l, songwriter: `songwriter:${l.songwriterId}` })),
      },
      // free text and requisites are not read by the money: they are dropped on read
      ads: (await modules.ads.list({ active: true })).map((a) => ({ ...a, comment: '' })),
      operations: (await modules.settlements.listOperations({})).map((o) => ({ ...o, comment: '', deactivatedReason: null })),
      payees: (await modules.settlements.listPayees({})).map((p) => ({ ...p, payeeRef: null, basis: '', source: null, deactivatedReason: null })),
      holds: (await modules.settlements.listHolds({})).map((h) => ({ ...h, reason: '', releaseWhen: null, source: null, releasedReason: null })),
      answers: await modules.settlements.listAnswers({}),
    };
  });
}
