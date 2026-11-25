# Этап 1. Контракт ядра расчёта

Дата: 2026-11-24. Коммиты: ERP `28a0d66`, zero-erp `82bf249` (`freeze.md`).
Все ссылки `файл:строка` — на эти коммиты. Пути ERP даны от `packages/backend/`, если не сказано иначе.
Решения этого этапа: `journal/I-001…I-017`.

Коротко:
- Слои, `balance.ts`, `payout-gate.ts`, `ads.ts`, `as-of.ts`, `reconcile()` уже чистые. В них нет ни `await`, ни `Db`.
- Мешают три вещи: типы слоёв объявлены в модулях; `CReason` и `PayoutGate` живут в файле с zod 4; `calculate()` сам читает хранилище.
- Правила, которые решают деньги, есть и вне фасада: индекс сплитов, индекс лейблов, индекс ников, подтверждение владельца. Их надо перенести в ядро, иначе адаптер zero-erp перепишет их по-своему (I-003).
- Вход ядра — простые строки без функций. Его можно сохранить в JSON и сравнить.
- Идентификаторы участвуют в разрешении ничьих. Адаптер обязан отдавать те же id, что ERP (I-007).

## 1. Граница

### 1.1 Таблица по файлам

Классы: **А** — переносится байт в байт (меняются только пути импортов); **Б** — чистое после выделения; **В** — остаётся в ERP.

| Файл | Класс | Что именно |
|---|---|---|
| `src/facade/layers/exact.ts` | А | весь |
| `src/facade/layers/allocation.ts` | А | весь |
| `src/facade/layers/label-of-record.ts`, `perimeter.ts`, `off-the-top.ts`, `split.ts`, `carve.ts`, `categorise.ts` | А | все |
| `src/facade/layers/writer-parts.ts`, `author-share.ts`, `publishing-categorise.ts` | А | все |
| `src/facade/layers/index.ts` | А | `MASTER_LAYERS`, `PUBLISHING_LAYERS`, `allocateUnit`, `allocateLine` |
| `src/facade/layers/recoup.ts` | А | весь; типы `IncomeItem`, `Position`, `RecoupResult` переезжают вместе с ним (I-004) |
| `src/facade/layers/types.ts` | А | весь; три типа модулей объявляются в ядре (I-004), `CReason` — из ядра (I-005) |
| `src/facade/period.ts` | А | весь |
| `src/facade/queue.ts` | Б | `cItems` и `CItem` (строки 10–68) — в ядро: их читает `reconcile()`. Группировка очереди (строки 70–конец) остаётся |
| `src/facade/calculation.ts` | Б | см. 1.2 |
| `src/facade/ads.ts` | А | весь; типы `AdExpense`, `AdScope`, `Scope`, `Position` — из ядра |
| `src/facade/balance.ts` | А | весь (1 355 строк, ни одного `await`); тип `OperationView` сужается до полей, которые читаются (§2.5) |
| `src/facade/payout-gate.ts` | А | весь; тип `PayoutGate` — из ядра (I-005) |
| `src/facade/as-of.ts` | А | весь; `CutView` сужается до пяти полей |
| `src/facade/admission.ts` | Б | в ядро: `AdmissionRows`, `contractThresholds` (29–45), `admissionOf` (48–71). Остаются: `admissionIndex` (74–89, три чтения `settlements.*`), `admissionApi` (91–181) |
| `src/facade/context.ts` | Б | в ядро: `PayoutArea` (25), `artistPositionIn` (363–367), `gateOf` (374–415) с порогом параметром вместо `config.payoutThresholdCents` (347, 412). Остальное остаётся |
| `src/facade/publishing-source.ts` | Б | в ядро: тело `snapshotForCalculation` после чтений (строки 91–219) как `buildPublishingSnapshot(rows)`; типы строк 13–44, `SONG_WRITER_PREFIX`. Остаются: `StatementView`, `statementOf`, `listStatements`, `activeStatements`, `termsOf`, `listWriters`, `reassignOwner` (221–258) |
| `src/facade/pubv2-song-artist.ts`, `pubv2-isrc-terms.ts` | А | все (их зовёт раскладка паблишинга) |
| `src/facade/owner-scope.ts` | Б | в ядро: `reachOf` как чистая функция над строками сплитов, участий, рекламы и индексом ников. Четыре обёртки с чтениями остаются (I-010) |
| `src/facade/scope.ts` | В | `scoped()` подменяет методы сервисов; в контракте это фильтр портов (§3) |
| `src/facade/label-scope.ts` | В | `labelBook`, `labelIsrcs`, `labelVisibility` читают хранилище (строки 20–21, 35, 59–89). В ядро только `underLabel` (29) |
| `src/facade/money.ts` | В | `masterRows` — оркестровка поверх `calcScoped` (строки 64–89) и `aggregates.ts` |
| `src/shared/money.ts` | А | весь, кроме зависимости от `ValidationError` (I-006) |
| `src/shared/dates.ts` | Б | в ядро: `Month`, `IsoDate`, `monthStart`, `monthOf`, `quarterEndMonth`, `inMonthRange`. Остаются `assert*`, `nowIso`, `todayIso`, `normalizeTimestamp` |
| `packages/shared/src/operation-kinds.ts` | А | весь (не зависит от zod; импорт типа `DocumentKind`) |
| `packages/shared/src/document-kinds.ts` | А | весь |
| `packages/shared/src/reasons.ts` | Б | `REASON_LABELS` остаётся; список `C_REASONS` приходит в ядро из `api-responses.ts:186–198` (I-005) |
| `packages/shared/src/api-responses.ts` | В | zod 4; из него берутся только два списка значений |

Чистые правила в модулях, которые переезжают в ядро (I-003):

| Откуда | Что | Зачем ядру |
|---|---|---|
| `src/modules/splits/service.ts:29` | `FUNDED_ORDER` | порядок участий |
| `src/modules/splits/service.ts:123–124` | `covers` (`valid_to` исключающий, D-025) | выбор версии |
| `src/modules/splits/service.ts:588–658` | индекс: `at`, `participationsAt`, `documentIds` (без чтения 581–587) | `LayerContext.splitAt`, `participationsAt` |
| `src/modules/labels/service.ts:33–34` | `normalizeLabelString` (NFKC, нижний регистр, пробелы) | алиас → лейбл |
| `src/modules/labels/service.ts:129–145` | индекс: `labelOf`, `labelName`, `ownLabels` | слой `label-of-record` |
| `src/modules/owners/service.ts:112–118` | `documentStatus` | категория B/C |
| `src/modules/owners/service.ts:149–173` | `computeConfirmedOwners`, `approvedContractLabel` | `confirmedOwners`, `confirmedOwnersUnder` |
| `src/modules/owners/service.ts:200–208` | `resolve` (цепочка слияний, предел 50) | ник и владелец после слияний |
| `src/modules/owners/service.ts:666–681` | сборка `artistIndex` (без поля `status`) | получатель начисления |

