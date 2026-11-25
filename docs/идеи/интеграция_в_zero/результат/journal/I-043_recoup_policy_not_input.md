# I-043. `FinanceRecoupPolicy` — не вход гашения

Этап 2, карта адаптеров, сторона «паблишинг и операции». Коммиты: ERP `28a0d66`, zero-erp `82bf249`.
Пути ERP — от `packages/backend/src/`, пути zero-erp — от `apps/backend/`.

## Утверждение

Гашение считает слой `recoup.ts` ядра по области операции. `FinanceRecoupPolicy` и `FinancialEntry.recoupable` ядро не читает. Область хранится в `EarningsOperation.scope`.

## Варианты

1. Свести область ERP к булеву `recoupable` и политике месяца.
2. Расширить `FinanceRecoupPolicy` областью и ISRC.
3. Оставить политику модулю `finance`, область хранить на операции.

## Выбрано

Вариант 3.

## Доказательства

- Область: `any / master / publishing / master_publishing / isrcs` + `excludeIsrcs` (`modules/settlements/recoup-types.ts:13-18`).
- Алгоритм: отбор дохода по области, нику, лейблу и дате (`facade/layers/recoup.ts:7-21`), взаимозачёт (`:37-58`), прощение (`:63-71`), порядок (`:103-109`).
- Политика: ключ «лейбл, участник, месяц, категория, источник» и булев признак (`schema.prisma:1767-1790`), пишется из листа (`finance-income-expense.provider.ts:177-200`).
- Книга zero-erp вычитает аванс сразу (`src/finance/finance.service.ts:701-703`).
- Живая база: 243 позиции с областью (any 227, publishing 16), `isrcs` и `excludeIsrcs` — 0, прощений 0.
- Слой гашения переносится байт в байт (спека §4).

## Что сломается, если неверно

- При варианте 1 аванс с областью `publishing` (16 строк) начнёт гаситься мастер-доходом.
- Если ядро прочтёт `recoupable = false` как «не гасить», позиция перестанет уменьшать `payable`.

## Аудит

Вердикт: **принято.** Область и алгоритм сверены с `recoup-types.ts:13–18` и `recoup.ts`; пересчитано: 243 позиции с областью (any 227, publishing 16), списков ISRC 0, прощений 0.
