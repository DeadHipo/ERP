# I-017. `Calculation` — рабочий объект, `CalculationResult` — проекция без функций

Этап 1, контракт ядра. Коммиты: ERP `28a0d66`, zero-erp `82bf249`. Пути ERP — от `packages/backend/`.

## Утверждение

`Calculation` остаётся как есть (в нём функции, `Map`, `Set`). Для сравнения байт в байт и фикстур вводится проекция `CalculationResult`: `units`, `publishing`, `ads`, `adPositions`, `believeFiles`, `reconciliation`.

## Варианты

1. Сравнивать `Calculation` целиком. Нельзя сериализовать функции.
2. Убрать функции из `Calculation`. Меняет `balance.ts` и всех вызывающих.
3. Проекция рядом, `Calculation` не трогать.

## Выбрано

Вариант 3.

## Доказательства

- `src/facade/calculation.ts:89–111`: поля `confirmedOwnersUnder`, `documentStatus`, `documentKind`, `labelName` — функции; `artistIndex`, `adPositions` — `Map`; `confirmedOwners` — `Set`.
- `src/facade/balance.ts:520–521, 247–269, 486`: баланс зовёт эти функции.
- `src/shared/money.ts:8–10`: `Decimal.toJSON` даёт точную строку без экспоненты и без «-0».
- Спецификация §1: сверяются A/B/C/наше по источнику и месяцу, позиции и payable по каждому нику — это `reconciliation` и `ownerBalance`.

## Что сломается, если неверно

Если проекция пропускает поле, по которому считаются деньги, сравнение даст 0 при разных расчётах. Поэтому рядом с проекцией сравниваются `ownerBalance` и `artistBalance` всех владельцев и ников.

## Аудит

Вердикт: **принято.** Проекция покрывает всё, что сверяет §1 задания; сравнение балансов владельцев и ников рядом закрывает поля вне проекции.

- Проекция включает `Allocation.ruleId`: решение I-028 «не сравнивать по ruleId» с ней расходится; правка — в аудите I-028.