### 1.2 `calculation.ts` по частям

| Строки | Что | Класс |
|---|---|---|
| 1–10 | импорты типов шести модулей, `Db`, `timing` | уходят |
| 44–87 | `UnitResult`, `PublishingResult` | А |
| 89–111 | `Calculation` | А; `artistIndex` (94) и `believeFiles` (92) получают собственные типы |
| 120–130 | `Modules` | В |
| 143 | `m.sources.snapshot()` | порт `units` |
| 157–197 | `m.db.snapshot(...)` с одиннадцатью чтениями (строки 158, 159, 160, 163, 167, 168, 169, 172, 181, 182, 183) | порты (§3) |
| 199–214 | `documentStatus`, `documentKind`, `LayerContext` | Б |
| 217–251 | цикл `allocateUnit`, сборка `UnitResult` | Б; `setImmediate` (221–222) остаётся в обёртке ERP (I-002) |
| 254–294 | контекст паблишинга, `allocateLine`, `PublishingResult` | Б |
| 300–345 | реклама: `labelStringOf`, `bookOf`, `allocateAd` | Б |
| 347–360, 364–374 | сборка `Calculation`, `confirmedUnder` | Б |
| 403–497 | `reconcile()` | А |

### 1.3 Всё, что мешает вынести ядро

Импорты модулей в коде будущего ядра. Все — только типы (`import type`), значений нет:

| Файл:строка | Импорт |
|---|---|
| `src/facade/layers/types.ts:4` | `LabelOfRecord` из `modules/labels` |
| `src/facade/layers/types.ts:5` | `ParticipationAtDate`, `SplitAtDate` из `modules/splits` |
| `src/facade/layers/carve.ts:2` | `ParticipationAtDate` из `modules/splits` |
| `src/facade/layers/recoup.ts:2` | `IncomeItem`, `Position`, `RecoupResult` из `modules/settlements` |
| `src/facade/ads.ts:3` | `AdExpense`, `AdScope` из `modules/ads` |
| `src/facade/ads.ts:4` | `Position`, `Scope` из `modules/settlements` |
| `src/facade/balance.ts:4` | `IncomeItem`, `OperationView`, `Position` из `modules/settlements` |
| `src/facade/as-of.ts:2` | `CutView`, `OperationView` из `modules/settlements` |
| `src/facade/admission.ts:3` | восемь типов из `modules/settlements` (ядру нужны `HoldView`, `PayeeView`, `PayoutAnswerView`, `OperationView`) |
| `src/facade/calculation.ts:3–8` | `OwnersService`, `LabelsService`, `SplitsService`, `ActiveFile`, `SourcesService`, `AdExpense`, `AdsService` |
| `src/facade/publishing-source.ts:4–6, 10` | `LinksService`, `OwnersService`, `SplitsService`, `PubV2Service` |
| `src/facade/pubv2-isrc-terms.ts:2` | `PublishingTermRow` из `modules/links` |
| `src/facade/owner-scope.ts:1` | `Modules` из `./calculation` |

Импорты пакета с zod:

| Файл:строка | Импорт |
|---|---|
| `src/facade/layers/types.ts:1` | `CReason` из `@erp/shared/api-responses` |
| `src/facade/payout-gate.ts:1` | `PayoutGate` из `@erp/shared/api-responses` |

`Db` и асинхронные чтения:

| Файл:строка | Вызов |
|---|---|
| `src/facade/calculation.ts:9, 122` | `Db` в `Modules` |
| `src/facade/calculation.ts:143` | `await m.sources.snapshot()` |
| `src/facade/calculation.ts:157` | `await m.db.snapshot(async () => …)` |
| `src/facade/calculation.ts:158` | `m.owners.artistIndex()` |
| `src/facade/calculation.ts:159` | `m.owners.confirmedOwnerIds()` |
| `src/facade/calculation.ts:160` | `m.owners.confirmedContracts()` |
| `src/facade/calculation.ts:163` | `m.owners.listOwners()` |
| `src/facade/calculation.ts:167` | `m.owners.knownPairs()` |
| `src/facade/calculation.ts:168` | `m.splits.index()` |
| `src/facade/calculation.ts:169` | `m.labels.index()` |
| `src/facade/calculation.ts:172` | `m.publishing.snapshotForCalculation()` |
| `src/facade/calculation.ts:181` | `m.owners.documentInfo(docIds)` |
| `src/facade/calculation.ts:182` | `m.owners.ownerResolver()` |
| `src/facade/calculation.ts:183` | `m.ads.list({ active: true })` |
| `src/facade/calculation.ts:221–222` | `await new Promise(setImmediate)` каждые 50 000 единиц |
| `src/facade/publishing-source.ts:1, 88, 90` | `Db`, `db.snapshot` |
| `src/facade/publishing-source.ts:91, 92, 103, 104, 107, 109, 111, 114, 115, 128, 154, 156` | двенадцать чтений `links`, `pubv2`, `owners`, `splits` |
| `src/facade/owner-scope.ts:21, 34, 45, 57, 58, 61` | `owners.artistIndex`, `splits.listSplits`, `splits.listParticipations`, `ads.list` |
| `src/facade/context.ts:245–271` | чтения баланса: владелец, операции, получатель, холды, ответы, договоры |
| `src/facade/context.ts:138–142` | `settlements.allOperations()` → id документов операций, второй аргумент `calculate()` (I-016) |

Окружение процесса в коде будущего ядра:

| Файл:строка | Что |
|---|---|
| `src/shared/timing.ts:1` | `node:async_hooks`; `timed*` зовётся в `calculation.ts:143–300`. В ядро не идёт |
| `src/shared/money.ts:5–10` | настройка общего конструктора `Decimal` и замена `toJSON` (I-006) |
| `src/main.ts:14` | `PAYOUT_THRESHOLD_CENTS`, по умолчанию 5000; в ядро приходит параметром |
| 14 строк с `localeCompare` (18 вызовов), считая порядок участий `src/modules/splits/service.ts:627–628` | порядок зависит от ICU процесса (I-008); для UUID в нижнем регистре и дат совпадение с порядком по кодам проверено запуском (аудит I-008) |

