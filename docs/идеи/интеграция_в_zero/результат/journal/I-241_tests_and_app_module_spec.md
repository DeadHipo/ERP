# I-241. Тесты этапа и спек `contracts.module.spec.ts`, который нельзя запускать

Вариант Г, этап 5.

## Утверждение

1. Новые тесты идут без базы, Redis и сети:
   - `royalty/royalty-flag.spec.ts` — 2 теста;
   - `royalty/royalty.service.spec.ts` — 19 тестов: настоящие читатели и ядро на синтетическом мире через подделку
     Prisma этапа 3; ответы, изоляция, «ничего не хранится и не пишется», сборка провайдера Nest;
   - `test/royalty.rbac.e2e.spec.ts` — 43 теста: контроллер с настоящими стражами флага, лейбла и прав;
   - по одному блоку в двух спеках прав (I-239).
2. `src/contracts/contracts.module.spec.ts` не запускался: он импортирует `AppModule`, а тот при импорте читает
   `.env.cabinet-local` (I-210). Этап правит `app.module.ts`, поэтому спек прочитан. Он утверждает четыре вещи:
   в импортах `ContractsModule` нет `forwardRef` и нет `ParticipantsModule`; `ParticipantsModule` не импортирует
   `ContractsModule`; `AppModule` импортирует `ContractsModule`; контроллеры и сервисы договоров объявлены.
   Регистрация `RoyaltyModule` не касается ни одного: в `AppModule` добавлена строка, ничего не убрано;
   `RoyaltyModule` импортирует `ParticipantsModule`, а не наоборот; `ContractsModule` не тронут.
3. Сборка всего приложения Nest не проверена запуском: приложение запускать запрещено. Косвенно: `EarningsModule`
   `main` импортирует те же `ImportsModule` и `ParticipantsModule`; провайдер модуля собирается Nest в тесте
   «is built by Nest from the three providers the module imports».

## Варианты

Запустить спек с подменой файла окружения; не запускать и прочитать.

## Выбрано

Не запускать. Правило §9: файлы `.env*` zero-erp не читать и не создавать.

## Доказательства

- Спек: `apps/backend/src/contracts/contracts.module.spec.ts:19-45`.
- Регистрация: `apps/backend/src/app.module.ts:51`, `:145`; модуль `royalty/royalty.module.ts:10-15`.
- `EarningsModule` импортирует те же модули: `earnings/earnings.module.ts:39`, `:42`.
- Запуск новых и задетых спеков: `stage5/dev/new-specs-2.log` (11 файлов, 141 тест), полный гейт — I-242.

## Что сломается, если неверно

Если `RoyaltyModule` не собирается внутри настоящего `AppModule` (цикл модулей, непредоставленный провайдер),
приложение не стартует. Это покажет только первый запуск приложения или спек `contracts.module.spec.ts` в CI:
локально в этом задании ни то, ни другое не разрешено.

## Аудит

**принято.** `contracts.module.spec.ts:19-45` прочитан, не запускался: его четыре утверждения правкой `app.module.ts` не задеты (`ContractsModule` остаётся в импортах, `ParticipantsModule` не импортирует `ContractsModule`). Стражи контроллера берутся из глобального `guards.module.ts`, `ImportsModule` экспортирует `BelieveClickhouseRepository`. Сборка настоящего `AppModule` запуском не доказана — остаётся риском до CI.
