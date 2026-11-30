# Спецификация: документы и договоры zero-erp, сопоставление с ERP

Для AI-агента. Пути zero-erp даны от `/Users/nearlydeadhipo/Desktop/0to8/zero-erp/`, а `apps/backend/` сокращён до `be/`. Пути ERP даны от корня репозитория ERP.

Источник — чтение кода на 2026-11-30. Ничего не запускалось.

Расчёт zero-erp сюда не входит: earnings, earning-rules, royalty-engine, settlement. Он упомянут только там, где на него ссылаются модули.

## 0. Состав и объём

| Папка | Строк | Суть |
|---|---|---|
| `be/src/contracts` | 7 475 | Договор артиста:<br>- стороны, подписанты;<br>- файлы карточки;<br>- срок;<br>- реестр лейбла;<br>- воркер входящих PandaDoc. |
| `be/src/contract-drive` | 5 636 | Шаблоны в Google Docs:<br>- токены, ревизии;<br>- рендер;<br>- приём папок Drive. |
| `be/src/documents` | 5 667 | Задачи Telegram-бота документов:<br>- отдельная БД;<br>- файлы в S3;<br>- запросы данных;<br>- уведомления. |
| `be/src/documents-agent` | 4 050 | Каталог действий для агента (HTTP и MCP), автопроход на DeepSeek. |
| `be/src/pandadoc` | 2 635 | Вебхук, входящие события, HTTP-провайдер, автомат статусов. |
| `be/src/contract-signing` | 1 917 | Наблюдение за подписанием:<br>- очереди;<br>- напоминания, волна, эскалация;<br>- сигналы в Telegram. |
| `be/src/royalty-agreements` | 324 | Обоснование правила начисления. Относится к расчёту. |
| `be/src/artist-earnings-contracts` | 940 | Только интерфейсы портов расчёта и тестовые подделки. |
| `apps/frontend/src/features/documents` | около 21 000, 174 файла | Экраны `/documents/*`. |

**Несоответствия документации и кода, проверенные по коду:**
- BullMQ в договорах и подписании нет. Воркеры сделаны на `setInterval` с флагами. BullMQ есть только в агенте: очередь `documents-intake`.
- `createContractOnce` (`be/src/contracts/create-contract-once.ts`) вызывается только из спеки.
- Таблица `contract_work_matches`, на которую опирается `docs/tasks/contract-track-match/plan.md`, удалена миграцией `be/prisma/migrations/20261113150000_drop_contract_kind_graph/migration.sql:26`. В `schema.prisma` её нет. Связь работы с треком сейчас — это `ContractWork.trackId`.
- В `docs/tasks/03_documents_as_is` записано, что «событие провайдера никогда не ставит signed». В коде `document.completed` переводит договор в `completed`: `be/src/pandadoc/record-move.ts`, применяется в `be/src/contracts/contract-documents.service.ts:457-515`.
- Задача 14 в README помечена «не закоммичено, флаг 0». На самом деле код в `a5f40b91`, а в `docker-compose.prod.yml:212-214` у `sync-worker` стоит `CONTRACT_DRIVE_INTAKE: "1"`.

## 1. HTTP-маршруты

**Общие правила:**
- Глобальный префикс `/api`.
- Если не сказано иное, guards такие: `JwtAuthGuard, LabelContextGuard, PoliciesGuard` и `@TenantScoped()`.
- Лейбл берётся из заголовка `X-Label-Id`.
- Права задаются через `@CheckPolicies(ability.can(action, Subject))` (CASL).

### 1.1 `participants/:id/contracts` — `be/src/contracts/participant-contracts.controller.ts`
На классе стоит `read Participant`. Чтение требует `read ParticipantContract`, запись — `manage ParticipantContract`.

| Метод | Путь | Строка | Что делает |
|---|---|---|---|
| GET | `:id/contracts` | 53 | Список договоров (`_start/_end/_sort/_order/q`) |
| GET | `:id/contracts/:contractId` | 76 | Снимок договора |
| PATCH | `:id/contracts/:contractId` | 86 | Правка договора |
| DELETE | `:id/contracts/:contractId` | 98 | Удаление (только черновик) |
| POST | `:id/contracts/drafts` | 108 | Новый черновик |
| POST | `:id/contracts/:contractId/parties` | 118 | Добавить сторону |
| PATCH | `:id/contracts/:contractId/parties/:partyId` | 130 | Править сторону |
| POST | `:id/contracts/:contractId/signatories` | 151 | Добавить подписанта, upsert по (party, email) |
| PATCH | `:id/contracts/:contractId/signatories/:signatoryId` | 162 | Править подписанта |
| POST | `:id/contracts/:contractId/reopen` | 180 | Вернуть `prepared` в `draft` |