Часов и случайности в ядре нет: `Date` встречается только в `src/facade/admission.ts:158` (запись холда, остаётся в ERP).

## 2. Контракт TypeScript

Типы ниже — существующие типы ERP с указанием места. Новые только четыре: `CalculationInput`, `BalanceInput`, `GateConfig`, `CalculationResult`. Деньги во входе — пико-USD `bigint`, центы `number`, проценты — точные десятичные строки.

### 2.1 `CalculationInput`

```ts
/** Всё, что calculate() читает в sources.snapshot() и db.snapshot() (calculation.ts:143–197). Только данные. */
export interface CalculationInput {
  units: SourceUnit[];
  believeFiles: ActiveFile[];
  labels: LabelRow[];
  labelAliases: LabelAliasRow[];
  artists: ArtistRow[];
  owners: OwnerRow[];
  documents: DocumentRow[];
  contracts: ContractRow[];
  knownPairs: { isrc: string; upc: string }[];
  splits: SplitRow[];
  splitShares: SplitShareRow[];
  participations: ParticipationRow[];
  publishing: PublishingSnapshot;
  ads: AdExpense[];
}
```

| Поле | Тип (место в ERP) | Источник ERP |
|---|---|---|
| `units[]` | `SourceUnit` (`modules/sources/service.ts:12–25`) | `sources.snapshot()` (`service.ts:189`): файлы `public.source_files` со статусом `loaded`, строки ClickHouse `believe.units` c `file_id IN (…)` |
| `units[].account` | `string` | `source_files.account` файла строки |
| `units[].isrc`, `upc`, `reportingMonth`, `salesMonth`, `labelName` | `string` | `believe.units.isrc`, `upc`, `reporting_month`, `sales_month`, `label_name`; порядок `ORDER BY isrc, upc, reporting_month, sales_month, label_name, file_id` (`columnar.ts:295`) |
| `units[].labelId` | `string \| null` | `source_files.label_id` (книга, D-169) |
| `units[].netPico` | `bigint` | сумма `net_revenue` текстом → `parsePico` (`service.ts:218`) |
| `believeFiles[]` | `ActiveFile { id, sha256, reportingMonth, fileName }` (`service.ts:55–60`) | `public.source_files`, статус `loaded` |
| `labels[]` | `{ id: string; name: string }` | `labels.labels.id`, `name`; порядок по имени (`labels/service.ts:128, 139`) |
| `labelAliases[]` | `{ aliasNorm: string; labelId: string }` | `labels.label_aliases.alias_norm`, `label_id` |
| `artists[]` | `{ id; pseudonym; ownerId: string \| null; mergedInto: string \| null }` | `owners.artists.id`, `pseudonym`, `owner_id`, `merged_into` |
| `owners[]` | `{ id; kind: 'label' \| 'person'; mergedInto: string \| null }` | `owners.owners.id`, `kind`, `merged_into` (`owners/schema.ts:15`) |
| `documents[]` | `{ id; kind: DocumentKind; fileRef: string \| null; requiresApproval: boolean; approvedAt: string \| null; labelId: string \| null }` | `owners.documents`: `kind`, `file_ref`, `requires_approval`, `approved_at`, `label_id`. Нужны документы сплитов, строк, участий, условий паблишинга, договоров и операций (I-016) |
| `contracts[]` | `{ id; ownerId; documentId; payoutThresholdCents: number \| null }` | `owners.contracts.owner_id`, `document_id`, `payout_threshold_cents` |
| `knownPairs[]` | `{ isrc; upc }` | `owners.tracks` с непустыми `isrc` и `upc` (`owners/repository.ts:320–328`) |
| `splits[]` | `{ id; isrc; validFrom: IsoDate; validTo: IsoDate \| null; documentId: string \| null }` | `splits.splits`; порядок `isrc, valid_from` (`splits/repository.ts:50`) |
| `splitShares[]` | `{ splitId; artistId; percent: string; documentId: string \| null; isMc: boolean }` | `splits.split_shares`; `percent` — `numeric(9,6)` текстом |
| `participations[]` | `{ id; isrc; artistId; percent: string; base: 'net' \| 'bucket'; fundedFrom: FundedFrom; fromArtistId: string \| null; validFrom; validTo: IsoDate \| null; documentId: string \| null }` | `splits.participations`; порядок `isrc, valid_from, id` (`splits/repository.ts:102`) |
| `publishing` | `PublishingSnapshot` (§2.2) | `publishing.snapshotForCalculation()` (`publishing-source.ts:89`) |
| `ads[]` | `AdExpense` (`modules/ads/service.ts:13–37`); ядро читает `id, isrc, month, amountCents, recoveryPercent, scope, artistId, labelId, bearerSublabelId` | `ads.expenses`, только `active` (`calculation.ts:183`) |

Правила входа (их проверяет адаптер при чтении):
- даты `validFrom`, `validTo` — первые дни месяцев (M52); `validTo` исключающий (D-025);
- у одного ISRC версии сплита не пересекаются;
- ник на ISRC и дате — либо строка, либо участие (D-126);
- `percent` строки: 0…100, до 6 знаков (`splits/service.ts:96–102`); сумма строк ≤ 100;
- `aliasNorm` уже нормализован той же функцией `normalizeLabelString`;
- `isrc` в верхнем регистре без дефисов; единица без ISRC имеет `isrc === ''`;
- id — те же строки, что в ERP (I-007).

### 2.2 Паблишинг: до и после раскладки

`calculate()` получает уже разложенные строки. Раскладка (D-192, D-279, D-280, D-287) — код ядра, у неё свой вход.

