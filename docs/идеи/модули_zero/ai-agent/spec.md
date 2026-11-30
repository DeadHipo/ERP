# ai-agent, mcp, mcp-feedback, external-api — спецификация для агента

Код читался в `0to8/zero-erp` на голове `53e11f86` (ветка `feature/erp-balance`, от `main`). Пути без префикса — от
`apps/backend/src/`; внутри §1 пути таблицы и правил (`api/`, `core/`, `common/`, `modules/`, `llm/`, `queue/`,
`artifacts/`, `delivery/`, `runners/`) — от `apps/backend/src/ai-agent/`. Прод не читался, базы не трогались, счётчиков строк нет. Скрипты `scripts/ai/*.sh` содержат
адрес prod-хоста и id пользователя — в документы не переносить и не запускать.

## 1. AI-помощник (`ai-agent/`)

### 1.1. Код

| Слой | Файлы |
|---|---|
| Модуль, очереди | `ai-agent.module.ts` (очереди `ai-query` — 3 попытки, экспонента 5 с, хранение 7/30 дней (`:92-100`); `ai-script-validation`; `ai-scenario-scheduler`), `ai-agent.constants.ts` (версии промпта `v4.8.0`, схемы `v4.7.1`, политики `v4.7.0`; модель `deepseek-v4-flash`; старые `deepseek-chat`/`deepseek-reasoner` запрещены на старте) |
| API | `api/ai-query.controller.ts` (`@Controller('ai-agent')`, гарды `AiAgentEnabledGuard, JwtAuthGuard, LabelContextGuard, PoliciesGuard`), `api/ai-diagnostics.controller.ts` (`ai-agent/diagnostics`, суперадмин), `api/ai-query.service.ts`, `api/cube-diagnostics.service.ts` |
| Ядро | `core/orchestrator.service.ts` (2 195 строк: цикл LLM ↔ инструменты, кэш L1/L3, бюджет, лизинг исполнения, отмена), `router`, `plan-validator`, `budget`, `cache`, `rate-limit`, `auth-snapshot`, `conversation-state`, `correction-pattern`, `learning`, `retention` |
| LLM | `llm/deepseek.service.ts` (circuit breaker 5 ошибок / 30 с), `deepseek-request.builder.ts`, `llm-redaction.hook.ts` |
| Инструменты LLM | `execute_cube_query`, `get_available_schema`, `execute_lazy_pipeline`, `get_artifact_preview`, `select_primary_artifact` (`core/orchestrator.service.ts:135-231`) |
| Аналитика | `modules/analytics/*`: `cube.client.ts`, `cube-jwt.ts`, `cube-access-policy.ts`, `label-dimension-matrix.ts`, `data-egress.policy.ts`, `finance-footer*.ts`, `finance-slice-check.service.ts`, `aggregate-gap.service.ts`, `safe-recipes.ts`, `cube-refresh.service.ts` |
| Раннеры | `runners/polars-runner.client.ts`, `execute-lazy-pipeline.tool.ts`, `lazy-pipeline.validator.ts` |
| Артефакты | `artifacts/*` (S3, Polars-синк, датасеты, «безопасные факты», очистка) |
| Доставка | `delivery/outbox.service.ts`, `outbox-publisher.service.ts`, `ai-agent.gateway.ts` |
| Очередь/фон | `queue/*`: `ai-query.processor.ts`, `job-dispatch`, `ai-query-lease`, `reconciliation`, `retention-scheduler`, `worker-heartbeat` (ключ Redis `ai-worker:query:heartbeat`, TTL 30 с), `scenario-scheduler.processor.ts`; `scripts/script-validation.processor.ts` |
| Telegram | `modules/telegram-bot/*`: опрос `getUpdates` (`telegram-bot.service.ts:170`), команды `/start /help /new /cancel /id` (публикуются `setMyCommands`, `:146-153`; обработка `:232-280`), `telegram-auth.service.ts` (привязка `TelegramIdentityBinding` или старый список из env) |
| Сайдкары | `infra/ai/cube` (Cube 1.1.17 + cubestore, модели `Believe*`, `Finance*`, `Marketing*`, `PromoExpenses`, `Viberate*`), `infra/ai/polars-runner` (Python, Polars 1.27.1 / PyArrow 19.0.1) |
| Скрипты | `scripts/ai/{cube-catalog.ts, finance-eval.sh, smoke-believe-aggregates.sh, verify-ai-deps.sh, warm-cube-preaggs.sh}` (все против прода) |
| Фронт | `apps/frontend/src/features/ai-assistant/` (`ai-assistant-page.tsx`, `ai-assistant-api.ts`, 494 строки), маршрут `/ai-assistant` (`RoleRoute permission="ai_assistant.view"`, `App.tsx:450-457`) |

