-- D-339: one pseudonym, one id (the owner, 2026-12-06). The merge of owners and pseudonyms is gone: no route, no
-- service method. The live store was cleaned first (D-338: the split rows moved to the survivors, the merged records
-- and the merge log deleted). The log goes; a merged record can no longer exist. The column merged_into stays (always
-- NULL) because the readers still resolve through it as a no-op.
DROP TABLE IF EXISTS owners.merges;
ALTER TABLE owners.owners DROP CONSTRAINT IF EXISTS owners_not_merged;
ALTER TABLE owners.owners ADD CONSTRAINT owners_not_merged CHECK (merged_into IS NULL);
ALTER TABLE owners.artists DROP CONSTRAINT IF EXISTS artists_not_merged;
ALTER TABLE owners.artists ADD CONSTRAINT artists_not_merged CHECK (merged_into IS NULL);