Снимок guards: `participant-contract-routes.snapshot.json`.

Ещё один маршрут: `POST participants/:id/contracts/:contractId/documents/:documentId/send`, `be/src/contracts/contract-documents.controller.ts:22`. Он отправляет черновик PandaDoc.

### 1.2 `documents/contracts` — `be/src/contracts/documents-contracts.controller.ts`
Чтение требует `read ParticipantContract`, запись — `manage ParticipantContract`.

| Метод | Путь | Строка | Что делает |
|---|---|---|---|
| GET | `/` | 56 | Реестр лейбла |
| GET | `status-counts` | 71 | Счётчики по статусам |
| GET | `drive-sightings` | 77 | Файлы с Диска, ещё не привязанные |
| POST | `drive-sightings/:id/draft` | 83 | `{templateId}` → черновик и строка `source_doc` |
| POST | `drive-sightings/:id/signature` | 93 | `{contractId}` → подписанный файл |
| POST | `drafts` | 103 | Черновик без артиста |
| GET | `:id` | 112 | Договор и `cardFiles` |
| GET | `:id/values` | 120 | Форма шаблона |
| POST | `:id/artist` | 126 | Назначить участника |
| DELETE | `:id` | 136 | Удаление |
| PUT | `:id/values` | 142 | Значения токенов, только `draft` |
| POST | `:id/working-files` | 152 | Рендер DOC и PDF, `draft → prepared` |
| POST | `:id/send` | 159 | PandaDoc, `prepared → signature_pending` |
| POST | `:id/term` | 166 | `{expiresAt \| null}` |
| POST | `:id/term/decision` | 179 | `{decision: release\|renew}` |
| POST | `:id/term-responsible` | 192 | Ответственный за срок |
| POST | `:id/pdf-versions` | 205 | Новая версия PDF |
| POST | `:id/signed-files` | 212 | multipart `signedPdf` + `signedDoc` (≤ 25 МБ каждый) → `completed` |
| POST | `server-side-rows` | 241 | AG Grid SSRM, до 10 000 строк |

### 1.3 `contract-templates` — `be/src/contract-drive/contract-templates.controller.ts:109-113`
Субъект прав — `ContractTemplateDraft`. Действия `read`, `create`, `update`, `manage`.

| Метод | Путь | Что делает |
|---|---|---|
| GET | `signed`, `ready`, `sources`, `` (`?status`) | Списки |
| GET, POST | `by-drive-file/:fileId/{inventory,library,markers,tokens,status,card}` | Работа по id файла на Диске; POST библиотеки требует заголовок `X-Library-Revision` |
| DELETE | `by-drive-file/:fileId/tokens/:tokenId` | Удалить токен |
| POST | `scan` | `manage`; при занятом замке отвечает 409 |
| GET, POST | `:id/code-gap` | Расхождение кодов с библиотекой |
| GET | `:id` | Один шаблон |
| GET, PUT | `:id/compose` | Личное заполнение (оптимистичная `version`) |
| POST | `` и `intake` | Требуют `Idempotency-Key` длиной 8–128 |
| POST | `:id/{edit-access,inventory,term-rule,status,card,label}` | Изменения шаблона |
| DELETE | `:id` | Снимает только привязку, сам Doc остаётся на Диске |

### 1.4 Подписание — `be/src/contract-signing/*.controller.ts`
Субъект прав — `ParticipantContract`.
- `documents/signing` (`signing.controller.ts:25-30`):
  - `POST server-side-rows`, `GET queue-counts` — чтение;
  - `GET responsible-candidates` — `manage`;
  - `GET :id` — чтение;
  - `POST :id/remind`, `POST :id/revoke` (void в PandaDoc, нужен outbound-флаг), `PATCH :id/responsible`, `POST|DELETE :id/pause`, `POST|DELETE :id/bind` — `manage`.