### 1.2. HTTP

`POST /ai-agent/queries` (create `AiAgentQuery`; идемпотентно по `(userId, clientRequestId)`, ждёт `AI_SYNC_WAIT_MS`,
потом 202 + `Location`, `ai-query.controller.ts:68-113`), `GET /ai-agent/queries/:id`, `GET /ai-agent/queries`,
`POST /ai-agent/queries/:id/cancel`, `POST /ai-agent/conversations`, `GET /ai-agent/conversations`,
`GET /ai-agent/artifacts/:id`, `…/:id/rows`, `…/:id/data`, `POST …/:id/download-url`.
Диагностика (суперадмин): `GET /ai-agent/diagnostics`, `GET|POST outbox[/drain]`, `datasets`, `queue`, `dlq`,
`POST dlq/:jobId/replay`, `POST llm/check|runners/check|cube/check|cube/refresh`, `GET cube/preaggregations|cube/meta|schema`,
`GET clickhouse/artist-participation`, `GET aggregates`, `GET|POST aggregates/proposals[/:id/approve|reject]`,
`GET telegram`, `GET|POST telegram/bindings`, `POST telegram/bindings/:id/revoke`, `POST telegram/check`.

### 1.3. Данные (`prisma/schema.prisma:5696-6145`, 17 моделей: 16 `Ai*` + `TelegramIdentityBinding`)

`AiConversation`, `AiAuthorizationSnapshot` (роль, лейблы, финансовые лейблы, права, `scopeHash`), `AiAgentQuery`
(статусы PENDING → QUEUED → RUNNING/PROCESSING → WAITING_FOR_CONFIRMATION → COMPLETED | FAILED | CANCEL_REQUESTED →
CANCELLED; токены, стоимость, версии промпта/схемы/политики, `leaseEpoch`), `AiJobDispatch`, `AiBudgetDaily`
(`(companyId, utcDay)` unique), `AiBudgetReservation`, `AiQueryExecution`, `AiToolExecution` (`idempotencyKey`
unique), `AiArtifact` (S3-путь, `expiresAt`), `AiConversationMessage`, `AiConversationState`, `AiOutboxEvent`,
`TelegramIdentityBinding` (`telegramUserId` unique → `erpUserId`, `allowedLabelIds`, `revokedAt`),
`AiCorrectionPattern`, `AiPhysicalColumn`, `AiAggregateDefinition`, `AiAggregateProposal`.

### 1.4. Правила

- Бюджет: `AI_BUDGET_DAILY_USD_CENTS` 2 000, `AI_BUDGET_PER_QUERY_USD_CENTS` 50 (`ai-agent/common/ai-agent-env.ts:133-139`),
  резерв до запуска, расчёт по токенам после.
- Хранение: вопросы 365 дней (`:142-144`), артефакты 72 ч (`:104-105`).
- Права на данные: снимок прав на момент вопроса; кубы компании (Viberate) — только суперадмин/владелец/админ лейбла
  (`ai-agent/modules/analytics/cube-access-policy.ts`); финансовые кубы — по `AI_FINANCE_AUDIENCE` (по умолчанию `none` =
  скрыты).
