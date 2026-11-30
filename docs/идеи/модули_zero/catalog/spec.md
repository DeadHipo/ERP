# Модуль zero-erp `catalog`: спецификация для агента

Ревизия чтения: рабочее дерево `0to8/zero-erp` на 2026-11-30: ветка `feature/erp-balance`, коммит `53e11f86`
(аудит сверил строки и с ней). Пути ниже: `Z/` = `zero-erp/`, `BE/` = `Z/apps/backend/src/`, `FE/` = `Z/apps/frontend/src/`,
`P/` = `Z/apps/backend/prisma/schema.prisma`, `SH/` = `Z/packages/shared/src/`. Расчёт zero-erp (earnings, earning-rules,
royalty-engine, finance-book, cube) здесь не описан; упомянут, где каталог блокирует его (`lockEarningIdentity`).

## 1. Код

| Папка | Что внутри | Строк (с тестами) |
|---|---|---:|
| `BE/tracks` | `tracks.controller.ts`, `tracks.service.ts` (904), список «вселенной» треков в памяти (`catalog-tracks-list-universe*.ts`), строка списка с причиной «внимания» (`catalog-track-list-row.ts`) | 4 393 |
| `BE/releases` | `releases.controller.ts`, `releases.service.ts` (734), `upc-tracks.ts` (нормализация UPC в SQL) | 2 016 |
| `BE/catalog` | модуль `CatalogPrepModule` (`catalog-prep.module.ts`): `imprints/` (реестр саблейблов, слияние, автонаполнение), `attribution/` (атрибуция релизов, мост отгрузок), `nickname-map/`, `legacy-splits/`, `release-store-links*` (Spotify), `catalog-credit-*` и `catalog-provenance.ts` (замки и «поля Believe») | 11 257 |
| `BE/catalog-integrity` | счётчики целостности (`catalog-integrity.service.ts`) | 359 |
| `BE/catalog-mcp` | шесть MCP-инструментов чтения (`catalog-mcp.tools.ts:115-150`: `release_rows/find/get`, `track_rows/find/get`) | 399 |
| `BE/catalog-ro` | только интеграционный тест контракта роли БД `catalog_ro` (представления схемы `catalog`, kill switch NOLOGIN) | 397 |
| `BE/labels`, `BE/user-labels`, `BE/companies` | настройки лейблов, участники лейбла, компании | 438 / 219 / 194 |
| `FE/features/catalog` | `catalog-page.tsx` (сводка), `releases/*`, `tracks/*`, `attribution/*`, `splits/*` (экраны сплитов принадлежат модулю `splits`), `components/*` | ~9 600 |
| `FE/features/labels` | переключатель «все лейблы» (`use-all-labels-mode.tsx`, `label-scope.ts`) | — |
| `FE/features/settings/labels` | `labels-settings-page.tsx`, `label-detail-panel.tsx` | 869 |

Маршруты фронта (`FE/App.tsx:272-277`, `:501-502`): `catalog`, `catalog/attribution`, `catalog/releases[/:id]`,
`catalog/tracks[/:id]` — право `catalog.view`; `settings/labels[/:labelId]` — `settings.labels`.

## 2. HTTP (все под JWT; `LabelContextGuard` берёт лейбл запроса; права — CASL `@CheckPolicies`)

**Треки** `BE/tracks/tracks.controller.ts` (класс: `read Track`, `:54`):
`GET /tracks` (`_start/_end/_sort/_order/q`, `:98`), `GET /tracks/stats` (`:118`), `POST /tracks/server-side-rows` (`:123`),
`POST /tracks/find` (`:131`), `POST /tracks/export-ticket` (`:140`), `POST /tracks/list-rows` (`:163`), `GET /tracks/:id` (`:172`),
`POST /tracks` (`create Track`, `:177`), `PATCH /tracks/:id` (`update`, `:186`), `DELETE /tracks/:id` (`delete`, `:196`),
`GET|POST /tracks/:id/credits`, `PATCH|DELETE /tracks/:id/credits/:creditId` (`manage Track`, `:62-88`),
`GET|POST /tracks/:id/aliases`, `DELETE /tracks/:id/aliases/:aliasId` (`create|delete TrackAlias`, `:202-217`).

