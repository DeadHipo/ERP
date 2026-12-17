# facade: notes for agents

- The only place that composes modules (D-009, D-060). Modules never import it; routes call only `Facade` methods.
- `index.ts` opens the PostgreSQL modules (owners, labels, splits, settlements, pubv2, links, audit, ads; the old `publishing` left with D-234) on `config.db` (`src/shared/pg-db.ts`; the sources service is passed in
  by the caller, `src/connect-sources.ts`)
  and spreads the method groups: `splits.ts`, `sources.ts` (the Believe uploads and files; the publishing of the money is `publishing-source.ts`, v2 only since D-234), `reports.ts`
  (reconciliation, owner balance, signals, track explanation), `owner-view.ts` (owner detail; the merge left with D-339),
  `payouts.ts` (operations, payout button, payment proof, returns), `artist-view.ts` (the card and the money of one
  pseudonym, D-165). Shared checks live in `context.ts`. `track-artists.ts` (D-166) is the pure helper the catalog
  methods of `aggregates.ts` use to name the registry pseudonyms of an ISRC (split rows and participations; the stored
  links left with D-233; merged ids resolved); the artist string of a report pair is never matched against the registry.
- `calculation.ts` is the domain core: `calculate()` reads `sources.snapshot()` first, then every module inside one
  `db.snapshot()` (read-only REPEATABLE READ), so one request sees one version of the data (D-012, D-121). Keep new
  reads inside that snapshot. It builds the pure `LayerContext` and runs `allocateUnit` per unit; `reconcile()` is
  per source, account and month, `ourShare` = Σ label share of the units where it is ours (D-127).
- `layers/` holds the master money as pure functions (no storage, own tests in `tests/layers/`). The order is the list
  `MASTER_LAYERS` in `layers/index.ts`: label of record → perimeter → off the top → split → carves (pool, artist share,
  label share, in `carve.ts`; no sublabel carve since D-232) → buyout (`buyout.ts`, section C of the buyouts SPEC) →
  categorise (10 §3). The pool kind is taken pro rata only from the split rows
  without the MC mark of the split in force (D-216, `bearingRows`; all rows when every row is marked; no marks = the
  old answer). Exactness: quantise every amount to 12 decimals right
  after its multiplication (`layers/exact.ts`: `q`, `pct`), get every remainder by subtraction, distribute pro rata /
  scale-downs with `distribute` (residue to the largest absolute amount, a tie: first by id). When percents sum to
  exactly 100 the rounded amounts may exceed their base by a few pico: `capToBase` / `distributeCapped` take the excess
  off the largest, so no remainder or allocation has the opposite sign of the unit (D-130). The publishing layers
  follow the same 12 decimals (equal writer parts cut at 12, author `q(part × percent / 100)`). Σ allocations + label
  share = net after every layer; `tests/layers/exactness.test.ts` and the golden cases (`tests/golden.test.ts`) check it.
- A method that writes to two modules wraps them in `db.transaction()` (all or nothing, D-121); a method that reads
  two modules for one answer uses `db.snapshot()`. A write cannot start inside a snapshot (it throws).
- Nothing is stored or cached: every method recalculates from scratch. Do not add accrual tables or caches
  without an owner decision (README §2: caches out of scope; 09 principle 7).
- **Unit scope** (`scope.ts`, D-161, D-162): `calculate()` is never changed for speed; a method whose answer depends on a
  subset of the Believe units passes `scoped(modules, { isrcs | upcs | accounts | labelIds | from/to/basis, publishingLines })` so
  that `sources.snapshot()` reads only that subset; with `isrcs` the split index and the known pairs are read for those
  ISRCs only, and `publishingLines: false` skips the B17 lines for the master-only answers (the allocation of a unit
  depends on the unit and the reference data of its ISRC alone, so the answer is byte for byte the full one). Used by
  track money / explain (one ISRC), the master rows of a release or an ISRC list (`masterRows`, D-247; the release card `release()` itself runs no calculation since D-257: it reads `sources.pairAttributes({ upcs, labelIds })`), every read under a label (`labelIds`: the loaded files of
  the label, D-169; the test's `withFullReads` ignores it), track summary (account, month, or the ISRC list of the visible
  rows of P5), the C queue (period), the ads list / card / previews and `POST /money/ads/query` (the ISRCs of the records; the expenses are filtered after the calculation, D-342). The list reads beside
  the calculation take the same filters (`owners.listTracks({ isrcs })`, `splits.listSplits({ isrcs })`,
  `sources.pairAttributes({ isrcs | upcs | labelIds })`). Never for balances, payables, the overview, the reconciliation, the
  signals or the document uses (counts over everything, D-012). One path, no mode: `tests/scope.test.ts` asserts
  scoped = full for every scoped method by patching the test's own reads to ignore the filters (D-164).
