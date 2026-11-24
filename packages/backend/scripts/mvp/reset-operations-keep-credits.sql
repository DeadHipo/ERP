-- D-295: the reset of the operations before the reload from the Main workbook of 2026-11-24 (the owner's decision of
-- 2026-11-24, as D-226). Run by hand through psql on a database with a fresh dump, then `mvp:load main --apply`.
-- Kept: the buyouts (the registry of 2026-11-03) and every credit (the 128 ASCAP credits of 2026-11-06 and the 11 of
-- the pseudonym 2KE entered on 2026-11-23): their source is not the workbook. Gone: every other operation and the
-- documents of the old workbook rows that nothing refers to any more.
BEGIN;
DELETE FROM settlements.payout_snapshots s USING settlements.operations o
 WHERE s.operation_id = o.id AND o.kind NOT IN ('buyout', 'credit');
DELETE FROM settlements.operations o WHERE o.kind NOT IN ('buyout', 'credit');
DELETE FROM owners.documents d
 WHERE d.file_ref = 'mvp-load:main'
   AND NOT EXISTS (SELECT 1 FROM settlements.operations o WHERE o.document_id = d.id OR o.payment_proof_id = d.id)
   AND NOT EXISTS (SELECT 1 FROM owners.contracts c WHERE c.document_id = d.id)
   AND NOT EXISTS (SELECT 1 FROM splits.splits s WHERE s.document_id = d.id)
   AND NOT EXISTS (SELECT 1 FROM splits.split_shares s WHERE s.document_id = d.id)
   AND NOT EXISTS (SELECT 1 FROM splits.participations p WHERE p.document_id = d.id);
SELECT kind, count(*), sum(amount_cents) / 100 FROM settlements.operations GROUP BY 1 ORDER BY 1;
COMMIT;