**Релизы** `BE/releases/releases.controller.ts` (класс: `read Release`, `:54`): `GET /releases` (`:98`), `POST /releases/server-side-rows`
(`:118`), `POST /releases/find` (`:126`), `POST /releases/export-ticket` (`:135`) — без `stats` и `list-rows`;
список отдаёт титры релиза, но не треклист (`releases.service.ts:132-152`), треклист — только `GET /releases/:id`;
`GET|POST|PATCH|DELETE /releases[/:id]` (`:157-181`), титры `/releases/:id/credits…` (`:62-88`),
треклист `GET|POST /releases/:id/tracks`, `PATCH|DELETE /releases/:id/tracks/:linkId` (`ReleaseTrack`, `:187-213`).

**Саблейблы (старый вход)** `BE/catalog/imprints/imprints.controller.ts`, `catalog/imprints`: `POST /` (`:45`), `GET /` (`:55`),
`GET lookup` (`:62`), `GET published-names` (`:72`), `POST aliases/:aliasId/remove` (`:78`), `POST house-aliases` (`:84`),
`GET duplicates|similar` (`:93-99`), `POST duplicates/dismiss` (`:105`), `POST merge/preview|confirm` (`:115-125`),
`POST merge/undo/preview|undo` (`:137-147`), `GET :id` (`:157`), `POST :id/aliases|rename|remove|retire|activate` (`:163-195`).
Чтение — `read Imprint`, запись — `manage Imprint`.

**Реестр саблейблов** `BE/catalog/imprints/sublabel-registry.controller.ts`, `catalog/sublabels`: `GET /`, `GET review`,
`GET duplicates` (`:41-54`), `POST review/resolve` (`:75`), `POST releases/:releaseId/mark|clear` (`:88-101`),
`POST :id/rename` (`:109`), `POST aliases/:aliasId/move` (`:121`), `POST :id/partner` (`:133`), `POST merge` (`:145`),
`POST duplicates/dismiss` (`:156`).

**Атрибуция** `BE/catalog/attribution/attribution.controller.ts`, `catalog/attribution`: `GET port` (суперадмин, `:37`),
`GET queue|states` (`:50-57`), `GET releases/:id` (`:63`), `POST releases/:id/assign|transfer|return-auto|acknowledge`
(`:74-115`), `POST cutover`, `POST cutover/rollback` (суперадмин, `:126-134`), `POST shipments/:shipmentId/reconcile` (`:140`).

**Прочее каталога:** `POST catalog/nicknames/lookup` (`read Participant`), `POST catalog/nicknames/confirm`
(`manage ParticipantAlias`) — `nickname-map.controller.ts:24-33`; `POST catalog/legacy-splits` (`manage Split`,
`legacy-splits.controller.ts:23`); `GET catalog/integrity` (`read Release`, `catalog-integrity.controller.ts:17`).

**Лейблы** `BE/labels/labels.controller.ts`: `GET /labels` (`:41`), `GET /labels/:id` (`:92`), `POST /labels` (суперадмин,
`:105`), `PATCH /labels/:id` (`SettingsLabelsGuard`, `:112`), `DELETE /labels/:id` (суперадмин, `:126`),
`POST /labels/:id/avatar` (multipart, `:63`).
**Участники лейбла** `BE/user-labels/user-labels.controller.ts`: `GET|POST /user-labels`, `GET|PATCH|DELETE /user-labels/:id`
(`read|create|update|delete UserLabel`, `:27-75`).
**Компании** `BE/companies/companies.controller.ts` (весь класс `SuperAdminGuard`, `:31`): CRUD `/companies`, аватар.

## 3. Фоновые задачи

