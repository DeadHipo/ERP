# I-173. Контракт API опубликован один раз; что в ответах сверх §3

Фаза 2, задача 3 (§14.3.3): модуль `apps/backend/src/earnings`. Коммиты: ERP `6afcf3c`, zero-erp `feature/royalty-engine` поверх `d14349b`.
Пути zero-erp — от корня репозитория, пути ERP — от `packages/backend/`.

## Утверждение

1. `pnpm api-contract:snapshot -- --publish` запущен один раз: добавлены 4 маршрута и 4 схемы Zod, изменений класса
   «breaking» нет. Снапшот: 738 маршрутов, 13 511 полей (было 734 и 13 479). `--check` после публикации — 0.
2. Снапшот реестра UI не менялся и не публиковался; `pnpm registry:snapshot -- --check` — 0.
3. Сверх `zero_module.md` §3:
   - счётчики `meta.readReport.counters`: ключ `rows.<таблица>` — прочитано строк; остальные ключи — код проверки
     (`artist_without_owner`, `split_without_document` и другие) с числом нарушений;
   - нарушение в теле 409 несёт ещё `code` — код проверки: `{ rule, code, count, sampleIds }`;
   - `engineVersion` — версия из `package.json` пакета ядра;
   - `GET /earnings/waiting/:reason` отдаёт `{ meta, amount, data, total }` без `ListResponseInterceptor`: перехватчик
     оставил бы только `data`.
4. Схемы запросов строже «всё необязательно»: месяц — `YYYY-MM`, `basis` — `report | sales`, `trace` —
   `true | false`, `_end > _start`, страница не больше 500 строк. Все поля необязательные.

## Варианты

Для списка: `ListResponseInterceptor` (массив и заголовок `x-total-count`) или объект как в §3.3.

## Выбрано

Объект: §3.3 требует `meta` и `amount` в ответе списка.

## Доказательства

- Логи: `data/mvp-load/integration-zero/2026-11-24/phase2/task3/api-contract-publish.log`, `gates/*.log`.
- `git diff --stat apps/backend/api-contract.snapshot.json`: 36 строк добавлено, 0 удалено.
- Декораторы маршрутов — строковые литералы в одинарных кавычках (`apps/backend/src/deploy/api-contract.ts:129`).
- Тесты формы: `earnings.service.spec.ts`, `earnings-money-format.spec.ts`, `test/earnings.rbac.e2e.spec.ts`
  (семь запросов с неверными параметрами → 400).

## Что сломается, если неверно

- Клиент simple-rest ждёт массив и `x-total-count`: экран на Refine не прочитает `/earnings/waiting/:reason` без
  своей обёртки.
- Имена счётчиков — часть ответа: переименование проверки меняет ключ. Снапшот контракта ответы не видит.
- Схемы ответов в `shared` не заведены: ответы — типы ядра, снапшот их не держит.

## Аудит

Вердикт: **принято с правкой.** Контракт опубликован один раз, перехватчик списка на контроллере не стоит. Правка: `meta.readReport.counters` и `sampleIds` ответа 409 несут в ответ под лейблом числа строк и id записей всей компании, в том числе чужих книг (операции, холды, реклама, проводки). Это расходится с `multitenancy.mdc` и с `zero_module.md` §5.3–5.4 и в журнале исключением не названо.

Ревью фазы 2 (§14.4), 2026-11-25; подробности — `phase2_review.md`.

## Правка после ревью (2026-11-25, круг 1)

Пункт 3 утверждения больше не верен в двух местах, решение — I-195:

- `meta.readReport` из ответов убран; `meta` = `{ calculatedAt, engineVersion, labelId, units }`;
- тело 409 = `{ code: 'earnings_input_refused', violations: [{ rule, code }] }`, без `count` и `sampleIds`.

Счётчики чтения и id нарушений пишутся в лог сервера. Снапшот контракта ответы не видит: он не менялся.
