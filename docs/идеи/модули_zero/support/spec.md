# support, troubleshooting, ui-change-requests, mail — спецификация для агента

Код читался в `0to8/zero-erp` на голове `53e11f86` (ветка `feature/erp-balance`, от `main`). Пути без префикса — от
`apps/backend/src/`. Прод и dataware не читались, счётчиков строк нет. В коде этих модулей зашиты Telegram id, e-mail и
имена сотрудников (`support/support-assignee-allowlist.ts`, `support/support-notifications.service.ts:16-18`,
`troubleshooting/troubleshooting-board.ts` `TROUBLESHOOTING_DEVELOPERS`) — в ERP и документы не копировать.

## 1. Поддержка (`support/`)

### 1.1. Код и HTTP

Объём: бэкенд 4 686 строк (`support.service.ts` 1 552), фронт `apps/frontend/src/features/distribution/support/`
3 743 строки, маршрут `/distribution/support` (`RoleRoute permission="support.view"`, `App.tsx:297-300`).

`support.controller.ts` (`@Controller('support/requests')`, гарды `JwtAuthGuard, LabelContextGuard, PoliciesGuard`,
класс — `read SupportRequest`):
`GET stats`, `POST server-side-rows`, `POST find`, `POST export-ticket`, `GET manager-candidates`,
`GET assignee-candidates`, `GET :id/events`, `GET :id/messages`, `POST :id/discussion/messages|close|reopen|invitations`,
`GET :id/messages/:messageId/presign`, `PATCH :id/messages/:messageId/text|file`, `GET|POST :id/attachments`,
`PATCH :id/attachments/:attachmentId/replace`, `POST :id/attachments/download-zip-ticket`,
`DELETE :id/attachments/:attachmentId`, `POST /` (создать), `PATCH :id`, `POST :id/events`,
`PATCH|DELETE :id/events/:eventId`, `DELETE :id` (суперадмин). Запись — `manage SupportRequest` /
`manage SupportRequestEvent`. Отдельно: `GET support/requests/:id/attachments/download-zip` по одноразовому билету
(`support-zip-download.controller.ts`, билет 120 с, `support-zip-download-ticket.service.ts:11`),
`GET support/requests/diagnostics` (суперадмин). Права: `support.view`, `support.manage`
(`packages/shared/src/permissions/index.ts:75-76`).

### 1.2. Данные

Отдельный Prisma-клиент `prisma/support-schema.prisma` на `DIST_DATABASE_URL` (dataware), **миграции запрещены —
DDL у бота** (шапка файла). Модели: `SupportRequest` (`:79`, `support_requests`: `publicId`, `source`
telegram_bot|erp|email, `telegramUserId`, `label`, `tenantSlug`, `subjectType` release|artist|track|album|label|other,
`subjectName`, `title`, `message`, `status` new|sent|resolved|error, `priority` low|normal|high|urgent, `assigneeId`
(Telegram id), `externalProvider/Reference`, `resultComment`, `completedAt`, `closedAt`, `deleted`),
`SupportRequestEvent` (`:122`, 9 типов событий), `SupportRequestAttachment` (`:140`, `s3Key`, `telegramFileId`,
`driveFileId`), «бот v2»: `SupportTicket` (`:162`, с состоянием обсуждения), `SupportMessage` (`:204`),
`SupportBotMessage` (`:220`), `SupportTicketEvent` (`:232`). Обсуждение — SQL-функции бота
`append_support_ticket_message_v1`, `close_/reopen_support_ticket_conversation_v1`,
`invite_support_ticket_participant_v1` (`support.service.ts:833-915`); их ошибки переводятся в 404/403/409/400
(`:1524-1542`). Справочник менеджеров — таблица ботов `managers` (Telegram id, ник, имя).

### 1.3. Правила

- Видимость строки по лейблу: `assertBotRowTenant` (`common/bot-row-tenant.ts:59-69`) — лейбл строки (`tenant_slug`
  или старая строка `label`) должен быть лейблом запроса; чужая — 404.