- `SublabelDiscoveryProcessor` (`BE/catalog/imprints/sublabel-discovery.processor.ts:17`, concurrency 1): задания
  `catalog_sync` и `import_publication` (`:55-56`) наполняют реестр из каталога Believe и опубликованных транзакций;
  на старте `reconcile()` (`:35`). Таблица заданий `sublabel_discovery_jobs` (план и индекс применённого шага).
  Процессор поднимается только на узле sync-worker (`catalog-prep.module.ts:31`).
- Ссылки Spotify (`BE/catalog/release-store-links.service.ts`): планировщик в `BE/distribution/distribution-catalog-scheduler.service.ts:97-118`
  (`RELEASE_STORE_LINKS_ENABLED`, `RELEASE_STORE_LINKS_CRON`, по умолчанию `30 8,14 * * *` — `SH/schemas/release-store-link.schema.ts:60`),
  исполнитель — `distribution-catalog.processor.ts`. Окно — релизы за 90 дней (`:62`), не больше 200 за тик, повтор
  через 4 ч, не больше 12 попыток (`:55-57`). Ключ один: `spotify_album`. Пакеты задач — `release-store-links-enqueue.ts`
  (5 попыток BullMQ, экспонента 30 с).
- Проекция прав сотрудников (`BE/entitlement`): `labels.service.ts` и `user-labels.service.ts:107-125` пишут в outbox
  события `label_upsert`, `grant`, `revoke` (с `telegramId`); воркер переносит их в таблицу `manager_labels` базы ботов
  (`ENTITLEMENT_PROJECTOR_AUTHORITATIVE`, `ENTITLEMENT_PROJECTOR_DISABLED`).

## 4. Модель данных (Prisma, `P`)

- `Company` (`:47`) → `Label` (`:65`: `name`, `code`, `status`, `legalName`, `legalAddress`, `directorPerformerId`,
  `avatarKey`, `catalogSheetLayout` `viberate_flag|send_checkbox`, `notificationTextVariant`, `splitReconciliationDefault`).
- `UserLabel` (`:495`): `userId`, `labelId`, `role` из `LabelRole` (`:377`, 12 значений: owner, admin, label_manager,
  finance_manager, marketing_head, marketing_head_china, marketing_china, documents_payment_manager,
  distribution_manager, promo_lead, promo_manager, documents_manager), `isActive`, `scopeKind` `tenant|sublabels`
  (`:489`), ревизии области `MembershipScopeRevision` (`:531`) и набор саблейблов `UserLabelScopeImprint` (`:519`).
  Уникально `(userId, labelId)`.
- `Release` (`:1801`): `title`, `upc?`, `productType` `music|ringtone|video|unknown`, `releaseDate?`, `coverArtKey?`,
  `recoupable` (читает расчёт zero-erp), пометка саблейбла (`imprintMarkState`, `imprintId`, `imprintMarkSource`
  `believe|shipment|manual|none`, `imprintOverride*`). Уникально `(labelId, upc)`.
- `Track` (`:1886`): `title`, `version?`, `isrc?`, `durationMs?`, `recoupable?`, ожидание сплита `splitExpectation`
  `required|bought_out|house` с источником `operator|sheet|contract` и договором (журнал `TrackSplitExpectationEvent`,
  `:1933`). Уникально `(labelId, isrc)`.
- `ReleaseTrack` (`:1958`): `releaseId`, `trackId`, `trackNumber`; уникально `(releaseId, trackId)` и
  `(releaseId, trackNumber)`; `labelId` пока может быть пуст (в копии prod пуст у 29 524 пар из 31 022).
- `TrackAlias` (`:1975`): `type` `isrc|ascap_work_id|normalized_title|other`, `value`, `platform?`; уникально
  `(labelId, type, value, platform)`.
- `TrackParticipant` (`:2475`), `ReleaseParticipant` (`:2494`) — титры, «не доли»: `participantId`, `role`
  (`ParticipantRole`: artist, featured_artist, producer, songwriter, mc, label, other, sublabel), `origin` `believe|erp`,
  `sortOrder`, `isPrimary`. Уникально `(track|release, participant, role)`; на релизе ровно один главный — частичный
  уникальный индекс `release_participants_one_primary_per_release_idx` (миграция `20260409120000_release_drop_participant_id`).