- `POST documents/contracts/:id/remind` (`signing.controller.ts:194-208`).
- `documents/signing-admin`, guards `JwtAuthGuard, SuperAdminGuard`:
  - `POST unassigned/server-side-rows`;
  - `POST assign-label` (≤ 100);
  - `POST wave/summary`;
  - `POST wave/approve` (без сводки отвечает `summary_required`).
- `documents/archive`: `POST server-side-rows`. Очереди: `active`, `expiring` (≤ 90 дней), `expired`, `undated`, `perpetual`, `closed`, `unbound` (`signing-query.service.ts:74-147`).

### 1.5 PandaDoc — `be/src/pandadoc/`
- `POST /pandadoc/webhook`, без guards (`pandadoc-webhook.controller.ts:16`). Проверка вебхука:
  - подпись передаётся в `?signature=`;
  - сравнивается HMAC-SHA256 hex сырого тела на секрете `PANDADOC_WEBHOOK_SECRET` через `timingSafeEqual` (`pandadoc-inbox.service.ts:177-185`);
  - пустое тело, отсутствие секрета или несовпадение дают 401.
- Каждое событие записывается в `ContractProviderEvent` со статусом `pending`. Идентификатор события: `payload.id`, иначе `event_id`, иначе sha256 тела. Повтор по P2002 пропускается (`:28-54`).
- `GET /pandadoc/diagnostics`: `JwtAuthGuard, SuperAdminGuard`.

### 1.6 Задачи бота — `be/src/documents/documents.controller.ts`
- Префикс `documents`. Чтение требует `read DocsBotTask`, запись — `manage DocsBotTask`. На всех маршрутах, кроме `POST tasks`, стоит `@AllowAllLabelsList()`.
- Маршруты: `tasks/server-side-rows`, `tasks/export-ticket`, `tasks/find`, `tasks/stats`, `POST tasks`, `sender-candidates`, `erp-manager-candidates`, `tasks/:id/messages` (курсор), `tasks/:id/data-requests` (GET и POST), `data-requests/:id/{close,reopen,invitations}`, `tasks/:id/messages/:messageId/presign`, `PATCH tasks/:id/{status,sender,erp-manager,title,comment,manager-notified}`, `PATCH tasks/:id/messages/:messageId/{text,file}`, `POST tasks/:id/messages/file`, `POST tasks/:id/data-requests/:requestId/files`, `DELETE tasks/:id` (мягкое удаление). Строки 95–446.
- `documents/diagnostics`: только SuperAdmin.

### 1.7 Агент — `be/src/documents-agent/documents-agent.controller.ts:12-27`
- `POST /documents/agent/actions`. Guards `JwtAuthGuard, LabelContextGuard`. Тело проверяется по `documentsAgentActionSchema`: 136 действий, `packages/shared/src/schemas/documents-agent.schema.ts`.
- Те же действия подключены как MCP-инструменты в общий `/mcp` (`be/src/mcp/mcp.controller.ts:32`). Имя инструмента — действие с `_` вместо `.`.

### 1.8 Royalty agreements — `be/src/royalty-agreements/royalty-agreements.controller.ts`
- Маршруты: `POST /`, `POST :agreementId/versions`, `PATCH :agreementId/status`, `GET versions/:versionId`.
- Сущность — обоснование `EarningRuleVersion` (расчёт). В ней нет процентов и порога. Модуль также импортирует `external-api.module.ts`.

## 2. Модель данных

### 2.1 Основная схема, `be/prisma/schema.prisma`

**`ParticipantContract`** (`:937`, `participant_contracts`)
- Поля:
  - `participantId?` (до назначения артиста равен null), `labelId`, `contractStatus?`, `agreementNumber?`, `version`;
  - `contractDate`, `releaseDate` (Date);
  - `templateId?`, `templateRevisionId?`, `templateValues` (Json);
  - `preparedAt`, `sentAt`, `signedAt`, `cancelledAt`, `archivedAt`, `expiresAt`;
  - `supersedesContractId` (@unique, наследник);
  - `origin`;
  - срок: `termState`, `expiresSource`, `noticeDeadlineAt`, `renewalCount`, `termDecision`, `termDecidedAt`, `termDecidedById`, `termSignalStage`, `termResponsibleUserId`.
