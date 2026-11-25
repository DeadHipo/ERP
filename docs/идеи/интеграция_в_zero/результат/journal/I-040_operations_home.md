# I-040. Дом операций ядра — таблица модуля, не `FinancialEntry`

Этап 2, карта адаптеров, сторона «паблишинг и операции». Коммиты: ERP `28a0d66`, zero-erp `82bf249`.
Пути ERP — от `packages/backend/src/`, пути zero-erp — от `apps/backend/`.

## Утверждение

Операции ERP (девять видов D-173) ядро читает из таблицы модуля `EarningsOperation`. `FinancialEntry` «как есть» — носитель уровня 1 для замера потерь. Проекция в `FinancialEntry` — отдельное решение этапа 5.

## Варианты

1. Писать операции в `FinancialEntry` как есть, недостающее кодировать в `comment` / `sourceId`.
2. Добавить в `FinancialEntry` необязательные колонки (вид, область, scope, документ, раскладка и прочее).
3. Таблица-расширение 1:1 к `FinancialEntry` (ключ — `entry_id`).
4. Отдельная таблица модуля `EarningsOperation` с необязательной ссылкой `financialEntryId`.

## Выбрано

Вариант 4. Поля: `id`, `kind`, `amountCents` (со знаком), `performerId` (владелец, I-026), `participantId?`, `labelId?`, `date`, `period?`, `area`, `scope Json?`, `documentId?`, `paymentProofId?`, `operationRefId?`, `deferred`, `migration`, `allocation Json?`, `cutId?`, `deactivatedAt?`, `deactivatedReason?`, `comment`, `externalRef?`, `channel?`, `labelSource?`, `createdAt`, `createdBy`, `financialEntryId?`.
Статус недостающих полей в csv — «нет — таблица модуля».

## Доказательства

- `FinancialEntry` (`prisma/schema.prisma:1568-1598`) несёт 7 полей операции из 25 (`modules/settlements/schema.ts:13-48`).
- `participantId NOT NULL` (`schema.prisma:1572`). Выплата кнопки и возврат в ERP идут без ника: `operations_kind_rules` (`migrations/postgres/0019_operation_kinds.sql:55-62`), раскладка по позициям — `allocation` (`facade/balance.ts:709-717`). Варианты 1–3 такую строку записать не могут.
- `createdById NOT NULL`, FK на `User` (`schema.prisma:1585-1586`). Оператор ERP — строка.
- Баланс финансов читает все строки лейбла без отбора по источнику. «К выплате» = последняя строка «расход `royalties`» (`src/finance/finance.service.ts:659-665, 709`). Выплата ERP в этой таблице меняет сегодняшний экран.
- У неручной строки правятся `counted`, `recoupable`, `comment` (`finance.service.ts:155-159`). Ядро не может читать `counted` как признак активности.
- Индекс `(sourceType, sourceId)` не уникален (`schema.prisma:1596`).
- Фаза 2 задания запрещает писать в `FinancialEntry` и менять модуль `finance` (спека §14.3 п. 3).
- Живая база: 3001 операция; без ника 0, с `allocation` 0, с `operation_ref` 0. Потеря варианта 1 на сегодняшних данных: `kind` у 3001, `area = publishing` у 139, `scope` у 243, деактивация у 17.

## Что сломается, если неверно

- Если операции всё же должны жить в `FinancialEntry` (буквальное чтение ответа 2 из §12), появятся две книги операций и нужен владелец истины. Тогда правка: вариант 3 плюс правило для строк без ника.
- Если проекция в `FinancialEntry` будет писаться без отдельного решения, экран «к выплате» покажет сумму последней выплаты ядра.
- Ключи `allocation` — id участников. Слияние участников zero-erp переписывает только колонки `participant_id` (`src/participants/merge-rewrite-tables.ts:44`). Без правила чтения по `mergedIntoId` позиция слитого ника потеряет оплаченное: Σ позиций перестанет равняться `payable` (D-181).

## Аудит

Вердикт: **принято с правкой.** Таблица модуля не меняет ни одной суммы и не трогает экран финансов zero-erp, но она расходится с буквой §2 и ответа 2 §12 («операции живут в `FinancialEntry`»): это расхождение должно уйти в `questions_owner.md`, а истиной операций надо прямо назвать `EarningsOperation`.

- Пересчёт: на момент записи 3 001 операция (без ника 0, с `allocation` 0, с `operation_ref` 0, `publishing` 139, с областью 243, отключено 17). После загрузки 2026-11-24 15:00 в базе 3 591 операция, `publishing` 729.
- Что меняется: в записи добавить правило владельца истины — `EarningsOperation` единственный источник, строка `FinancialEntry` только производная проекция в одну сторону; вопрос владельцу о букве §12.2.