- `ReleaseStoreLink` (`:1862`): `key` `spotify_album`, `status` `resolved|not_found|error`, `value` JSON, `lookupFingerprint`,
  `source` `upc|isrc`, `attempts`; уникально `(labelId, releaseId, key)`.
- Саблейблы: `Imprint` (`:2038`: `name`, `normalizedName`, `partnerId` → участник, `status` `active|retired|merged`,
  `mergedIntoId`; уникально `(labelId, normalizedName)`), `ImprintAlias` (`:2073`: `keyKind` `name|believe_id`, `target`
  `imprint|house`, `rawName`, `normalizedName`, `believeLabelId`, `confirmedCrossTenant`; уникально `(labelId, normalizedName)`
  и `(labelId, believeLabelId)`), `ImprintAliasSource` (`:2103`, `catalog|published_transactions`),
  `SublabelObservedName` (`:2125`, разрешение `sublabel|house|needs_review`, флаги источников, число релизов),
  `SublabelDiscoveryJob` (`:2159`), `ImprintPairDecision` (`:2193`), `ImprintMergeRecord` (`:2208`, снимок для отмены).
- Атрибуция: `AttributionPeriod` (`:2224`, релиз или отгрузка → саблейбл/дом/на проверку, `validFrom/validTo`, без
  перекрытий — gist в миграции), `AttributionRevision` (`:2251`, журнал со сквозной позицией), `TenantJournalEntry`
  (`:2279`), `TenantJournalCounter` (`:2295`), `ConsumerLink` (`:2307`), `TenantPublishedGeneration` (`:2324`),
  `ShipmentLinkOperation/Projection/Cutover` (`:2338-2370`), `AttributionDivergenceAck` (`:2380`), `AttributionObservation` (`:2394`).
- Связь с Believe: `BelieveReleaseErpLink` (`:5403`), `BelieveTrackErpLink` (`:5426`) — их наличие делает запись «Believe-owned».

Объём в копии prod 2026-11-25 (`docs/идеи/интеграция_в_zero/результат/real_data.md:11-12, :52`): 2 лейбла, 14 290 релизов,
30 927 треков, 31 022 пары треклиста, 4 строки `imprint_aliases`.

## 5. Бизнес-правила и краевые случаи

1. Поля Believe заперты: трек `title, version, isrc, durationMs`, релиз `title, upc, productType, releaseDate`
   (`SH/participant-identity.ts:32-34`); проверка `assertCatalogPatchAllowed` (`releases.service.ts:381`,
   `tracks.service.ts:500`); титры связанной записи — `409 credit_believe_owned` (`releases.service.ts:394`,
   `tracks.service.ts:503`); перенос трека между релизами у связанного трека — `409 catalog_believe_owned` (`tracks.service.ts:528`).
2. Титры заменяются целиком: список участников не пуст, первый — главный, роль `artist`, `origin=erp`
   (`releases.service.ts:392-414`, `tracks.service.ts:500-523`); участник должен быть на лейбле (`ensureCanonicalParticipantOnLabel`).
   При связи с Believe ERP-главный понижается, если у Believe главный есть (`catalog-credit-policy.ts:31-60`).
   Флаги `CATALOG_CREDIT_HTTP_FREEZE` (503 на правку титров) и `CREDIT_MULTI_ROLE_WRITES` (`catalog-credit-flags.ts`).
3. Удаление трека: `409 TRACK_LINKED_TO_RELEASE` и `409 TRACK_HAS_SPLITS` (`tracks.service.ts:694-698`); удаление релиза —
   только несвязанного с Believe (`releases.service.ts:449-455`). Повтор UPC на лейбле — 400 (`releases.service.ts:436-443`).