- Уникальность и индексы:
  - `@@unique([id,labelId])`;
  - частичный уникальный индекс `participant_contracts_root_number_uidx (label_id, agreement_number) WHERE supersedes_contract_id IS NULL AND agreement_number IS NOT NULL` (миграция `20260925130000_contract_root_number_unique`).
- Удаление метки или участника при наличии договоров запрещено: FK `ON DELETE RESTRICT`, `participant-contract-retention.ts`.
- Обратные связи: `Split.sourceContractId` и `Split.sourceContractWorkId` (`:2535-2538`). Сплит zero-erp может ссылаться на договор и его работу.

**`ContractStatus`** (`:876`): `draft, prepared, signature_pending, completed, cancelled, expired, superseded`.

**`ContractParty`** (`:1028`)
- Поле `sourceType`: `performer | label | external`.
- Для лейбла `sourceId == labelId`. У внешней стороны `sourceId` нет.
- Уникальность `[labelId, draftCreatedPerformerId]`.

**`ContractSignatory`** (`:1057`): FK на сторону `(partyId, contractId, labelId)`.

**`ContractWork`** (`:1081`, `contract_works`)
- Поля:
  - `title`, `duration`;
  - `compositionShare`, `recordingShare` (Decimal 18,6);
  - `digitalRoyalty`, `adRoyalty`, `collectionRoyalty`, `syncRoyalty`, `royaltyPercent`, `royaltyBase`;
  - `isrc`, `releaseDate`, `sampledTitle`, `sampledYear`, `trackId?`, `sortIndex`, `requestKey`;
  - флаги `*Overridden`, `extraValues`.
- Уникальность `[labelId, contractId, requestKey]`.
- `ContractWorkParticipant` (`:1127`).

**`ContractRelease`** (`:2734`): уникальность `[contractId, releaseId]`.

**`ContractDocument`** (`:1149`)
- `operationKey` @unique.
- `purpose`: `working_doc | working_pdf | signed_pdf | signed_doc | source_doc`.
- Флаг `isCurrent` с частичным уникальным индексом `contract_documents_one_current WHERE is_current` (создан миграцией).
- Поля `providerDocumentId`, `providerStatus` (строка), `sendState` (`pending, sending, confirmed, failed`), `attemptCount`, `nextAttemptAt`, `claimedAt`, `closureReason`, `signedDriveFileId`, `expirySet`, `sentAt`, `sentByUserId`.

**`ContractProviderEvent`** (`:1186`)
- Уникальность `providerEventId`.
- Статусы `pending, processing, processed, dead`.
- Индекс `(status, nextAttemptAt, createdAt)`.

**Подписание**
- `SigningDocument` (`:1282`):
  - уникальность `providerDocumentId`, `contractDocumentId`, `boundContractId`;
  - `origin` `erp | external`, `labelSource` `contract | manual`;
  - `outcome` `waiting | signed | declined | revoked | lapsed`;
  - сроки и пауза, `responsibleSource` `sender | task_manager | sender_email | manual`.
- `SigningRecipient`.
- `SigningEvent`: `dedupeKey` @unique; `source` `manual | agent | system | schedule | wave`.
- `SigningAutomationState`: одна строка `id='global'`, аренда на 5 минут.
- `SigningSignal`: `dedupeKey` @unique; `state` `pending | sent | skipped | failed`.

**Шаблоны**
- `ContractTemplateDraft` (`:1399`):
  - уникальность `(labelId, operationKey)`, `(labelId, driveFileId)`;
  - статусы `draft, approving, approved, archived`;
  - поля `tokenLibrary` и `tokenLibraryRevision`, `inventorySchema` и `inventoryVersion`, `termRule`.
- `ContractTemplateRevision` (`:1436`): уникальность `(labelId, templateId, number)`; снимок библиотеки, инвентаря и правила срока.
- `ContractDriveSighting` (`:1458`): уникальность `(labelId, driveFileId)`; поля `folderRole`, `tokenReading`, `authorCodes`, `foreignBraces`, `missingAt`.
- `ContractTemplateDraftEvent`, `ContractTemplateComposeDraft` (уникальность `(labelId, userId, templateDraftId)`).

