# links module (D-183)

The operator's decisions that join two modules, since modules never know each other. Two tables: a songwriter
of `pubv2` → an owner, a song of `pubv2` → its ISRCs (many; the whole set is replaced on a decision). Ids are opaque text. The module checks nothing: `facade/pubv2-links.ts` knows both sides and
makes the recommendation. A link is never set automatically. `calculate()` and the layers do not read it
(`tests/pubv2.test.ts`). One row per songwriter; a new decision replaces it, the `audit` module keeps the history.

`publishing_terms` (D-185): the author percent of an owner, moved one to one from `publishing.pub_terms` (the old module is gone, D-234). A term is never edited: a new one closes the open one. The calculation reads it through `facade/publishing-source.ts`.

D-188: no operation type in `publishing_terms`; a mistaken term is cancelled (`cancelled_at`, `cancelled_by`, `cancel_reason`), never deleted or edited: only the latest of its owner, the term it closed opens again. Reads skip cancelled rows.

D-190, D-191: `song_isrc` carries the `songwriter_id` of the song (a song never changes its songwriter); the unique index `(org_id, songwriter_id, isrc)` keeps one ISRC under one song per songwriter. Two songwriters on one ISRC is co-authorship and allowed. A future merge of songwriters must update this column in the same transaction (and meets the index when both had the ISRC).

D-192: `publishing_terms.isrc` (null = the owner's own percent) and `basis`. A term of an ISRC has the same rules within its (owner, ISRC): a new one closes the open one, a cancel reopens the previous one; the unique start index is on `(org, owner, COALESCE(isrc, ''), valid_from)`. `ownerTerms()` / `isrcTerms()` split them; `publishingTerms()` gives both. The facade applies them in `publishing-source.ts` through `pubv2-isrc-terms.ts`.

D-194: `reassignOwner(from, into)` moves the `songwriter_owner` rows of a merged owner (called by the merge through `facade/publishing-source.ts`); terms stay with their record and the facade prefers the survivor's own.

D-217: `sublabel_terms` — the term of a sublabel (`labels.sublabels`) on an ISRC: `percent` of the label share after the artists and the participations, `valid_from` / `valid_to` (month starts; the facade floors), `document_id` (null = the money waits). The rules of `publishing_terms`: one live term per ISRC at a month, a new one closes the open one (`term_overlap` for a start on or before a live start or inside a closed term), `closeSublabelTerm` once, `cancelSublabelTerm` only the latest of the ISRC (the closed one opens again), `attachSublabelTermDocument` once where there is none. The money does not read the table yet: the calculation still takes the sublabel rules of `labels`.

D-279: `song_owner` — the owner of one song (the operator's decision, one row per song, `songwriter_id` of the song): for that song it takes the place of the songwriter's link, the other songs keep it. `setSongOwner(song, owner | null)`; a merge moves it (`reassignSongwriters`). The calculation reads it through `publishing-source.ts` (the writer key `song:<songId>`).

D-287: `song_splits` + `song_split_rows` — the split of one song: versions by `valid_from` (month start, `valid_to` exclusive), rows = pseudonym + `share` of the song in percent (Σ ≤ 100, the rest is the label's; no row = the whole song is the label's). `setSongSplit` closes the version in force, replaces one of the same month and refuses a start before the latest (`song_split_overlap`); `clearSongSplits` removes every version of a song. The module checks no pseudonym and no song: the facade does (`pubv2-links.ts`). The calculation reads it through `publishing-source.ts`: a version in force at the report date takes the place of the song's owner (D-279) and of the songwriter's link.

D-302: `zero_participant` — a participant of the splits of zero-erp (its `participants.id`) → a pseudonym of the ERP, so that the splits of zero-erp (the main source of the splits by ISRC) are compared and carried over by id. One row per participant, `source` `name_isrc | name | manual`; the facade (`facade/zero-map.ts`) checks the pseudonym, stores a merged one as its survivor and never replaces a `manual` decision by a found one. Filled by `scripts/zero-sync/load-participant-map.ts` from a download of `fetch-splits.ts`. The money never reads it.

D-313: `songwriter_owner.registrar` (the rights-holder is a registrar of the label: its songs take their shares from the master split of their one ISRC, else are the label's) and `songwriter_owner.artist_id` (the pseudonym the songwriter's own lines land on). The module checks neither; `facade/pubv2-links.ts` `linkSongwriter` does (the pseudonym is of that owner), the money reads them through `publishing-source.ts` and `pubv2-song-source.ts`.
