-- D-356: one person held as two pseudonyms (two spellings) becomes one record. Migration-only, by hand: the merge of
-- D-339 is gone and the modules have no rename or re-owner of an operation, so this is plain SQL in one transaction.
-- The kept record holds the splits, holds, contract and the zero-erp link; it takes the spelling of the dropped one
-- and its operations (with the kept record's owner). The dropped pseudonym and its owner are deleted only when
-- nothing else points at them (the checks below stop the transaction otherwise).
--
--   pg_dump the schemas owners and settlements first, then
--   psql -v ON_ERROR_STOP=1 -v org=<org id> -v keep=<artist id> -v drop=<artist id> -f unite-pseudonyms.sql
BEGIN;
SELECT owner_id AS keep_owner FROM owners.artists WHERE org_id = :'org' AND id = :'keep' \gset
SELECT owner_id AS drop_owner, pseudonym AS drop_name, pseudonym_norm AS drop_norm FROM owners.artists WHERE org_id = :'org' AND id = :'drop' \gset
\if :{?keep_owner}
\else
  \echo 'kept pseudonym not found' \quit
\endif
UPDATE settlements.operations SET artist_id = :'keep', owner_id = :'keep_owner'
 WHERE org_id = :'org' AND artist_id = :'drop';
-- nothing but the operations may have pointed at the dropped pseudonym
SELECT 1 / (CASE WHEN (
   (SELECT count(*) FROM splits.split_shares WHERE org_id = :'org' AND artist_id = :'drop')
 + (SELECT count(*) FROM splits.participations WHERE org_id = :'org' AND (artist_id = :'drop' OR from_artist_id = :'drop'))
 + (SELECT count(*) FROM settlements.holds WHERE org_id = :'org' AND artist_id = :'drop')
 + (SELECT count(*) FROM owners.contract_artists WHERE org_id = :'org' AND artist_id = :'drop')
 + (SELECT count(*) FROM links.zero_participant WHERE org_id = :'org' AND artist_id = :'drop')
 + (SELECT count(*) FROM links.song_split_rows WHERE org_id = :'org' AND artist_id = :'drop')
 + (SELECT count(*) FROM buyouts.items WHERE org_id = :'org' AND artist_id = :'drop')
 + (SELECT count(*) FROM ads.recoup_terms WHERE org_id = :'org' AND artist_id = :'drop')
 ) = 0 THEN 1 ELSE 0 END) AS dropped_pseudonym_is_free;
DELETE FROM owners.artists WHERE org_id = :'org' AND id = :'drop';
UPDATE owners.artists SET pseudonym = :'drop_name', pseudonym_norm = :'drop_norm' WHERE org_id = :'org' AND id = :'keep';
-- the owner of the dropped pseudonym goes only if it is left with nothing
SELECT 1 / (CASE WHEN (
   (SELECT count(*) FROM owners.artists WHERE org_id = :'org' AND owner_id = :'drop_owner')
 + (SELECT count(*) FROM owners.contracts WHERE org_id = :'org' AND owner_id = :'drop_owner')
 + (SELECT count(*) FROM settlements.operations WHERE org_id = :'org' AND owner_id = :'drop_owner')
 + (SELECT count(*) FROM settlements.payees WHERE org_id = :'org' AND owner_id = :'drop_owner')
 + (SELECT count(*) FROM links.songwriter_owner WHERE org_id = :'org' AND owner_id = :'drop_owner')
 ) = 0 THEN 1 ELSE 0 END) AS dropped_owner_is_free;
DELETE FROM owners.owner_aliases WHERE org_id = :'org' AND owner_id = :'drop_owner';
DELETE FROM owners.owners WHERE org_id = :'org' AND id = :'drop_owner';
SELECT id, pseudonym, owner_id FROM owners.artists WHERE org_id = :'org' AND id = :'keep';
COMMIT;
