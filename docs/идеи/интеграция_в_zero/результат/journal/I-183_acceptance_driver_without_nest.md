# I-183. Драйвер приёмки в zero-erp: без Nest, только чтение, отдельная папка

Фаза 2, задача 5 (§14.3.5): приёмка модуля на песочнице. Коммиты: ERP `6afcf3c` (рабочее дерево), zero-erp `feature/royalty-engine` поверх `2200de00`.
Пути zero-erp — от корня репозитория, пути ERP — от корня ERP. Файлы прогонов — `data/mvp-load/integration-zero/2026-11-24/phase2/` (вне репозиториев).

## Утверждение

`apps/backend/scripts/earnings-acceptance/dump-engine.ts`:

1. создаёт `PrismaClient` (с явным `datasourceUrl`) и клиент ClickHouse (`createClient`, как `ClickhouseModule`);
   сервисы модуля собирает руками: `EarningsCalculationService.over({ erp, clickhouse })` и
   `new EarningsService(stores, calculation)`. Приложение Nest, модули, очереди, Redis, S3, почта не создаются;
2. до любого подключения проверяет цель (`target.ts`): PostgreSQL — страж пакета паритета (I-177) и только базы
   `zero_sandbox` / `zero_test_*`; ClickHouse — `http://127.0.0.1:8123` или `localhost`, база `zero_sandbox` / `zero_test_*`;
   отказ при `--env-file` и при `--out` внутри репозитория;
3. пишет только файлы: сессии PostgreSQL открыты с `default_transaction_read_only=on` (параметр `options` адреса),
   клиент ClickHouse — с `readonly=2`; после подключения проверяет имя базы и режим чтения;
4. флаг `EARNINGS_ENGINE_ENABLED` и порог ставит в `process.env` своего процесса, перед вызовом методов сервиса.

Драйвер лежит в отдельной папке, не в `scripts/earnings-parity`: список файлов той папки закреплён тестом
`parity-kit.spec.ts` (I-179), а существующие тесты эта задача не правит.

## Варианты

1. `NestFactory.createApplicationContext(AppModule)`.
2. `Test.createTestingModule` с `EarningsModule` и подменой хаба.
3. Конструкторы руками.

## Выбрано

Вариант 3. `AppModule` поднимает Redis, очереди, синки и проверку ClickHouse при старте — запрещено §14.2.
Вариант 2 тянет `@nestjs/testing` в скрипт и ничего не добавляет: у двух сервисов модуля зависимости — хаб
(из него читаются только `erp` и `clickhouse`) и необязательный `ConfigService`.

Импорт `database-hub.service` подтягивает классы сервисов Prisma и константы модулей Redis / ClickHouse; клиентов
они создают только в конструкторах и фабриках, которые драйвер не вызывает.

## Доказательства

- Прогон: драйвер посчитал 748 497 единиц за 11 с, записал дамп за 27 с, с ответами сервиса — около 60 с.
- `acceptance-dump.spec.ts`: цели (2 принятых адреса PostgreSQL, 7 отказов; 1 принятая цель ClickHouse, 9 отказов),
  адрес только для чтения, файлы драйвера не читают файлов, не импортируют `*.module`, `@nestjs/core`, `bullmq`,
  `ioredis`, S3, почту и не называют ни одной записи.
- Живые отказы (`phase2/task5/refusals/refusals.txt`): база `erp`, порт 15432, хост 10.0.0.4, база ClickHouse
  `believe`, `--out` внутри репозитория — строка «REFUSED, nothing was opened», папка вывода не создана.
- `git status` zero-erp после прогонов: только новые файлы задачи.

## Что сломается, если неверно

- `readonly=2` разрешает клиенту менять настройки запроса, но не данные; `readonly=1` запретил бы клиенту его
  собственные настройки. Если версия ClickHouse трактует это иначе, драйвер упадёт на первом запросе, а не запишет.
- Prisma не поддержит параметр `options` → проверка `transaction_read_only = on` после подключения остановит драйвер.
- `dump-engine.ts` не входит в `tsconfig` гейта `typecheck` (как `run-export.ts`): его типы проверены разовым `tsc`.
  `canonical.ts` и `target.ts` проверяются гейтом через импорт из теста.

## Аудит

Вердикт: **принято.** Драйвер проверяет цель до подключения и открывает сессии только на чтение. Случаи отказа запускались с нелокальными адресами (`commands.log` 183–187) — то же замечание, что в I-177.

Ревью фазы 2 (§14.4), 2026-11-25; подробности — `phase2_review.md`.
