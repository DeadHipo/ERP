# participants (zero-erp) — спецификация для агента

Источник: код zero-erp, прочитан 2026-11-30 (рабочее дерево `0to8/zero-erp`, ветка, на которой оно стоит). Пути
бэкенда — от `apps/backend/src/`, фронта — от `apps/frontend/src/`, схемы — `apps/backend/prisma/schema.prisma`,
общие zod-схемы — `packages/shared/src/schemas/`. Строки указаны на эту ревизию; при сверке искать по имени.
Расчёт (earnings, settlement, finance-book) здесь не описан: только где модуль от него зависит.

## 1. Код

| Папка | Что | Главные файлы |
|---|---|---|
| `participants/` | ник, алиасы, лейблы, люди, реквизиты, PRO, онбординг, слияние | `participants.controller.ts` (723), `participants.service.ts` (924), `participant-merge.service.ts` (875), `participant-identity.service.ts` (435), `participant-canonical.ts`, `merge-rewrite-tables.ts`, `participant-payment-methods.service.ts` (536), `participant-performers.service.ts` |
| `participants/duplicates/` | очередь дубликатов, решения, автослияние | `participant-duplicates.controller.ts`, `participant-duplicates.service.ts` (962), `detect-pairs.ts`, `auto-merge-policy.ts`, `participant-duplicate-auto-merge.service.ts` |
| `performers/` | человек (performer), карточка человека, шифрование атрибутов | `performers.controller.ts`, `person-card.controller.ts`, `person-card.service.ts` (1088), `performer-attributes-crypto.ts`, `payment-method-secrets.ts` |
| `avatars/` | аватары в S3 (webp) | `avatars.service.ts`, `avatar-image.service.ts` |
| фронт `features/artists/` | список, каталог, дубликаты, карточка | `artists-page.tsx`, `artist-catalog-page.tsx`, `duplicates/duplicates-review-page.tsx` (933), `card/artist-card-routes.tsx`, `artist-api.ts` |

Маршруты фронта (`App.tsx:267-271`): `/artists`, `/artists/catalog`, `/artists/duplicates`,
`/artists/external-performers` → редирект на `/artists/catalog`, `/artists/:id/*`. Вкладки карточки
(`features/artists/card/artist-card-tabs.ts`): `''` (личное), `contracts`, `releases`, `tracks`, `splits`,
`balance`, `aliases`.

## 2. HTTP (префикс `/api`, гварды `JwtAuthGuard, LabelContextGuard, PoliciesGuard`, лейбл из заголовка `x-label-id`)

`participants.controller.ts`, класс под `can('read','Participant')` (`:87`):

