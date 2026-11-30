# splits (zero-erp) — спецификация для агента

Источник: код zero-erp, прочитан 2026-11-30. Пути бэкенда — от `apps/backend/src/`, фронта — от
`apps/frontend/src/`, схема — `apps/backend/prisma/schema.prisma`, общие zod-схемы —
`packages/shared/src/schemas/split.schema.ts` (дальше `split.schema.ts`). Строки — на эту ревизию; искать по имени.
Расчёт zero-erp (earnings, earning-rules, settlement) не описан; упомянут, где сплиты от него зависят.

## 1. Код

| Где | Что |
|---|---|
| `splits/splits.controller.ts` (545) | все HTTP сплитов |
| `splits/splits.service.ts` (2253) | чтение, очереди, правка/удаление/«на релиз», заморозка, выгрузка |
| `splits/track-split-state.service.ts` (1255) | **единственный писатель головы**: новая версия, предложение, приём, публикация черновика, сдвиг начала, коммерческое окно, наблюдение Believe |
| `splits/track-split-lock.ts` | блокировка `SELECT … FROM tracks WHERE id = $1 FOR UPDATE` |
| `splits/split-expectation-guard.ts`, `track-split-expectation.service.ts`, `sheet-split-expectation.ts` | «сплит нужен / выкуплен / свой» |
| `splits/apply-observation-matrix.ts`, `believe/reconciliation/believe-split-reconciliation.service.ts` (490) | предложения из зеркала Believe |
| `splits/split-composition-overlay.service.ts`, `split-composition-newcomers.ts`, `split-overlay-dirty.ts` | черновики по составу трека (фон) |
| `splits/dist-release-split-apply.service.ts` (1157), `dist-split-auto-apply.service.ts` | сплит из сырого текста отгрузки (dataware) |
| `splits/catalog-split-policy.service.ts` | «100 % лейблу» по типу продукта |
| `splits/ringtone-twin-split.service.ts` | предложения для рингтонов |
| `splits/commercial-window.ts`, `split-start.ts` | окно на прошлые месяцы, сдвиг начала |
| `splits/track-buyout-mark.service.ts`, `buyout-credit-settlement.ts` | пометка «выкуплен на этом сплите» |
| `splits/splits-ops-digest.service.ts`, `splits-worker.scheduler.ts`, `split-flags.ts` | дайджест в Telegram, таймеры, флаги |
| `splits/split-mutation-events.ts`, `split-api-log.interceptor.ts`, `split-write-probe.ts` | журнал изменений, метрики |
| `splits/participants.controller.ts`, `participants-search.service.ts` | поиск участника для редактора |
| `catalog/legacy-splits/` | `POST /catalog/legacy-splits` — импорт старых сплитов (manage Split), коды отказов в `legacy-split-import.schema.ts` |
| `splits-mcp/` (`splits-mcp.tools.ts` 861) | 29 инструментов помощника (задача `docs/tasks/16_mcp_splits/`) |
| `scripts/split-lock-repair/echo8-f-ops.sh`, `scripts/mark-split-expectation-sheet.ts` | ручные процедуры прода (ремонт Echo8 через заморозку, пометки из таблицы) |
| фронт `features/catalog/splits/` | `splits-overview-page.tsx`, `splits-tracks-page.tsx` (758), `catalog-split-create-modal.tsx` (1918, окно сплита), `split-participants-editor.tsx` (888), `split-release-apply*.ts(x)`, `commercial-window-panel.tsx`, `ringtone-twin-actions.tsx` |
| фронт `features/catalog/tracks/`, `catalog/releases/components/release-splits-mini-grid.tsx`, `artists/card/artist-splits-page.tsx` | сплит на карточках трека, релиза, артиста |

Маршруты фронта (`App.tsx:279-284`): `/splits` (обзор), `/splits/tracks` (очередь); старые
`/catalog/splits*` и `/splits/releases` — редиректы. Права экрана — `splits.view`.

## 2. HTTP (`/api/splits`, гварды `JwtAuthGuard, LabelContextGuard, PoliciesGuard`; класс — read Split)

