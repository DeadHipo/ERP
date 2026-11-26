# I-430. Маршруты записи расчётов с ником; предмет CASL `RoyaltyOperation`; регистрации

Позиции и выплаты, этап 4. Коммит zero-erp — коммит этапа 4 поверх `92ae9686`. Файлы: `apps/backend/src/royalty/royalty-settlements.controller.ts`,
`royalty-settlements.service.ts`, `royalty.module.ts`, `src/common/casl/casl-ability.factory.ts`,
`src/tenancy/access-points.registry.ts` (одна строка), `packages/shared/src/schemas/royalty-settlement.schema.ts`.

## Утверждение

1. Третий контроллер модуля, `@Controller('royalty')`, под теми же стражами: `RoyaltyEnabledGuard` первым (флаг
   выключен — 404 до аутентификации), `JwtAuthGuard`, `LabelContextGuard`, `PoliciesGuard`, `@TenantScoped()`.
2. Маршруты, лейбл только из `X-Label-Id`:

   | маршрут | что делает | право |
   |---|---|---|
   | `POST /royalty/payouts` | выплата нику | `create` |
   | `POST /royalty/operations` | ввод аванса, вычета, зачисления, возврата | `create` |
   | `POST /royalty/operations/:id/deactivate` | отключить операцию, введённую по ошибке | `update` |
   | `GET /royalty/holds`, `GET /royalty/payees` | списки лейбла (`participantId`, `active=true`) | `read` |
   | `POST /royalty/holds`, `POST /royalty/holds/:id/release` | поставить и снять холд | `create`, `update` |
   | `POST /royalty/payees` | задать получателя: канал и статус | `create` |
   | `POST /royalty/payout-answers` | ответ «платить» на точную сумму | `create` |

3. Предмет CASL один — `RoyaltyOperation` (модель Prisma): он покрывает операции, холды, получателей и ответы.
   `royalty.view` даёт `read`, `royalty.manage` — `manage`. Ключи выплат и книги `main` (`payout.manage`,
   `settlement.manage`, `finance.entry.write`) эти маршруты не открывают, и наоборот.
4. Каждый метод сервиса первым делом зовёт `RoyaltyService.assertWholeLabel`: суженному членству — 403
   `royalty_artists_area_only`, до любого чтения таблиц.
5. Описание ключа `royalty.manage` обновлено в общем списке, в тексте сида и в двух локалях: ключ теперь не только
   про участия.
6. Два `GET` (холды, получатели) добавлены сверх записи: экранам этапа 5 нечем иначе показать причину холда и
   канал получателя. Они тоже только для целого лейбла.

## Варианты

1. Отдельные предметы CASL на каждую из четырёх таблиц. Прав от этого не больше: ключей два.
2. Маршруты в `RoyaltyController`. Его спек держит утверждение «только GET».
3. Не добавлять `GET` холдов и получателей на этом этапе. Тогда этап 5 начался бы с бэкенда.

## Выбрано

Отдельный контроллер, один предмет, два списка.

## Доказательства

- `test/royalty-settlements.rbac.e2e.spec.ts` — 90 тестов, настоящие `PoliciesGuard` и `LabelContextGuard`: флаг
  выключен (5 значений) — 404 на всех девяти маршрутах, сервис не вызван, стражи не спрошены; без токена 401; без
  лейбла, чужой лейбл, `__all__` — 403; без ключей и с ключами выплат `main` — 403; с одним `royalty.view` — два
  списка 200, семь записей 403; 28 тел с лишним или неверным полем — 400 (лейбл, компания, раскладка, снимок, дата
  выплаты, направление, область, источник, реквизит получателя); `PUT`, `PATCH`, `DELETE` — 404.
- `test/royalty.narrowing.e2e.spec.ts` (настоящие стражи и сервисы) — 3 новых теста: суженный и «закрытый» члены —
  403 на девяти маршрутах, ни одна таблица не читалась, расчёт не запускался; широкий доходит до правил; чужой лейбл — 403.
- `casl-ability.factory.spec.ts` — 1 новый тест: отображение обоих ключей, соседние ключи, суперадмин в обоих сборщиках.
- `royalty-settlements.service.spec.ts`, раздел «a narrowed membership»: девять методов, политики `by_catalog` и
  `closed` — 403, запросов к базе 0.
- `access-point-gate.spec.ts` и `verify:all` зелёные: новая строка реестра точек доступа.

## Что сломается, если неверно

- Пользователь с `royalty.view` читает причины холдов лейбла (свободный текст оператора). Это тот же круг людей, что
  видит список «кому можно платить».
- Один предмет на четыре таблицы: дать право «только холды» нельзя без нового предмета.
