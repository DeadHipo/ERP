/**
 * Positions and payouts: what `load-settlements.ts` READS, as two functions over a query, so that the loader and the
 * reference of the positions (`positions-reference.ts`) take the records of the ERP and the catalog of the copy by the
 * very same statements. Nothing here opens a connection or decides a target: the caller hands a query of a read-only
 * session it opened and guarded.
 *
 * No requisite of a payee is read: every statement names the columns it takes.
 */
import type { Catalog, ErpAd, ErpAnswer, ErpArtist, ErpHold, ErpOperation, ErpPayee } from './settlements-plan';

/** A query of the caller's session: the rows of a statement. */
export type Rows = <R extends Record<string, unknown>>(sql: string, params?: unknown[]) => Promise<R[]>;

const UTC = (column: string) => `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS')`;

export interface ErpSettlements {
  artists: ErpArtist[];
  operations: ErpOperation[];
  holds: ErpHold[];
  payees: ErpPayee[];
  answers: ErpAnswer[];
  ads: ErpAd[];
}

/** The settlement records of one organization of the ERP: `settlements.*`, `ads.expenses`, `owners.artists`; SELECT only, `org_id = $1`. */
export async function readErpSettlements(q: Rows, org: string): Promise<ErpSettlements> {
  const artists: ErpArtist[] = (await q<{ id: string; owner_id: string | null; merged_into: string | null }>('SELECT id, owner_id, merged_into FROM owners.artists WHERE org_id = $1 ORDER BY id', [org])).map((a) => ({ id: a.id, ownerId: a.owner_id, mergedInto: a.merged_into }));
  const operations: ErpOperation[] = (
    await q<{ id: string; kind: string; direction: string; amount_cents: string; artist_id: string | null; date: string; scope: string | null; document_id: string | null; operation_ref: string | null; migration: boolean; active: boolean; label_id: string | null; area: string; allocation: string | null }>(
      `SELECT id, kind, direction, amount_cents::text AS amount_cents, artist_id, date::text AS date, scope, document_id, operation_ref, migration, deactivated_at IS NULL AS active, label_id, area, allocation
         FROM settlements.operations WHERE org_id = $1 ORDER BY date, id`,
      [org],
    )
  ).map((o) => ({ id: o.id, kind: o.kind, direction: o.direction, amountCents: o.amount_cents, artistId: o.artist_id, date: o.date, scope: o.scope, documentId: o.document_id, operationRef: o.operation_ref, migration: o.migration, active: o.active, labelId: o.label_id, area: o.area, allocation: o.allocation }));
  const holds: ErpHold[] = (
    await q<{ id: string; owner_id: string; label_id: string | null; artist_id: string | null; kind: string; blocks: boolean; reason: string; since: string; status: string; released_at: string | null; released_reason: string | null }>(
      `SELECT id, owner_id, label_id, artist_id, kind, blocks, reason, since::text AS since, status, ${UTC('released_at')} AS released_at, released_reason FROM settlements.holds WHERE org_id = $1 ORDER BY id`,
      [org],
    )
  ).map((h) => ({ id: h.id, ownerId: h.owner_id, labelId: h.label_id, artistId: h.artist_id, kind: h.kind, blocks: h.blocks, reason: h.reason, since: h.since, status: h.status, releasedAt: h.released_at, releasedReason: h.released_reason }));
  // a payee: the facts the gate reads. `payee_ref` and `basis` are not selected.
  const payees: ErpPayee[] = (
    await q<{ id: string; owner_id: string; channel: string; status: string; deactivated_at: string | null; deactivated_reason: string | null }>(
      `SELECT id, owner_id, channel, status, ${UTC('deactivated_at')} AS deactivated_at, deactivated_reason FROM settlements.payees WHERE org_id = $1 ORDER BY id`,
      [org],
    )
  ).map((p) => ({ id: p.id, ownerId: p.owner_id, channel: p.channel, status: p.status, deactivatedAt: p.deactivated_at, deactivatedReason: p.deactivated_reason }));
  const answers: ErpAnswer[] = (
    await q<{ id: string; owner_id: string; label_id: string | null; due_cents: string; decision: string; deactivated_at: string | null; deactivated_reason: string | null }>(
      `SELECT id, owner_id, label_id, due_cents::text AS due_cents, decision, ${UTC('deactivated_at')} AS deactivated_at, deactivated_reason FROM settlements.payout_answers WHERE org_id = $1 ORDER BY id`,
      [org],
    )
  ).map((a) => ({ id: a.id, ownerId: a.owner_id, labelId: a.label_id, dueCents: a.due_cents, decision: a.decision, deactivatedAt: a.deactivated_at, deactivatedReason: a.deactivated_reason }));
  const ads: ErpAd[] = (
    await q<{ id: string; isrc: string | null; month: string; amount_cents: string; recovery_percent: string; scope: string; artist_id: string | null; label_id: string | null; active: boolean }>(
      // D-340: a record is only a fact (amount in pico); the percent is a rule, every record is charged in full by default
      `SELECT id, isrc, month::text AS month, round(amount_pico / 10000000000.0)::bigint::text AS amount_cents, '100' AS recovery_percent, 'any' AS scope, NULL::text AS artist_id, label_id, deactivated_at IS NULL AS active FROM ads.expenses WHERE org_id = $1 ORDER BY month, id`,
      [org],
    )
  ).map((a) => ({ id: a.id, isrc: a.isrc, month: a.month, amountCents: a.amount_cents, recoveryPercent: a.recovery_percent, scope: a.scope, artistId: a.artist_id, labelId: a.label_id, active: a.active }));
  return { artists, operations, holds, payees, answers, ads };
}