Чтение (read Split): `GET /diagnostics`, `GET /coverage`, `GET /divergence`,
`GET /catalog-rows?_start&_end&q&view` (`view` из `SPLIT_CATALOG_VIEWS`, мусор → `heads`, `split.schema.ts:377-399`),
`POST /find`, `POST /export-ticket`, `GET /?trackId=` (версии `current|superseded`, новые сверху,
`splits.service.ts:416-437`), `GET /resolve?trackId=`, `GET /resolve-for-release?releaseId=`,
`GET /apply-targets?releaseId=`, `GET /batch?trackIds=` (≤ 100), `GET /participant-memberships/:participantId`,
`GET /draft?trackId=`, `GET /:id`. `GET /api/splits/participants/search`.

Запись (manage Split, если не сказано иное):

| Маршрут | Сервис | Что |
|---|---|---|
| `POST /splits` (create Split) | `createWithParticipants` → `createCanonicalVersion` | новая версия; тело `createSplitSchema`: `trackId, effectiveFrom, note?, participants[≥1], expectedCurrentSplitId?, expectedProposalSplitId?` |
| `POST /splits/apply-to-release` (create Split) | `applyToReleaseTracks` | тот же состав на `trackIds` (1–80) релиза, ответ `{written[], failed[]}` |
| `PATCH /splits/:id` | `updateActiveSplitInPlace` | только голова или черновик; изменились доли или дата → **новая версия**, иначе правка заметки на месте (`splits.service.ts:588-662`) |
| `DELETE /splits/:id` (delete Split) | `deleteSplit` | см. §4.6 |
| `POST /splits/:id/accept` | `acceptProposal` | предложение → голова, `effectiveFrom?` (по умолчанию сегодня) |
| `POST /splits/:id/publish` | `publishDraft` | черновик → голова (только при `SPLIT_DRAFT_WRITES_ENABLED`) |
| `POST /splits/:id/start` | `setVersionStart` | сдвиг начала версии, `reason` 1–2000 |
| `POST /splits/tracks/:trackId/commercial-window[/preview]` | `recordCommercialWindow` | окно: `basis new_terms|correction`, начало `confirmed_month|explicit_day`, конец `open|exclusive|until_version`, доли, причина (`split.schema.ts:657-676`) |
| `POST /splits/tracks/:trackId/expectation` | `TrackSplitExpectationService` | `required|bought_out|house`, источник `operator` |
| `POST /splits/tracks/:trackId/still-payee` | `confirmStillPayee` | участник головы законно вне состава трека |
| `POST /splits/overlay/:trackId/requeue` | | повтор наложения |
| `POST /splits/ringtone-twins/propose` (`write` по умолчанию false), `…/accept` | | рингтоны |
| `GET /splits/draft/distribution`, `POST /splits/dist-release-apply[/revert|/dry-run|/auto]`, `POST /splits/dist-auto-apply/run`, `GET /splits/dist-auto-apply/journal` | manage/read **DistReleaseSplit** | отгрузка |
| `POST /catalog/legacy-splits` | manage Split | импорт старых сплитов |

Права (`common/casl/casl-ability.factory.ts:378-387`, `:469-473`; `prisma/seed.ts:122-160`): `splits.view` = read
Split/SplitParticipant/Track/ReleaseTrack; `splits.manage` = manage Split/SplitParticipant; `label_manager` по
умолчанию имеет `splits.view` и `splits.manage` (пишет сплиты своих лейблов); `finance_manager` — только
`splits.view`; `distribution.splits.manage` не даёт `manage Split`.

## 3. Модель данных

- `Split` (`schema.prisma:2512`): `trackId` (релизных сплитов нет: `releaseLevelSplitsSupported: false`),
  `version` (номер на трек, `nextVersion`), `status` `current|superseded|proposed|dismissed|draft` (`:2422`),
  `authority` `manual|believe_recon` (кто может авто-заменить голову, `:2431`), `origin`
  `user|believe_recon|composition_overlay|catalog_policy` (`:2437`), `effectiveFrom` (день, UTC-полночь),
  `effectiveTo` (исключительно, null = открыто), `createdBy/modifiedBy/acceptedBy`, `note` (зарезервированные
  заметки Believe запрещены, `split-note-guard.ts`), `believeFingerprint`, `sourceContractId/sourceContractWorkId`.
