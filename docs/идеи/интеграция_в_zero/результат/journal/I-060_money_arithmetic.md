# I-060. Арифметика денег: Decimal ядра против Number в zero-erp (D-002, D-010)

## Утверждение
D-002 и D-010 противоречат тому, как zero-erp считает деньги сегодня. ERP: суммы источника — целые пико-USD,
расчёт decimal.js, округление только при выплате, вниз до цента. zero-erp: баланс участника складывается в JS `Number`
и режется до 2 знаков.

## Варианты
1. Ядро принимает и отдаёт суммы строками (Decimal); модуль `earnings` не использует `Number` и `roundMoney`.
2. Привести результат ядра к формату `finance` (2 знака, Number).

## Выбрано
Вариант 1. В классификации D-002 помечено «конфликт с zero-erp», D-010 — «в ядре» с проверкой адаптера
«сумма читается текстом, не больше 12 знаков».

## Доказательства
- ERP `packages/backend/src/facade/layers/exact.ts:4-7`: `SCALE = 12`, квантование сразу после умножения.
- zero-erp `apps/backend/src/finance/finance.service.ts:681` (`Number(entry.amount)`), `:688` (сложение Number),
  `:821-822` (`roundMoney` = `toFixed(2)`).
- zero-erp `apps/backend/src/finance/finance-calculations.service.ts:64-71`: `Math.round(value * 100) / 100`, `Number(value)`.
- Совместимо: импорт Believe в zero-erp держит масштаб 12 (`apps/backend/src/imports/import-fingerprint.ts:10`).
- zero-erp `prisma/schema.prisma:1576`, `:1847`: суммы проводок и строк прогона `Decimal(14,2)`.

## Что сломается, если неверно
Если результат ядра пройдёт через `Number` или 2 знака, пропадёт равенство `A = B + C + наше` на 12 знаках
(D-127, D-130) и уровень 2 песочницы не даст 0 байт в байт.

## Аудит

Вердикт: **принято.** Строки ядра и денег наружу, без `Number` и `roundMoney`: ни одна сумма не меняется, 12 знаков держатся.

- Ссылки открыты на `28a0d66` и `82bf249`: `exact.ts:4-7`, `finance.service.ts:681, 688, 821-822`, `finance-calculations.service.ts:64-71`, `import-fingerprint.ts:10`, `schema.prisma:1576, 1847` — все на месте.
- Метки в `decisions_classification.csv` совпадают: D-002 — конфликт, D-010 — в ядре.
