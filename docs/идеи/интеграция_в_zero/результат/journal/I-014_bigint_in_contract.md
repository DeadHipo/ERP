# I-014. `bigint` в памяти, строка в записи

Этап 1, контракт ядра. Коммиты: ERP `28a0d66`, zero-erp `82bf249`. Пути ERP — от `packages/backend/`.

## Утверждение

Суммы источника во входе остаются `bigint` пико-USD. В сохранённом виде (фикстуры, сравнение) они пишутся десятичной строкой пико; кодек `encodeInput` / `decodeInput` — часть ядра. Числа `number` для сумм источника запрещены.

## Варианты

1. Перевести вход на строки. Меняет типы `SourceUnit` и строк паблишинга в ERP.
2. `bigint` в памяти, строка в JSON, кодек в ядре.

## Выбрано

Вариант 2.

## Доказательства

- `src/modules/sources/service.ts:24, 218`: `netPico: bigint`, `parsePico(r.net)` из текста ClickHouse.
- `src/modules/pubv2/service.ts:186`: `payablePico: BigInt(r.payable)`.
- `src/facade/publishing-source.ts:185–188`: арифметика в `bigint`.
- `src/shared/money.ts:25–54`: `parsePico`, `picoToDecimal`.
- `JSON.stringify` не пишет `bigint`.
- zero-erp: target ES2022 (`tsconfig.base.json`); `BigInt(` встречается в `apps/backend/src` 89 раз.

## Что сломается, если неверно

Если адаптер прочитает сумму как `number`, потеряются знаки после пятнадцатого: расхождение в пико на крупных единицах. Кодек без проверки «туда и обратно» испортит фикстуры.

## Аудит

Вердикт: **принято.** `netPico` и `payablePico` — `bigint` на указанных строках; в `apps/backend/src` zero-erp 89 вхождений `BigInt(`.
