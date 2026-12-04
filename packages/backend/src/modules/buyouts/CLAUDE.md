# buyouts module

The registry of master buyouts (D-321). A **deal** is the party of the contract (`owner_id`), the buying label and a
document of kind `buyout` (`document_id`; null = «waiting for the contract»; one deal per document,
`buyout_document_used`), a note. An **item** is one pair ISRC × the seller's pseudonym: `bought_points` (null = the
whole share, else 0 < p ≤ 100), `buyout_date` (any day), `start_date` (≤ `buyout_date`, `start_after_buyout`; default
the buyout date; `1970-01-01` = «from the start», `BUYOUT_FROM_START`), `source` (`manual` / `migration`). The key of a
live item is (ISRC, pseudonym, buyout date): `buyout_item_exists`. An item has no end: a wrong one is cancelled (reason
required), which recalculates the past too; cancelling a deal cancels its items; a cancelled deal takes no change
(`buyout_cancelled`). No `area` and no song: publishing later, by its own migration.

It computes no money and knows neither the owners nor the splits: the facade checks the owner, the pseudonym and the
document (B4); `calculate()` reads the live items (`activeItems()`: live items of live deals with the deal's document)
in its one snapshot and the layer `facade/layers/buyout.ts` moves the seller's money after the carves (section C of
the buyouts SPEC; which items act — no document or an approved one — is decided there, `buyoutIndex`). The split
versions are never written by a buyout here; the splits are read as signed everywhere. DDL `migrations/postgres/0046_buyouts.sql`,
Drizzle `schema.ts` (schema `buyouts`; change both); every statement through `shared/org-scope.ts`.

The closing of a deal (D-335) is not stored here: it is a settlements `adjustment` with `externalRef = 'buyout-closing:<dealId>'`
written by `facade/buyout-closing.ts` (`GET|POST /buyouts/:id/closing`); the facade's `cancelBuyout` / `updateBuyout`
wrap the ones of `buyouts-api.ts` to deactivate the closings and to keep the document they cite.