**Агент**
- `ContractAutoDraft` (`:999`): PK `(labelId, docsTaskId)`, уникальность `(labelId, contractId)`.
- `DocumentAgentNotice` (`:1014`).

**Срок**
- `ContractTermState`: `no_rule, awaiting_release, dated, perpetual`.
- `ContractExpiresSource`: `rule, manual`.
- `ContractTermDecision`: `release, renew`.

**`RoyaltyAgreement`, `RoyaltyAgreementVersion`, `RoyaltyAgreementParty`** (`:3085-3160`). Относятся к расчёту, не переносятся.

### 2.2 БД бота, `be/prisma/docs-schema.prisma`
- Отдельный Prisma-клиент `@prisma-client-docs`, переменная `DOCS_DATABASE_URL`.
- DDL принадлежит боту. Делать `migrate` или `db push` запрещено (`:1-9`).
- Модели:
  - `DocsBotTask` (`docs_tasks`): статус строкой `new, in_progress, missing_data, sent, signed`, наследие `open` и `closed`; поле `tenantSlug`;
  - `DocsBotMessage`, `DocsBotMessageCard`, `DocsSchemaMigration`, `DocsDataRequestProducer`;
  - `DocsDataRequest`: уникальность `(sourceSystem, externalRequestId)`;
  - `DocsDataRequestResponse`.
- При старте backend добавляет колонки в `docs_tasks` через `ALTER TABLE … ADD COLUMN IF NOT EXISTS` (`documents-schema-bootstrap.service.ts`).

## 3. Бизнес-правила и краевые случаи

### Переходы договора
| Переход | Условие и место в коде |
|---|---|
| `draft → prepared` | Рендер, `contract-card-files.service.ts:274`: `updateMany … where contractStatus='draft'` |
| `prepared → draft` | `participant-contracts.service.ts:729`. Только если текущий документ в `document.draft` или упал до отправки; документ при этом удаляется |
| `prepared → signature_pending` | Отправка, `card-files:325` |
| `prepared \| signature_pending → completed` | Регистрация пары PDF и DOC (`card-files:389`) или привязка с Диска, когда есть обе роли |
| События PandaDoc | `record-move.ts`. Применяются только к текущему документу и только если статус не `draft`, `superseded` или конечный |

События PandaDoc переводят так:
- `sent` или `viewed` → `signature_pending`;
- `completed` → `completed`;
- `voided` → `expired`;
- `declined` → `cancelled`;
- `error` или `failed` до отправки → `back_to_prepared`;
- `void` при замене → `back_to_prepared`.

### Редакции и удаление
- Когда наследник завершён, источник получает `superseded` (`contract-documents.service.ts:483`).
- Удаление черновика-наследника возвращает источник в `prepared`. Если у источника есть `sentAt`, `cancelledAt`, `signedAt` или `archivedAt`, удаление отклоняется (`participant-contracts.service.ts:468`).
- Удалить можно только черновик без `contract_documents` (`:442`).
- Стороны и подписанты меняются только в `draft`, под `FOR UPDATE` (`:754`).

### Номер договора
- При нарушении уникальности возвращается 409.
- Если индекс отсутствует, возвращается 503 (`:1006`). Проверка идёт через `pg_indexes`.
- Наследник берёт номер корня. Сменить его нельзя: 400 (`:406`).

### Статусы провайдера
- Статус провайдера только растёт (`provider-status.ts`).
- Конечные статусы: `completed, declined, cancelled, voided, error, failed`.

### Входящие события и отправка
- Событие захватывается через `UPDATE … FOR UPDATE SKIP LOCKED`.
- Аренда 15 минут, до 5 попыток, затем статус `dead`. Повтор через 60 с (`pandadoc-inbox.service.ts:56-124`).
- По `document.completed` подписанный PDF выгружается на Диск (`contract-documents.service.ts:364-376`).
- Отправка (`contract-card-files.service.ts:592-640`):
  1. PDF.
  2. Захват `ContractDocument` с ключом `send-<id>`.
  3. upload.
  4. Срок 30 дней, если подписание запущено.
  5. До 8 опросов статуса `document.draft` с интервалом 2 с.
  6. `send`.
