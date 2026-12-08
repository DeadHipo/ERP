# ads module

Two tables of the schema `ads` (D-340, migration 0048; plan `docs/идеи/реклама_рекуп/SPEC.md`):

- `expenses` — the **fact** of money spent on advertising: ISRC (required), month, amount (`amount_pico`, up to 12
  decimals, > 0), the payer `label_id` (an own label, required: `label_required`), comment, deactivation. Every arrival of
  data is a new record; only the payer and the comment change (`update`); a wrong amount, month or ISRC is a
  deactivation and a new record. No percent, artist, scope, bearer, link or source any more (D-155, D-156, D-231 gone).
- `recoup_terms` — the **no-recoup rules**: pseudonym × ISRC × months (`valid_from` first day, `valid_to` exclusive or
  open; the API speaks `from` / `to` inclusive `YYYY-MM`), `recovery_percent` 0–100 (the share of its part the
  pseudonym returns; without a rule 100), optional `bearer_sublabel_id` (who bears the rest in the reports, D-341),
  comment, created / closed / cancelled with who. `classifyTerms(actions)` classifies a batch of `set` / `close` /
  `cancel` over the live rules and the earlier rows of the batch: `new`, `replaces` (the one open live rule of the pair
  starting earlier is closed at the new start), `unchanged` (same bounds, percent and bearer), `overlap` (anything else
  overlapping, also a second rule of the same pair in one batch), `closes`, `cancels`, or `error` (`empty_period`,
  `term_already_closed`, `term_cancelled`, `reason_required`, `percent_invalid`, …). `writeTerms(rows, operator)` writes a
  classified batch inside the caller's transaction (409 `recoup_term_overlap`, 422 `terms_invalid`). A cancelled rule
  never existed (the money recalculates the past); a rule it closed is not reopened. Only the comment is edited.

It computes no money: `calculate()` reads `list({ active: true })` and, through the shape `Modules.adTerms`,
`activeTerms()` in its one snapshot; `src/facade/ads.ts` `allocateAd` decides the parts (D-340) and
`src/facade/ad-bearer.ts` the bearer of the unrecovered part (D-341, reports only). `list({ artistIds })` answers
nothing (an expense has no pseudonym; kept for the closed `owner-scope.ts`). Migration 0048 refuses to run while
`ads.expenses` has a row (the owner dumps and deletes the records first, SPEC §5). DDL
`migrations/postgres/0012_ads.sql` + `0048_ads_fact_and_recoup_terms.sql`, Drizzle `schema.ts`.