```ts
/** Выход раскладки, вход calculate() (publishing-source.ts:13–44, 67). */
export interface PublishingSnapshot {
  writers: PublishingWriterRow[];   // { writerNorm, displayName, ownerId: string | null, resolution, role }
  terms: PublishingTermRow[];       // { id, ownerId, percent, validFrom, validTo, documentId, operationType, createdAt }
  lines: PublishingLineRow[];       // { period, writerNorm, writerName, workTitle, operationType, labelId, payablePico: bigint, artistId }
}

/** Вход раскладки: то, что snapshotForCalculation читает в строках 91–156. */
export interface PublishingRows {
  songwriters: { id: string; name: string }[];
  songwriterOwners: { songwriterId: string; ownerId: string }[];
  songOwners: { songId: string; ownerId: string }[];
  songIsrcs: { songId: string; isrc: string }[];
  ownerTerms: LinksTermRow[];
  isrcTerms: LinksTermRow[];
  songSplits: { id: string; songId: string; validFrom: IsoDate; validTo: IsoDate | null; rows: { artistId: string; share: string }[] }[];
  accruals: { labelId: string | null; period: string; songwriterId: string; songwriter: string; songId: string; title: string; payablePico: bigint }[];
}
/** links.publishing_terms без отменённых (modules/links/schema.ts:69–85). */
export interface LinksTermRow {
  id: string; ownerId: string; percent: string; validFrom: IsoDate; validTo: IsoDate | null;
  documentId: string | null; isrc: string | null; createdAt: string;
}
export function buildPublishingSnapshot(
  rows: PublishingRows,
  ref: Pick<CalculationInput, 'artists' | 'owners' | 'splits' | 'splitShares' | 'participations'>,
  opts?: { lines?: boolean },
): PublishingSnapshot;
```

| Поле | Источник ERP |
|---|---|
| `songwriters` | `pubv2.songwriters.id`, `name` (`pubv2.listSongwriters`, `publishing-source.ts:92`) |
| `songwriterOwners` | `links.songwriter_owner` (`links.songwriterOwners`, строка 91) |
| `songOwners` | `links.song_owner` (строка 128, D-279) |
| `songIsrcs` | `links.song_isrc` (строка 109, D-184) |
| `ownerTerms`, `isrcTerms` | `links.publishing_terms`: без `isrc` и с `isrc`, не отменённые; порядок «старые первыми» (строки 103–104; порядок значим: `pubv2-isrc-terms.ts:40`) |
| `songSplits` | `links.song_splits` + `song_split_rows`; порядок `song_id, valid_from` (`links/repository.ts:121`); `share` — `numeric(9,6)` |
| `accruals` | `pubv2.accruals` по файлам `loaded`, сумма `payable_pico` по `(label, period, songwriter, song)`; порядок `period, songwriter_id, title` (`pubv2/repository.ts:107–118`) |
| `ref` | те же строки, что в `CalculationInput` (ники ISRC для D-280: строки 111–115) |

### 2.3 `CalculationResult`

`Calculation` (`calculation.ts:89–111`) остаётся рабочим объектом ядра: в нём есть функции и `Map`. Для сравнения и хранения из него берётся проекция без функций (I-017).

```ts
export interface Calculation {                       // как есть, calculation.ts:89–111
  units: UnitResult[];                               // calculation.ts:44–69
  believeFiles: ActiveFile[];
  publishing: PublishingResult[];                    // calculation.ts:71–87
  artistIndex: Map<string, ArtistInfo>;              // layers/types.ts:81–85
  confirmedOwners: Set<string>;
  confirmedOwnersUnder: (labelId: string) => Set<string>;
  documentStatus: DocumentStatusOf;                  // layers/types.ts:87–89
  documentKind: (id: string | null | undefined) => string | undefined;
  labelName: (id: string) => string | undefined;
  ownLabels: { id: string; name: string }[];
  ads: AdResult[];                                   // ads.ts:24–47
  adPositions: Map<string, AdPosition[]>;            // ads.ts:142–147
}

/** Проекция для сравнения байт в байт и для фикстур. */
export interface CalculationResult {
  units: UnitResult[];
  publishing: PublishingResult[];
  ads: AdResult[];
  adPositions: Record<string, AdPosition[]>;
  believeFiles: ActiveFile[];
  reconciliation: Reconciliation[];                  // calculation.ts:378–400, reconcile(calc)
}

export interface CalculateOptions {                  // calculation.ts:113–118
  layers?: readonly NamedLayer[];
  traceIsrc?: string;
}
export function prepare(input: CalculationInput, opts?: CalculateOptions): Prepared;
export function unitResult(p: Prepared, u: SourceUnit): UnitResult;
export function finish(p: Prepared, units: UnitResult[]): Calculation;
export function computeCalculation(input: CalculationInput, opts?: CalculateOptions): Calculation;
export function resultOf(calc: Calculation): CalculationResult;
export function reconcile(calc: Calculation, f?: PeriodFilter): Reconciliation[];
```

| Поле результата | Откуда берётся |
|---|---|
| `UnitResult.account … net` | единица входа; `net = picoToDecimal(netPico)` (`calculation.ts:231`) |
| `UnitResult.status`, `ourLabelId`, `ourLabelName`, `labelShare`, `labelShareCategory`, `allocations`, `shortfalls` | состояние после слоёв (`calculation.ts:236–247`) |
| `UnitResult.bookLabelId`, `bookLabelName` | `units[].labelId` и имя лейбла; слои этого не видят (`calculation.ts:241–242`) |
| `UnitResult.ours` | `labelShare`, если категория `ours`, иначе 0 (`calculation.ts:245`) |
| `UnitResult.layers` | только при `traceIsrc` (`calculation.ts:248`) |
| `Allocation` | `layers/types.ts:31–46`: `artistId`, `ownerId`, `layer`, `kind`, `ruleId`, `documentId`, `percent`, `amount`, `category`, `reason`, `assumption` |
| `PublishingResult` | часть строки после слоёв паблишинга плюс `labelId`, `artistId` строки (`calculation.ts:278–292`) |
| `AdResult`, `AdPosition` | `allocateAd` и `adPositionsByOwner` (`ads.ts:66–176`) |
| `Reconciliation` | `reconcile()`: `A_received`, `B_notOurs`, `C_waiting`, `C_breakdown`, `ourShare`, `ourShareByLabel`, `ourShareNoSplit`, `discrepancy`, `byLabel` |

### 2.4 `Balance`

Типы переносятся как есть из `balance.ts`:

```ts
export function ownerBalance(
  calc: Calculation, ownerId: string, ops: OperationView[], f: PeriodFilter,
  index?: { units?: UnitResult[]; publishing?: PublishingResult[] },
  view?: BalanceView,
  onConsumed?: (position: Position, item: IncomeItem, amount: Decimal) => void,
): OwnerBalance;                                     // balance.ts:502–518
export function artistBalance(
  calc: Calculation, artistId: string, ops: OperationView[], f: PeriodFilter,
  index?: { units?: UnitResult[]; owner?: { units?: UnitResult[]; publishing?: PublishingResult[] } },
  view?: BalanceView,
): ArtistMoney;                                      // balance.ts:1196–1206
export function ownerIndex(calc: Calculation): Map<string, { units: UnitResult[]; publishing: PublishingResult[] }>;
export function artistUnitIndex(calc: Calculation): Map<string, UnitResult[]>;
export function classifyOperation(o: OperationView, documentStatus: DocumentStatusOf): { counted: boolean; why?: string };
export function splitCents(total: number, weights: Record<string, number>): Record<string, number>;
export const OWNER_POSITION = '';
```

