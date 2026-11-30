# `platform`: спецификация для агента

Код zero-erp прочитан на рабочем дереве `0to8/zero-erp`, голова `53e11f86` (ветка `feature/erp-balance`; модуля
`apps/backend/src/royalty` в этом дереве нет — он на ветке `feature/royalty-engine-main`). Пути ниже — от
`apps/backend/src/`, если не сказано иное. Ничего не запускалось; `.env*` не читались.

## 1. Карта кода

| Папка | Строк (без spec) | Что это | Контроллер / маршруты |
|---|---|---|---|
| `auth/` | 648 | вход, JWT, `me`, смена пароля, аватар | `auth.controller.ts`: `POST /auth/login`, `POST /auth/docs-addon`, `POST /auth/register`, `POST /auth/password-reset/complete`, `GET /auth/me`, `POST /auth/change-password`, `PATCH /auth/me`, `POST /auth/me/avatar` |
| `users/` | 935 | пользователи и их членства | `users.controller.ts` (`JwtAuthGuard, SettingsUsersGuard`): `GET /users`, `GET /users/:id`, `POST /users`, `PATCH /users/:id`, `POST /users/:id/avatar`, `DELETE /users/:id`; `user-labels-for-settings.controller.ts`: `GET|POST /users/:userId/user-labels`, `PATCH|DELETE /users/:userId/user-labels/:ulId`, `GET /users/:userId/membership-imprints`; `users-admin.controller.ts` (`SuperAdminGuard`): `POST /users/:userId/set-password`, `POST /users/:userId/password-reset-email` |
| `permissions/` | 451 | матрица прав и исключения | `permissions.controller.ts`: `GET /permissions/matrix` (`SettingsAccessGuard`), `PATCH /permissions/matrix` (суперадмин), `GET|PATCH /permissions/user-overrides`, `DELETE /permissions/user-overrides/:userId/:permissionKey` (CASL `manage UserPermissionOverride`), `PATCH /permissions/sync` (суперадмин) |
| `tenancy/` | 2904 | реестр тенантов, область членства, «переход изоляции» | `tenant-registry.controller.ts` (`/tenancy/registry`: `GET`, `GET quarantine`, `POST quarantine/:id/discard`, `POST`, `PATCH :id`, `POST backfill`, `POST :id/bindings`, `POST believe-accounts/:accountId/unbind`); `access-class.controller.ts` (`GET /tenancy/access/points|mechanisms|journal`); `tenancy-cutover.controller.ts` (`/tenancy/cutover`: `GET diagnostics`, `POST shadow|switch|rollback|remove|approve|grant|revoke|cycle|snapshot|backfill`) |
| `common/` | 5266 | гварды, CASL, AG Grid SSRM, блокировки Redis, вебхук уведомлений | `common/export/ssrm-export.controller.ts`: `GET /export/download` |
| `deploy/` | 2477 | проверки миграций (online/offline), API-контракт двух ревизий, CLI cutover очередей | нет HTTP |
| `database-hub/` | 840 | один вход ко всем хранилищам: `erp`, `dataware`, `distribution`, `support`, `fake`, `docs`, `scouts`, `clickhouse`, `redis` (`README.md`) | нет HTTP |
| `db-inspector/` | 540 | CRUD любой таблицы | `db-inspector.controller.ts:22-70` (`SuperAdminGuard`): `GET /db/tables`, `GET /db/tables/:t/schema`, `GET /db/tables/:t`, `POST /db/tables/:t`, `PATCH /db/tables/:t/:id`, `DELETE /db/tables/:t/:id` |
| `dataware/` | 316 | пул `pg` к базе ботов `zero-dataware` | нет HTTP |
| `storage/` | 557 | S3: загрузка, multipart, подписанные ссылки | `storage.controller.ts` (`JwtAuthGuard, TenantGuard`): `POST /storage/upload`, `POST /storage/multipart/init`, `POST /storage/multipart/complete`, `POST /storage/presign-download` |
| `user-grid-state/` | 967 | состояние таблиц AG Grid пользователя, история | `user-grid-state.controller.ts`: `GET|PUT|DELETE /user-grid-state/:gridId`, `GET :gridId/history`, `POST :gridId/restore`, `GET :gridId/debug`, админские `GET reset-all/preview`, `DELETE reset-all`, `GET admin/diagnostics`, `GET admin/:userId[/:gridId[/history]]`, `POST admin/:userId/:gridId/restore` |
| `ui-registry/` + `packages/ui-registry-core` | 289 | реестр экранов кабинета для MCP-инструментов | `GET /ui-registry/diagnostics|snapshot|snapshot/admin|mcp-info`, `/ui-registry/mcp` (ключ `UI_REGISTRY_MCP_KEY`) |
| `health/` | 104 | `GET /health/live`, `GET /health/ready`, `GET /health/dependencies` и `GET /health/registry` (суперадмин), `GET /health` | |
| `bull/`, `redis/` | 91 | подключение BullMQ/Redis (`REDIS_DB` явно, `redis/redis-config.ts`) | |
| `test-harness/` | 311 | интеграционные стенды Postgres/Redis | |

