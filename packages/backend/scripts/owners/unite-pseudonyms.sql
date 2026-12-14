-- D-356, D-358: one person held as two pseudonyms becomes one record. Migration-only, by hand: the merge of D-339 is
-- gone and the modules have no rename, no re-owner of an operation and no re-point of a split row, so this is plain
-- SQL in one transaction. Everything that names the dropped pseudonym is pointed at the kept one (operations with the
-- kept record's owner, split rows, participations, holds, links); the kept record takes the dropped spelling when
-- `rename` is 1. The transaction stops when a split version or a participation would hold the person twice (fix that
-- split through the facade first) and when a table it does not know still names the dropped pseudonym. The owner of
-- the dropped pseudonym is deleted only when it is another owner left with nothing.
--
--   pg_dump the schemas owners, settlements, splits and links first, then
--   psql -v ON_ERROR_STOP=1 -v org=<org id> -v keep=<artist id> -v drop=<artist id> -v rename=0|1 -f unite-pseudonyms.sql
BEGIN;
SELECT owner_id AS keep_owner FROM owners.artists WHERE org_id = :'org' AND id = :'keep' \gset
SELECT coalesce(owner_id, '') AS drop_owner, pseudonym AS drop_name, pseudonym_norm AS drop_norm FROM owners.artists WHERE org_id = :'org' AND id = :'drop' \gset
-- no split version may hold both records
SELECT 1 / (CASE WHEN NOT EXISTS (
  SELECT 1 FROM splits.split_shares a JOIN splits.split_shares b ON b.split_id = a.split_id AND b.org_id = a.org_id
    JOIN splits.splits s ON s.id = a.split_id AND s.org_id = a.org_id
   WHERE a.org_id = :'org' AND a.artist_id = :'keep' AND b.artist_id = :'drop'
     AND (s.valid_to IS NULL OR s.valid_to > s.valid_from)) THEN 1 ELSE 0 END) AS no_live_split_holds_both;
-- a version kept only as history (an empty period) that holds both loses the dropped record's row
DELETE FROM splits.split_shares d WHERE d.org_id = :'org' AND d.artist_id = :'drop'
   AND EXISTS (SELECT 1 FROM splits.split_shares k WHERE k.org_id = d.org_id AND k.split_id = d.split_id AND k.artist_id = :'keep');
UPDATE settlements.operations SET artist_id = :'keep', owner_id = :'keep_owner' WHERE org_id = :'org' AND artist_id = :'drop';
UPDATE settlements.holds SET artist_id = :'keep' WHERE org_id = :'org' AND artist_id = :'drop';
UPDATE splits.split_shares SET artist_id = :'keep' WHERE org_id = :'org' AND artist_id = :'drop';
UPDATE splits.participations SET artist_id = :'keep' WHERE org_id = :'org' AND artist_id = :'drop';
UPDATE splits.participations SET from_artist_id = :'keep' WHERE org_id = :'org' AND from_artist_id = :'drop';
UPDATE links.zero_participant SET artist_id = :'keep' WHERE org_id = :'org' AND artist_id = :'drop';
DELETE FROM owners.contract_artists d WHERE d.org_id = :'org' AND d.artist_id = :'drop'
   AND EXISTS (SELECT 1 FROM owners.contract_artists k WHERE k.org_id = d.org_id AND k.artist_id = :'keep' AND k.contract_id = d.contract_id);
UPDATE owners.contract_artists SET artist_id = :'keep' WHERE org_id = :'org' AND artist_id = :'drop';
-- every other table with a pseudonym column must be free of the dropped record
SELECT 1 / (CASE WHEN (
   (SELECT count(*) FROM links.song_split_rows WHERE org_id = :'org' AND artist_id = :'drop')
 + (SELECT count(*) FROM links.songwriter_owner WHERE org_id = :'org' AND artist_id = :'drop')
 + (SELECT count(*) FROM buyouts.items WHERE org_id = :'org' AND artist_id = :'drop')
 + (SELECT count(*) FROM ads.recoup_terms WHERE org_id = :'org' AND artist_id = :'drop')
 ) = 0 THEN 1 ELSE 0 END) AS dropped_pseudonym_is_free;
DELETE FROM owners.artists WHERE org_id = :'org' AND id = :'drop';
UPDATE owners.artists SET pseudonym = :'drop_name', pseudonym_norm = :'drop_norm' WHERE org_id = :'org' AND id = :'keep' AND :'rename' = '1';
-- the owner of the dropped pseudonym goes only if it is another owner and is left with nothing
SELECT (:'drop_owner' <> '' AND :'drop_owner' <> :'keep_owner' AND (
   (SELECT count(*) FROM owners.artists WHERE org_id = :'org' AND owner_id = :'drop_owner')
 + (SELECT count(*) FROM owners.contracts WHERE org_id = :'org' AND owner_id = :'drop_owner')
 + (SELECT count(*) FROM settlements.operations WHERE org_id = :'org' AND owner_id = :'drop_owner')
 + (SELECT count(*) FROM settlements.payees WHERE org_id = :'org' AND owner_id = :'drop_owner')
 + (SELECT count(*) FROM links.songwriter_owner WHERE org_id = :'org' AND owner_id = :'drop_owner')) = 0) AS owner_goes \gset
\if :owner_goes
  DELETE FROM owners.owner_aliases WHERE org_id = :'org' AND owner_id = :'drop_owner';
  DELETE FROM owners.owners WHERE org_id = :'org' AND id = :'drop_owner';
\else
  \echo 'the owner of the dropped pseudonym is kept'
\endif
SELECT id, pseudonym, owner_id FROM owners.artists WHERE org_id = :'org' AND id = :'keep';
COMMIT;
