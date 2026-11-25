# I-231. Миграция участий: текст `prisma migrate diff`, класс классификатора, замена седьмого гейта

Вариант Г, этап 4. Файл `apps/backend/prisma/migrations/20261125170000_royalty_participations/migration.sql` zero-erp.

## Утверждение

1. Файл миграции — байт в байт вывод `prisma migrate diff --from-schema-datamodel <schema.prisma из fc70a980>
   --to-schema-datamodel apps/backend/prisma/schema.prisma --script`. Руками не правился.
2. В нём семь операторов: два `CREATE TYPE … AS ENUM`, один `CREATE TABLE`, три `CREATE INDEX` (один `UNIQUE`) и
   один `ALTER TABLE "royalty_participations" ADD CONSTRAINT … FOREIGN KEY ("label_id") REFERENCES "labels"`.
   `DROP` нет. `ALTER` существующих таблиц и колонок нет.
3. Классификатор выката `main` даёт файлу класс `expand_rollback_safe`; все семь шагов идут в основной транзакции.
4. Седьмой гейт (`db:verify-migrations`) не запускался: он делает `migrate deploy`. Вместо него — две проверки ниже.

## Варианты

Внешний ключ на `labels`:
1. Оставить: `ALTER TABLE` новой таблицы, как у каждой модели `main` с лейблом.
2. Убрать связь с `Label`, чтобы в файле были только `CREATE`.

Имя уникального индекса: имя Prisma по умолчанию (обрезается до 63 знаков) либо явное `map`.

Седьмой гейт: запустить на `zero_test_*` (запрещено §9), либо заменить сравнением.

## Выбрано

Ключ — вариант 1. Имя индекса — явное `royalty_participations_label_source_key`. Гейт — замена.

- Правила `main` требуют связь с `Label` у модели с лейблом (`.cursor/rules/prisma.mdc`, `multitenancy.mdc`).
  `ALTER TABLE … ADD CONSTRAINT` на таблице из того же файла классификатор принимает в основной транзакции.
- Имя по умолчанию вышло бы длиннее 63 знаков. На обрезанном имени `main` уже ловил расхождение
  (`quality-gates.mdc`, случай 2026-10-26).
- Метка времени `20261125170000` позже самой новой миграции `main` (`20261124220000_mcp_feedback_requests`; она же
  самая новая на локальной `main` `56eba7a1`).

## Доказательства

- Генерация и сравнение: `stage4/migration/diff-main-to-branch-2.out` равен файлу миграции (`cmp`, код 0).
  sha256 файла начинается с `3061fe520f309531`.
- Класс: чистая функция `classifySqlFile` / `planMigration` (`apps/backend/src/deploy/migration-class.ts:39`, `:68`)
  вызвана на тексте файла, без базы: `expand_rollback_safe`, 7 шагов `tx` (`stage4/migration/classify-migration.log`).
  Скрипты выката не запускались.
- Дрейф до миграции: `prisma migrate diff --from-url <parity_work_2026_11_25> --to-schema-datamodel <schema.prisma
  из fc70a980> --exit-code` — код 0, «empty migration». Рабочая копия (схема дампа prod) равна схеме `main` во всём,
  что видит Prisma.
- Применение: только `psql`, одной транзакцией, только к `parity_work_2026_11_25`. Таблиц в `public` стало 243.
  Таблица `_prisma_migrations` рабочей копии не тронута: строки о нашей миграции в ней нет.
- После миграции: `prisma migrate diff --from-url <parity_work_2026_11_25> --to-schema-datamodel
  apps/backend/prisma/schema.prisma --exit-code` — код 0, «empty migration».
- `prisma generate` — код 0 (`stage4/gates-pre/db-generate.log`).
- Схема `prisma` между `fc70a980` и локальной `main` `56eba7a1` не менялась (`git diff --stat`, пусто).

## Что сломается, если неверно

- Замена не видит того, чего не видит Prisma: частичных индексов, `CHECK`, триггеров. В нашей миграции их нет.
- Настоящий седьмой гейт применяет все миграции после `ci-baseline` подряд. Мы применили одну свою к копии prod.
  Если baseline `main` отстаёт от prod, гейт может повести себя иначе; это увидит только CI.
- При слиянии с `main` метку времени придётся обновить, если там появится миграция новее.
- Выкат на базу с `_prisma_migrations` пойдёт обычным путём `main`; на рабочей копии такой путь не проверен.

## Аудит

Вердикт: **принято**. Проверяющий сам снял `prisma migrate diff` от `schema.prisma` из `fc70a980`: вывод равен файлу байт в байт (sha256 `3061fe520f309531`). Рабочая копия против схемы ветки — пустая миграция, код 0. В `parity_2026_11_25` таблицы и перечислений нет (242 таблицы), в рабочей копии 243; строки о миграции в `_prisma_migrations` нет. Седьмой гейт не запускался: остаётся вопросом владельцу. Локальная `main` ушла на `1fc92fee` (три новые миграции, все раньше `20261125170000`).
