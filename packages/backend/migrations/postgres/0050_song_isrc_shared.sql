-- D-386 (supersedes D-190 and D-191): one ISRC may stand under two songs of one songwriter. A publisher's statement
-- spells one song two ways (broken encoding, a changed title), so the two song records are one work and both follow
-- the same track; the facade warns (`sharedIsrc`) instead of refusing. The column songwriter_id stays: the warning reads
-- it. No other index is needed: the links module reads song_isrc by organization or by song (the primary key).

DROP INDEX IF EXISTS links.song_isrc_one_per_songwriter;