| Тип | Место | Главное |
|---|---|---|
| `OwnerBalance` | `balance.ts:159–242` | `confirmed`, `confirmedAny`, `label`, `period`, `total`, `byLabel`, `artists`, `publishing`, `positions`, `ads`, `pendingOperations`, `blockingPayouts`, `publishingRecouped` |
| `OwnerBalance.total` | `balance.ts:192–216` | `earned, waiting, recouped, adsCharged, paid, returns, credits, buyouts, forgiven, writtenOff, adjustments, payable, payableShown, payableNegative, ownerPosition, byArea` |
| `LabelBook` | `balance.ts:121–152` | те же поля по книге |
| `AreaBook`, `Area` | `balance.ts:96–113` | области `master`, `publishing` |
| `ArtistBalance` | `balance.ts:36–58` | `position`, `positionNegative`, `byLabel[].position`, `positionByArea` |
| `ArtistLabelBook` | `balance.ts:21–34` | |
| `ArtistMoney` | `balance.ts:1131–1186` | баланс ника: `total.position`, `settlement`, `ownerGate`, `paidByYear` |
| `PositionParts` | `balance.ts:357` | части позиции ника (D-290) |
| `PositionView`, `AdChargeView`, `PeriodMonth`, `BalanceView` | `balance.ts:60–90, 409–415, 155–157` | |

Формулы (`balance.ts:337–338, 355, 887`):
- `payable = earned − recouped − paid − adsCharged + returns + credits + adjustments − writtenOff`;
- `position = payable ника + shared`;
- `payableShown = Σ положительных позиций` ников и собственной позиции владельца (`balance.ts:887`).

### 2.5 `BalanceInput`

```ts
/** Что баланс читает сверх calculate(): context.ts:258–272 и cuts. */
export interface BalanceInput {
  operations: OperationView[];
  admission: AdmissionRows;
  admissionActive: boolean;
  contracts: ApprovedContract[];
  cuts?: CutView[];
}
export interface AdmissionRows {                     // admission.ts:14–18
  payee: PayeeView | null;
  holds: HoldView[];
  answers: PayoutAnswerView[];
}
export interface ApprovedContract {                  // аргумент contractThresholds, admission.ts:30
  ownerId: string; labelId: string | null; approvedAt: string | null; documentId: string; payoutThresholdCents: number | null;
}
```

| Поле | Что читает ядро | Источник ERP |
|---|---|---|
| `operations[]` | `OperationView` (`modules/settlements/service.ts:22–59`). Читаются: `id, kind, direction, amountCents, artistId, date, scope, documentId, paymentProofId, operationRef, deferred, migration, active, labelId, area, allocation, cutId` | `settlements.operations` владельца (`context.ts:263`): `kind`, `direction`, `amount_cents`, `artist_id`, `date`, `scope` (json), `document_id`, `payment_proof_id`, `operation_ref`, `deferred`, `migration`, `deactivated_at` → `active`, `label_id`, `area`, `allocation` (json), `cut_id` |
| `operations[].scope` | `Scope { kind: ScopeKind; isrcs?; excludeIsrcs? }` (`recoup-types.ts:13–18`) | `settlements.operations.scope` |
| `admission.payee` | наличие активной строки | `settlements.payees`, `active` (`context.ts:266`) |
| `admission.holds[]` | `status, blocks, labelId, artistId` (`admission.ts:60–67`) | `settlements.holds`, `status = 'active'` (`context.ts:267`) |
| `admission.answers[]` | `active, labelId, dueCents` (`admission.ts:69`) | `settlements.payout_answers`, `active` (`context.ts:268`) |
| `admissionActive` | в организации есть хоть одна строка получателя | `settlements.payees`, любой владелец (`context.ts:270`) |
| `contracts[]` | порог договора под лейблом | `owners.approvedContracts()` (`owners/service.ts:1003`): `owners.contracts` + `owners.documents.label_id`, `approved_at` |
| `cuts[]` | `id, cutDate, masterTo, publishingTo, adsTo` (`as-of.ts:69–73`) | `settlements.cuts` лейбла (D-198) |

Срезы входа делаются чистыми функциями ядра: `cutCalculation`, `cutOperations`, `cutFilter`, `cutCalculationBy`, `cutOperationsBy`, `cutBoundsOf` (`as-of.ts`). `calculate()` о дате не знает.

### 2.6 `GateResult`

```ts
export const PAYOUT_GATE_REASONS = [
  'owner_not_confirmed', 'no_contract_for_label', 'nothing_to_pay', 'below_threshold',
  'hold', 'payout_blocked', 'no_payee', 'needs_answer',
] as const;                                          // packages/shared/src/api-responses.ts:1276
export interface GateResult {                        // = PayoutGate, api-responses.ts:1273–1286
  allowed: boolean;
  reason: (typeof PAYOUT_GATE_REASONS)[number] | null;
  amountCents: number;
}
export interface Admission {                         // payout-gate.ts:10–23
  active: boolean;
  thresholdCents: number | null;
  hasPayee: boolean;
  held: boolean;
  heldArtistIds?: string[];
  hadPayout: boolean;
  answeredCents: number[];
}
export interface GateConfig {
  /** PAYOUT_THRESHOLD_CENTS, main.ts:14; по умолчанию 5000. */
  defaultThresholdCents: number;
}
export type PayoutArea = 'master' | 'publishing' | 'all';   // context.ts:25

export function payoutGate(input: {                  // payout-gate.ts:32–58, как есть
  confirmed: boolean; confirmedAny?: boolean; blocking: string[];
  payableCents: number; thresholdCents: number; admission?: Admission;
}): GateResult;
export function admissionOf(rows: AdmissionRows | undefined, o: {
  active: boolean; thresholdCents: number | null; labelId: string | undefined;
  operations: Pick<OperationView, 'kind' | 'active' | 'labelId'>[]; canon?: (artistId: string) => string;
}): Admission;                                       // admission.ts:48–71
export function contractThresholds(contracts: ApprovedContract[], labelId: string | undefined): Map<string, number | null>;
export function gateOf(
  b: Pick<OwnerBalance, 'confirmed' | 'confirmedAny' | 'blockingPayouts' | 'total' | 'artists'>,
  cfg: GateConfig, area?: PayoutArea, admission?: Admission, pseudonym?: string,
): GateResult;                                       // context.ts:374–415
```