Фронт (`apps/frontend/src/features/`): `auth/{login-page,reset-password-page,login-oauth}.tsx`,
`profile/user-profile-modal.tsx`, `settings/users/{users-settings-page,user-create-wizard,membership-scope-fields,plan-user-label-changes}`,
`settings/access/access-settings-page.tsx` (матрица), `settings/labels/*`, `settings/tenancy/*`, `settings/databases-page.tsx`,
`settings/ui-change-requests/*`, `settings/cabinet-access/*` (кабинет — чужой модуль), `dashboard/`, `layout/`, `dev/`.
Инфраструктура: `infra/edge` (nginx-конфиги `active.conf`, `conf.d`), `docker-compose.{prod,dev,slot,test,cabinet-local,abuse-local}.yml`
(в prod: postgres, redis, redis-volatile, clickhouse, backend, sync-worker, sync-worker-echo, ai-query-worker, frontend,
edge, cube, cubestore, polars-runner, audio-runner, bgutil-pot).

## 2. Модель данных (Prisma, `apps/backend/prisma/schema.prisma`)

- `Company` (`companies`): верх иерархии; у пользователя ровно одна `companyId`.
- `Label` (`labels`): **тенант** zero. Поля `name`, `code`, `status` (`TenantStatus`: только `active`), `companyId`, юр. реквизиты.
  Наш аналог — `labels.labels` внутри организации, а `Company` ≈ наша организация (`orgs.organizations`).
- `User` (`users`): `id uuid`, `name`, `email @unique`, `username? @unique`, `telegramId BigInt? @unique`, `passwordHash`,
  `companyId`, `isSuperAdmin`, `isActive`, `uiTheme`, `avatarKey`.
- `UserLabel` (`user_labels`): `userId`, `labelId`, `role LabelRole`, `isActive`, `scopeKind MembershipScopeKind (tenant|sublabels)`,
  `scopeRevision`, `scopeAnchorImprintId`; `@@unique([userId, labelId])` — **одна роль на пользователя и лейбл**, но на разных
  лейблах роли разные.
- `UserLabelScopeImprint` (`user_label_scope_imprints`): сублейблы (imprints) области `sublabels`;
  `MembershipScopeRevision` (+ `…Imprint`) — история области.
- `Permission` (`permissions`: `key @unique`, `name`), `RolePermission` (`role_permissions`: `role`, `permissionId`, `granted`;
  `@@unique([role, permissionId])`), `UserPermissionOverride` (`user_permission_overrides`: `userId`, `labelId`,
  `permissionId`, `granted`; `@@unique([userId, labelId, permissionId])`).
- `PasswordResetToken` (`password_reset_tokens`: `tokenHash @unique`, `expiresAt`).
- `UserGridState` (`user_grid_states`, ключ `(userId, gridId)`), `UserGridStateSnapshot`.
- Тенантность: `TenancyMechanism`, `TenancyDivergence`, `TenancyApproval`, `TenancyIntegritySnapshot`, `TenancyBackfillReport`,
  `TenancyShadowCycle`, `TenancyNodeHeartbeat`, `TenancyTransitionGrant`, `TenantBinding` (`system, kind, value, purpose`),
  `ConsumerLink`, `TenantJournalEntry`, `TenantPublishedGeneration`, `SectionPolicySetting`.
