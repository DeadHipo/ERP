# I-024. Участия — таблица модуля

## Утверждение
Участия ERP (D-126) в схеме zero-erp не имеют места. Нужна таблица модуля `EarningsParticipation`.

## Варианты
1. Выразить участие строкой сплита с `payeeParticipantId`.
2. Выразить через `ContractWork` / `ContractDeal`.
3. Таблица модуля с полями ERP.

## Выбрано
Вариант 3. Поля: `id`, `companyId`, `isrc`, `participantId`, `percent Decimal(9,6)`, `base` (`net`, `bucket`),
`fundedFrom` (`top`, `artist_pool`, `artist_share`, `label_share`), `fromParticipantId`, `validFrom`, `validTo`
(исключающий), `documentId`. Ключ — ISRC в `Company`, как в ERP, а не `Track`.

## Доказательства
- ERP: `packages/backend/migrations/postgres/0008_participations.sql:7-31`; порядок и чтение —
  `src/modules/splits/service.ts:619-638`; слои `src/facade/layers/off-the-top.ts:18`,
  `src/facade/layers/carve.ts:102-159`.
- zero-erp: `payeeParticipantId` — «платить другой строке того же сплита», без процента от базы
  (`apps/backend/prisma/schema.prisma:1416-1418`). `ContractDeal.royaltyPercent`, `royaltyBase` — текст условий
  договора, расчёт их не читает (`:649-673`).
- Живая база ERP: 357 участий на 304 ISRC; 15 строк с 6 знаками процента; 93 закрытых.

## Что сломается, если неверно
Без участий уровень 1 теряет все carve и off-the-top: деньги 304 ISRC уйдут строкам сплита и лейблу вместо
получателей участий. Если ключом сделать `Track`, участие ISRC под двумя лейблами придётся дублировать.

## Аудит

Вердикт: **принято с правкой.** Таблица модуля нужна; число «93 закрытых» — это участия, чей конец уже наступил, с заполненной датой конца их 161.

- Пересчёт: 357 участий на 304 ISRC, 15 с процентом точнее двух знаков, `valid_to` задан у 161, из них 93 с датой не позже сегодняшней.
