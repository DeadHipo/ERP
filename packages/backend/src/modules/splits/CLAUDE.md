# splits module: notes for agents

Stores per ISRC and period the artist rows (percent of net, each row optionally with its own document) and the
participations (a percent of a base to a recipient pseudonym, funded from one bucket: the top of the net, the artist
pool, one artist's amount, or the label share), each with a document. It validates percents, periods, "Σ off-the-top
(`top`) ≤ 100" (`top_above_100`) and the rule "a pseudonym is a row or a participation on an ISRC and date, never
both" (`double_participation`, checked from both sides), and computes no money. A buyout is not a split change (the
registry `buyouts` and the layer `buyout`, D-328; `buyout()` left with B8, D-334); our share is never stored.

Storage: schema `splits`, `migrations/postgres/0002_splits.sql` and `0008_participations.sql` (tables `splits`,
`split_shares` with `document_id` and `is_mc` (D-216, migration 0032: an MC row does not bear the pool carves of other
MCs; a buyout keeps the marks), `participations`), Drizzle tables in `schema.ts` (change both); all SQL in
`repository.ts`. Dates are floored to the month start by the facade, not here (D-126).

Two deletes exist for the migration loader only (`scripts/mvp`, D-137): `deleteEmptySplits(ids)` removes splits whose
period is empty (`valid_to = valid_from`, left when a split is replaced from its first day; never in force) and
`deleteParticipations(ids)` removes participations the loader created (found by its note marker). No route or facade
method calls them.

Import and assumption (D-172) live in the facade, not here: `facade/split-import.ts` writes through `createSplit` /
`changeSplit` (which call this module's methods as before; `origin = 'import'`), and `facade/splits.ts` `assumeSplits`
creates one `assumption` document in owners and calls `confirmSplit(id, doc)` per split without a document. The module
knows no pseudonym name, no file and no label; `confirmSplit` refuses a split that already has a document
(`split_document_set`). Document kinds a split, row or participation may cite: `SPLIT_DOCUMENT_KINDS` in
`packages/shared/src/document-kinds.ts` (checked by the facade, `label_decision` included).

D-303: `createSplitsService(db, org, wrap?)` / `openSplitsModule(db, org, wrap?)` — the facade may wrap the reads of the repository (`SplitsRepository`). Used only by the development switch `ZERO_SPLITS_FILE` (`facade/zero-splits-source.ts`): the splits of the ISRCs of a zero-erp download come from it, the writes on them are refused (`splits_from_zero`); participations are never wrapped.

D-352: `adoptSplits(isrcs, write)` (repository `replaceSplitsOfIsrcs`) is migration only: the versions seen through the zero-erp wrap (D-303) become the module's own rows in place of the hidden ones (`scripts/zero-sync/adopt-splits.ts`). On the live store it ran on 2026-12-14 and the wrap is off: the rows with origin `zero` are ordinary splits.