Порядок проверок (`payout-gate.ts:49–57`): договор вообще → договор под лейблом → нечего платить → порог → холд → выплата без подтверждения → нет получателя → нужен ответ. Гейт ника (D-291) — те же проверки на `floorToCents(money.total.position)` (`context.ts:342–349`).

## 3. Порты

Один порт — один вид чтения. Все порты адаптер зовёт в одном согласованном снимке (D-012, D-121). Фильтр `isrcs` — область единиц (D-161): суженный вход даёт для попавших единиц тот же результат.

```ts
export interface UnitFilter {
  isrcs?: string[]; upcs?: string[]; accounts?: string[]; labelIds?: string[];
  from?: string; to?: string; basis?: 'report' | 'sales';
}
export interface CalculationPorts {
  /** Строки источника и файлы в силе. ERP: sources.snapshot (calculation.ts:143). */
  units(f?: UnitFilter): Promise<{ units: SourceUnit[]; files: ActiveFile[] }>;
  /** Лейблы и алиасы. ERP: labels.index (calculation.ts:169). */
  labels(): Promise<{ labels: LabelRow[]; aliases: LabelAliasRow[] }>;
  /** Ники и владельцы с цепочками слияний. ERP: owners.artistIndex, listOwners, ownerResolver (158, 163, 182). */
  parties(): Promise<{ artists: ArtistRow[]; owners: OwnerRow[] }>;
  /** Документы со статусом и договоры. ERP: owners.documentInfo, confirmedOwnerIds, confirmedContracts (159, 160, 181). */
  documents(): Promise<{ documents: DocumentRow[]; contracts: ContractRow[] }>;
  /** Пары ISRC + UPC каталога. ERP: owners.knownPairs (167). */
  knownPairs(f?: { isrcs?: string[] }): Promise<{ isrc: string; upc: string }[]>;
  /** Версии сплитов со строками и участия. ERP: splits.index (168). */
  splits(f?: { isrcs?: string[] }): Promise<{ splits: SplitRow[]; shares: SplitShareRow[]; participations: ParticipationRow[] }>;
  /** Строки паблишинга до раскладки. ERP: чтения publishing-source.ts:91–156. */
  publishing(o?: { lines?: boolean }): Promise<PublishingRows>;
  /** Активные рекламные расходы. ERP: ads.list({ active: true }) (183). */
  ads(): Promise<AdExpense[]>;
}
export interface BalancePorts {
  /** Операции владельца или все. ERP: settlements.listOperations / allOperations (context.ts:263, 139). */
  operations(f?: { ownerId?: string }): Promise<OperationView[]>;
  /** Получатель, холды, ответы «платить». ERP: settlements.listPayees, listHolds, listAnswers (context.ts:266–270). */
  admission(f?: { ownerId?: string }): Promise<{ active: boolean; byOwner: Map<string, AdmissionRows> }>;
  /** Утверждённые договоры с порогом. ERP: owners.approvedContracts (context.ts:271). */
  approvedContracts(): Promise<ApprovedContract[]>;
  /** Срезы лейбла. ERP: settlements.cuts. */
  cuts(labelId: string): Promise<CutView[]>;
}
export async function loadCalculationInput(p: CalculationPorts, f?: UnitFilter & { publishingLines?: false }): Promise<CalculationInput>;
```

`loadCalculationInput` живёт в ядре, но ничего не читает сам: он только зовёт порты и собирает `CalculationInput`.

## 4. Инварианты и тесты

| № | Инвариант | Где в коде | Тест |
|---|---|---|---|
| 1 | `A = B + C + наше` по источнику, аккаунту и месяцу; `discrepancy = 0` | `calculation.ts:480–481` | `tests/helpers/golden-case.ts:211–213` (`Case.verify`, каждый золотой случай); `tests/golden.test.ts:1477` (сломанный слой даёт расхождение) |
| 2 | Σ начислений + доля лейбла = net после каждого слоя | `layers/allocation.ts:44` | `tests/layers/exactness.test.ts:144, 266`; `golden-case.ts:230–234` |
| 3 | Не больше 12 знаков; остаток вычитанием; остаток распределения — крупнейшему (D-127) | `layers/exact.ts:7, 23–40` | `tests/layers/exactness.test.ts:144, 266` |
| 4 | Ни один остаток не меняет знак единицы (D-130) | `layers/exact.ts:72–86, 93–121` | `tests/layers/exactness.test.ts:162` |
| 5 | Порядок единиц и участий не меняет результат | `layers/carve.ts:169–176` | `tests/layers/exactness.test.ts:297` |
| 6 | C всегда с причиной из `C_REASONS`; C решает одно место | `queue.ts:21–68`, `calculation.ts:479` | `tests/layers/categorise.test.ts`; `tests/golden.test.ts` |
| 7 | Σ книг = итог по каждому полю; Σ областей = книга | `balance.ts:273–338` | `golden-case.ts:249–268` |
| 8 | `payable` = формула в каждой книге | `balance.ts:337–338` | `golden-case.ts:259–260` |
| 9 | Σ позиций ников + позиция владельца = `payable` книги (D-181) | `balance.ts:861–890` | `golden-case.ts:281–283`; `tests/position.test.ts:32` |
| 10 | `payableShown` = Σ положительных позиций, ≥ 0 | `balance.ts:887` | `golden-case.ts:284–285`; `tests/position.test.ts:32, 66` |
| 11 | Позиция гашения: `amount = recouped + forgiven + remaining`, остаток ≥ 0 | `layers/recoup.ts:116–122` | `golden-case.ts:270–273`; `tests/recoup.test.ts:50, 211` |
| 12 | Аванс гасится только доходом того же ника и той же книги | `layers/recoup.ts:15–18` | `tests/recoup.test.ts:50`; `tests/golden.test.ts:859` (G43) |
| 13 | Без прощений гашение совпадает со старым байт в байт | `layers/recoup.ts:100–126` | `tests/recoup.test.ts:211` |
| 14 | Порядок слоёв записан в одном месте | `layers/index.ts:37–44` | `tests/layers/index.test.ts` |
| 15 | Баланс по досягаемости владельца и ника = полный расчёт (D-163…D-167) | `owner-scope.ts:52–63` | `tests/scope.test.ts:300`; `scripts/check-owner-scope.ts` на живых данных |
| 16 | Расчёт по области единиц = полный, ограниченный областью (D-161) | `scope.ts:29–46` | `tests/scope.test.ts:91` |
| 17 | Книга = лейбл файла; Σ книг строки сверки = строка (D-168, D-169) | `calculation.ts:241, 427–428` | `tests/scope.test.ts:510, 756`; `golden-case.ts:216–222` |
| 18 | `asOf` и срез — отсечение входа, не аргумент расчёта | `as-of.ts:12–66` | `tests/scope.test.ts:966` |
| 19 | Каталог и мета не читаются расчётом | — | `tests/boundaries.test.ts:80–113`; `tests/catalog.test.ts:117` |
| 20 | Слои импортируют только общие помощники и формы четырёх модулей | — | `tests/boundaries.test.ts:63–78` (список меняется на шаге 3 §6) |
| 21 | `Number(` в `src` только из списка | — | `tests/rules-coverage.test.ts` |
| 22 | Гейт один для кнопки, баланса и ведомости; порядок причин | `payout-gate.ts:49–57` | `tests/position.test.ts:165, 205`; `tests/golden.test.ts:1198` (G56) |
| 23 | Даты правил — первые дни месяцев (M52), `valid_to` исключающий | `splits/service.ts:123–124` | правило входа: фасад пишет так; ядро не проверяет, адаптер обязан |
| 24 | Ник на ISRC и дате — строка или участие (D-126) | фасад при записи | правило входа; адаптер проверяет |

