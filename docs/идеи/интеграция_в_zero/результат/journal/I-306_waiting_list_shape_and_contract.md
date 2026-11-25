# I-306. Страница очереди — `{data, total}` с `_start` / `_end`; снимок API опубликован от базы `main`

Экраны royalty, этап 1. Замечание ревью Н-3.

## Утверждение

1. `GET /royalty/waiting/:reason` отвечает `{ labelId, reason, calculatedAt, amount, total, data }`:
   `data` — страница, `total` — число строк всей очереди, `amount` — сумма всей очереди.
2. Запрос: `_start` (с нуля, включительно), `_end` (исключительно); по умолчанию 100 строк, не больше 500.
   `page` и `limit` больше не принимаются (400). `_sort`, `_order`, `q` не принимаются: сортировки на сервере нет.
3. Это неаддитивная правка формы: поля `items`, `count`, `page`, `limit` убраны, `total` сменил тип.
4. `ListResponseInterceptor` на маршрут не поставлен: он оставляет от ответа один массив, а ответу нужны
   `calculatedAt` и сумма очереди.
5. Снимок контракта опубликован один раз: файл возвращён к `main` `fc70a980`, затем `--publish`. Против `main`
   всё аддитивно; `--allow-breaking` не понадобился.
6. Параметры пути уже проверялись схемами Zod (`participantId`, `reason`, `isrc`): правка не нужна.

## Варианты

1. Оставить `{items, count, page, limit}`.
2. `{data, total}` и `_start` / `_end`, тело целиком (выбрано).
3. То же с `ListResponseInterceptor` (массив и заголовок `x-total-count`).

## Выбрано

Вариант 2.

- Маршруты лежат на неслитой ветке за выключенным флагом; клиентов нет. Менять форму дешевле сейчас, чем после
  первого экрана.
- Против собственного снимка ветки правка давала 13 «BREAKING»; против `main` — только добавления.

## Доказательства

- Схемы: `packages/shared/src/schemas/royalty.schema.ts` — `royaltyWaitingItemsQuerySchema`,
  `royaltyWaitingItemsSchema`, `ROYALTY_WAITING_MAX_PAGE`. Вид: `royalty-views.ts:405-426`.
- Тесты: `packages/shared/src/schemas/royalty.schema.spec.ts` (6); `royalty.service.spec.ts` — «lists what waits by
  reason, and one reason as a paged queue»; `test/royalty.rbac.e2e.spec.ts` — 400 на `_end=501`, `_start=-1`,
  пустую страницу, `page`/`limit`, `_sort`.
- Снимок: `apps/backend/api-contract.snapshot.json` — 941 маршрут, 19 076 полей (было 940 / 19 047; у `main` 936 /
  18 918). `git diff fc70a980` по файлу: 163 добавленные строки, удалённых 0. `--check` — код 0.
- Логи: `2026-11-25-s/stage1/dev/contract-check-before-publish.log` (13 «BREAKING» против снимка ветки),
  `contract-publish.log`, `contract-check.log`.

## Что сломается, если неверно

- Если ветку уже кто-то читает по старой форме очереди — он сломается. По заданию таких клиентов нет.
- Источник данных Refine `simple-rest` ждёт массив и заголовок: экран очереди должен читать `data` и `total` из
  тела своим запросом. Это решение этапа экранов.
- Номер страницы на сервере больше не считается: `_start` за концом очереди даёт пустую страницу, не ошибку.

## Аудит

**Вердикт: принято.** `git diff fc70a980 1866a0de` по снимку: 163 добавленные строки, удалённых 0; все 163 — маршруты и поля royalty. `--check` на коммите — код 0, 941 маршрут, 19 076 полей.
