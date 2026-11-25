# Вариант Г. Этап 0: заморозка

Дата: 2026-11-25. Задание: `docs/идеи/интеграция_в_zero/spec_вариант_Г.md`.

| Что | Значение |
|---|---|
| ERP, ветка `feature/fable-003` | `36c433ba` |
| zero-erp, локальная `main` (без `fetch`) | `fc70a980f8f4c1391f4788b59103520747ec9b81` |
| zero-erp, новая ветка | `feature/royalty-engine-main`, создана от `main` |
| zero-erp, старая ветка `feature/royalty-engine` (от `dev` `82bf249`) | `58d24377`, не трогается |
| дамп prod zero-erp | PostgreSQL 16.13, снят 2026-11-25 08:27 UTC, sha256 `c8404e41d0f4438fda174629e30a3a94676ef89633b72c03dd48deefde573437` |
| исходная копия, только чтение | база `parity_2026_11_25`, 242 таблицы, 4 405 МБ |
| рабочая копия, запись разрешена | база `parity_work_2026_11_25`, 242 таблицы, 1 498 МБ |
| сервер баз | PostgreSQL 18.6, контейнер `royalty-erp-postgres-1`, `127.0.0.1:5432` |
| ClickHouse | 26.8, контейнер `royalty-erp-clickhouse-1`; базы `believe` (чтение), `zero_sandbox` |

Рабочая копия собрана из того же дампа, а не шаблоном: на диске мало места. В неё не загружены данные 48 таблиц,
которые расчёту не нужны (`abuse_*`, `ai_*`, журналы синхронизаций, `mlc_*`, `soundon_*`, `fake_link_*`,
`sentric_ingest_entities`, `external_api_access_logs`, `scout_demo_*`, `user_grid_state*`). Схема — все 242
таблицы; данные остальных 194 таблиц полные. Восстановление прошло без ошибок.

Файл дампа: `~/Downloads/zero_erp_2026-11-25.dump`; `real/build-work.ts` откажет любому файлу с другим sha256.

Рабочее дерево zero-erp на момент заморозки чистое. Локальная `main` может отставать от настоящей: `fetch` запрещён.
Журнал команд с базой: `data/mvp-load/integration-zero/2026-11-25-g/commands.log` (вне репозитория).