Чистые тесты, которым не нужна база: `tests/layers/*` (9 файлов, 62 теста, помощник `world.ts`) и `tests/recoup.test.ts` (16 тестов). Они переезжают сменой путей импорта.
`golden` (67 тестов), `scope` (22), `position` (7), `catalog` (12) строят мир через фасад на PostgreSQL и ClickHouse (`tests/helpers/golden-case.ts:5–12`). В пакет без хранилища они попадают записью входа и ответа (I-009).

## 5. Где живёт ядро и совместимость

### 5.1 Что проверено чтением обоих репозиториев

| Что | ERP | zero-erp | Вывод |
|---|---|---|---|
| Менеджер пакетов | npm workspaces (`package.json:7–9`) | pnpm 9.15.4 (`package.json:4`), `apps/*`, `packages/*` | пакет объявляет `decimal.js` своей зависимостью: pnpm не даст взять чужую |
| Сборка монорепо | нет, запуск через `tsx` | turbo: `build`, `test`, `lint`, `typecheck` с `dependsOn: ^build` (`turbo.json`) | пакет собирается в `dist` |
| TypeScript | 6.0.3 (`package-lock.json`) | backend `^6.0.3`; пакеты `^5`, в lock 5.9.3 и 6.0.3 | код должен собираться на 5.9 и на 6.0 |
| Модули | ESM: `"type": "module"`, `module: ESNext`, `moduleResolution: Bundler`, `noEmit`, `allowImportingTsExtensions` (`packages/backend/tsconfig.json`) | backend: `module: CommonJS`, `moduleResolution: bundler` (`apps/backend/tsconfig.json`); `packages/shared`: `module: CommonJS`, `moduleResolution: node`, `main: ./dist/index.js` | пакет в zero-erp — CommonJS в `dist`, как `packages/shared` |
| Расширения в импортах | в коде ядра относительные импорты без расширений | `node` и `bundler` это принимают | править не надо |
| `target` / `lib` | ES2023 | ES2022 (`tsconfig.base.json`) | в коде ядра нет `toSorted`, `findLast`, `with`, `structuredClone` (проверено поиском) |
| Строгость | `noUncheckedIndexedAccess`, `noUnusedLocals`, `noUnusedParameters`, `noImplicitOverride` | только `strict` | код ERP строже; собирается без правок |
| `isolatedModules`, `esModuleInterop` | да, да | да, да (`tsconfig.base.json`) | `import Decimal from 'decimal.js'` работает в CommonJS |
| `decimal.js` | `^10.6.0`, в lock 10.6.0; импортируется в одном файле `src/shared/money.ts:1` | прямой зависимости нет; 10.6.0 только транзитивно через `@formatjs` (фронт); backend берёт `Decimal` из `@prisma/client/runtime/library` (9 импортов в `apps/backend/src`), внутри Prisma 6.19.2 — отдельная копия decimal.js 10.5.0 | два разных конструктора; адаптер переводит через строку (I-006) |
| Настройка `Decimal` | общий конструктор: `precision: 40`, `ROUND_HALF_UP`, свой `toJSON` (`src/shared/money.ts:5–10`). Это не клон | Prisma: по умолчанию `precision: 20` | настройка ядра не трогает Prisma и наоборот |
| `BigInt` | `10n ** …`, `bigint` в единицах и строках паблишинга (`src/shared/money.ts:16`, `publishing-source.ts:185–188`) | target ES2022; в `apps/backend/src` `BigInt` уже используется | работает; в JSON `bigint` не пишется (I-014) |
| zod | 4.6.7 (`packages/shared/package.json`) | `^3`, в lock 3.25.76 | ядро не зависит от zod (I-005) |
| Тесты | vitest 5.0.5, `tests/**/*.test.ts`, импорт `describe/it/expect` явно | vitest 3.2.4, `globals: true`, `src/**/*.spec.ts` (`packages/shared/vitest.config.ts`) | jest нет; чистые тесты используют только `describe`, `it`, `expect`; при переносе имя `*.spec.ts` |
| Тайпчек тестов | один `tsc --noEmit` | обязателен `tsconfig.spec.json` в каждом пакете (`.cursor/rules/quality-gates.mdc`) | пакету нужны `tsconfig.json` и `tsconfig.spec.json` |
| ESLint | 10, с типами: `no-floating-promises`, `await-thenable`, `no-unused-vars: error` (`eslint.config.*`) | 9, `js.recommended` + `tseslint.recommended`, без типов; `no-unused-vars` и `no-explicit-any` — предупреждения (`eslint.config.mjs`) | правила zero-erp мягче; `any` в коде ядра нет; отброшенные поля названы с `_` (`publishing-source.ts:100`) |
| Node | `>=22.13` | образ `node:22` (`Dockerfile.backend:1`), `@types/node ^22` | `setImmediate` в ядро не идёт; других API Node в ядре нет |
| id записей | `randomUUID()` (`src/shared/identifiers.ts:4`) | `String @id @default(uuid())` (`schema.prisma:311, 1170, 1364, 1569`) | id ERP можно сохранить как есть (I-007) |