- Архив = `deleted: true` + событие + уведомление (`support.service.ts:1231-1260`); жёсткое удаление только
  суперадмином, перед ним событие «Hard deleted from ERP» (`:1498-1517`).
- `completedAt` ставится при переходе в `resolved` и стирается при уходе из него (`:1263-1269`). Переходы статусов
  не ограничены.
- Ответственный — только пользователь ERP из списка Telegram id `SUPPORT_ASSIGNEE_TELEGRAM_IDS` (по умолчанию зашит
  один, `support-assignee-allowlist.ts`), активный, с Telegram id (`:1285-1310`).
- Уведомления (`support-notifications.service.ts`): события `SUPPORT_TICKET_CREATED/STATUS_CHANGED/ASSIGNED/
  METADATA_UPDATED` → POST на вебхук ботов (`SUPPORT_NOTIFICATIONS_WEBHOOK_URL`, по умолчанию адрес на домене ботов)
  со списком получателей в личку: зашитые id + `SUPPORT_NOTIFICATIONS_NEW_TICKET_TELEGRAM_IDS` + ответственный; для
  тикетов от зашитого набора авторов — ещё один зашитый получатель (`:16-18`, `:132-195`).

## 2. Траблшутинг (`troubleshooting/`)

- `troubleshooting.controller.ts` (`@Controller('troubleshooting')`, `JwtAuthGuard`): `GET|POST tasks`,
  `PATCH tasks/:id/status|priority|deadline|assignee|title|comment`, `POST tasks/:id/messages`, `DELETE tasks/:id`,
  `GET tasks/:id/messages/:messageId/presign`, `PATCH tasks/:id/messages/:messageId/text|file`,
  `GET tasks/:id/thread`, `GET assignees`, `GET recipients`, `POST tasks/:id/data-requests`,
  `POST data-requests/:id/remind|close|reopen|invitations`, `POST tasks/:id/data-requests/:requestId/messages`,
  `POST tasks/:id/files`. **Каждый метод — только суперадмин** (`troubleshooting.service.ts:119-122`, 21 вызов).
- Данные — dataware: `troubleshooting_tasks`, `troubleshooting_messages`, `troubleshooting_data_requests`,
  `troubleshooting_data_request_participants`, `troubleshooting_subjects` (`is_developer`), `troubleshooting_outbox`;
  запись только SQL-функциями бота `*_v1` (`create_troubleshooting_task_v1`, `set_troubleshooting_task_status_v1`, …).
- Лейблы: `TROUBLESHOOTING_TENANTS = ['0to8','Echo8']` (`packages/shared/src/troubleshooting-tenant.ts:6`), другой
  — 400. Корзины статусов (`troubleshooting-board.ts`): todo = new, backlog; progress = blocked, analysis, in_progress,
  review, clarification; complete = done; archive = archived. Файл до 50 МБ.
- Побочный эффект чтения: `GET tasks` один раз за процесс заполняет пустой Telegram id пользователей ERP из зашитого
  списка разработчиков (`troubleshooting.service.ts:125-160`).
- Фронт `apps/frontend/src/features/troubleshooting/` (33 файла, 7 179 строк), `/troubleshooting` под `SuperAdminRoute`.
  Задача `docs/tasks/13_troubleshooting_threads` — OPEN, «NOT READY».

## 3. Заявки на изменение UI (`ui-change-requests/`) и `packages/cabinet-mcp`

- Модели `UiChangeRequest`, `UiChangeRequestEvent` (`schema.prisma:6774-6853`): цель (`concept | capability |
  experience_contract | projection_element`), `payload`, хэши базовой версии реестра, `confidence`, `ambiguities`,
  `idempotencyKey` unique. Переходы: draft → submitted|rejected; submitted → in_review|rejected; in_review → approved|
  rejected|superseded; approved, rejected → superseded (`ui-change-requests.service.ts:20-27`).
- `ui-change-requests.controller.ts` (`ui-change-requests`, staff): `GET diagnostics` (суперадмин), `GET :id`,
  `POST /` (manage), `POST server-side-rows`, `POST :id/transition` (approve). `ui-change-request-mcp.controller.ts`
  (`ui-registry/change-requests`): те же операции по ключу `x-ui-registry-key` = `UI_REGISTRY_MCP_KEY`, запись при
  `UI_MCP_WRITE_ENABLED` / `UI_CHANGE_REQUEST_MCP_WRITE`. Права `ui_change_request.view|manage|approve`.
