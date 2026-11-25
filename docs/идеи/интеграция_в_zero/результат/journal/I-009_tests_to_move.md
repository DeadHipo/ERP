# I-009. Какие тесты переезжают и как

Этап 1, контракт ядра. Коммиты: ERP `28a0d66`, zero-erp `82bf249`. Пути ERP — от `packages/backend/`.

## Утверждение

Чистые тесты (`tests/layers/*`, `tests/recoup.test.ts`) переезжают в пакет сменой путей импорта. `golden`, `position`, `scope` остаются в ERP как источник истины, а в пакет попадают записями: вход, операции и ожидаемый ответ каждого случая. `catalog.test.ts` остаётся в ERP.

## Варианты

1. Перенести `golden` и `scope` как есть. Нельзя: они строят мир через фасад на PostgreSQL и ClickHouse.
2. Переписать золотые случаи руками на `CalculationInput`. 67 случаев, риск ошибки переписывания.
3. Записать вход и ответ скриптом из прогона ERP и воспроизводить в пакете без базы.

## Выбрано

Вариант 3 плюс чистые тесты как есть.

## Доказательства

- `tests/layers/*`: 9 файлов, 62 теста; импорты только `src/shared/money`, `src/facade/layers`, типы `modules/splits`, `modules/labels` (`tests/layers/world.ts:1–11`).
- `tests/recoup.test.ts`: 16 тестов; импорты `src/shared/money`, типы `modules/settlements`, `src/facade/layers/recoup` (строки 1–4).
- `tests/golden.test.ts`: 67 тестов; `tests/helpers/golden-case.ts:5–12` — `newFacade`, `writeBelieve`.
- `tests/scope.test.ts`: 22 теста, `testStack` (строка 5); `tests/position.test.ts`: 7; `tests/catalog.test.ts`: 12.
- `tests/helpers/golden-case.ts:209–292`: `Case.verify()` держит инварианты 1, 2, 7–11.
- Данные золотых случаев синтетические (`golden-case.ts:14–21`).
- Спецификация §14.3.1: в пакете тесты `golden`, `layers/*`, `recoup`, `scope` с синтетическими фикстурами.

## Что сломается, если неверно

Если запись сделана после ошибки в рефакторинге, пакет закрепит ошибку. Поэтому запись делается после шага 11 §6, когда сравнение со снимком живой базы дало 0.

## Аудит

Вердикт: **принято.** Счётчики пересчитаны: `layers` 9 файлов и 62 теста, `recoup` 16, `golden` 67, `scope` 22, `position` 7, `catalog` 12.