Линт и тесты zero-erp на перенесённом коде не запускались: в фазе 1 в его репозитории ничего не запускается. Вывод о линте сделан чтением конфигурации.

### 5.2 Где живёт

- zero-erp: `packages/royalty-engine`, имя `@zero-erp/royalty-engine`, по образцу `packages/shared`:
  `main: ./dist/index.js`, `types: ./dist/index.d.ts`, `build: tsc`, `module: CommonJS`, `moduleResolution: node`, тесты `src/**/*.spec.ts`, скрипты `lint`, `typecheck` (с `tsconfig.spec.json`), `test`.
- Единственная зависимость во время работы: `decimal.js`, версия точно `10.6.0`.
- ERP на время перехода: тот же исходный код в `packages/engine` (`@erp/engine`), экспорт исходников как у `@erp/shared` (`exports` → `./src/index.ts`).
- Исходник один — в ERP. В zero-erp он копируется скриптом; рядом лежит манифест с версией и sha256 дерева `src`; тест в обоих репозиториях сверяет хэш (I-013).

Что добавить в zero-erp вместе с пакетом (фаза 2):
- `Dockerfile.backend`: строки копирования и сборки пакета рядом со строками 8–10, 18–19, 22–23, 75–80;
- `knip.json`: запись рабочего пространства;
- `apps/backend/vitest.config.ts:5–9`: алиас на `dist`, как для `@zero-erp/shared`, либо сборка пакета перед тестами через turbo.

## 6. Шаги рефакторинга ERP

Каждый шаг — отдельный коммит без изменения поведения. После каждого: `npm run typecheck`, `npm run lint`, `REQUIRE_STACK=1 npm test`. Шаги 1–5 не меняют ни одной строки логики.

1. **Снимок до.** Скрипт пишет `resultOf(calculate())`, `reconcile()` и `ownerBalance` всех владельцев живой базы в файл вне репозитория. Это эталон для шагов 6–12.
2. **Списки без zod.** `C_REASONS` и причины гейта — в файл без zod; `api-responses.ts:186–200, 1276` строит из них `z.enum`. `layers/types.ts:1` и `payout-gate.ts:1` импортируют из нового файла.
3. **Типы — в ядро.** `Scope`, `ScopeKind`, `IncomeItem`, `Position`, `RecoupResult` (`modules/settlements/recoup-types.ts`), `SplitAtDate`, `ParticipationAtDate`, `FundedFrom`, `ParticipationBase` (`modules/splits/service.ts:27–28, 62–70, 85–91`), `LabelOfRecord` (`modules/labels/service.ts:27–30`), `AdExpense`, `AdScope` (`modules/ads/service.ts:10–37`), `ActiveFile`, `SourceUnit` (`modules/sources/service.ts:12–25, 55–60`) объявляются в ядре; модули реэкспортируют. Список в `tests/boundaries.test.ts:64–72` сужается.
4. **Каркас пакета.** `packages/engine`: `money.ts`, нужная часть `dates.ts`, `layers/*`, `period.ts`, `operation-kinds.ts`, `document-kinds.ts`. `src/shared/money.ts` и `src/facade/layers/*` становятся реэкспортами. `tests/layers/*` и `tests/recoup.test.ts` переезжают в пакет.
5. **Чистые файлы целиком.** `balance.ts`, `payout-gate.ts`, `ads.ts`, `as-of.ts`, `pubv2-song-artist.ts`, `pubv2-isrc-terms.ts`, `cItems` из `queue.ts`, `reconcile()` и типы результата из `calculation.ts` — в пакет; в фасаде остаются реэкспорты.
6. **Чистые правила модулей.** `covers`, `FUNDED_ORDER` и сборка индекса сплитов; `normalizeLabelString` и индекс лейблов; `documentStatus`, `computeConfirmedOwners`, `approvedContractLabel`, `resolve`, сборка индекса ников — в пакет как функции над строками. Модули зовут их из пакета.
7. **`calculate()` на две части.** В пакете `prepare`, `unitResult`, `finish`, `computeCalculation`. В ERP `calculate()` = чтение через порты + цикл с `setImmediate` и `timed*` вокруг `unitResult` + `finish`. Сигнатура `calculate(m, extraDocumentIds, opts)` не меняется.
8. **Раскладка паблишинга.** `buildPublishingSnapshot(rows, ref, opts)` в пакете; `pubV2Source.snapshotForCalculation` читает строки и зовёт её.
9. **Гейт и допуск.** `admissionOf`, `contractThresholds`, `gateOf`, `artistPositionIn` — в пакет; порог приходит параметром `GateConfig`.
10. **Досягаемость.** `reachOf` над строками — в пакет; обёртки `ownerReach`, `artistReach`, `ownersReach`, `artistsReach` читают и зовут её.
11. **Порты ERP.** `CalculationPorts` и `BalancePorts` поверх модулей ERP; `scoped()` превращается в фильтр портов. Сравнение со снимком шага 1: 0 отличий.
12. **Записи золотых случаев.** Скрипт прогоняет `golden`, `position`, `scope` и пишет для каждого случая вход, операции и ответы (данные синтетические). Тест пакета воспроизводит их без базы.
13. **Кодек входа.** `encodeInput` / `decodeInput`: `bigint` ↔ десятичная строка пико; тест «туда и обратно».
14. **Манифест.** Версия ядра и sha256 дерева `src` пакета; тест сверяет.
15. **Запись решения.** D-запись в `docs/97_принятые_решения.md` и строка индекса: ядро — пакет, поведение не менялось, доказательство — шаги 1, 11, 12.

Отдельно, после шага 15 и своим решением: клон `Decimal` вместо настройки общего конструктора (I-006) и сравнение строк по кодам вместо `localeCompare` (I-008). Оба шага меняют код ядра и требуют своей проверки на снимке шага 1.

## 7. Открытые вопросы

Владельцу вопросов нет. Для следующих этапов:
- этап 2: как zero-erp даёт `aliasNorm` и статус документа; сохраняются ли id ERP при переносе (I-007);
- этап 4: сравнение песочницы с ERP делать в одном процессе Node или с одной локалью (I-008);
- фаза 2: запуск линта и тестов zero-erp на перенесённом коде — первая проверка выводов §5.1.