- `SplitParticipant` (`:2559`): `participantId?`, `role` (`artist, featured_artist, producer, songwriter, mc, label,
  other, sublabel`, `:2410`), `sharePercent Decimal(5,2)`, `isLabelShare` (строка остатка лейбла, без участника),
  `payeeParticipantId` (платить другой строке того же сплита), `assignmentOrigin believe|operator`.
  FK участника — `ON DELETE SET NULL`.
- `Track` (`:1886`): `labelId`, `isrc?`, **уникально `(labelId, isrc)`** — один ISRC может быть треком двух лейблов
  со своими сплитами; `splitExpectation required|bought_out|house` + `splitExpectationSource operator|sheet|contract`
  + `splitExpectationContractId`; `splitObservationWatermark`. История пометки — `TrackSplitExpectationEvent` (`:1933`).
- `SplitMutationEvent` (`:2583`, без FK: переживает удаление): действие, `before/afterFp`, снимок json.
- `TrackBuyoutSettlement` (`:2649`, уникально `(labelId, trackId, participantId)`): человек убран из **этой** версии
  выкупом; следующая версия не наследует. `SplitPayeeCreditOverride` (`:2669`): «всё ещё получатель».
- `CatalogSplitPolicy` (`:2616`, `(labelId, productType)`, `label_100`, `fill_missing|enforce`), `SplitOverlayDirty`
  (`:2631`), `SplitOpsDigestState` (`:2683`), `SplitQueueOccurrence` (`:2694`), `DistSplitAutoApplyEvent` (`:2708`).
- Не сплиты, но рядом: `TrackParticipant`/`ReleaseParticipant` (кредиты каталога, «не роялти», `:2475`, `:2494`),
  `BelieveSplit*` (зеркало Believe, `:5238`).

Инварианты: у трека не больше одной головы `current` и одного `proposed` (ищутся `findFirst`); версии
`current|superseded` не перекрываются (`closeHistoryAt`); Σ долей = 100.00 ровно, включая строку лейбла
(`track-split-state.service.ts:798-808`); у строки без `isLabelShare` есть участник, у строки лейбла — роль
(`split.schema.ts:103-129`); участник живой (по цепочке слияний) и привязан к лейблу трека
(`participants/participant-canonical.ts`, иначе `400`).

## 4. Правила записи (с местами в коде)

1. **Всё под одной блокировкой**: сначала общий замок идентичности начислений лейбла
   (`lockEarningIdentity(..., 'shared')`), затем `FOR UPDATE` строки трека (`track-split-state.service.ts:107-125`,
   `track-split-lock.ts:16-26`). Отсюда — нет гонки двух записей одного трека.
2. **Защита от устаревшего окна**: `expectedCurrentSplitId` / `expectedProposalSplitId` под блокировкой →
   `409 Current split changed` / `Proposed split changed` (`:401-414`). Фронт дополнительно перечитывает голову
   перед сохранением (`catalog-split-create-modal.tsx:817-846`).
3. **Новая версия** (`createCanonicalVersionLocked`, `:378-482`): проверка пометки (§4.5) → участники на лейбле → Σ
   = 100 → закрыть историю на дату (§4.4) → `version+1`, `status current`, `authority manual` → строки →
   совпавшее предложение `dismissed` → черновик `dismissed` → трек «грязный» для наложения.
4. **Закрытие истории** (`closeHistoryAt`, `:551-599`): дата — календарный день. Новая версия раньше начала
   головы запрещена (`409 effectiveFrom cannot be earlier than the current head`), кроме замены ещё не начавшейся
   головы не раньше сегодня; голова → `superseded` с `effectiveTo = newFrom`; прочие версии, заходящие за
   `newFrom`, обрезаются; не начавшаяся — окно нулевой длины (номер остаётся в истории).
5. **Пометка «сплит не нужен»** (`split-expectation-guard.ts:110-150`): оператор при `bought_out|house` с источником
   `operator|sheet` молча возвращает `required` и пишет версию; с источником `contract` — отказ
   `contract_expectation_blocks_current`; автоматика (`automatic`) пропускает трек. «На релиз» отказывает, если хоть
   один трек не `required` (`assertReleaseTracksRequireSplit`).