| Метод и путь | Право (CASL) | Что |
|---|---|---|
| `GET /participants` | read Participant | список лейбла: `_start,_end,_sort,_order,q,type` (`:105`) |
| `POST /participants/server-side-rows` | read | страницы AG Grid (`:127`) |
| `POST /participants/find` | read | поиск строки в гриде (`:135`) |
| `POST /participants/merges` | read + **суперадмин** в сервисе (`participant-merge.service.ts:134`) | слияние группы `winnerId, loserIds[], dryRun, previewFingerprint` (`:144`) |
| `POST /participants/homonym-key` | read + **суперадмин** (`participant-homonym.service.ts:30`) | ключ омонима (два разных человека с одним ником) (`:167`) |
| `POST /participants/credit-origin-backfill` | **суперадмин** (`:189`) | разовое проставление происхождения кредитов |
| `POST /participants/export-ticket` | read | выгрузка |
| `GET /participants/similar?name=` | read, `TenantScoped` | похожие имена (`participantSimilarQuerySchema`: 2–200 символов) |
| `POST /participants` | create Participant | `{nickname, type?}` (`participant.schema.ts:14`) |
| `POST /participants/:id/avatar` | update Participant | multipart ≤ 10 МБ (`:80`) |
| `GET/POST /participants/:id/aliases`, `PATCH …/:aliasId`, `PATCH …/:aliasId/set-primary`, `DELETE …/:aliasId` | read / create / update / delete ParticipantAlias | алиасы |
| `GET/POST /participants/:id/labels`, `PUT /participants/:id/label`, `DELETE /participants/:id/labels/:linkId` | manage ParticipantLabel | лейблы участника |
| `GET /participants/performers/search`, `GET/POST /participants/:id/performers`, `PATCH/DELETE …/:linkId`, `PATCH …/:linkId/set-primary`, `GET …/:linkId/profile` | read Performer / create, update, delete ParticipantPerformer | человек за ником |
| `GET/PUT /participants/:id/performers/:linkId/attributes/:attributeName` | read / update PerformerSensitiveAttribute (`artists.personal.sensitive`) | зашифрованные поля, каждое чтение пишет `performer_attribute_access` |
| `GET/POST/DELETE /participants/performers/:performerId/aliases[/:aliasId]` | read / manage PerformerAlias | алиасы человека |
| `GET/POST /participants/:id/payment-methods`, `PATCH …/:pmId`, `PATCH …/:pmId/set-primary\|activate\|deactivate`, `DELETE …/:pmId` | read / manage ParticipantPaymentMethod | реквизиты |
| `GET /participants/:id/splits` | read | доли участника на лейбле (то же, что `GET /splits/participant-memberships/:participantId`) |
| `GET/POST /participants/:id/pro-registrations`, `GET/PATCH/DELETE …/:regId` | read / manage ParticipantProRegistration | PRO |
| `GET/PATCH /participants/:id/onboarding` | read / manage ParticipantOnboarding | чек-лист |
| `GET /participants/:id`, `PATCH /participants/:id`, `DELETE /participants/:id` | read / update / delete Participant | карточка; PATCH только `avatarKey, type` (`participant.schema.ts:19`) |

`participant-duplicates.controller.ts` (`/participants/duplicates`): `GET /` (`q, segment`), `GET /roster`,
`GET /participants/:participantId/context`, `GET /participants/:participantId/works` — read Participant;
`POST /reject`, `POST /merge` — manage Participant.

`splits/participants.controller.ts` (`/splits/participants`, read Split): `GET /search` — поиск участника для
редактора сплита (артисты лейбла и внешние).

`performers/performers.controller.ts` (`/performers`): `GET /` (read Performer), `PATCH /:id` (update Performer).
`performers/person-card.controller.ts` (`/documents/people`, CRUD карточки человека, локали, запросы) относится к
документам (см. папку документов/договоров, если её описывает другой агент).

Права по умолчанию (`prisma/seed.ts:122-160`): `label_manager` имеет `artists.view` и `artists.manage`
(значит, создаёт, правит, сливает дубликаты своих лейблов); `finance_manager` — нет `artists.*`. Набор действий
прав: `common/casl/casl-ability.factory.ts:298-330`. `artists.personal.sensitive` — отдельное право на ПДн.

## 3. Модель данных (Prisma)

- `Participant` (`schema.prisma:679`, `participants`): `id`, `type ParticipantType` (artist, featured_artist, mc,
  producer, songwriter, composer, sound_engineer, mixer, label, manager, sample_author, other; `:664`), `companyId`,
  `avatarKey`, `paymentDelegateId` (самоссылка: кому платить вместо участника), `mergedIntoId` (цепочка слияний).
  Уникально `(id, companyId)`. **Участник принадлежит компании, не лейблу**; к лейблу — через `ParticipantLabel`.
- `ParticipantAlias` (`:747`): `name`, `normalizedName`, `homonymKey` (по умолчанию `''`), `isPrimary`,
  `validFrom/validTo`. Уникально `(companyId, normalizedName, homonymKey)` — один ник = один участник в компании,
  если не задан ключ омонима. Нормализация: `trim → lower → схлопнуть пробелы` (`packages/shared/src/participant-identity.ts:37`).
- `ParticipantLabel` (`:861`): `participantId, labelId, boughtOffRights` (флаг «права выкуплены»; пишется всегда
  `false`, `participants.service.ts:889,915`, `participant-identity.service.ts:374,395`). Уникально `(participantId, labelId)`.