4. Треклист: трек того же лейбла, без повтора на релизе, номер уникален (`releases.service.ts:615-677`).
5. UPC сравнивается в нормализованном виде: обрезать, снять `.0`, только цифры, без ведущих нулей (`upc-tracks.ts:15-31`,
   «The catalog stores that form»). ERP хранит UPC с ведущими нулями (`normalizeUpc` / `assertUpc` 11–14 цифр,
   `ERP/packages/backend/src/shared/identifiers.ts`): при переносе нужно сопоставление, см. `план.md` §3.
6. Видимость: менеджер с областью «саблейблы» видит только треки и релизы своих саблейблов (`tracks.service.ts:881-891`);
   реестр саблейблов ему закрыт — `403 directory_closed` (`sublabel-registry.service.ts:43-46`).
7. Реестр саблейблов: пустое имя — `empty_name`; занятое написание — `alias_taken`; ключ другого лейбла —
   `cross_tenant_confirm`; удалить написание с источником нельзя — `alias_sourced` (`imprints.service.ts:206`,
   `sublabel-registry.service.ts:417`); слияние — `same_imprint`, `partner_mismatch`, `house_merge_refused`
   (`sublabel-registry.service.ts:219-235`); партнёр должен быть на лейбле — `partner_not_on_label`.
8. Атрибуция: шкала периодов непрерывна (`scale_not_continuous`, `attribution.service.ts:707`), назначить можно только
   активный саблейбл (`imprint_not_assignable`, `:601`), расхождение имени Believe — предупреждение `name_diverges`
   с подтверждением (`:302`, `acknowledge`); откат cutover запрещён после публикации (`cutover_published`, `:436`).
9. Лейбл: удалить нельзя при договорах (`labels.service.ts:144-150`); `companyId` меняет только суперадмин (`:118-120`).
10. Сопоставление ника: несколько участников — `ambiguous`; ключ компании вне лейбла — `alias_taken`; участника
    не создаёт (`nickname-map.service.ts`, `lookupWith`).

## 6. Права, секреты, побочные эффекты

- Права: CASL-субъекты `Track`, `Release`, `ReleaseTrack`, `TrackAlias`, `Imprint`, `UserLabel`, `Participant`,
  `ParticipantAlias`, `Split`; страницы — `catalog.view`, `settings.labels`; `SuperAdminGuard` на компаниях, создании и
  удалении лейбла, `attribution/port|cutover`.
- Секреты (только имена): `DATABASE_URL` (замки store-links открывают свой pg-клиент, `release-store-links-lock.ts:20`),
  `SPOTIFY_CLIENT_ID`, `SPOTIFY_CLIENT_SECRET`; флаги `RELEASE_STORE_LINKS_ENABLED`, `RELEASE_STORE_LINKS_CRON`,
  `CATALOG_CREDIT_HTTP_FREEZE`, `CREDIT_MULTI_ROLE_WRITES`, `ENTITLEMENT_PROJECTOR_*`.
- Побочные эффекты: запросы в Spotify; outbox в базу ботов (выдача и отзыв доступа менеджеров в Telegram-ботах);
  аватары лейблов и компаний в S3 (`AvatarsService`). Почты и уведомлений из каталога нет.

## 7. Что уже есть в нашей ERP

