# I-171. Правки существующих тестов zero-erp и что не зарегистрировано

Фаза 2, задача 3 (§14.3.3): модуль `apps/backend/src/earnings`. Коммиты: ERP `6afcf3c`, zero-erp `feature/royalty-engine` поверх `d14349b`.
Пути zero-erp — от корня репозитория, пути ERP — от `packages/backend/`.

## Утверждение

Задача 3 изменила три существующих файла тестов zero-erp, все — списки регистрации из `zero_module.md` §10.8:

| Файл | Правка | Причина |
|---|---|---|
| `apps/backend/src/imports/clickhouse-consumer-inventory.spec.ts` | строка `apps/backend/src/earnings/readers/believe-units.reader.ts` в `PRODUCT` | новый читатель `believe_backstage`; без строки тест падает (I-112) |
| `packages/shared/src/permissions/index.spec.ts` | один новый тест про `earnings.view` | чек-лист прав (`permissions.mdc`, I-115) |
| `apps/backend/src/common/casl/casl-ability.factory.spec.ts` | новый `describe` из четырёх тестов | то же |

Существующие проверки в них не изменены и не удалены.

Зарегистрировано: `packages/shared/src/permissions/index.ts` (ключ и роли `label_manager`, `finance_manager`),
`apps/backend/prisma/seed.ts` (та же копия; сид не запускался), `casl-ability.factory.ts` (субъект
`EarningsCalculation`, отображение ключа, два блока супер-админа), `app.module.ts`, `packages/shared/src/index.ts`,
`apps/backend/api-contract.snapshot.json`.

Не сделано из §10.8:

- пункт 13 (`apps/frontend/src/locales/{en,ru}/common.json`, `access-settings-page.tsx`): правки фронта вне задачи 3.
  Ключа `earnings.view` в матрице доступа не будет вовсе (исправлено после ревью, см. ниже; раньше здесь стояло
  «покажет сырым текстом» — это неверно);
- строка флага в `.env.example`: файлы `.env*` zero-erp в фазе 2 не читаются и не создаются.

## Варианты

Для фронта: внести три правки (реестр прав, не экран) или оставить.

## Выбрано

Оставить: условие задачи называет списки `shared`, `seed.ts` и тесты, которые их держат, и запрещает правки UI.

## Доказательства

- `git diff --stat` коммита задачи 3 в zero-erp.
- `seed-vs-shared.spec.ts` зелёный: копия сида равна реестру.
- `test/earnings.rbac.e2e.spec.ts`: роли `owner`, `admin`, `label_manager`, `finance_manager` читают очередь,
  `promo_manager` получает 403 (выдачи ролей — статический реестр `@zero-erp/shared`).

## Что сломается, если неверно

- Запуск приложения ветки на окружении с общей базой впишет ключ `earnings.view` и выдачи ролям; запуск кода без
  ключа их удалит (I-115). В фазе 2 приложение не запускалось.
- Фабрика CASL не имеет статического запасного пути: пока приложение не записало выдачи в `RolePermission`, ключ есть
  только у супер-админа.

## Аудит

Вердикт: **принято с правкой.** Правки трёх существующих спек — только добавления, проверено по диффу. Правка: фраза «матрица покажет ключ сырым текстом» неверна — `access-settings-page.tsx:69, 275-285` рисует только ключи из `PERMISSION_GROUPS`, ключа в матрице не будет вовсе. Пункты 2 и 5 чек-листа `permissions.mdc` остаются долгом до включения флага.

Ревью фазы 2 (§14.4), 2026-11-25; подробности — `phase2_review.md`.

## Правка после ревью (2026-11-25, круг 1)

Факт исправлен. `apps/frontend/src/features/settings/access/access-settings-page.tsx:69, 275-285` рисует только ключи
из `PERMISSION_GROUPS`. Ключа `earnings.view` там нет, значит в матрице доступа его не будет: оператор не увидит его
и не сможет выдать или снять на экране. Выдачи четырём ролям приходят только из реестра `@zero-erp/shared` и сида.

Долг до включения флага `EARNINGS_ENGINE_ENABLED` (чек-лист `permissions.mdc`), в фазе 2 не делается — правки фронта
вне §14.3:

- шаг 2: ключи перевода `earnings.view` в `apps/frontend/src/locales/{en,ru}/common.json`;
- шаг 5: ключ в `PERMISSION_GROUPS` в `access-settings-page.tsx`.

Пока долг открыт, право меняется только правкой реестра и сида, не экраном. Долг записан в `summary.md`
(«Что не доказано») и в `phase2/NOTES.md`.
