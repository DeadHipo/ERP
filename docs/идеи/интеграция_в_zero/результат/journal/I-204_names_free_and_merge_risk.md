# I-204. Имена §11.2 свободны; файлы риска слияния

Дата: 2026-11-25. Запись исполнителя этапа 1 варианта Г. Подробности — `результат/g_map.md` §5.

## Утверждение

Модуль `royalty`, маршруты `/royalty/*`, флаг `ROYALTY_ENGINE_ENABLED` и право `royalty.view` на `main`
(`fc70a980`) свободны. Префикс таблиц `royalty_` частично занят: есть три таблицы `royalty_agreement*`. Точных
совпадений имён нет.

## Варианты

1. Оставить имена §11.2 как есть.
2. Сменить префикс таблиц, чтобы не стоять рядом с `royalty_agreements`.

## Выбрано

Вариант 1 с уточнением: имя таблицы участий не начинается с `royalty_agreement`
(например, `royalty_participations`); модель Prisma не называется `RoyaltyAgreement*`.

## Доказательства

- Соседи: папки `apps/backend/src/royalty-agreements`, `apps/backend/src/believe/royalty-reports`; маршруты
  `royalty-agreements.controller.ts:23`, `royalty-reports.controller.ts:24`; таблицы `schema.prisma:2730`, `:2758`,
  `:2780`.
- Поиск `@Controller('royalty'`, `ROYALTY_ENGINE`, `royalty.view`, `class Royalty(Module|Controller|Service)` по
  `apps`, `packages/shared`, `scripts`, `infra` — 0 совпадений.
- Копия prod: таблиц на `royalty%` три (все `royalty_agreement*`); ключей прав 75, на `royalty%` — 0.
- Файлы риска с числом коммитов `main`: `g_map.md` §5.1. Самые подвижные: `api-contract.snapshot.json` (50 коммитов
  за 30 дней), `locales/ru/common.json` (51), `prisma/schema.prisma` (40), папка миграций (44).

## Что сломается, если неверно

- Если имя занято, Nest не поднимет два контроллера с одним префиксом, а Prisma не создаст таблицу.
- Локальная `main` может отставать от настоящей (`fetch` запрещён): имя могли занять после `fc70a980`.
- Чем дольше ветка живёт, тем больше правок в трёх подвижных файлах; снапшот контракта при слиянии публикуется
  заново, метку времени миграции придётся обновить.

## Аудит

Независимый проверяющий этапа 1, 2026-11-25.

**Вердикт: принято.** Повторный поиск по `fc70a980` (`ROYALTY_ENGINE`, `royalty.view`, `@Controller('royalty'`, `Royalty(Module|Controller|Service)`, `packages/royalty-engine`, маршруты фронта и nginx) — 0 совпадений; в копии три таблицы `royalty_agreement*` и 0 ключей прав на `royalty%`. Числа коммитов файлов риска не пересчитывались.
