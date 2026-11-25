# I-201. Строки Believe читаем прямым запросом к ClickHouse, не через Cube

Дата: 2026-11-25. Запись исполнителя этапа 1 варианта Г. Подробности — `результат/g_map.md` §3.

## Утверждение

Нашему читателю нужен новый метод в существующем классе `BelieveClickhouseRepository`: строки `believe_backstage`
через соединение с индексом публикации, сгруппированные по ключу единицы ядра. Их читатель прогона
(`BelieveRevisionReader` → Cube `BelieveEarningFacts`) для этого не подходит.

## Варианты

1. Звать `BelieveRevisionReader.readFactPage` (Cube по HTTP) и складывать строки по `artist_name`.
2. Читать замороженные строки `earning_source_lines`.
3. Новый метод в `imports/loaders/believe-clickhouse.repository.ts` с `INNER JOIN believe_backstage_published FINAL`.
4. Новый файл-читатель в папке нашего модуля.

## Выбрано

Вариант 3.

- Вариант 1: Cube — отдельный сервис; локально его нет, новый контейнер запрещён §9. Его группировка мельче ключа
  ядра на `artist_name`. Модель не фильтрует по индексу публикации.
- Вариант 2: замороженные строки создаёт прогон; прогоны выключаются. В копии они есть только у 8 прогонов.
- Вариант 4 возможен, но задевает опись читателей ClickHouse: файл надо вписать в список `PRODUCT`.
  Класс из варианта 3 уже в списке разрешённых.

Ключ запроса: `import_job_id`, отчётный месяц, месяц продаж, ISRC, UPC, `label_name`; сумма строкой.
Платформа и страна ядру не нужны.

## Доказательства

- Их читатель: `apps/backend/src/earnings/believe-revision.reader.ts:8-22`; Cube по HTTP
  `earnings/believe-earning-cube.ts:141-154`, `cube/cube-client.ts:44-55`.
- Модель Cube: `infra/ai/cube/model/BelieveEarningFacts.js:27-42` — девять полей `GROUP BY`, включая `artist_name`;
  фильтра по `believe_backstage_published` нет.
- Единица ядра: `результат/engine_contract.md`, таблица `units[]` — `isrc`, `upc`, `reportingMonth`, `salesMonth`,
  `labelName`, файл, `netPico`.
- Образец запроса с индексом публикации: `imports/loaders/believe-clickhouse.repository.ts:25-34`, `:413-420`.
- Опись читателей: `imports/clickhouse-consumer-inventory.spec.ts:11-21`, `:28-43`, `:91-102`.
- Запрет слова `believe_backstage` в папке `earnings`: `earnings/believe-earning-cube.spec.ts:117-121`.
- DDL таблиц: `apps/backend/scripts/migrate-clickhouse-believe-v2.ts:218-251`,
  `apps/backend/scripts/migrate-clickhouse-believe-published.ts:20-30`.
- Копия prod: 49 опубликованных импортов, по одному на лейбл и месяц; замороженных строк 252 356, валюта у всех `USD`.

## Что сломается, если неверно

- Если ключ группировки не равен ключу ядра, единицы разойдутся с эталоном `three-way`, приёмка этапа 7 не сойдётся.
- Если читать без индекса публикации, в расчёт попадут строки неопубликованного или заменённого импорта.
- Если появится валюта кроме `USD`, ядро посчитает её как доллары: читатель обязан такие строки считать отдельно.

## Аудит

Независимый проверяющий этапа 1, 2026-11-25.

**Вердикт: принято с правкой.** Ключ запроса равен ключу единицы ядра: представление ERP `believe.units` группирует по `file_id, isrc, upc, reporting_month, sales_month, label_name` (`0003_units_by_label.sql:27`), все поля есть в DDL `believe_backstage`; платформа и страна ядру не нужны.

Правка (внесена в `g_map.md` §3.4): модель Cube приводит месяцы к первому числу и обрезает пробелы, прямой `GROUP BY` — нет; читатель обязан приводить и считать такие строки. Из 49 импортов копии строки в ClickHouse ERP есть для 48.
