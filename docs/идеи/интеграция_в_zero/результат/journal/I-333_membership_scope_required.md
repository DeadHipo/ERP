# I-333. Область членства в модуле royalty обязательна; без неё — отказ

Экраны royalty, правка после этапа 4. Замечание проверки этапа 1: `@Optional()` у `MembershipScopeService`.

## Утверждение

1. `MembershipScopeService` в `RoyaltyService` — обязательная зависимость. Без поставщика Nest не собирает модуль:
   приложение не стартует.
2. Сервис, собранный руками без области членства, отвечает 403 `royalty_area_unknown` на всех пяти маршрутах.
3. Запрос без пользователя (нет `id`, пустой, не строка) — тот же 403, до любого чтения.
4. Правило «участник виден в лейбле» — класс `ParticipantLabelAccess` домена участников, поставщик модуля
   royalty (так же сделано в модуле договоров `main`). Он получает область членства из импортов этого же модуля.
   Импорт `ParticipantsModule` из модуля royalty убран.
5. Скрипты приёмки (`route-check.ts`, `module-check.ts`, `cache-check.ts`) передают область «весь лейбл» и
   пользователя явно: режима «без области» у сервиса больше нет.

## Варианты

1. Оставить `ParticipantsService.ensureParticipantInLabel`. Его область членства в `main` необязательна и
   собирается в другом модуле: сужение ника зависело бы от чужой сборки.
2. Вторая проверка области в сервисе royalty после ответа `ParticipantsService`: два запроса и два пути.
3. `ParticipantLabelAccess` поставщиком модуля royalty (выбрано): одно правило, одна сборка.

## Выбрано

Вариант 3. Обе зависимости приходят из импортов одного модуля; без `TenantRegistryModule` не собирается сам сервис.

## Доказательства

- `royalty.module.ts`, `royalty.service.ts` (конструктор, `asActor`, `areaUnknown`).
- `royalty.service.spec.ts`: «is built by Nest only with the membership scope…» (сборка без поставщика падает),
  «refuses every route for …» (4 вида запроса без пользователя), «refuses every route when the service was put
  together without the membership scope», «answers the refusal of the membership scope itself as a refusal».
- `test/royalty.narrowing.e2e.spec.ts`: «a request that reaches the handler without a user is refused».
- Приёмка варианта Г после правки (I-337): суммы те же.
- Старт стенда на новом коммите (I-337): модуль собран настоящим Nest, `/health/ready` — `ok`.

## Что сломается, если неверно

- `ParticipantLabelAccess` внутри по-прежнему принимает область как необязательную (код `main`). Если из модуля
  royalty убрать импорт `TenantRegistryModule`, приложение не стартует из-за сервиса — до этого класса дело не дойдёт.
- Тест с настоящей сборкой модулей приложения целиком не написан: `contracts.module.spec.ts`-подобный тест читает
  файл окружения zero-erp. Сборку проверяет старт стенда.
- Суперадмин без строки членства получает область «весь лейбл» — так решает `MembershipScopeService.scopeFor`.

## Аудит

Независимое ревью этапа 6, 2026-11-26, коммит zero-erp `93bbb1bd`. Логи — `data/mvp-load/integration-zero/2026-11-25-s/stage6review/` (вне репозитория).

**Принято.** Область членства — обязательная зависимость; без неё модуль не собирается, а собранный руками сервис отказывает.

- Код: `royalty.service.ts:107-119` (зависимость без `@Optional()`), `:238` (отказ без области), `royalty.module.ts:28-33` (импорт `TenantRegistryModule`, поставщик `ParticipantLabelAccess`).
- Тесты блока «closed by default» в `royalty.service.spec.ts` прошли в моём запуске (273 из 273).
- Старт стенда на `93bbb1bd` собран настоящим Nest: `/health/ready` — `ok`.
- Замечание: `ParticipantLabelAccess` внутри принимает область как необязательную (код `main`); защита — в сервисе royalty. Записано автором.