- Общего журнала аудита нет: есть доменные `*Event` (например `GoogleSheetsSyncContractAuditEvent`, `MlcSplitCaseEvent`),
  а изменения прав пишутся только в лог процесса (`permissions/permissions.service.ts`).

`LabelRole` (enum и `packages/shared/src/constants/label-roles.ts`): `owner, admin, label_manager, finance_manager,
marketing_head, marketing_head_china, marketing_china, documents_payment_manager, distribution_manager, promo_lead,
promo_manager, documents_manager`.

## 3. Права (`packages/shared/src/permissions/index.ts`)

- 75 ключей `PERMISSIONS` (строки 3-86). Порядок проверки `hasPermission` (строки 290-307): суперадмин → исключение пользователя
  на лейбле → правка роли в `role_permissions` → `ROLE_PERMISSIONS` из кода → отказ.
- `BASE_ROLE_EXCLUDED` (стр. 97): `distribution.viewAll`, `tenancy.transition.approve` не даются базовым ролям. Суперадмину
  `hasPermission` отвечает `true` сразу (стр. 300); исключение `tenancy.transition.approve` для суперадмина живёт не там, а в
  CASL (`common/casl/casl-ability.factory.ts:467`) и в сервисе cutover тенантности.
- Роли по умолчанию (строки 99-265), кратко:

| Роль zero | Что даёт (по коду) |
|---|---|
| `owner`, `admin` | все ключи, кроме двух исключённых |
| `label_manager` | дашборд, финансы (чтение книги, `finance.calculations.manage`), артисты, каталог, abuse, MLC, сплиты, `settings.labels`, `settings.users`, AI, отчёты, маркетинг (все три раздела), импорты (без удаления), дистрибуция, поддержка, фейки, документы, доступы кабинета, заявки UI |
| `finance_manager` | финансы целиком (книга, расчёты, правила, начисления и проводка, `settlement.manage`, `payout.manage`, удержания, `earnings.cutover`, `external_api.manage`), чтение каталога и сплитов, импорты с удалением, документы; **без** правки артистов и сплитов, без пользователей |
| `marketing_head` | чтение финансов и каталога, маркетинг целиком, дистрибуция, чтение поддержки/фейков/документов |
| `marketing_head_china`, `marketing_china` | только «Оплаты Китай» |
| `documents_payment_manager` | документы и «Основные оплаты» |
| `distribution_manager` | дистрибуция, поддержка, фейки |
| `promo_lead`, `promo_manager` | чтение финансов, каталога, маркетинга, поддержки, фейков, документов; AI |
| `documents_manager` | документы |

- Гварды: `JwtAuthGuard`; `LabelContextGuard` (заголовок `X-Label-Id`, значение `__all__` = «все лейблы» только для помеченных
  списков, `common/guards/label-context.guard.ts`, `common/all-labels.ts:6`); `PoliciesGuard` + CASL
  (`common/casl/casl-ability.factory.ts`); `SettingsUsersGuard` / `SettingsAccessGuard` — право на **любом** активном
  членстве (`common/guards/settings-users.guard.ts`); `SuperAdminGuard`; `TenantGuard`.
- Кэш `GET /auth/me` в Redis (`auth/me-cache.ts`, ключ `auth:me:v3:<userId>`), CASL кэш инвалидируется при правке матрицы.

## 4. Бизнес-правила и краевые случаи

- Пароль: `auth/password-hash.ts:3-14` — `crypto.scryptSync(password, saltHex, 64)` с параметрами Node по умолчанию
  (N=16384, r=8, p=1); соль — **строка** из 32 hex-символов (в scrypt идут её байты UTF-8), хранение `"<saltHex>:<hashHex>"`.
  Сравнение `===`, не постоянного времени.