6. **Удаление** (`splits.service.ts:912-1070`): черновик/предложение → `dismissed`; голова, не прожившая ни дня
   (начало ≥ сегодня), — стирается, предыдущая восстанавливается головой; действующая сегодня → закрыть
   сегодняшним днём и восстановить предыдущую с сегодня; архивная — стирается насовсем.
7. **Приём предложения** (`:484-549`): отказ `proposal_has_unallocated_newcomers`, если в предложении есть люди с
   0 %; дата по умолчанию — сегодня.
8. **Сдвиг начала** (`:946-1061`): только версии `current|superseded`; не позже конца окна
   (`start_not_before_window_end`); если месяц уже проведён в начислениях — `split_history_posted`
   (зависимость от earnings: `earnings/earning-run-staleness.ts`); предшественники обрезаются.
9. **Сверка с Believe** (`apply-observation-matrix.ts`): нет головы → создать `current`; ручная голова никогда не
   закрывается — разница становится `proposed`; голова из Believe заменяется; устаревшее наблюдение
   игнорируется. Для 0to8 перенос выключен на учётке каталога, для Echo8 включён
   (`docs/tasks/16_mcp_splits/brief-c01.md`).
10. **Заморозка** `SPLIT_WRITE_FREEZE_LABEL_IDS` (`splits.service.ts:196-206`) закрывает только методы
    `SplitsService`: правку, приём, удаление, создание, «на релиз», публикацию, «всё ещё получатель»
    (`:594, 670, 923, 1073, 1210, 1298, 1338`). **Пишут мимо неё** (все — через `TrackSplitStateService` или прямо в
    таблицы):
    - люди через HTTP: `POST …/:id/start`, `POST …/tracks/:trackId/commercial-window`, `POST …/tracks/:trackId/expectation`,
      `POST …/ringtone-twins/*`, `POST …/dist-release-apply*`, `POST …/dist-auto-apply/run`, `POST /catalog/legacy-splits`;
    - MCP-помощник от имени пользователя: окно (`splits-mcp/splits-mcp.tools.ts:580,594`), пометка (`:534`), рингтоны (`:572`);
    - фон: таймер автопереноса из отгрузки раз в 10 мин (`splits-worker.scheduler.ts:15,36` →
      `dist-release-split-apply.service.ts:192` `createCanonicalVersionOnTx`), политика каталога из синка треков
      Believe (`catalog-split-policy.service.ts:196`, вызов `believe/reconciliation/believe-track-reconciliation.service.ts:88`),
      сверка сплитов Believe (`applyExternalObservation`, на 0to8 перенос выключен учёткой), наложение черновиков
      (`SPLIT_COMPOSITION_WATCH_ENABLED`);
    - слияние и удаление участников переписывают `split_participants` (`participants/merge-rewrite-tables.ts:38`,
      `participant-merge.service.ts:554`; удаление — FK `SET NULL`), **не меняя `Split.updatedAt`**.
    Все пути людей и MCP требуют `manage Split` (или `manage DistReleaseSplit`), удаление участника —
    `artists.manage`. Права ролей глобальные (`RolePermission`, `schema.prisma:584-595`), по лейблу их отзывает только
    `UserPermissionOverride` на каждого пользователя (`:597-614`); суперадмину `manage Split` даётся всегда
    (`casl-ability.factory.ts:529-530`). Фон закрывается только флагами.
11. Окно сплита на фронте: остаток лейбла считается и отправляется строкой `isLabelShare`; «Перезаписать текущий»
    вызывает `PATCH` (который всё равно создаёт версию при смене долей); «Новая версия» — `POST`
    (`catalog-split-create-modal.tsx:1025-1080`).

## 5. Фон, внешнее, секреты

