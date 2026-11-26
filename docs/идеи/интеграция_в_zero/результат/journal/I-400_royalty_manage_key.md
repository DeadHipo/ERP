# I-400. Второй ключ права `royalty.manage`; предмет CASL — таблица участий

Позиции и выплаты, этап 1. Коммит zero-erp `d77821d7`. Файлы: `packages/shared/src/permissions/index.ts:17`, `:166`;
`apps/backend/prisma/seed.ts:38`, `:185`; `apps/backend/src/common/casl/casl-ability.factory.ts:54`, `:134`,
`:252-256`, `:554`, `:689`; `apps/frontend/src/features/settings/access/access-settings-page.tsx:120`; локали
`settings.access.permissions.royalty.manage` в `ru` и `en`.

## Утверждение

1. Запись в модуле идёт под ключом `royalty.manage`. Чтение остаётся под `royalty.view`.
2. Новый предмет CASL — `RoyaltyParticipation` (модель Prisma). `royalty.view` даёт `read` на `RoyaltyAccrual` и на
   `RoyaltyParticipation`. `royalty.manage` даёт `manage` на `RoyaltyParticipation` и ничего на `RoyaltyAccrual`.
3. Маршруты: список — `read`; показ последствий и создание — `create`; закрытие — `update`.
4. Роли: ключ есть у финансового менеджера; владелец и администратор получают его как любой ключ. Других ролей нет.
5. Ключ зарегистрирован там же, где `royalty.view`: общий список и его спек, текст сида (сид не запускался),
   отображение CASL и два блока суперадмина, группа «действия» экрана доступа, обе локали.

## Варианты

1. `manage` на `RoyaltyAccrual`. Тогда ключ записи открывал бы и все числа ядра.
2. Отдельный предмет для таблицы участий (выбрано).
3. Отдельные ключи на создание и закрытие. В `main` принята пара `view` / `manage`.

## Выбрано

Вариант 2. Позиции и операции следующих этапов добавят свои предметы к тем же двум ключам.

## Доказательства

- `packages/shared/src/permissions/index.spec.ts`, блок «royalty.manage permission»: роли, и «кто пишет, тот читает».
- `casl-ability.factory.spec.ts`: 2 новых теста — `royalty.view` читает участия и не пишет; `royalty.manage` пишет
  участия, не открывает `RoyaltyAccrual`, `Split`, `FinancialEntry`; соседние ключи записи финансов и сплитов участий
  не пишут; суперадмин — в обоих сборщиках.
- `test/royalty-participations.rbac.e2e.spec.ts` (настоящий `PoliciesGuard`): без ключей — 403 на всех четырёх
  маршрутах; с `royalty.view` — список 200, три остальных 403; с `royalty.manage` — все четыре открыты.
- `permissions/seed-vs-shared.spec.ts` (спек `main`, не правился) зелёный: текст сида равен общему списку.
- `utils/royalty-labels.spec.ts`: ключ перевода права есть в обеих локалях.

## Что сломается, если неверно

- Пользователь с одним `royalty.manage` без `royalty.view` (так можно настроить переопределением) увидит форму
  показа последствий, но не экраны начислений. Штатные роли такой пары не дают.
- Показ последствий отдаёт суммы по никам лейбла под ключом записи. Это осознанно: кто вводит участие, видит, что
  оно двигает.

## Правки существующих файлов `main`

Спеки `main` `permissions/index.spec.ts` и `casl-ability.factory.spec.ts`: добавлены новые блоки, существующие
проверки не менялись. Список `PERMISSION_GROUPS` и текст сида: по одной строке.

## Аудит

**Принято.** Независимый проверяющий, 2026-11-26. Отображение ключей прочитано в коде (`casl-ability.factory.ts`): `royalty.view` — только `read`, `royalty.manage` — `manage` на `RoyaltyParticipation` и ничего на `RoyaltyAccrual`. Спек `test/royalty-participations.rbac.e2e.spec.ts` (53 теста) прошёл в моём прогоне: с одним `royalty.view` показ последствий и обе записи — 403. На экране кнопка добавления, закрытие и обе формы стоят за `royalty.manage` (`royalty-participations-panel.tsx:62`), маршрут страницы — за `royalty.view`.
