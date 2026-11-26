# I-438. Четвёртая миграция ветки: колонка `comment`; правки существующих файлов

Позиции и выплаты, этап 4. Коммит zero-erp — коммит этапа 4 поверх `92ae9686`. Файлы: `apps/backend/prisma/schema.prisma` (модель `RoyaltyOperation`),
`prisma/migrations/20261126300000_royalty_operation_comment/migration.sql`.

## Утверждение

1. Задание называет комментарий среди полей ручной операции. В таблице `royalty_operations` этапа 2 его нет
   (I-410: «чего нет: … комментария»). Добавлена одна колонка `comment TEXT NULL`.
2. Миграция — один оператор: `ALTER TABLE "royalty_operations" ADD COLUMN "comment" TEXT;`. Файл — вывод
   `prisma migrate diff` от схемы коммита `92ae9686` к схеме ветки, без трёх строк предупреждения.
3. Класс по классификатору выката `main`: `expand_rollback_safe`, один шаг в основной транзакции.
4. Отпечаток колонку не читает: она не влияет на деньги. Загрузчик из ERP её не пишет.
5. Седьмой гейт (`db:verify-migrations`) не запускался: он запрещён. Замена — как в I-413.
6. Копия, собранная до этого коммита, колонки не имеет. `accept-g.ts --keep-work` этого не заметит (он проверяет
   только наличие новейшей ТАБЛИЦЫ): после этапа копии пересобирать с нуля.

Правки существующих файлов:

| Файл | Что изменено | Почему |
|---|---|---|
| `casl-ability.factory.ts` | предмет `RoyaltyOperation`: импорт, тип, два ключа, два блока суперадмина | новые маршруты |
| `casl-ability.factory.spec.ts` (спек `main`) | +1 тест; старые не тронуты | отображение ключей |
| `access-points.registry.ts` | +1 строка | новый контроллер |
| `packages/shared/src/permissions/index.ts`, `prisma/seed.ts` | текст описания `royalty.manage` | ключ шире участий; сид не запускался |
| `locales/ru|en/common.json` | текст права `royalty.manage` | то же |
| `packages/shared/src/index.ts` | +1 строка экспорта | новые схемы |
| `royalty-change-events.ts` | новые сущности, действия, четыре снимка | журнал (I-437) |
| `royalty.service.ts`, `royalty-views.ts` | `digestForWrite`, `fingerprintIn`, `clock`, поле `inputFingerprint` | I-431 |
| `royalty.module.ts` | контроллер и сервис | регистрация |
| `test-utils/royalty-world.ts` | необязательные поля строк пяти таблиц | двойник базы записи |
| `test/royalty.narrowing.e2e.spec.ts` | +3 теста, двойники четырёх таблиц | сужение новых маршрутов |
| `api-contract.snapshot.json` | опубликован один раз: 958 маршрутов, 19 623 поля (было 949 и 19 412) | 9 маршрутов, схемы; всё additive |

Существующие проверки не менялись и не удалялись.

## Варианты

1. Хранить комментарий в событии журнала. Журнал — без свободного текста (I-437), и на экране его не показать.
2. Хранить в `document_ref`. Это другое поле.
3. Не хранить. Задание поле называет.

## Выбрано

Колонка.

## Доказательства

- `stage4/migration/migrate-diff.log`: вывод с четвёртой строки равен файлу.
- `stage4/migration/classify-migration.log`: `{"class":"expand_rollback_safe","steps":1,"byKind":{"tx":1}}`.
- Приёмка с нуля применила четыре файла миграций ветки; после неё `prisma migrate diff` от рабочей копии к схеме
  ветки — «empty migration» (числа — I-439).
- `royalty-operation-enums.spec.ts`, `deploy/migration-class.spec.ts`, `seed-vs-shared.spec.ts` — зелёные в гейте.

## Что сломается, если неверно

- Настоящий седьмой гейт увидит миграцию только в CI.
- Стенд (копия просмотра) без колонки: любая запись операции там упадёт до пересборки `build-view.ts`.
- При слиянии с `main` метку времени миграции придётся обновить, если там появится миграция новее.