Таймеры `splits-worker.scheduler.ts`: наложение каждые 15 с (`SPLIT_COMPOSITION_WATCH_ENABLED`,
`SPLIT_COMPOSITION_WATCH_LABEL_IDS`), дайджест каждые 60 с (`SPLIT_OPS_DIGEST_ENABLED`,
`SPLIT_OPS_NOTIFY_TELEGRAM_IDS`, вебхук уведомлений с токеном `resolveNotificationsWebhookToken`), автоперенос
из отгрузки каждые 10 мин (`DIST_SPLIT_AUTO_APPLY_ENABLED`). Ещё флаги: `SPLIT_DRAFT_WRITES_ENABLED`,
`SPLIT_WRITE_FREEZE_LABEL_IDS`. Отгрузка читает базу dataware (`dist_releases`, другая база, без FK). Синк Believe
(`splits_to_catalog_only`) вызывает сверку сплитов и политику каталога. Почты нет.

## 6. Что есть в ERP

| zero-erp | ERP | Где |
|---|---|---|
| версия сплита трека | `splits.splits` по **ISRC** (`valid_from`/`valid_to` с 1-го числа месяца, M52), `document_id`, `origin`, `note` | `modules/splits/schema.ts`, `migrations/postgres/0002_splits.sql` |
| строки | `splits.split_shares` (`artist_id` = псевдоним, `percent numeric(9,6)`, `document_id`, `is_mc`); **остаток лейбла не хранится** | там же, D-216 |
| — | участия (`participations`: процент базы из top/pool/доли артиста/доли лейбла) | `0008_participations.sql`, D-126 |
| новая версия | `POST /splits/change` (`approve`, документ обязателен, вставка в историю: закрывает покрывающую версию, новая живёт до её конца) | `facade/splits.ts:71`, `modules/splits/service.ts:269-310` |
| создание | `POST /splits` (`write`, документ необязателен → C `split_unconfirmed`) | `facade/splits.ts:46` |
| пакетный ввод | `POST /splits/import?label=&dryRun=` csv/xlsx, всё или ничего (D-172) | `facade/split-import.ts`, страница `pages/reference/splits/import/` |
| «100 % лейблу» | версия без строк (D-175); нет сплита → C `no_split` | |
| выкуп | `POST /splits/buyout` (версия с нулём продавца) | D-181 |
| «принять как допущение» | `POST /splits/assume` | D-172 |
| экраны | `pages/reference/splits/SplitsPage.tsx`, `SplitHistoryPanel.tsx`, `IsrcDialogs.tsx`, `ParticipationsPage.tsx`, `pages/catalog/track/SplitDialogs.tsx`, `CreateSplitForArtistDialog.tsx` | |
| очереди | `GET /splits/catalog?state=split|unconfirmed|none|participation` (D-283), очередь по причине `no_split` | |
| сплиты zero-erp | `ZERO_SPLITS_FILE` → `facade/zero-splits-source.ts` читает выгрузку `fetch-history.ts`, запись по таким ISRC `409 splits_from_zero` (D-303); 13 568 треков, 15 151 версия после правила месяца, 25 187 строк, 265 строк без псевдонима, 131 строка — псевдоним с участием | |
| соответствие участников | `links.zero_participant` (D-302) | |

Различия, которые нужно решить при переносе:
1. **Ключ**: трек zero (`labelId, isrc`) против ISRC в организации. ISRC на двух лейблах с разными сплитами у нас
   не выразить; `isrc = null` — не перенести.
2. **Дата**: день против месяца. Две версии в одном месяце → берётся поздняя (D-303, 116 версий отброшено).
3. **Остаток лейбла и роли**: строки `isLabelShare` и роли `label`/`sublabel` не хранятся (лейбл = остаток;
   саблейбл = псевдоним-строка или условия `sublabel_terms`); роль строки у нас не хранится, MC — `is_mc`.
4. **Документ**: zero-erp документов не знает; у нас `change` требует документ, без документа — C. D-303 закрыл это
   одним утверждённым `label_decision` «Сплиты из zero-erp».
5. **Права**: у нас менеджер создаёт первые версии (`POST /splits` — `write record`, `R`; импорт — `L`), но смена
   действующей — `approve` (`POST /splits/change` — `x`, отказ и в импорте, `facade/split-import.ts:566`); `write`
   по D-171 — «данные без денег и без утверждения» (`src/auth/abilities.ts:8`). В zero-erp менеджер лейбла меняет
   сплиты и они сразу действуют.
