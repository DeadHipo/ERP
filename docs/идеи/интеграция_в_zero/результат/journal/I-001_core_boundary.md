# I-001. Граница ядра: три класса файлов

Этап 1, контракт ядра. Коммиты: ERP `28a0d66`, zero-erp `82bf249`. Пути ERP — от `packages/backend/`.

## Утверждение

Ядро — это слои, чистая часть `calculation.ts`, `reconcile()`, `cItems`, `balance.ts`, `payout-gate.ts`, `ads.ts`, `as-of.ts`, сборка гейта, раскладка паблишинга и чистые правила модулей. `scope.ts`, `label-scope.ts`, `money.ts`, чтения и запись остаются в ERP.

## Варианты

1. Только `layers/*` и `recoup.ts`. Мало: баланс, гейт и реклама решают деньги и уже чистые.
2. Весь фасад расчёта вместе с `scope.ts` и `label-scope.ts`. Нельзя: они читают хранилище.
3. Три класса: байт в байт / чистое после выделения / остаётся (таблица §1.1 `engine_contract.md`).

## Выбрано

Вариант 3.

## Доказательства

- `src/facade/balance.ts`: 1 355 строк, ни одного `await`; импорты модулей — только типы (строка 4).
- `src/facade/payout-gate.ts:32–58`, `src/facade/ads.ts:66–176`, `src/facade/as-of.ts:12–73`: функции без чтений.
- `src/facade/layers/*`: импорты модулей только `import type` (`types.ts:4–5`, `carve.ts:2`, `recoup.ts:2`).
- `src/facade/label-scope.ts:20–21, 35, 59–89`: чтения `labels`, `sources`, `owners`, `splits`, `ads`, `settlements`, `publishing`.
- `src/facade/scope.ts:29–46`: подмена методов сервисов.
- `src/facade/calculation.ts:403–497`: `reconcile()` читает только `Calculation` и `cItems` (`queue.ts:21–68`).

## Что сломается, если неверно

Если чистый файл на деле читает хранилище, пакет не соберётся без `Db`: это видно на шаге 5 §6 сразу. Если в ERP остался файл, решающий деньги, модуль zero-erp посчитает эту часть своим кодом и разойдётся с ERP.

## Аудит

Вердикт: **принято.** Граница подтверждена кодом: в `balance.ts` (1 355 строк), `payout-gate.ts`, `ads.ts`, `as-of.ts`, `layers/*`, `period.ts`, `pubv2-*.ts` нет ни одного `await`; импорты модулей в них только `import type`.