- Получатели берутся из тегов шаблона: слот 1 — артист, слот 2 — лейбл (`template-signature-recipients.ts`). Без шаблона нужен подписант-артист и подписант-лейбл.

### Рендер шаблона (`contract-template-render.ts:61-82`)
1. Копия в папку `draft`.
2. Любой `{{…}}`, которого нет в библиотеке или инвентаре, — отказ.
3. `replaceAllText`, заполнение таблицы.
4. Повторная проверка: не должно остаться ни одного `{{…}}`.
5. Экспорт в PDF. При ошибке копия уходит в корзину.

Включается флагом `CONTRACT_DRIVE_RENDER=1`.

### Утверждение шаблона и приём с Диска
- Шаблон утверждается, только если коды в тексте совпадают с библиотекой. Ревизия — это копия на Диске (`contract-drive.service.ts:896-1015`).
- Приём с Диска (`intake-decision.ts:15-27`):
  - известный файл → `link`;
  - полки `plain` и `ready`: Google Doc → черновик шаблона, остальное → `ignore`;
  - полки `draft` и `signed` → `sighting`;
  - договор при приёме никогда не создаётся.
- Обход до 5 000 файлов. При превышении проход прерывается, и `missingAt` не ставится.
- Замок: `pg_try_advisory_lock(hashtextextended('contract-drive-intake',0))`.

### Срок договора (`contract-term.service.ts`)
- Правило:
  - `{kind:'fixed', anchor: contract_date|signed_at|release_date, years, months, autorenew?:{renewYears 1-10, noticeDays 1-365}}`;
  - или `{kind:'perpetual'}`.
- `applyOnSigned` (`:17`) пропускается при `expiresSource='manual'`.
- `warnDue` (`:106`): стадии `d90`, `d30`, `d0` идут только вперёд, пачка 200.
- `renewDue` (`:158`): после `noticeDeadlineAt` при автопродлении добавляет `renewYears` и увеличивает `renewalCount`.

### Подписание
- `SigningDocument` создаётся со статуса `sent`.
- Внешний документ в `lapsed` может стать `signed`.
- Слоты (`signing-slots.ts`):
  - дни 3, 7 и 14, для волны 7 и 14;
  - 11:00 МСК (UTC+3 фиксировано), суббота сдвигается на +2 дня, воскресенье на +1;
  - окно отправки — будни 11–18.
- Повторное напоминание не раньше чем через 24 часа (`signing-remind.service.ts`).
- Эскалация через 10 дней.
- Волна запускается только после `wave/approve` суперадмина.

### Задачи бота
- Арендатор определяется по `tenantSlug`; `label='-'` означает `0to8` (`documents-tenant.ts`).
- Запросы данных пишутся только SQL-функциями бота `*_v1`. Включаются флагом `DOCS_DATA_REQUESTS_ENABLED`, иначе 503.

### Автопроход агента (`documents-agent-auto-pass.ts:99-209`)
- Модель только предлагает, пишет код.
- Нужен ровно один артист и однозначный шаблон.
- Факты заполняют только пустые поля. Конфликт значений — это остановка.
- Остановки перечислены в `packages/shared/src/documents-agent-stops.ts`.
- PDF генерируется. Отправки нет.

## 4. Права (CASL, `be/src/common/casl/casl-ability.factory.ts`)

| Набор прав | Что даёт |
|---|---|
| `documents.view` | `read DocsBotTask` |
| `documents.manage` | `manage DocsBotTask` |
| `contracts.templates.view` | `read ContractTemplateDraft` |
| `contracts.templates.edit` | `create` и `update ContractTemplateDraft` |
| `contracts.templates.approve` | `manage ContractTemplateDraft` |
| `artists.manage` | Среди прочего `manage ParticipantContract` |
| Чтение артистов | `read ParticipantContract` |

- `RoyaltyAgreement` задаётся отдельными строками `:234` и `:239`.
- Сужение раздела: `membership.narrowSection(labelId,'documents')`.
- Только для SuperAdmin: диагностика, очередь без лейбла, волна, межлейбловый MCP.

## 5. Внешние API, секреты, побочные эффекты

Ниже только названия переменных, без значений.