- Утечки: `data-egress.policy.ts` — платёжные кубы маркетинга только агрегатами, без группировки по полям, похожим на
  персональные (регулярка по имени колонки); `llm-redaction.hook.ts` — строки в LLM не уходят, пока
  `AI_LLM_ALLOW_RAW_ROWS` не `true`; поля «email/phone/passport/iban…» вырезаются всегда. **Защита по имени колонки**,
  не по содержанию. Данные уходят во внешний LLM (DeepSeek).
- Финансовые ответы помощника — по таблицам **расчёта zero-erp** (`FinanceAllocations`, `FinanceRuns`, …), не по ERP.

### 1.5. Секреты и внешние системы (только имена)

`AI_AGENT_ENABLED`, `AI_WORKER_*`, `AI_*_ENABLED`, `AI_INSTANCE_ID`, `AI_WORKER_OWNER`, `AI_REDIS_VOLATILE_URL`,
`REDIS_PASSWORD`, `DEEPSEEK_API_KEY`, `DEEPSEEK_BASE_URL`, `DEEPSEEK_MODEL`, `DEEPSEEK_REASONING_EFFORT`,
`DEEPSEEK_THINKING_MODE`, `CUBEJS_API_SECRET`, `CUBEJS_API_URL`/`CUBE_API_URL`, `CUBE_REFRESH_*`,
`POLARS_RUNNER_URL`, `OTEL_EXPORTER_OTLP_ENDPOINT`, `TELEGRAM_AI_BOT_TOKEN`, `TELEGRAM_AI_BOT_ALLOWED_USER_IDS`,
`TELEGRAM_AI_BOT_ERP_{COMPANY,LABEL,USER}_ID`, `AI_FINANCE_AUDIENCE`, `AI_LLM_ALLOW_RAW_ROWS`, ключи S3.
Внешние: DeepSeek API, Telegram Bot API, Cube, Polars-runner, S3, OpenTelemetry. На проде `AI_AGENT_ENABLED: "true"`
на воркере синхронизации (`docker-compose.prod.yml:208`).

## 2. MCP zero-erp (`mcp/`)

- `mcp/mcp.controller.ts`: `@All() /mcp` (Streamable HTTP, без сессий). Вход: OAuth-токен сотрудника (`kind:
  'mcp-oauth'`, лейбл в каждом вызове) или staff JWT + `X-Label-Id` (`mcp/mcp.guard.ts`). Инструмент `erp_menu` +
  источники: `documents-agent/documents-mcp.tools.ts`, `catalog-mcp/catalog-mcp.tools.ts`
  (`release_rows/find/get`, `track_rows/find/get`), `splits-mcp/splits-mcp.tools.ts` (`splits_guide/overview/rows/
  find/track/release/artist/categories` и **запись** `splits_create/patch/leave_erp/apply_release/accept/delete`),
  `mcp-feedback/mcp-feedback.tools.ts`. Участник сублейбла видит только каталог и дистрибуцию (`mcp.controller.ts:89-97`).
- `mcp/mcp-oauth.controller.ts` (`oauth/mcp`): `GET protected-resource`, `GET authorization-server`, `GET|POST authorize`
  (HTML-форма логина сотрудника), `POST register` (динамическая регистрация клиента), `POST token`.
  `mcp/mcp-oauth.service.ts`: код 300 с, доступ 3 600 с, refresh 30 дней, клиент 365 дней (`:12-17`) — всё в Redis;
  только PKCE S256 (`:294`); redirect только https без запрещённых хостов (`:430`); издатель `ZERO_ERP_API_BASE_URL`.
- Аргументы инструментов не логируются (комментарий `mcp.controller.ts:25-30`).

## 3. Справочник недостающих функций (`mcp-feedback/`)

- Модель `McpFeedbackRequest` (`schema.prisma:6864`): `labelId`, `number` (`(labelId, number)` unique), автор,
  `title`, `detail`, `status open|done`, `idempotencyKey` (`(labelId, idempotencyKey)` unique), `closedAt/By`.
  Комментарий схемы: «текст документов и персональные данные сюда не пишутся».
