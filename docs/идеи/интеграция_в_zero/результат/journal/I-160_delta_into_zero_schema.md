# I-160. Добавка в `schema.prisma` zero-erp: генерация, а не правка руками; файл миграции и песочница на нём

Фаза 2, пункт 14.3.2. Коммиты: ERP `6afcf3c`, zero-erp `78bcbd5c` (ветка `feature/royalty-engine`, заморозка `82bf2495`).
Код: `packages/backend/scripts/zero-sandbox/delta-sql.ts`, `build.ts`, `transfer.ts`, `level2.ts`.

## Утверждение

1. `apps/backend/prisma/schema.prisma` zero-erp с добавкой — это вывод `applyDelta(схема заморозки, schema_delta.prisma)`,
   записанный скриптом (`delta-sql.ts --write-zero`). Руками схема zero-erp не правится.
2. Файл миграции `apps/backend/prisma/migrations/20261125120000_royalty_engine/migration.sql` = шапка-комментарий +
   операторы `prisma migrate diff` от схемы заморозки к новой схеме, без единой правки оператора.
3. С этого шага базовую схему `delta-sql.ts` берёт из git zero-erp (`git show 82bf2495…:apps/backend/prisma/schema.prisma`):
   в рабочем дереве уже стоит добавка, и прежнее чтение рабочего дерева упало бы на sha256 заморозки.
4. `delta-sql.ts --check` держит три равенства: `schema_delta.sql` = свежая генерация; `schema.prisma` zero-erp =
   заморозка или заморозка + добавка, третьего нет; операторы файла миграции = операторы генерации.
5. `build.ts --zero-migration`, `transfer.ts --zero-migration`, `level2.ts --zero-migration` собирают песочницу из DDL
   заморозки и файла миграции zero-erp. Приёмка идёт на той схеме, которую даёт миграция.
6. Секции доменов (`// ── Domain: … ──`) добавки переносятся в схему: `parseDelta` их раньше отбрасывал.
   Новые `@@index` существующих моделей встают перед `@@map`.

## Варианты

1. Внести добавку в схему zero-erp руками и сверять результат с `schema_delta.sql`.
2. Записывать схему скриптом из того же `schema_delta.prisma`, из которого получен `schema_delta.sql`.

## Выбрано

Вариант 2. У добавки один источник; расхождение схемы zero-erp, файла миграции и SQL песочницы ловит `--check`,
который входит в `level2.ts`.

Метка времени миграции `20261125120000`: позже последней папки (`20261008163000_abuse_candidate_availability`), формат тот же.

## Доказательства

- `delta-sql.ts --check`: три строки «equals» (лог `phase2/task2/level2.log`, строки 49–51).
- Буквальная команда задачи: `prisma migrate diff --from-schema-datamodel <git show dev:…schema.prisma>
  --to-schema-datamodel prisma/schema.prisma --script` — операторы равны файлу миграции (`diff` пуст, кроме двух строк
  предупреждения Prisma в stderr).
- Состав: `CREATE TYPE` 6, `CREATE TABLE` 15, `CREATE INDEX` 31 (2 уникальных), `ALTER TABLE` 28 (2 с колонками,
  26 внешних ключей), `DROP` 0. `psql -v ON_ERROR_STOP=1 -1` на базе из DDL заморозки: код 0, те же счётчики.
- Три сборки `zero_sandbox`: DDL + миграция через `psql`; DDL + `schema_delta.sql`; DDL + миграция через `build.ts`.
  `pg_dump --schema-only --no-owner --no-privileges` (строки `\restrict` убраны): по 10 921 строке, один sha256
  `c57f9523…bef9e13`, оба `diff` пусты. Таблиц 162.
- `prisma migrate diff --exit-code --from-schema-datamodel prisma/schema.prisma --to-url <zero_sandbox>`:
  «No difference detected», код 0.
- `level2.ts --no-minimality --zero-migration`: контроль 0; уровень 2 — 0 расхождений (сверка 0 из 55, единицы 0 из
  748 497, ключи паблишинга 0, записи рекламы 0, ники 0 из 2 162, владельцы 0 из 1 331; гейты равны).
- `prisma generate` (шесть клиентов): `git status` zero-erp после него показывает только правки этого шага.
- Гейты zero-erp против базовой линии: `pnpm test` код 0 (backend 613 файлов / 4 337 тестов: +1 файл и +3 теста этого
  шага; остальные пакеты как были); `turbo typecheck --continue` — те же 3 ошибки frontend; `turbo lint --continue` —
  те же 2 ошибки backend, предупреждений 356 / 61 / 6; `verify:all` 12 из 12; оба снапшота — код 0.

## Что сломается, если неверно

- Если zero-erp `dev` уйдёт от заморозки, `schema.prisma` ветки при слиянии получит чужие правки, и `--check` скажет
  «ни заморозка, ни заморозка + добавка». Тогда: новая заморозка (sha256 DDL, `FREEZE_ZERO_COMMIT`), `--write-zero`.
- `--write-zero --migration` переписывает файл миграции. После первого применения к общей базе этого делать нельзя:
  Prisma сверяет контрольную сумму файла с `_prisma_migrations`.
- Сборка песочницы применяет файл одним простым запросом (одна неявная транзакция), как Prisma `migrate deploy`.
  Онлайн-путь выката zero-erp исполняет тот же файл шагами (I-161): на нём результат не проверялся.

## Аудит

Вердикт: **принято.** `delta-sql.ts --check` перезапущен ревьюером: три равенства держатся, `DROP` 0, 402 строки SQL.

Ревью фазы 2 (§14.4), 2026-11-25; подробности — `phase2_review.md`.