**Внешние системы**
- **PandaDoc.** Базовый адрес `api.pandadoc.com/public/v1`, ключ `PANDADOC_API_KEY`, секрет вебхука `PANDADOC_WEBHOOK_SECRET`. Используются: upload, send, get, details, download, delete, send-reminder (только email), settings expiry (v2), void с `notify_recipients:false`.
- **Google.** Сервисный аккаунт из `GOOGLE_SHEETS_SERVICE_ACCOUNT_FILE`, scope `drive`. Общий диск `CONTRACT_DRIVE_ID` (в коде есть жёсткий запасной id). Папки задаются переменными `CONTRACT_DRIVE_{TEMPLATE_PLAIN|TEMPLATE_READY|DOCUMENT_DRAFT|DOCUMENT_SIGNED|LEGACY}_<SLUG>_FOLDER_ID`. Идемпотентность через `appProperties`: `erpTemplateDraftOperationKey`, `erpRenderCopy`, `erpContractDocumentId`.
- **Telegram.** Через вебхук бота уведомлений: `DOCS_NOTIFICATIONS_WEBHOOK_URL` (в коде есть запасной адрес), токены `NOTIFICATIONS_TOKEN_PLATFORM` и `NOTIFICATIONS_TOKEN_DOCS`, выключатель `DOCS_NOTIFICATIONS_ENABLED`. В `be/src/documents/documents-notifications.service.ts:14-17` **зашиты Telegram id конкретных сотрудников**. Переносить их нельзя: получатели должны задаваться настройкой.
- **DeepSeek.** `DEEPSEEK_API_KEY`, `DEEPSEEK_MODEL`.
- **S3.** Файлы задач бота, префиксы `docs-bot/`, `docs/tasks/`, `docs/data-requests/`.
- **Redis.** Замок и водяной знак опроса агента.
- **Прочие переменные:** `DOCS_DATABASE_URL`, `DATABASE_URL`, `ZERO_ERP_API_BASE_URL`, `DOCS_BOT_ERP_MANAGER_CANDIDATE_EMAILS`.

**Флаги**
- `CONTRACT_DRAFTS_ENABLED`
- `CONTRACT_DOCUMENT_WORKER`, `CONTRACT_DOCUMENT_OUTBOUND`, `CONTRACT_SIGNING_AUTOMATION`
- `CONTRACT_DRIVE_INTAKE`, `CONTRACT_DRIVE_RENDER`
- `DOCS_DATA_REQUESTS_ENABLED`, `DOCUMENTS_AGENT_INTAKE_ENABLED`

**Почта.** Своей почты zero-erp не отправляет. Письма подписантам рассылает PandaDoc.

## 6. Фронтенд (`apps/frontend/src/features/documents`)

**Маршруты** (`apps/frontend/src/App.tsx:385-407, 481-496`)
- `/documents` — задачи бота.
- `/documents/:section/*` — разделы `people | legal | contracts | signing | archive`, файл `documents-concept-page.tsx:9-18`.
- `/dev/documents` и `/dev/documents-thread` — только SuperAdmin.

**Живые экраны**
- задачи и переписка;
- люди и карточка человека;
- шаблоны с редактором инвентаря;
- реестр договоров, карточка договора, «С диска»;
- окно шаблона или договора (`documents-workspace/`);
- подписание;
- архив.

**Макеты**
- дерево `documents-tree-*`, около 80 файлов, `localStorage`;
- `concept/concept-seed.json` и `person-cards.json` — недостижимы.

## 7. Что уже есть в ERP и чем отличается

