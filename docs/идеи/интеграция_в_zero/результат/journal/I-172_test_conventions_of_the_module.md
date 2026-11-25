# I-172. Как устроены тесты модуля

Фаза 2, задача 3 (§14.3.3): модуль `apps/backend/src/earnings`. Коммиты: ERP `6afcf3c`, zero-erp `feature/royalty-engine` поверх `d14349b`.
Пути zero-erp — от корня репозитория, пути ERP — от `packages/backend/`.

## Утверждение

1. Все тесты модуля — юнит-тесты без базы: `apps/backend/src/earnings/**/*.spec.ts` (12 файлов) и
   `apps/backend/test/earnings.rbac.e2e.spec.ts`. Интеграционных `*.int.spec.ts` нет.
2. Общий синтетический мир и подмена двух хранилищ лежат в `apps/backend/src/test-utils/earnings-world.ts`
   (рядом с `database-hub.mock.ts`). Подмена отдаёт строки мира как есть и записывает каждый вызов; три поиска запроса
   (лейбл, участник, связь участника с лейблом) и чтение ClickHouse фильтруют по-настоящему.
3. e2e использует настоящие `JwtAuthGuard`, `LabelContextGuard`, `PoliciesGuard` и настоящую `CaslAbilityFactory`
   над подменой хранилищ; подменён только сервис. Гарды собраны руками.
4. Контроллер принимает зависимости через явный `@Inject(...)`.
5. Правило `zero_module.md` §10.6 «нет `Number(` в модуле» уточнено: `Number(` стоит в одном месте,
   `readers/prisma-decimal.ts` `wholeCents`, за проверкой диапазона. Тест держит ровно одно вхождение.

## Варианты

Для изоляции: подмена с настоящим разбором `where` Prisma; подмена без разбора плюс проверка, что каждый запрос
называет компанию.

## Выбрано

Второе. Разбор `where` — вторая реализация Prisma в тестах. Вместо него тест «scopes every read of the snapshot to
the company» проверяет, что `where` каждого `findMany`, `groupBy`, `count` содержит `companyId` компании, а
настоящая выборка проверена прогоном на `zero_sandbox` (I-169).

## Доказательства

- vitest backend не выдаёт `design:paramtypes` (`apps/backend/vitest.config.ts`: только `reflect-metadata`): гард,
  созданный контейнером, получает `undefined` вместо зависимостей. Так же устроен `test/support.rbac.e2e.spec.ts`
  (гарды подменены, контроллер с `@Inject`).
- Центы — числа по контракту ответа (`zero_module.md` §3.1); `OperationView.amountCents: number` в пакете ядра.
- Итог: 13 новых файлов тестов, 169 тестов в них; ещё 4 теста в `casl-ability.factory.spec.ts` и 1 в
  `packages/shared/src/permissions/index.spec.ts`. Backend всего: 626 файлов / 4 510 тестов (было 613 / 4 337).

## Что сломается, если неверно

- Запрос Prisma с ошибкой в `where` или `orderBy` юнит-тесты не поймают: ловит `tsc` (типы Prisma) и прогон на
  песочнице. Повторять прогон после каждой правки читателей.
- `earnings-world.ts` попадает в сборку backend (как `database-hub.mock.ts`); vitest он не импортирует.

## Аудит

Вердикт: **принято.** 15 файлов, 208 тестов модуля зелёные у ревьюера; `Number(` в модуле один, за проверкой диапазона.

Ревью фазы 2 (§14.4), 2026-11-25; подробности — `phase2_review.md`.