- Только через MCP: `feedback_submit`, `feedback_rows` (открытые), `feedback_get`, `feedback_close` (только суперадмин,
  `mcp-feedback.tools.ts:55`). Закрытие идемпотентно (`mcp-feedback.service.ts:94-100`). Экрана нет.

## 4. Внешний API (`external-api/`)

- Публичный: `GET /ext/v1/me|statements|statements/:id|statements/:id/transfers?cursor|statements/:id/lines?cursor|agreements`
  (`external-api.controller.ts`), ключ `Authorization`, аккаунт `X-External-Account`, `ETag`/`If-None-Match`;
  каждое чтение пишет `ExternalApiAccessLog`. Скоупы `statements:read`, `agreements:read`.
- Оператор (`external-api-operator.controller.ts`, `@Controller('external-api')`, `manage ExternalApiClient`):
  `POST clients`, `GET clients/:id`, `POST clients/:id/revoke`, `POST grants`, `POST grants/:clientId/revoke`,
  `POST bindings`, `POST bindings/:id/end`, `GET deliveries`. Отзыв работает и при выключенном флаге.
- Модели (`schema.prisma:4458-4576`): `ExternalApiClient` (ключ — только отпечаток, `signingSecret`, `webhookUrl`),
  `ExternalApiGrant`, `ExternalApiBinding` (активный слот аккаунта и участника уникален в лейбле),
  `ExternalApiAccessLog`, `ExternalApiDelivery` (pending → delivered | retryable_failure | terminal_failure).
- Доставка: очередь `external-api-delivery`, 5 попыток, подпись `X-Signature = HMAC-SHA256(signingSecret, body)`
  (`external-api-delivery.service.ts:128-141`), триггер — публикация выписки (`statements/statement-delivery-sink`).
- Флаг `EXTERNAL_API_ENABLED`. Источник данных — `statements/statement-projection.service.ts` (расчёт zero-erp).

## 5. Что уже есть в ERP

| zero-erp | ERP |
|---|---|
| Вопрос словами → LLM → ответ | Claude (любой клиент) через MCP ERP: `packages/backend/scripts/mcp-erp.ts` + `.mcp.json` (D-177, stdio, GET по OpenAPI), `src/api/mcp.ts` `POST /api/mcp` (D-180, инструменты = GET-операции `operations.ts`, вызов через свой API тем же токеном), страница `/claude` (`packages/frontend/src/pages/claude/ClaudePage.tsx`), инструкции `@erp/shared/mcp-connection` |
| Вход в MCP — OAuth сотрудника, права сотрудника | один токен чтения `MCP_READ_TOKEN`, принципал `reader` (`read`, `read_money` организации `ERP_DEFAULT_ORG`, D-177); прав конкретного сотрудника нет |
| Запись через MCP | нет, сознательно |
| Справочник недостающих функций | нет |
| Бюджет, кэш, очереди, артефакты | не нужны: считает клиент Claude |
| Telegram-бот | нет |
| Внешний API выписок | нет; ближайшее — `GET /zero/participants/:id/balance` с токеном чтения (D-304); партнёрского API (ключи, вебхуки) у нас нет и в плане кабинета нет |

## 6. Открытые вопросы владельцу

1. Пользуются ли сотрудники `/ai-assistant` и Telegram-ботом сейчас? Если да — кем заменяем (Claude с MCP ERP)?
2. Нужен ли вход в удалённый MCP ERP под своим сотрудником (OAuth), чтобы менеджер лейбла видел только свои лейблы, или
   хватает одного токена чтения владельца?
3. Нужна ли запись через MCP (как сплиты в zero) — или только чтение (D-177)?
4. Есть ли внешний партнёр, который уже подключён к `/ext/v1` (клиенты, привязки)? Экрана списка клиентов нет —
   проверка владельцем read-only счётчиками (см. план §3). Если нет — модуль можно не нести.
5. Справочник «чего не хватает» — переносим как есть (через MCP) или делаем экран?
