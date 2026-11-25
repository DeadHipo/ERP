# I-170. Снимок только для чтения, очередь расчётов, отдача цикла событий

Фаза 2, задача 3 (§14.3.3): модуль `apps/backend/src/earnings`. Коммиты: ERP `6afcf3c`, zero-erp `feature/royalty-engine` поверх `d14349b`.
Пути zero-erp — от корня репозитория, пути ERP — от `packages/backend/`.

## Утверждение

1. Первым запросом транзакции чтения идёт `SELECT set_config('transaction_read_only', 'on', true)`: транзакция
   `REPEATABLE READ` становится ещё и `READ ONLY`. Это единственный сырой запрос модуля.
2. Параметры транзакции: `maxWait` 15 с, `timeout` 120 с.
3. Расчёты одной `Company` идут по одному (очередь в памяти процесса, ключ — компания).
4. Раскладка единиц идёт циклом `prepare` → `unitResult` → `finish` и отдаёт цикл событий каждые 50 000 единиц.

## Варианты

Для режима чтения: не ставить; `$executeRaw` с `SET TRANSACTION READ ONLY`; `set_config` через `$queryRaw`.
Для очереди: ключ — лейбл (`zero_module.md` §9.2) или компания.

## Выбрано

`set_config`: интерактивная транзакция Prisma не имеет параметра «только чтение», а `$executeRaw` в модуле запрещён
тестом (`earnings-read-only.spec.ts`). Режим чтения — вторая линия за этим тестом: запись из модуля отвергнет сама база.

Очередь по компании: справочники читаются по всей компании, расчёты двух лейблов одной компании держат в памяти
одни и те же справочники дважды.

## Доказательства

- `earnings-calculation.service.ts`: `read`, `calculate`, `oneAtATime`.
- На `zero_sandbox` запрос `set_config` и все чтения прошли в одной транзакции (прогон I-169).
- Тесты: `earnings-isolation.spec.ts` «reads PostgreSQL in one read-only REPEATABLE READ transaction» (режим —
  первый вызов, раньше первого `findMany`); `earnings-scope.spec.ts` «runs one calculation of a company at a time»;
  `earnings-read-only.spec.ts` «its only raw statement switches the transaction to read only».

## Что сломается, если неверно

- Очередь живёт в одном процессе: два экземпляра API считают параллельно. Память расчёта не ограничена.
- Запись в очереди на компанию не удаляется (одно завершённое обещание на компанию): число компаний мало.
- Долгое чтение (больше 120 с) оборвёт транзакцию ошибкой Prisma: ответ 500, а не 409.
- Если пул соединений zero-erp мал, расчёт держит одно соединение на время чтения PostgreSQL (на песочнице 2,2 с).

## Аудит

Вердикт: **принято.** Единственный сырой запрос — `set_config(transaction_read_only)`; тест `earnings-read-only.spec.ts` (9 тестов) это держит. Очередь в памяти одного процесса названа.

Ревью фазы 2 (§14.4), 2026-11-25; подробности — `phase2_review.md`.