- Вход: `auth/auth.service.ts:50-90` — если в логине есть `@`, поиск по e-mail без учёта регистра, иначе по `username` в нижнем
  регистре; неактивный — `assertUserAccountActive`. JWT: `auth/auth.module.ts:21`, `JWT_EXPIRES_IN` по умолчанию `7d`; тело
  `{sub, email, companyId, isSuperAdmin, tenantId}`; `jwt.strategy.ts` отвергает токены `kind: cabinet | mcp-oauth`, проверяет
  `isActive`. Отзыва сессии нет.
- `POST /auth/register` открыт без гварда (`auth.controller.ts:62-67`): создаёт пользователя в компании по умолчанию.
- **Пароль по умолчанию:** `users/users.service.ts:143-145` — пользователь, созданный без пароля, получает хэш литерального
  пароля из кода (значение сюда не копируется). Такой хэш при переносе принять нельзя: это общеизвестный пароль.
- Хэши неверного вида встречаются у служебных пользователей (`scout-demo-catalog/scout-demo-catalog-sandbox.ts:102`).
- `GET /users` под суперадмином: `companyId = undefined` (`users/users.controller.ts:45`) — отдаются пользователи **всех**
  компаний, включая песочницы; поля `username` и хэша в ответе нет (`users.service.ts:77-86`).
- E-mail уникален с учётом регистра (`email @unique`), а вход ищет без учёта (`mode: 'insensitive'`): две строки могут
  отличаться только регистром.
- Удаление пользователя — `prisma.user.delete` (`users/users.service.ts:250-261`); суперадмина удалить/править может только суперадмин.
- Выдача членства (`users/user-labels-admin.service.ts:126-176`): проверяются компания, суперадмин-цель и область `sublabels`
  (не пустая); **роль не ограничена ролью того, кто выдаёт** — держатель `settings.users` выдаёт `owner`.
- Сброс пароля (`users/password-reset.service.ts:27-60`): только при включённой почте; `PASSWORD_RESET_TOKEN_TTL_MINUTES` (60);
  ссылка на `FRONTEND_URL`.
- `PATCH /permissions/sync` переписывает `permissions` из кода и удаляет «дрейфовые» гранты ролей.

## 5. Секреты и внешние системы (только имена)

