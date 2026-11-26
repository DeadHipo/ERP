# I-413. Миграция `20261126200000_royalty_operations`: текст, класс, замена седьмого гейта

Позиции и выплаты, этап 2. Коммит zero-erp `fcbd9faf`. Файл: `apps/backend/prisma/migrations/20261126200000_royalty_operations/migration.sql`.

## Утверждение

1. Файл — вывод `prisma migrate diff --from-schema-datamodel <schema.prisma из d77821d7> --to-schema-datamodel
   prisma/schema.prisma --script` без трёх строк предупреждения Prisma в начале. Руками не правился.
2. В нём 36 операторов: 8 `CREATE TYPE … AS ENUM`, 5 `CREATE TABLE`, 18 `CREATE INDEX` (5 `UNIQUE`), 5
   `ALTER TABLE <новая таблица> ADD CONSTRAINT … FOREIGN KEY ("label_id") REFERENCES "labels"`. `DROP`, `INSERT`,
   `ALTER` существующих таблиц нет.
3. Классификатор выката `main` даёт файлу класс `expand_rollback_safe`, все 36 шагов — в основной транзакции.
4. Это третья миграция ветки; метка времени позже `20261126100000_royalty_change_events`.
5. Седьмой гейт (`db:verify-migrations`) не запускался: он запрещён. Вместо него — две проверки ниже.

## Варианты

Внешний ключ на `labels`: оставить (как у двух прежних таблиц ветки, I-231) или убрать связь, чтобы в файле были
только `CREATE`. Одна миграция на пять таблиц или пять файлов.

## Выбрано

Ключ оставлен: правила `main` требуют связь с `Label` у модели с лейблом. Одна миграция: так сказано в задании.

## Доказательства

- Генерация: `stage2/migration/migrate-diff.log`; файл равен его строкам с четвёртой (тот же приём, что у миграции
  этапа 1: проверено `cmp` на файле этапа 1). sha256 файла начинается с `4dd217f4d694d7b5`.
- Класс: чистая функция `planMigration` (`apps/backend/src/deploy/migration-class.ts:68`) на тексте файла, без базы
  (`stage2/migration/classify.cts`, вне репозиториев): `expand_rollback_safe`, 36 шагов `tx`
  (`stage2/migration/classify-migration.log`). Скрипты выката не запускались.
- Применение: `psql`, одной транзакцией, только к `parity_work_2026_11_25`; таблиц стало 249 (было 244); строки о
  миграции в `_prisma_migrations` нет.
- После применения: `prisma migrate diff --from-url <parity_work_2026_11_25> --to-schema-datamodel
  prisma/schema.prisma --exit-code` — код 0, «empty migration» (`stage2/migration/migrate-diff-work-copy.log`).
- `prisma validate` и `prisma generate` — код 0.

## Что сломается, если неверно

- Замена не видит того, чего не видит Prisma (частичные индексы, `CHECK`, триггеры). В миграции их нет.
- Настоящий седьмой гейт применяет миграции после `ci-baseline` подряд; это увидит только CI.
- При слиянии с `main` метку времени придётся обновить, если там появится миграция новее.

## Аудит

**Принято.** Независимый проверяющий, 2026-11-26. Сам сгенерировал `prisma migrate diff` от `schema.prisma` коммита `d77821d7` к схеме ветки: вывод с четвёртой строки равен файлу (`diff` пуст); sha256 начинается с `4dd217f4d694d7b5`. В файле 8 `CREATE TYPE`, 5 `CREATE TABLE`, 18 `CREATE INDEX` (5 `UNIQUE`), 5 `ALTER TABLE … ADD CONSTRAINT` на новых таблицах; `DROP`, `INSERT`, изменения существующих таблиц нет. Классификатор: `expand_rollback_safe`, 36 шагов `tx`. Рабочая копия после моей приёмки против схемы ветки — «empty migration», код 0. В нетронутой копии `parity_2026_11_25` новых таблиц и перечислений нет (242 таблицы). Седьмой гейт не запускался (запрещён).