- `ParticipantMerge` (`:775`, статусы pending/applied/skipped/failed), `ParticipantMergeRowEvent` (`:796`: таблица,
  pk, before/after json — журнал для отката), `ParticipantIdentityReview` (`:819`: решение по паре на лейбле,
  rejected/merged, отпечаток улик), `CreditOriginBackfillReview` (`:847`).
- `Performer` (`:1630`): ФИО, email, telegram, discord, дата рождения, адрес, страна, телефон, `primaryLocale`,
  `companyId`. `ParticipantPerformer` (`:1663`, isPrimary), `PerformerAlias` (`:1678`),
  `PerformerSensitiveAttribute` (`:1690`, `ciphertext`, версия), `PerformerAttributeAccess` (`:1705`, журнал
  чтения/изменения), `PerformerLocale` (`:1721`), `PerformerProfileEvent` (`:1740`), `PerformerIdentityDocument`
  (`:1755`, только вид документа; данные — в зашифрованном атрибуте), `PerformerGuardian` (`:1770`).
- `ParticipantPaymentMethod` (`:1596`): по `(participantId, labelId)`; `methodType` tipalti/paypal/easystuff/
  bank_transfer (`:1589`), `isActive`, `isPrimary`, `accountId`, `accountEmail`, банковские поля и их `*_cipher`,
  `activatedAt`, `deactivatedAt/By`.
- `ParticipantProRegistration` (`:1547`): уникально `(participantId, proOrganization)`; `ipiNumber`, `memberCode`, `artistCode`, `rawCode`.
- `ParticipantOnboarding` (`:1564`): уникально `(participantId, labelId)`; 10 булевых полей.
- `ParticipantNicknameDecision` (`:1533`) и `ParticipantContract` (`:937`) — модуль договоров.
- Ссылки на участника из других доменов (их переписывает слияние, `merge-rewrite-tables.ts:16-80`): алиасы, лейблы,
  договоры, `contract_work_participants`, PRO, онбординг, реквизиты, люди, `track_participants`,
  `release_participants`, `split_participants`, `split_payee_credit_overrides`, `track_buyout_settlements`,
  `financial_entries`, `finance_import_rows`, `finance_calculation_run_items`, `finance_recoup_policies`,
  `believe_artist_participant_links`, `imprints.partner_id`, `soundon_artist_tokens`, `cabinet_account_participants`,
  `participants.payment_delegate_id`.

## 4. Бизнес-правила и краевые случаи

1. Создание по нику — «найди или создай» в компании (`participants.service.ts:590-617`,
   `participant-identity.service.ts`): существующий ник возвращается (`identityResolution: 'existing'`), несколько
   кандидатов — `409 identity_ambiguous` с `candidateCount`. Создание сразу привязывает к текущему лейблу
   (`participant-identity.service.ts:374`).
2. Добавление алиаса делает его основным, старый основной закрывается (`validTo = now`) — **кроме** участника,
   связанного с артистом Believe: тогда новый алиас неосновной (`participants.service.ts:660-738`). Занятый в
   компании ник — конфликт (`throwAliasKeyConflict`); повторное использование того же ника — `reuse`.
3. Нельзя удалить основной и последний алиас (`:851`, `:855`). Нельзя отвязать последний лейбл (`:903`).
4. Удаление участника запрещено при договорах (`:630-650`, `409`). Иначе удаляется: кредиты трека уходят каскадом,
   а в строках сплитов FK `split_participants.participant_id` стоит `ON DELETE SET NULL` (миграции Prisma) —
   **строка доли остаётся без участника** (комментарий `:648` говорит «cascade», код FK — нет). В ERP такого
   удаления быть не должно: псевдоним не удаляется, только сливается.
5. Любая запись по участнику сначала идёт по цепочке `mergedIntoId` к живому (`participant-canonical.ts`, глубина
   ≤ 16, цикл → `409 participant_merged`). Для записи в сплит нужен живой участник **с привязкой к лейблу**
   (`ensureCanonicalParticipantOnLabel`, иначе `400 Participant is not linked to this label`).