| zero-erp | ERP | Разница |
|---|---|---|
| `ParticipantContract` (участник и лейбл) | `owners.contracts`: `owner_id`, `document_id`, `number`, `payout_threshold_cents`; плюс `owners.contract_artists`. Описание в `packages/backend/src/modules/owners/schema.ts:55-90` | У нас договор принадлежит владельцу (юрлицу), а псевдонимы перечислены списком. У zero договор принадлежит участнику, то есть нашему псевдониму. Сопоставление через `links.zero_participant` (D-302, миграция `0044_zero_participants.sql`) |
| `contractStatus` и PandaDoc | `owners.documents.approved_at`/`approved_by`, `POST /documents/:id/approve` (`approve`, scope org). Утверждение — **условие денег**: B или C, `computeConfirmedOwners` (`packages/backend/src/modules/owners/service.ts:149`), `facade/context.ts` `documentStatus` | В zero-erp статус договора на деньги не влияет. Действующий сплит считается подтверждённым без документа (D-303, `docs/идеи/интеграция_в_zero/HANDOVER.md`). Состояние подписи у нас отсутствует |
| Нет | Виды `assumption`, `label_decision` (`packages/shared/src/document-kinds.ts`, D-172); `CONTRACT_DOCUMENT_KINDS = contract, label_decision`; `SPLIT_DOCUMENT_KINDS` | У zero нет решения без договора и нет «допущения совета». Единый документ «Сплиты из zero-erp» (`scripts/zero-sync/create-splits-document.ts`, D-303) — наш мост |
| Порога в договоре нет. Поиск `threshold` в `schema.prisma` ничего не находит | `owners.contracts.payout_threshold_cents` (D-176), `facade/admission.ts:30-44, 177` | Переносить нечего. Порог остаётся нашим полем |
| `ContractDocument` (файлы, Drive id) | `owners.documents.file_ref`: строка, `POST /documents/:id/attach` (`facade/owner-view.ts:29`) | Хранилища файлов документов у нас нет, есть только ссылка |
| `ContractWork` (таблица треков договора) | Нет. Есть оцифрованный индекс в скилле contracts-0to8: `rows`/`catalog` с `isrc`, `master_ownership_pct`, `composition_ownership_pct`, `royalty_*_pct` | Оцифровка покрывает около 1 080 подписанных договоров (сервер владельца, токен в `config.env` скилла). В zero-erp на 30.10 было 5 договоров и 4 строки работ (`docs/tasks/contract-track-match`); в локальной копии prod `contract_works` 0, договор один — черновик (`docs/идеи/интеграция_в_zero/результат/real_data.md:32-33`) |
| `contract_number` уникален среди корней лейбла | `owners.contracts.number` без уникальности | — |
| Срок, автопродление | Нет | — |
| Шаблоны, PandaDoc, подписание, Telegram | Нет. `docs/agents`: реальный платёжный сервис и прочее «вне рамок, пока не попросят» | — |
| Задачи бота и агент | Наш MCP только читает (D-177, D-180) | — |
| Royalty agreements | Сплиты и документы, D-126 | Расчёт, не переносится |

## 8. Открытые вопросы владельцу

1. Будут ли новые договоры оформляться в нашей ERP: шаблон, PDF, PandaDoc? Или подписание остаётся вне системы, а в ERP только регистрируется подписанная пара? От ответа зависят этапы Г–Е плана.
2. **Объём договоров zero-erp — уже известен, вопрос снят.** Локальная копия prod (`docs/идеи/интеграция_в_zero/результат/real_data.md:32-33`): `contract_documents` 0, `royalty_agreements` 0, `contract_works` 0, `contract_parties` 1, один договор участника — черновик. Копия — дамп, поэтому перед этапом В владелец делает одну GET-проверку (`GET /api/documents/contracts`, `…/status-counts`). Если договоров ≤ 10 — ручной ввод, без скриптов (`план.md` §3.2).
3. Что считать источником архива: оцифровку contracts-0to8 (около 1 080), полку `signed` на Диске или PandaDoc? Насколько они пересекаются?
4. Должна ли завершённая подпись (`completed`) сама утверждать наш документ, то есть переводить деньги в B? Предложение плана: **нет**, только сигнал «подписан, ждёт утверждения».
5. Нужен ли автоматический сигнал о сроке (90/30/0 дней) и автопродление? Куда его слать: в Telegram (бот zero) или только в сигналы ERP?
6. Telegram-бот документов: оставить его на zero-erp как есть? Он пишет в свою БД, а zero-erp будет заморожен.
7. Кто подписывает договоры от лейбла и кто утверждает документ? Это нужно для прав `approve` и для подписантов шаблона.
8. Файлы оцифрованного архива: только номер `contract_id` в ERP, а PDF открывается инструментом владельца (по умолчанию), или прокси в ERP с токеном индекса только на чтение в `.env` ERP (первая исходящая интеграция)? Копировать ли PDF к нам? (`план.md` §3.1.)
9. Можно ли, кроме GET, вызывать POST `server-side-rows` для выгрузок своей сессией? План обходится без него.