- **Owner reach** (`owner-scope.ts`, D-163, D-164): `ownerReach` / `ownersReach` give the ISRCs that can carry an
  owner's money (splits and participations of its pseudonyms, its
  ads); a calculation over them gives the same `ownerBalance()`, since the balance reads only the units where the owner
  has an allocation. The balance route, the payout snapshot (`balanceWithFiles`) and `ownerPayables({ ids })` use it.
  `artistReach` is the same for one pseudonym, by every id it had: `artistBalance()` (`balance.ts`) takes the artist row
  of `ownerBalance()` from a calculation over that reach (`artistBalanceWithReach` in `context.ts`), which is the row of
  the full calculation because the row reads only the units where the pseudonym has an allocation and recoups its
  positions from its own master income (the owner's publishing is read whole); `tests/scope.test.ts` pins it (D-165).
  `artistsReach` is the union over a list of pseudonyms (D-167): `artistBalances({ ids })` (`artist-view.ts`, the
  visible rows of P11) runs one calculation over it and takes the `artistBalance()` row of each with the prebuilt
  `artistUnitIndex` / `ownerIndex`; `artistList()` is the row per pseudonym without money (owner, tracks,
  open rows, contracts, rows without a document), one snapshot, no calculation.
  **A new way for money to reach a pseudonym** (a new layer, a new rule kind, a new kind of record) must extend
  `ownerReach`, and `tests/scope.test.ts` must pin balance-by-reach = full for it; `scripts/check-owner-scope.ts`
  proves it on the real data.
- **The label as a book** (`label-scope.ts`, `balance.ts`, D-168, D-169): the book of a Believe unit is the own label its
  **file** was loaded under (`source_files.label_id`, R6; `UnitResult.bookLabelId / bookLabelName`, set in `calculate()`
  after `allocateUnit`, `LayerContext` untouched); the label string still decides the label of record
  and «ours / `label_unmapped`» (`layers/label-of-record.ts`, `ourShareByLabel`, the signal `labelOutsideAccount`). A
  file without a label is the book `'?'`. Publishing sits in the book of its statement (`PublishingResult.labelId`, R8),
  an advertising charge in the book of its payer (`ad.labelId`, R9), an operation in its own label (D-168). The book of
  an own label is `labelBook()` = `LabelBook { id, name, fileIds }` (its loaded files); a read under a label is
  `scoped(modules, { labelIds: [L] })` over the unit scope, the reference lists restricted to `sources.isrcsOfFiles(fileIds)`,
  and the B17 results filtered after the calculation by `underLabel(calc, L)`; `labelVisibility()` adds the pseudonyms
  with a row or participation on those ISRCs, operations and ads paid by L (and the split
  rows of their ISRCs), the owners of L's publishing lines. The facade methods take the label as the last argument
  (`ctx.labelContext` / `ctx.viewOf`); the routes pass `?label=`. `ownerBalance()` partitions **every** field by book
  (the label id, `''` = without a label, named `'?'` in the answer): earned / waiting by the unit's book and the
  statement's label, recouped by the book of the income consumed, adsCharged by the payer, paid / returns / credits by the
  operation. The master income item carries its book in its id (`m|artist|isrc|month|<book>`), so one ISRC-month from
  two accounts is two items; a position under a label is recouped from that book's master income only
  (`layers/recoup.ts`), one without a label from any income (publishing stays eligible by scope: Open В1 of D-169).
  The recoup always runs over everything; a view (`BalanceView`) is the same computation projected to one book, so
  Σ books = total field by field (`Case.verify()`, `tests/scope.test.ts`, `scripts/check-label-books.ts`).
  `createPayout(owner, { labelId })` pays the book: master **and** publishing of L, its snapshot takes the statements and
  Believe files of L. Gate (`payout-gate.ts`): `owner_not_confirmed` (no approved contract at all, `confirmedAny`,
  internal) → `no_contract_for_label` (none whose document is of L or without a label: `calc.confirmedOwnersUnder(L)`)
  → the other checks; an advance under L in `createOperation` asks the same. `createOperation` requires `labelId`
  (except a migrated one); `setOperationLabel` marks the history (no gate, Open В9). Uploads: `assertUploadLabel` runs
  before the body is received, `ingestBelieve` checks the account (`account_unregistered`, `account_of_other_label`)
  before the module's serial load; `removeLabelAccount` only while the account has no file.
- Category C reasons are one shared enum (`C_REASONS` / `CReason` in `packages/shared/src/api-responses.ts`), used by
  `C_breakdown` and `waitingBreakdown`; a new reason goes there first, then check the pages that show them
  (`SourcesPage.tsx`, `OwnerBalancePage.tsx`) and the A = B + C + ours identity in `reconcile()`.
- Every method is async (the modules are PostgreSQL, D-121); await everything.
- Payouts: `createPayout` is the only way to pay earned money (D-051). It records the payout (deferred, with the
  snapshot of the very calculation it used, D-053) before calling `payment-service.ts` (a stub, D-013).
- Recoupment itself is in `layers/recoup.ts` (moved from the settlements module, D-127; the shapes `Scope`, `IncomeItem`,
  `Position` stay in `modules/settlements`); `balance.ts` feeds it income items and positions.
  **The forgiveness (D-173) is the one change of a layer this stage allows:** `Position.forgiven` (the counted
  forgivenesses of an advance by month, ascending; one month in (date, id) order) caps the capacity of the position
  from the month of each date: `effective = min(forgiven, max(0, amount − recouped_before_date − forgiven_so_far))`,
  `left = min(left, max(0, amount − consumed − forgivenEff))`; leftover forgivenesses after the income loop by the same
  rule; `RecoupResult.forgiven` is the effective sum, `amount = recouped + forgiven + remaining`. The D-094 netting
  runs only when a trial pass (on a copy of the capacities) shows the position takes something, so D-101 holds with
  forgiveness. No new multiplication, order and `eligible` unchanged; without forgivenesses byte for byte the old
  result. Income before the date arriving later shrinks the effective forgiveness (signal `forgivenessReduced`).
  (as landed: `settle()` per position, the forgivenesses applied in month order, the trial copy kept only when the position takes something; reviewed)
- `audit.ts`: `recordAction(input)`, `auditOf(entityId, limit, labelId?)`, `recentActions(limit, labelId?)` over the `audit` module (D-140; the label of a write, D-169, is chosen by the hook: `labelOfWrite`). The API hook `api/audit.ts` calls `recordAction` after every successful write (needs `X-Operator`); a facade method never records by itself.
- **The organization** (D-170): a facade is opened per organization. `openFacade({ db, orgId, sources, dataDir, … })`
  calls `openModules(db, orgScope(orgId), { publishingDir })` (`modules.ts`: the seven PostgreSQL modules, every
  repository statement filtered by `shared/org-scope.ts`) and asserts `sources.orgId === orgId` (the caller opens the
  sources with `sourcesFor(stores, orgId, dataDir)`); B17 files go to `<dataDir>/orgs/<orgId>/files/publishing`.
  `src/orgs/facades.ts` sits above it: one facade and router per organization, opened lazily (single-flight, the
  `orgs.organizations` row checked first). The facade never imports `src/orgs` / `src/auth` and never reads an
  organization from a request; `calculation.ts`, `layers/*`, `balance.ts`, `owner-scope.ts` did not change (the filter
  sits in the repositories, so `calculate()` sees only the organization's rows).
- **The viewer** (`viewer.ts`, D-171): the data-dependent right lives here through the facade's own type
  `Viewer = { kind: 'all' } | { kind: 'labels', labelIds }` (never `Principal`; the facade never imports `src/auth` /
  `src/api` / `src/orgs` and never names a role: `tests/boundaries.test.ts`). Every record-dependent method takes a
  trailing `viewer = ALL_VIEWER`: scripts, tests and `AUTH_MODE=off` call without it and get the answers byte for byte;
  the routes pass `viewerOf(res)` (`src/api/viewer.ts`; `labelsViewer(ids)` for a label manager). Rules: a read of
  another label's record answers as an unknown id (404: owner / pseudonym card and balance with the documents and
  contracts of other labels hidden, an ad by its payer, document uses); a write on another label's record or ISRC is
  `403 label_forbidden` (`assertViewerLabel` for a record that may be «any label» = `null`, a document;
  `assertViewerHolds` for a record in a book, an operation or an ad, where `null` is the administrator's). **The ISRC
  rule**: a manager may touch an ISRC in the loaded files of its labels or in no loaded file at all (a new track); an
  ISRC only in other files (a file without a label included) is another book (splits, participations, change, buyout,
  confirm, close, `updateTrack` old and new ISRC). **The document rule**: a cited document of the viewer's label or of
  none. The lists `listSplits`, `listParticipations`, `search` (filtered after its per-kind limit), `artistDuplicates`
  keep only what is visible under the union of `labelVisibility()` of the viewer's labels; an owner visible under no own
  label is reachable as a new one (`ownerReachable`). `viewerScope(modules, viewer)` reads each set lazily once per
  call and nothing for `ALL_VIEWER`. The routes no longer call modules directly for these writes: `attachDocumentFile`,
  `approveDocument`, `createContract`, `updateTrack`, `setOperationDeferred`, `deactivateOperation`,
  `operationSnapshot`. The operation's own right (class, the label of the request) is decided before the route by
  `authorize`; a new record-dependent method takes a viewer and gets a case in `tests/viewer.test.ts`.
- **No split (D-175):** `layers/split.ts` leaves the whole scaled net as the label share and marks it `labelShareCategory: 'no_split'` (C; an earlier `label_unmapped` stays); no sublabel carve runs on such a unit. `reconcile()` keeps `ourShareNoSplit` as that C part; the queue groups `no_split` by the ISRC / UPC pair. A «100 % label» split (no rows) makes the money ours: the import takes a row with an empty pseudonym and percent 100 (`label_only`; alone in its group, else `label_row_with_rows`).
- **The split import** (`split-import.ts`, D-172): `importSplits({ path, fileName, labelId, dryRun }, viewer)` reads a csv /
  xlsx (`src/shared/csv.ts`, `src/shared/xlsx-rows.ts`; columns `SPLIT_IMPORT_COLUMNS`, ≤ 5 000 rows), groups rows by
  (ISRC, floored `from`) and classifies the groups in file order over a model of the ISRC's splits that each earlier
  group updates (`create` / `change` / `unchanged` / `blocked`, row classes `SPLIT_IMPORT_ISSUES` of
  `packages/shared/src/split-import.ts`). The preview runs in one `db.snapshot()` (no write lock, nothing written, no
  audit row); the apply repeats the classification inside ONE `db.transaction()` and writes through `owners.createOwner`
  / `createArtist` / `assignArtistOwner` and `createSplit` / `changeSplit` (all or nothing: `422 import_invalid` with
  `details.rows`, or `details.group` + `details.cause` for a refusal while writing). The pseudonym index is read once per
  transaction: `createSplit` / `changeSplit` / `resolveShares` take an optional `opts: SplitWriteOpts = { index }`
  (`context.ts` `artistIndexCache`, `cacheArtist`); routes never pass it. A viewer of some labels may only create (a
  change or an owner assignment = a `forbidden` row). `assumeSplits` (`splits.ts`) = one `assumption` document under the
  label + `splits.confirmSplit` per split without a document (`nothing_to_assume` when none).
- **The catalog** (`catalog.ts`, `release-registry.ts`, D-172): navigation, not money. `deriveIsrc` (pure) builds the
  label history of an ISRC from its observations (ISRC, reporting month, label of the loaded file; `sources.isrcFilePairs`):
  runs by month (a new label opens a run, a label seen again is a tail while the current one is observed, else a
  return), the boundary `min(max(last_A + 1, start_B), first_B)`, ties by `loaded_at` then label id, the `operator`
  months cut out. `deriveTrackLabels({ apply, isrcs })` rewrites the `files` rows; `setTrackLabel` writes an operator
  interval (same `from` = replace; `catalog_overlap`, `catalog_same_label`) and rebuilds that ISRC's `files` rows in the
  same transaction. `catalogSignals` gives `catalogOutsideAccount` / `tracksWithoutLabel`, the registry its
  `releasesIncomplete` / `releasesUnknown` / `releasesWithoutDate` (D-196: no money, from the registry and `sources.isrcsOfUpcs` of the label's files, never the calculation); `trackCatalog` adds the catalog label; `trackCatalogPage` (D-262) is `GET /tracks/catalog`: one page of ISRCs found and sorted on the server, under a label its files and every interval of its label history (D-264); `splitCatalogPage` (D-283) is `GET /splits/catalog` over the same rows (plus, under «Все», the ISRCs with a split or participation outside them) through the same `pageOfIsrcs`, and `splitsOf` (`splits.ts`) is `POST /splits/query`. **Never** read the
  history or the registry from `calculation.ts`, `layers/*`, `scope.ts`, `owner-scope.ts`, `balance.ts`,
  `label-scope.ts` (`boundaries.test.ts`); `tests/catalog.test.ts` pins the money byte for byte.
- **The onboarding checklists** (`onboarding.ts`, D-172): `labelChecklist(labelId, viewer)` reads PostgreSQL in one
  `db.snapshot()` and at most three ClickHouse queries (`isrcFilePairs`, `labelStringsOfFiles`, `isrcsOfUpcs`) and never
  calculates (the file must not import `./calculation`: `boundaries.test.ts`); the backend decides each step's state.
  `organizationChecklist({ members, admins })` gets the member counts from its route (`api/routes/onboarding-org.ts` in
  the org-admin router): the facade never imports `src/auth`.
- **The payroll stage (D-173).** Operations carry a stored `kind` (`modules/settlements/CLAUDE.md`); `balance.ts`
  branches on `o.kind`. Book fields (`LabelBook`, `total`, `byLabel`, artist rows): `buyouts` (outside `paid` and
  `payable`), `forgiven` (lowers `unrecouped` only), `writtenOff` (minus), `adjustments` (= −Σ amount, plus);
  `payable_L = earned − recouped − paid − adsCharged + returns + credits + adjustments − writtenOff`; `byArea { master,
  publishing }` per book (earned / recouped by income stream, ads master, operations by `operations.area`), Σ areas =
  the book. `payoutGate` gets `floor(min(payable_{L,area}, payable_L))` for `area ≠ all`; reads without `area` are
  `all`; `createPayout({ labelId, area = 'master' })` stores the area in the snapshot (the new snapshot fields are
  optional in `payoutSnapshotSchema`, old snapshots still parse). `createOperation` checks the kinds in a fixed order
  (`label_required` → `kind_*` → `use_*_button/action` → `*_required` → `scope_*` / `writeoff_area` → document →
  gate → `writeoff_exceeds`); `forgiveAdvance` (`payouts.ts`) takes `remaining` from `balanceWithFiles(owner)`
  (`forgiveness_exceeds`, `forgiveness_before_advance`, `operation_ref_not_advance`).
  **`asOf`** (`YYYY-MM`) is a cut of the inputs of `ownerBalance` made from one full calculation (units by reporting
  month, publishing lines by report month through a filtered `ownerIndex`, operations / positions / forgivenesses by
  date, ads through `index.ads`), `PeriodFilter.to = min(to, asOf)`, `reconcile(calc, { to: asOf })`; `calculate()`
  never sees it; document statuses are those of now.
  **`payroll.ts`** (`GET /owners/payroll`): one `calcWithOps()`, the cut, the view `{ labelId }`; sheets `payroll`
  (pseudonym rows with `recoupedFromMaster`, the owner row with `publishingRecouped`, the `total` row with the gate and
  `belowThreshold`; the contract column and `byDecision` for `label_decision`), `waiting`, `buyouts`, `control`; json
  and csv from the same rows. **`operation-import.ts`** (`importOperations`): the csv (`OPERATION_IMPORT_COLUMNS`),
  the preview in a `db.snapshot()`, the apply in one `db.transaction()` through `createOperation` row by row (all or
  nothing, `422 import_invalid { line, cause }`), every row `migration: true` with `label_source = 'operator'`;
  `external_id` required for payout / buyout, a matching content key = `unchanged`. The B17 replacement of
  D-173 left with the old module (D-234): a report of v2 is replaced by `POST /publishing-v2/files?replace=1`.
- **The admission (D-176, `admission.ts`, `payout-gate.ts`).** The payee and channel of an owner, its holds (a decision, an artist's request, a question, a disputed item that blocks or informs) and the answers «pay» for an amount are rows of the settlements module; `balanceWithFiles` reads the owner's rows in the snapshot of the operations, the lists read every owner's rows once (`admissionIndex`); `admissionOf` turns them into the gate's `Admission` (held in the book, has a payee, had a payout in the book, the answered amounts, the contract threshold by `contractThresholds` = the payroll's contract choice). `payoutGate` order: contract → nothing to pay → threshold → hold → blocked payout → no payee → needs an answer; the last two only while `Admission.active` (a payee row exists in the organization). `createPayout` throws `hold`, `no_payee`, `needs_answer`; `balance.admission` carries what the gate read.
- **The position per pseudonym (D-181, `balance.ts`).** Beside the book accumulators every pseudonym has `pos[area]` (`PosAcc`: the formula terms of its own items plus `shared`) and the owner has its own (`pools`, key `OWNER_POSITION = ''`: the owner's publishing, the operations without a pseudonym); `posOf(artistId, key, area)` picks the accumulator of an operation, an ad, or a recoup. After the recoup the owner's own deficit per book and area is shared to the positive positions, the largest first. The answer: `payable` = the formula (Σ positions), `payableShown` = Σ positive positions (`shownOf`), `ownerPosition`, `payableNegative` = a negative position exists; the areas the same (`byArea.payableShown`; Σ areas of `payableShown` ≥ the book's, since max(0, a + b) ≤ max(0, a) + max(0, b)); the artist rows `position`, `positionNegative`, `byLabel[].position / positionByArea`. `gateOf` (`context.ts`) and `createPayout` read `payableShown`; the button writes the `allocation` of its payout (`splitCents`, pro rata to the positive positions of the area) and the balance applies it; a return without a pseudonym follows the allocation of its payout. `tests/position.test.ts`; `Case.verify()` pins Σ positions = payable and `payableShown` = Σ positive per book.
- **The pseudonym of a publishing line (D-280).** `publishing-source.ts` sets `artistId` on a line whose owner (link of the song, else of the songwriter) has exactly one pseudonym on the split rows / participations of the song's confirmed ISRCs (`pubv2-song-artist.ts`); `calculate()` copies it to `PublishingResult.artistId`; `balance.ts` puts such a line on that pseudonym's position (income item `p|<artist>|<month>`), else on the owner's own. No layer changed.
- **The cuts (D-198, `cuts.ts`, `as-of.ts`).** A cut of a label (`settlements.cuts`) is a view: the very `ownerBalance` under the label's view over one `calculate()` cut by `cutCalculationBy` (units / publishing / ads before the first-day bounds) and `cutOperationsBy` (dated up to `cut_date`, or attributed to this or an earlier cut by `operations.cut_id`). The state is per position (D-181); nothing of it is stored, `calculate()` and the layers never see a cut. Plan: `docs/идеи/срезы/план.md`.
- **The opening balances (D-174) were removed by D-205.** The start became the cut «Кабинет 15.10» (D-203, D-204: reconciling adjustments attributed to the cut, forgivenesses of the advances' rests at the bound, holds for `missing`); `ownerBalance` has no `starts`, the gate no `start_missing`, the payroll no `start` column. The table `settlements.opening_balances` was dropped by D-228.
- **The sublabels (D-217, D-218, `sublabels.ts`).** The register (`labels.sublabels`) and the terms of a sublabel on an ISRC (`links.sublabel_terms`): the facade floors the dates (M52), normalizes the ISRC, checks the sublabel, the document kind (`SPLIT_DOCUMENT_KINDS`) and the catalog, and classifies a batch (`new`, `closes`, `unchanged`, errors) in a snapshot for the preview and again in one transaction for the apply (all or nothing, 422 `terms_invalid`). `calculate()`, the layers, `owner-scope.ts` and `balance.ts` never read the terms; since D-229 / D-232 the money carves no sublabel part at all (no rule, no recipient): the part is the report's. The report (`sublabel-report.ts`, D-219) reads one `calculate()` over the ISRCs of the terms: base = the unit's label share after the artists and the participations, part = `pct(base, percent)`; the ads it bears by hand (D-231) come off as `amountAfterAds`. `boundaries.test.ts` keeps the calculation from reading the terms.
- **The track directory** (`tracks.ts`, D-245): `tracksOf(isrcs, viewer)` gives `{ tracks, releases, artists }` (the `TrackView` / `ReleaseView` / `ArtistView` of D-244) for the screens; navigation, not money: it never imports `./aggregates`, `./calculation`, `./scope`, `./balance`, `./reports` (`boundaries.test.ts`). Field visibility is by the ISRC rule of the viewer (see D-245); `nameMaps` and `registryByUpc` live there and `aggregates.ts` calls them. `trackCatalog` keeps its own `title` rule (byte for byte).
- **Master rows** (`money.ts`, D-247): `masterRows(q, label)` groups the units of one scoped calculation (`ctx.calcScoped`, a release or an ISRC list, `publishingLines: false`) by `isrc` / `month` / `isrc,month` / `upc` (D-272: the scope `upcs`, each UPC as its scope `release`) and sums them with `sumUnits`; it decides no money and has no viewer (the right is `?label=`). D-336: the scope `artists` (the units of `artistsReach` of the ids), the grain `artist` (per pseudonym its own B / C of the allocations, net = B + C, ours 0; totals = Σ rows) and `sublabelId` (the units of the (ISRC, report month) of the live terms, `sublabelTermIndex` in `artists-catalog.ts`) for P11; `artistCatalogPage` (`artists-catalog.ts`) is `GET /artists/catalog` over `artistList`. D-337: the grain `artist,isrc` (the same per ISRC of the pseudonym) for the panel of P11. A new scope or grain comes with the screen that needs it and with a `tests/scope.test.ts` case (scoped = full) and an equality test against the answer it replaces.
- **Where a track meta is answered (D-256):** only by `tracksOf` (`POST /tracks/query`, the whole view), by `trackCatalog` / `trackSummary` (`metaLookup` of `track-meta-lite.ts`, for the search of P5) and by the meta card of one ISRC. The cards, the lists of splits and participations, the track money, the document uses and the sublabel answers carry none; `release().coverUrl` reads only the cover.
- **The release metadata** (`release-meta.ts`, D-265, D-266): the five methods mirror `track-meta.ts`; the read takes no viewer (open to all, the owner's choice), the writes check `scopeOf(viewer).assertUpc(upc)` (the UPC rule: own files incl. album lines, own registry row, or nobody's). Navigation, not money (`boundaries.test.ts`).
- **The release directory** (`releases-directory.ts`, D-270): `releasesOf(upcs, viewer)` = `ReleaseEntry` by UPC (tracks of the viewer's files and catalog rows, pseudonyms, report title / artist of its own files, registry rows of its labels) and the pseudonyms; another book's UPC is absent unless it has a release meta (open to all); `viewerScope.upcFilter(upcs)` is the UPC rule for a list. Navigation, not money (`boundaries.test.ts`).
- **The zero-erp splits (D-303, development):** with `ZERO_SPLITS_FILE` (`.env`) `modules.ts` opens the splits module with `zeroSplitsWrap` (`zero-splits-source.ts`): the ISRCs of the download answer the versions of zero-erp (people by `links.zero_participant`, D-302; the approved document «Сплиты из zero-erp»), writes on them `409 splits_from_zero`; a participation of the module hides the zero row of a pseudonym only in the versions it is in force for (D-319); the buyout list of D-320 (`ZERO_BUYOUTS_FILE`) is gone (B8, D-334): a buyout is the registry read by the layer; everything else is the module. Every reader, `calculate()` included, sees it; the layers are untouched. Tests set the variable empty (`tests/setup.ts`).
- **The source of a song (D-313, `pubv2-song-source.ts`):** `songSourceOf` is the one rule of whose a song of publishing v2 is at a report date: buyout → manual song split → the song's own owner → for a registrar (`links.songwriter_owner.registrar`) the track (exactly one ISRC: each artist row of the master split at the report date gets its percent of the whole line plus its part of the MC rows, a bought-out seller nothing, the rest the label's, D-385; a song with a track is always `track`, with `empty` naming why nobody receives, D-387) else the label (no ISRC or several: the holder at 0 %) → the author's link. `publishing-source.ts`, the preview (`pubv2-preview.ts`) and, from stage 2, the screens read it; never branch on the source anywhere else. An author's line lands on the owner's one pseudonym on the song's ISRCs (D-280), else on `songwriter_owner.artist_id`.
- **Setting the source of a song (D-317):** `setPubV2SongSource` (`pubv2-links.ts`) is the one write the screen uses: track | manual | buyout | default in one transaction (a track clears the stored splits and the own owner; default clears them and, for a registrar's song, the track). `setPubV2SongIsrcs`, `setPubV2SongOwner`, `setPubV2SongSplit` stay for the loaders.
- **The preview of a B17 file (D-312, `pubv2-preview.ts`):** `previewPubV2File` = the module's `preview()` (the summary and the matching of its rows, nothing written) plus the owners by the order of `publishing-source.ts` (the song's own owner, a song split with rows in force at the quarter, the songwriter's link), in one `db.snapshot()`, no calculation. If that order changes in `publishing-source.ts`, change `owned()` here too.
- **The buyout of the master is a layer (D-321…D-323, section C of `docs/идеи/выкупы/SPEC.md`; the overlay of the splits is gone).** The splits are read as signed everywhere (one `modules.splits`, through `zeroSplitsWrap` when configured; no `splitsRaw`, no piece ids). `calculate()` reads `buyouts.activeItems()` (the `Modules.buyouts` shape, no import of the module) and the documents of their deals in its one snapshot and gives the layers the pure `ctx.buyoutsAt(isrc, date)` (`layers/buyout.ts` `buyoutIndex`: an item acts when its deal has no document or one that confirms as a split document does — `buyoutDocumentConfirms` —, from the first day of the month of `start_date`, `buyoutBound`). The layer `buyout` runs after the carves: per seller (merges resolved by `artistIndex`), the signed share Σ of its rows in `ctx.splitAt`, `boughtOfShare` (whole → the share; parts add up, capped at the share); the seller's `row` allocations after the carves: whole → they leave the unit and their Σ goes to the label share; part → `q(Σ × bought / signed)` once (`takeBought`), off the rows pro rata (`distributeCapped`), the rest stays. The moved money takes the label share's category (ours or its C reason); the top, participations and what the carves took from the seller are untouched. No acting item → the very state of the carves. `ads.ts` (C3): the parts follow the signed split; a seller with an acting item at the month of the expense is not charged `takeBought(part, signed, bought)` of its part, which falls to the unrecovered part (the label's); a pre-allocated expense is unchanged. The screens (`buyouts-api.ts` `buyoutMarks`): a seller's row of a version reaching an item's bound gets the `buyout` mark (`signedPercent` = the stored share) and `percent` = the effective share by the same `boughtOfShare` (display only: the version is not cut, the mark carries the date); forms post the signed share. Publishing reads the signed splits (the owner's answer 7, D-326). `modules.buyoutItems` (an option of `openModules`) replaces `activeItems()` of the module with items given as data (the dry run of `scripts/buyouts/migrate.ts`): the money and the marks read them. `ownerReach` is unchanged: a buyout only takes money off a seller (`tests/scope.test.ts`).
- **The closing of a buyout deal (D-335):** `buyout-closing.ts` (`getBuyoutClosing`, `setBuyoutClosing`, and the wrappers `cancelBuyout` / `updateBuyout` spread after `buyoutsApi` in `index.ts`): one `adjustment` per seller and book with `externalRef = BUYOUT_CLOSING + dealId`, written through `payoutsApi.createOperation`; the recommendation is one scoped `calculate()` over the deal's ISRCs with its own items left out. No layer, `balance.ts` or `calculate()` change.
- **Advertising (D-340…D-343, `docs/идеи/реклама_рекуп/SPEC.md`).** An expense is a fact (ISRC, month, amount, payer); `ads.ts` `allocateAd` gives each pseudonym of the split of the month its part (MC, label and zero-share rows outside, a bought part never charged) and charges `pct(part − bought, percent)` with the percent of its no-recoup rule (`ctx.termAt`, `recoupTermIndex` over `Modules.adTerms.activeTerms()` read in the one snapshot of `calculate()`), 100 without one. `ad-bearer.ts` (pure, reports only) splits the unrecovered part into pieces with a bearer for the sublabel report and the expense card; the money, the balance, the gate and the payroll never import it (`boundaries.test.ts`). The API methods live in `ads-api.ts`; a preview of expenses or rules is two scoped calculations over the draft ISRCs with `modules.ads.list` / `modules.adTerms.activeTerms` replaced, the way `buyout-closing.ts` replaces the buyout items.

- **Since D-362…D-365 a payout is always of one pseudonym:** `gateOf(b, area, adm)` without a pseudonym is only a summary of the legal side (the owner's page, the total row of the payroll); what pays is `gateOf(…, artistId)`. An answer «pay» is read per pseudonym (`answersOfArtist`); the payee, the threshold, `hadPayout` and the blocking unproved payout stay on the owner. `ownerPayables` items carry `artists[]` and `unnamedPosition`; the payroll's pseudonym rows carry their own gate.