6. Слияние (`participant-merge.service.ts`): только суперадмин (`:134`); предпросмотр с отпечатком, применение
   отказывает, если отпечаток устарел (`:203`); при записях начислений в прогонах — `409 earnings_run_entry` (`:783`);
   неизвестная связь участника → отказ (`:799`). Откат — только на копии базы (`undoOnCopy`) и PITR в проде.
7. Дубликаты (`duplicates/`): уровни A–D, сигналы `spotify_apple, spotify_only, apple_only, ipi, catalog_twin,
   similar_name`, вето `spotify_mismatch, apple_mismatch, pro_mismatch` (`detect-pairs.ts`). Слияние из очереди:
   флаг `PARTICIPANT_DUPLICATES_MERGE_ENABLED`; пара, затрагивающая лейбл без `artists.manage` у пользователя, —
   `403 cross_label_merge_requires_super_admin` (`participant-duplicates.service.ts:690-712`). Автослияние
   (`auto-merge-policy.ts`): не при кабинете артиста, вето, уровне C, решении человека; без Believe у обоих —
   только по сильному id; флаг `PARTICIPANT_DUPLICATES_AUTO_MERGE_ENABLED`; вызывается из синка Believe.
8. Реквизиты: открытые банковские поля пишутся только при `PAYMENT_PLAINTEXT_DUAL_WRITE != 0`
   (`performers/payment-method-secrets.ts:27-32`); при расхождении шифра и открытого текста — ошибка.

## 5. Внешнее, секреты, побочные эффекты

Переменные (только имена): `PERFORMER_ATTRIBUTES_KEY`, `PAYMENT_PLAINTEXT_DUAL_WRITE`,
`PARTICIPANT_DUPLICATES_MERGE_ENABLED`, `PARTICIPANT_DUPLICATES_AUTO_MERGE_ENABLED` (+ лимиты автослияния в
`participant-duplicate-auto-merge.service.ts:21-30`), настройки S3 модуля `storage`. Почты и Telegram у модуля
нет. Кэши списков (`invalidateListCaches`) — Redis.

## 6. Что уже есть в ERP

| zero-erp | ERP | Где |
|---|---|---|
| Participant (ник) | псевдоним `owners.artists` (`pseudonym`, `pseudonym_norm`, `owner_id`, `merged_into`) | `packages/backend/src/modules/owners/schema.ts` |
| Performer (человек) | владелец `owners.owners` (`kind person|label`, `name`, `ipi`) — юридическая сторона, без ПДн | там же |
| ParticipantAlias | `owners.owner_aliases` — алиасы **владельца**, не ника; у ника одно написание | там же |
| ParticipantLabel | нет таблицы: метка лейбла у ника выводится из ISRC его сплитов (`facade/viewer.ts`, D-171) | — |
| ParticipantPaymentMethod | `settlements.payees` (владелец, канал tipalti/easystaff/other, `payee_ref`, статус) — без банковских полей | `modules/settlements/schema.ts:54` (D-176) |
| ParticipantProRegistration | `owners.owners.ipi` (одно поле) | — |
| ParticipantOnboarding | чек-листы `GET /onboarding` — лейбла/организации, не артиста | `facade/onboarding.ts` (D-172) |
| слияние | `POST /owners/merge` (approve), `mergeArtists` в модуле без маршрута (скрипт `scripts/reconcile/merge-duplicate-nicks.ts`) | `modules/owners/service.ts:1089` |
| дубликаты | `GET /artists/duplicates` — группы по нормальному имени | `facade/search.ts:59` |
| id участника zero | `links.zero_participant` (D-302): 1 156 участников сплитов, 1 078 `name_isrc`, 16 `name`, 62 без пары. **Пока включён `ZERO_SPLITS_FILE` (D-303), карту читают деньги**: `facade/zero-splits-source.ts` переводит строку zero в псевдоним через неё; строка участника без пары выпадает и её доля — лейблу (265 строк) | `migrations/postgres/0044_zero_participants.sql`, `facade/zero-map.ts` |
| «сопоставить свободное написание» (`POST /catalog/nicknames/confirm`, `catalog/nickname-map/nickname-map.controller.ts:33`, manage ParticipantAlias) | нет; заменяется «найди или создай» с алиасами ника (план P2–P3) | — |
| проверка похожих при создании | `409 possible_duplicate` у `POST /artists` (`api/routes/owners.ts:75`) | — |
| вкладка «Баланс» | `GET /zero/participants/:id/balance` (D-304, D-307) | `api/operations.ts:566` |
| экраны | P-страницы артистов, владельцев, дубликатов | `packages/frontend/src/pages/reference/artists/`, `pages/artists/`, `pages/owners/` |

