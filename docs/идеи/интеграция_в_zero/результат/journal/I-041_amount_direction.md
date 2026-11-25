# I-041. Сумма и направление: центы со знаком ↔ `Decimal(14,2)` + `FinanceDirection`

Этап 2, карта адаптеров, сторона «паблишинг и операции». Коммиты: ERP `28a0d66`, zero-erp `82bf249`.
Пути ERP — от `packages/backend/src/`, пути zero-erp — от `apps/backend/`.

## Утверждение

Сумма операции переносится точно: `amount = |amount_cents| / 100`. Направление ERP отдельно не хранится: оно функция вида. Направление zero-erp задаётся таблицей «вид → income/expense». Обратное преобразование требует хранимого вида.

## Варианты

1. Хранить в zero-erp сумму со знаком и направление ERP как есть.
2. Модуль суммы и направление участника (income/expense), знак восстанавливать из вида.
3. Хранить в таблице модуля целые центы со знаком, в `FinancialEntry` — только модуль.

## Выбрано

Вариант 3 для ядра (`EarningsOperation.amountCents BigInt`), вариант 2 для строки `FinancialEntry` уровня 1 и проекции.
Таблица: payout, advance, buyout, deduction, writeoff → `expense`; credit, return → `income`; adjustment → `income` при отрицательных центах, `expense` при положительных; forgiveness денег не двигает.
Соглашение категории: payout → `royalties` или `publishing` по области; advance → `advance`; остальное → `other`.

## Доказательства

- Знак и направление по виду: `packages/shared/src/operation-kinds.ts:27-52` (`KIND_DIRECTION`, `KIND_SIGN`).
- Формула: `payable = earned − recouped − paid − adsCharged + returns + credits + adjustments − writtenOff` (`facade/balance.ts:333`); `returns`, `credits`, `adjustments` входят как `amount.neg()` (`balance.ts:735-771`).
- `Decimal(14,2)` (`schema.prisma:1576`) вмещает |центы| < 10^14. Живая база: максимум меньше порога (проверено запросом), отрицательных строк 139 (все credit).
- Ручной ввод zero-erp принимает только неотрицательную сумму: `/^\d+(\.\d{1,2})?$/` (`packages/shared/src/schemas/finance-entry.schema.ts:30`).
- Книга zero-erp: `ledgerBalance = income − expense` (`src/finance/finance.service.ts:688-689, 717`).
- Пять видов дают `expense`, три — `income`: без вида строка не восстанавливается.

## Что сломается, если неверно

- Если знак `adjustment` восстановить неверно, позиция ника сдвинется на удвоенную сумму корректировки.
- Если `buyout` попадёт в расход, учитываемый балансом, `payable` уменьшится на цену выкупа; в ERP выкуп вне `paid` и `payable` (`balance.ts:758-761`).
- Если `forgiveness` записать расходом, долг участника вырастет вместо освобождения дохода.

## Аудит

Вердикт: **принято.** Таблица «вид → направление» сверена с `operation-kinds.ts:27–50` и `balance.ts:704–780`: `returns`, `credits`, `adjustments` входят как `amount.neg()`, выкуп вне `payable`; `Decimal(14,2)` вмещает максимум живой базы.