- `packages/cabinet-mcp`: stdio/HTTP MCP поверх `@zero-erp/ui-registry-core` (`search`, `get_item`, `get_impact`,
  `compare_projections`, `get_ui_policy`, `get_design_tokens`, `get_data_source`, `get_component`, в stdio ещё
  `create_sandbox_change_request` — пишет JSON в локальную папку). Данных ERP не читает.
- Фронт `features/settings/ui-change-requests/` (272 строки), `/settings/ui-change-requests`, `/settings/ui-preview`.

## 4. Почта (`mail/`)

`mail.service.ts`: nodemailer, `MAIL_ENABLED`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`,
`SMTP_SECURE`, `SMTP_REJECT_UNAUTHORIZED`; проверка соединения в фоне; письма `sendPasswordResetEmail` (сотрудник),
`sendCabinetPasswordResetEmail` (кабинет). Без транспорта — запись в лог, без ошибки.

## 5. Секреты и внешние системы (только имена)

`DIST_DATABASE_URL` (dataware), `SUPPORT_ASSIGNEE_TELEGRAM_IDS`, `SUPPORT_NOTIFICATIONS_WEBHOOK_URL`,
`SUPPORT_NOTIFICATIONS_NEW_TICKET_TELEGRAM_IDS`, `UI_REGISTRY_MCP_KEY`, `UI_MCP_WRITE_ENABLED`,
`UI_CHANGE_REQUEST_MCP_WRITE`, `MAIL_ENABLED`, `SMTP_*`, ключи S3. Внешние: dataware (база ботов), вебхук ботов,
Telegram (через ботов), S3, Google Drive (`driveFileId` вложений), SMTP.

## 6. Что есть в ERP

Ничего соответствующего: нет тикетов, Telegram, S3, почты, реестра UI. Ближайшее: аудит записей API
(`audit`, D-140/D-150), сигналы (`GET /signals`), очереди ожидания денег (`GET /queue/:reason`) — это работа
оператора с деньгами, не обращения людей. Покрытие экранов — `packages/frontend/src/api/coverage.ts` (аналог идеи
«реестра UI», но как тест, не как заявки).

## 7. Открытые вопросы владельцу

1. Кто работает с поддержкой сейчас и что будет с ботом поддержки и dataware после заморозки zero-erp?
2. Дистрибуция (`../distribution/`) переезжает в ERP? Поддержка без неё не нужна.
3. Траблшутинг нужен после заморозки zero (владелец работает один; кто ещё ведёт задачи в боте Troubleshooter)?
4. Есть ли SMTP для ERP (только если кабинет со сбросом пароля письмом, вопрос 7 `../cabinet/spec.md`)?
5. Какие таблицы dataware бот поддержки читает для прав и маршрутизации (`managers`, `manager_labels`)? От этого
   зависит, можно ли выключать воркер zero с проектором `entitlement`.

## 8. Что боты получают от zero-erp (зависимости при заморозке)

- Вложения поддержки и траблшутинга — в S3 zero: `StorageService` zero (`support/support.service.ts:83`, пресайн
  `:579-585`; `troubleshooting/troubleshooting.service.ts:114-117`); в dataware — только `s3Key`.
- Права менеджеров на лейблы: HTTP `GET /distribution/bot/managers/:telegramId/labels` (`distribution-bot/bot-managers.controller.ts:9-14`,
  `DistApiKeyGuard`) и проектор `entitlement` (каждые 2 с пишет dataware `managers.erp_user_id`,
  `manager_labels(_shadow)`, `labels`; см. `../cabinet/spec.md` §3) — оба живут в процессах zero.
- Уведомления о смене статуса, назначении, правке тикета, сделанных на экране zero, шлёт сам zero на вебхук ботов
  (`support-notifications.service.ts:14`); без экрана их нет, но и событий нет.