| zero-erp | ERP | Отличие |
|---|---|---|
| `Release` (UPC, название, дата) | `owners.releases` — реестр из экспорта Believe, ключ `(org, label, upc)`, миграция 0030, `facade/release-registry.ts`, `POST /releases/preview|preview/apply` (D-172, D-273, D-277); мета `owners.release_meta` + `release_platforms` (миграция 0040, D-265…D-268) | у нас нет ручного релиза до экспорта, нет `productType` (есть `release_meta.release_type` single/album/compilation) |
| `Track` (ISRC, название, версия, длительность) | `owners.tracks` (пары ISRC+UPC из отчётов, миграция 0003), `owners.track_meta` + `track_platforms` (миграция 0039, D-238, D-241) | у нас трек = ISRC; название и длительность — в мете |
| `ReleaseTrack` | пара ISRC+UPC в `owners.tracks` | нет номера трека и ручного треклиста |
| `TrackParticipant`, `ReleaseParticipant` | `track_meta.artists`, `release_meta.artists` — текст; `owners.artist_tracks` удалена (миграция 0037) | нет титров как связей с псевдонимом и ролью |
| `TrackAlias` | `links.song_isrc` (песня B17 → ISRC, D-184) | нет ASCAP work id на треке |
| `ReleaseStoreLink` (Spotify) | `release_platforms` / `track_platforms` от сборщика isrc-lookup (`scripts/catalog/load-isrc-lookup.ts`, ручной запуск, D-269) | у нас нет своего обращения к Spotify |
| `Imprint`, `ImprintAlias`, `SublabelObservedName` | `labels.sublabels` (миграция 0033, D-217), строки саблейбла выводятся из отчётов (`facade/sublabel-report.ts:212-235`, D-219, D-224), экраны P36/P37 (`pages/reference/sublabels`) | у нас нет хранимых написаний, Believe label id, партнёра, слияния |
| `AttributionPeriod` (релиз → саблейбл по периодам) | `links.sublabel_terms` (ISRC → саблейбл, процент доли лейбла, период с первого числа, документ; D-217, D-221) | у нас условие на ISRC и деньги; у них пометка релиза без денег |
| Ожидание сплита `house` / `bought_out` | сплит «100 % лейбл» без строк (D-175), выкупы (D-181) | у нас это версия сплита, не флаг трека |
| `Label` | `labels.labels` (имя), `label_aliases`, `label_accounts` (аккаунты Believe, D-169), страницы `pages/reference/labels` | нет юр. имени, адреса, директора, аватара |
| `Company` | организация `orgs.organizations` (D-170) | — |
| `UserLabel` (12 ролей, область саблейблов) | `auth.memberships` + `auth.user_labels` (D-171: `org_admin`, `label_manager`), страницы `pages/users`, `pages/system` | у нас 2 роли, область — лейблы, не саблейблы |
| `catalog/legacy-splits` | импорт сплитов `POST /splits/import` (D-172) | — |
| `catalog/integrity` | сигналы и чек-листы (`facade/onboarding.ts`, `GET /signals`) | у нас нет счётчика «трек без титров» |
| `catalog-mcp`, `catalog-ro` | MCP чтения по OpenAPI (D-177, D-180) | у нас нет прямой роли БД для агентов — и не нужна |
| `catalog/nicknames` | индекс псевдонимов `owners.artistIndex`, `links.zero_participant` (D-302) | см. `../participants/` |
| История лейбла трека | у zero-erp нет; у нас `owners.track_labels` (D-172, D-264) | наше шире |

## 8. Открытые вопросы владельцу

1. Нужны ли **титры** (кто артист трека на площадках, с ролью и главным) в ERP, или хватает текста `artists` меты?
   Ответ общий для `../splits/` и `../participants/`: их «каталог кредитов» — эти титры.
2. Нужен ли **ручной релиз до выхода** (до экспорта Believe), или это работа дистрибуции (`../distribution/`), а каталог
   ERP строится только по факту?
3. Нужен ли **номер трека** и тип продукта (`music/ringtone/video`) — для чего: экран, выгрузка в Viberate/таблицы, рингтоны?
4. Саблейблы: переносить ли 4 написания `imprint_aliases` и Believe label id; кто «партнёр» саблейбла в ERP —
   псевдоним, владелец или ничего?
5. Пометка релиза саблейблом (атрибуция) — нужна ли как навигация, или достаточно наших условий на ISRC?
6. Реквизиты лейбла (юр. имя, адрес, директор) — нужны ли для документов (`../documents/`)?
7. Доступ сотрудников по набору саблейблов (студии, задача zero `17_sublabel_single_source`, план 02) — нужен ли в ERP?
8. Боты, читающие `manager_labels`, — кто будет выдавать им доступ после заморозки zero-erp? Без ответа выдача и
   отзыв доступа в ботах при заморозке перестают работать (риск в `план.md` §7).
9. Ссылки на альбом Spotify: оставить ручной запуск сборщика isrc-lookup или нужен регулярный автоматический поиск?