6. **Защиты от устаревшего окна** у нас нет (запись сериализована, но окно оператора может быть старым).
7. **Удаления версии** у нас нет (кроме загрузчика, D-137); отмена = новая версия с прежними долями с того же
   месяца (пустой период остаётся в истории).
8. **Участник строки = участие**: у нас псевдоним на ISRC и дату — строка или участие, не оба (D-126); в zero-erp
   97 таких конфликтов (`HANDOVER.md` §7).
9. **Выкуп**: zero-erp отдаёт выкупленный трек лейблу, ERP — покупателю (Duetti, 167 треков, D-302).
10. **Округление**: 16,67/16,67/16,66 против 17/17/16 (307 треков, D-302).

## 7. Открытые вопросы владельцу

1. Документ на версию. По умолчанию: версия, сохранённая с правом `write` (менеджер), пишется **без документа** и
   ждёт в C `split_unconfirmed`; админ подтверждает её (`POST /splits/:id/confirm`, `approve`) или сохраняет сам с
   документом — по умолчанию одним утверждённым `label_decision` «Сплиты из ввода ERP». Вариант «как в zero-erp»
   (менеджер сразу переводит деньги в B) **расширяет D-171**: менеджер получает подтверждение денег — только
   отдельным решением, новой D-записью и тестом.
2. Права менеджера на **смену** версии своих ISRC без документа (сейчас `POST /splits/change` — `x`; создавать первые
   версии менеджер уже может: `POST /splits` — `R`, импорт — `L`). Цена: утверждения нет, но версия с месяца `from`
   переводит уже подтверждённые деньги (B) **всех** строк ISRC в C `split_unconfirmed`, пока админ не подтвердит, —
   выплаты других людей этого трека задерживаются. По умолчанию — да, но `from` только с месяца, по которому ещё нет
   отчёта (иначе отказ `split_month_reported`, смену прошлого делает админ с документом).
3. Поставить проверку заморозки в `TrackSplitStateService` zero-erp (единственный писатель головы; коммит делает
   владелец или команда zero-erp в своей ветке) — или жить без неё (§4.10)? Без неё полной гарантии нет: суперадмин
   пишет всегда, а `UserPermissionOverride` надо ставить каждому пользователю и не забыть новых. По умолчанию — без
   коммита: отзыв прав по пользователям + флаги + договорённость с суперадминами + сравнение отпечатков.
4. ISRC, стоящие треком у двух лейблов zero-erp с разными сплитами: чей сплит главный? По умолчанию — лейбла
   книги файла (D-169); список выдаёт загрузчик.
5. История до первой версии zero-erp: оставить историю модуля (Main) или «нет сплита», как режим D-303? По
   умолчанию — оставить (2 505 ISRC с первой версией в 2026).
6. Выкуп Duetti (167 треков) и округление 16,67 (307 треков): брать zero-erp как есть (по умолчанию, как D-303)
   или поправить после загрузки.
7. `payeeParticipantId` (платить другой строке сплита): `zeroSplitRows` его сейчас не читает. По умолчанию —
   загрузчик считает такие строки и пишет долю на псевдоним получателя (сумма с его строкой, если есть); правило
   меняет и режим D-303 — отдельная D-запись.
8. Пометки «сплит не нужен» (`bought_out|house`, очередь `not-required`) на треках без версии: по умолчанию `house` →
   версия «100 % лейблу» (D-175) с 1970-01, `bought_out` и источник `contract` → список владельцу (выкуп D-181 требует
   покупателя и документа).
9. Правила-надстройки zero-erp (930 выкупов, 93 дополнительных участия, `интеграция_в_zero/HANDOVER.md` §6) — ввод
   операторов рядом со сплитами. Кто после заморозки сверяет их с выкупами D-181 и участиями ERP? По умолчанию —
   сверка списком перед переключением (§8 плана), дальше они в zero-erp не меняются.
10. Echo8: переносить ли ввод (его сплиты в zero-erp приходят предложениями Believe)? По умолчанию — нет, только 0to8.
11. Дата: месяц (M52) вместо дня — подтвердить, что операторам не нужен день.