/** The external reference of every advertising record of the ERP (`mvp:main:ads:<source>:<row>` for the Main history). */
export async function readErpAdRefs(q: Rows, org: string): Promise<Map<string, string | null>> {
  // D-340: a record has no external ref
  const rows = await q<{ id: string; external_ref: string | null }>('SELECT id, NULL::text AS external_ref FROM ads.expenses WHERE org_id = $1 ORDER BY id', [org]);
  return new Map(rows.map((r) => [r.id, r.external_ref]));
}

/** The ids of the loaded Believe files of one organization of the ERP (`public.source_files`). */
export async function readLoadedFileIds(q: Rows, org: string): Promise<string[]> {
  return (await q<{ id: string }>("SELECT id::text AS id FROM public.source_files WHERE org_id = $1 AND status = 'loaded' ORDER BY id", [org])).map((r) => r.id);
}

/**
 * The Believe label string of every ISRC over the given loaded files: the string with the largest net over all time
 * (a tie: the first by name). `ch` is a SELECT of the caller's ClickHouse client on the ERP's `believe` database.
 */
export async function readIsrcLabelStrings(ch: <T>(query: string, params: Record<string, unknown>) => Promise<T[]>, fileIds: readonly string[]): Promise<Map<string, string>> {
  if (fileIds.length === 0) return new Map();
  const rows = await ch<{ isrc: string; label: string }>(
    `SELECT isrc, argMin(label_name, (-net, label_name)) AS label
       FROM (SELECT isrc, label_name, sum(net_revenue) AS net FROM rows WHERE file_id IN ({ids:Array(UUID)}) AND isrc != '' GROUP BY isrc, label_name)
      GROUP BY isrc`,
    { ids: fileIds },
  );
  return new Map(rows.map((r) => [r.isrc, r.label]));
}

/** What the plan needs of a copy of zero-erp: labels, tracks, participants. */
export async function readCopyCatalog(q: Rows): Promise<Catalog> {
  return {
    labels: (await q<{ id: string; company_id: string }>('SELECT id, "companyId" AS company_id FROM labels ORDER BY id')).map((l) => ({ id: l.id, companyId: l.company_id })),
    tracks: (await q<{ label_id: string; isrc: string | null }>('SELECT label_id, isrc FROM tracks')).map((t) => ({ labelId: t.label_id, isrc: t.isrc })),
    participants: (await q<{ id: string; company_id: string }>('SELECT id, company_id FROM participants')).map((p) => ({ id: p.id, companyId: p.company_id })),
  };
}