`JWT_SECRET`, `JWT_EXPIRES_IN`, `GOOGLE_DOCS_ADDON_CLIENT_ID`, `PASSWORD_RESET_TOKEN_TTL_MINUTES`, `FRONTEND_URL`,
`REDIS_HOST|PORT|USERNAME|PASSWORD|DB`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_ENDPOINT`, `S3_REGION`,
`S3_BUCKET`, `S3_FORCE_PATH_STYLE`, `S3_PRESIGN_EXPIRES_SECONDS`, `UI_REGISTRY_MCP_KEY`, `UI_MCP_WRITE_ENABLED`,
`TABLE_STATE_WRITES_ENABLED`, `TABLE_STATE_FAMILY_FALLBACK_ENABLED`, `APP_GIT_SHA`, `APP_BUILT_AT`, `ERP_URL`,
`ERP_READ_TOKEN` (модуль `erp-balance` zero читает наш `/zero/participants/:id/balance`, D-307).
Побочные эффекты: письмо сброса пароля (модуль `mail`). `User.telegramId` читают боты и модули
`distribution`, `support`, `troubleshooting`, `contract-signing`, `user-labels` — это причина, по которой пользователи
zero не могут исчезнуть, пока живут эти модули.

## 6. Что уже есть в ERP

| zero | ERP | Разница |
|---|---|---|
| `users`, `user_labels`, роли | `auth.users`, `auth.memberships (role org_admin|label_manager)`, `auth.user_labels` (`packages/backend/src/auth/schema.ts`, миграции 0016, 0017) | у нас одна роль на организацию + свои лейблы менеджера; в zero роль на каждом лейбле |
| `Company` | `orgs.organizations` (D-170) | |
| `Label` как тенант | лейбл внутри организации (`labels.labels`), граница изоляции — организация | |
| матрица прав + CASL + исключения | одна таблица `RULES` в `src/auth/abilities.ts` (действия × область), `ability` на каждой операции `operations.ts`, замороженная таблица менеджера `tests/helpers/manager-answers.ts` (D-171) | у нас права в коде, без правки на ходу и без исключений пользователя |
| суперадмин | системный администратор `is_system_admin` + доступ поддержки `support_grants` ≤ 7 дней (D-171) | у нас системный админ денег без гранта не видит |
| JWT 7 дней в заголовке | cookie `erp_session`, JWT 12 ч с `sid`, строка `auth.sessions`, перечитывается на каждом запросе (`src/auth/token.ts`, `service.ts`) | у нас отзыв сессий |
| хэш `salt:hash` N=16384 | `scrypt$N$r$p$<salt b64>$<hash b64>`, N=32768, старые N=16384 проверяются и перехэшируются (`src/auth/password.ts:3-6, 50-75`) | формат перевести можно без пароля |
| логин e-mail / username | `login` `^[a-z0-9._-]{3,64}$` (CHECK в `migrations/postgres/0016_organizations.sql:20`, `packages/shared/src/api-schemas.ts:643,652`, `src/auth/service.ts:97`) | `@` не проходит |
| нет общего аудита | модуль `audit`, каждая запись API после 2xx (D-140, D-150) | |
| пользователи на фронте | `packages/frontend/src/pages/users/UsersPage.tsx`, `pages/system/{UsersPage,OrgsPage,OrgPage}.tsx` | |
| нет лимитов попыток входа | `src/auth/limits.ts` (5 на логин, 20 на IP в минуту) | у ERP строже |
| сброс пароля по почте (`password-reset.service.ts`) | нет; `POST /users/:id/password` админом | почты у ERP нет |

## 7. Отображение ролей (предложение, ждёт владельца)

| Роль zero | В ERP | Почему |
|---|---|---|
| `owner`, `admin`, суперадмин | `org_admin` (суперадмин дополнительно — отдельный системный пользователь, если нужен) | всё в организации |
| `finance_manager` | **новая роль `finance_manager`** | деньги всей организации (`read_money` org, `approve`, `pay`), без `admin` (пользователи); у нас сейчас платить может только `org_admin` |
| `label_manager` | `label_manager` со своими лейблами = активные членства zero | совпадает по смыслу; права zero `settings.users` и `finance.calculations.manage` у нас не даются |
| `marketing_head` | нет доступа (или `label_manager` для `/ads` — вопрос) | разделы маркетинга в ERP нет; реклама у нас — `/ads` |
| `marketing_head_china`, `marketing_china`, `documents_payment_manager`, `distribution_manager`, `promo_lead`, `promo_manager`, `documents_manager` | нет доступа, остаются в zero | их модулей в ERP нет (см. `../marketing/`, `../documents/`, `../distribution/`) |
| область `sublabels` | нет аналога | список в отчёте сухого прогона |
| исключения пользователя | нет аналога | список в отчёте |

## 8. Открытые вопросы владельцу

1. Кому из операторов zero ERP нужна уже сейчас? Предложение: владелец, админы, финансовые менеджеры, менеджеры лейблов.
2. Роль `finance_manager`: вариант А — всё, что может `org_admin`, кроме `admin` (управление пользователями) — проще и
   покрывает документы и сплиты; вариант Б — без записи сплитов и владельцев (нужно различать «предмет», а сейчас `RULES`
   смотрит только действие и область). Рекомендуется А.
3. Логин: разрешить e-mail как логин (миграция CHECK) или выдать короткие логины? Рекомендуется e-mail.
4. Пароли: перенести хэши (выгрузка SQL владельцем, файл-секрет; хэши пароля по умолчанию и неверного вида не переносятся)
   или выдать временные пароли? Рекомендуются временные: людей мало.
8. Какой `companyId` в zero — компания 0to8 (для отбора в выгрузке)? Песочницы и чужие компании не переносятся.
9. Когда закрываются выплаты в zero (этап Ф6 `../finance-ops/план.md`)? До этого финансист в ERP не получает `pay`.
5. Пользователь с разными ролями на 0to8 и Echo8: брать старшую роль организации и список лейблов — верно?
6. Есть ли в prod правки матрицы (`role_permissions`) и исключения (`user_permission_overrides`), которые надо сохранить?
7. Нужен ли маркетингу доступ к `/ads` в ERP до переезда модуля `marketing`?
