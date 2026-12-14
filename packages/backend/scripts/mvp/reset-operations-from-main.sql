-- D-345: the reset of the operations loaded from the Main workbook, before the reload from a newer Main (the owner's
-- decision of 2026-12-14, as D-226 and D-295). Run by hand through psql on a database with a fresh dump, then
-- `mvp:load main --apply`.
-- Gone: every operation the loader of Main wrote (its comment starts with the marker `mvp:main:`), active or
-- deactivated, with its payout snapshots, and the documents of the old workbook rows that nothing refers to any more.
-- Kept: everything else, whatever its kind: the buyouts of the registry, the ASCAP credits (06.11 and 24.11) and the
-- closings of buyout deals (`adjustment`, `external_ref` `buyout-closing:*`, D-335), which the kind rule of
-- `reset-operations-keep-credits.sql` would have deleted.
BEGIN;
DELETE FROM settlements.payout_snapshots s USING settlements.operations o
 WHERE s.operation_id = o.id AND o.comment LIKE 'mvp:main:%';
DELETE FROM settlements.operations o WHERE o.comment LIKE 'mvp:main:%';
DELETE FROM owners.documents d
 WHERE d.file_ref = 'mvp-load:main'
   AND NOT EXISTS (SELECT 1 FROM settlements.operations o WHERE o.document_id = d.id OR o.payment_proof_id = d.id)
   AND NOT EXISTS (SELECT 1 FROM owners.contracts c WHERE c.document_id = d.id)
   AND NOT EXISTS (SELECT 1 FROM splits.splits s WHERE s.document_id = d.id)
   AND NOT EXISTS (SELECT 1 FROM splits.split_shares s WHERE s.document_id = d.id)
   AND NOT EXISTS (SELECT 1 FROM splits.participations p WHERE p.document_id = d.id);
SELECT kind, count(*), sum(amount_cents) / 100 FROM settlements.operations GROUP BY 1 ORDER BY 1;
COMMIT;