Отличия, важные для переноса:
- В zero-erp **платят участнику** (и его `paymentDelegate`), в ERP — **владельцу через псевдоним**. Участник без
  владельца у нас — деньги в C `artist_without_owner`.
- В zero-erp тип участника (MC, продюсер, …) — свойство участника; у нас MC — метка строки сплита `is_mc` (D-216).
- В zero-erp один ник = один участник в компании (уникальный индекс), у нас дубликаты ников возможны и сливаются.
- Слияние у нас переписывает только `merged_into` и договоры; деньги читают выжившего через индекс. Модульный
  `mergeArtists` (`modules/owners/service.ts:1089-1110`) не проверяет D-126 (строка у одного и участие у другого на
  том же ISRC и дате), две строки обоих ников в одной версии сплита, холды ника (`settlements.holds.artist_id`,
  D-292), выплаты ника (D-291) и `allocation` проигравшего (D-181) — сейчас его зовёт только скрипт
  `scripts/reconcile/merge-duplicate-nicks.ts`.
- Метка лейбла ника (`Viewer.visibleSets().artistIds`, `facade/viewer.ts:161`) выводится из его сплитов и участий:
  ник без единой строки менеджеру не виден, пока не попадёт в версию сплита.

## 7. Открытые вопросы владельцу

1. Персональные данные людей (ФИО, паспорта, опекуны, контакты) и реквизиты банков: переносить в ERP вообще?
   По умолчанию — нет, остаются в zero-erp до решения о кабинете/выплатах.
2. `paymentDelegateId` (участник платит другому участнику): сколько таких и что это у нас — тот же владелец у двух
   псевдонимов или отдельный получатель? По умолчанию: тот же владелец.
3. Права: менеджер лейбла в zero-erp сливает дубликаты своих лейблов. У нас менеджер ников уже создаёт
   (`POST /artists` — `write artists org`, в `tests/helpers/manager-answers.ts` код `O` = разрешено), но не сливает
   (`POST /owners/merge` — `x`, `approve`) и не назначает владельца (`POST /artists/:id/owner` — `x`). Вопрос один:
   давать ли менеджеру слияние ников своих лейблов? По умолчанию — нет (слияние двигает деньги, это `approve`).
4. 62 участника без псевдонима (D-302): 59 «новых» создать псевдонимами без владельца (их доли, пока включён D-303,
   переходят от лейбла в C `artist_without_owner`), 3 известных (два других написания известного ника, один там, где
   у ERP другой псевдоним) — решением оператора `--overrides`. По умолчанию — так.
5. Нужен ли нам «ключ омонима» (два разных человека с одним ником)? У нас имя ничего не решает; по умолчанию — нет.
6. IPI участников (PRO): не переносить (у ника нет поля, у созданных ников нет владельца) — по умолчанию; иначе
   правило «IPI → владелец ника, если поле пустое» со списком расхождений.
7. Заморозка участников в zero-erp в день переключения сплитов: выключить `PARTICIPANT_DUPLICATES_MERGE_ENABLED` и `PARTICIPANT_DUPLICATES_AUTO_MERGE_ENABLED` (слияние переписывает `split_participants`, `merge-rewrite-tables.ts:38`, и ломает карту). По умолчанию — да; синк Believe продолжает создавать участников, это не мешает.
