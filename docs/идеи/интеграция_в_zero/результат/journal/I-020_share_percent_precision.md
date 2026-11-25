# I-020. Точность процента строки сплита

## Утверждение
`SplitParticipant.sharePercent Decimal(5,2)` не вмещает проценты ERP `numeric(9,6)`. Поле нужно расширить до
`Decimal(9,6)`.

## Варианты
1. Округлять до 2 знаков при переносе.
2. Расширить `sharePercent` до `Decimal(9,6)`.
3. Хранить точный процент в отдельном поле или таблице модуля.

## Выбрано
Вариант 2. Изменение аддитивное: все нынешние значения помещаются. Ввод оператора в zero-erp остаётся на 2 знаках.

## Доказательства
- ERP: `packages/backend/migrations/postgres/0002_splits.sql:35`, `src/modules/splits/schema.ts:28`.
- zero-erp: `apps/backend/prisma/schema.prisma:1414`; DDL `zero_ddl.sql:1157`.
- Код zero-erp режет до 2 знаков: `packages/shared/src/schemas/split.schema.ts:68`,
  `packages/shared/src/split-allocation-key.ts:8-12`, `apps/backend/src/splits/splits.service.ts:458`.
- Живая база ERP, 2026-11-24: 44 142 строки; с 6 знаками 25 строк (0,06 %) в 9 версиях на 9 ISRC.
  Запрос: `percent <> round(percent, 2)` по `splits.split_shares`.
- Слой умножает на процент как есть: `src/facade/layers/split.ts:15-27`.

## Что сломается, если неверно
- При варианте 1 деньги 9 ISRC разойдутся с ERP; сумма строк версии перестанет быть 100, появится или исчезнет
  доля лейбла.
- При варианте 2 отпечаток сплита (`toFixed(2)`) считает разные проценты равными: сверка с Believe может не увидеть
  изменение. `api-contract:snapshot` может счесть расширение ломающим.

## Аудит

Вердикт: **принято.** Пересчитано: 44 142 строки, 25 строк (0,06 %) с процентом точнее двух знаков в 9 версиях на 9 ISRC; `share_percent DECIMAL(5,2)` в DDL (`zero_ddl.sql:1157`); расширение аддитивно.
