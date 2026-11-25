# I-012. Сборка гейта и допуск — в ядро, порог — параметром

Этап 1, контракт ядра. Коммиты: ERP `28a0d66`, zero-erp `82bf249`. Пути ERP — от `packages/backend/`.

## Утверждение

`gateOf`, `artistPositionIn`, `admissionOf`, `contractThresholds` переезжают в ядро. Порог по умолчанию приходит параметром `GateConfig.defaultThresholdCents`.

## Варианты

1. В ядре только `payoutGate`; сумму для гейта и допуск собирает вызывающий. Тогда правило «без ников на холде» и «минимум области и книги» пишутся в zero-erp заново.
2. Вся сборка в ядре.

## Выбрано

Вариант 2.

## Доказательства

- `src/facade/context.ts:374–415`: `gateOf` чистая, кроме `config.payoutThresholdCents` (строка 412).
- `src/facade/context.ts:363–367`: `artistPositionIn`.
- `src/facade/context.ts:393–405`: вычет позиций ников на холде (D-292).
- `src/facade/admission.ts:29–45, 48–71`: чистые функции.
- `src/facade/admission.ts:74–89`: `admissionIndex` читает `settlements` — остаётся.
- `src/main.ts:14`: `PAYOUT_THRESHOLD_CENTS`, по умолчанию 5000.
- `src/facade/context.ts:125–136` и `src/facade/balance.ts:1061–1068`: одно правило блокирующих выплат записано дважды; в ядро идёт вариант баланса.

## Что сломается, если неверно

Если сборка разойдётся, кнопка выплаты в zero-erp разрешит сумму, которую ERP не разрешает: например, заплатит нику на холде.

## Аудит

Вердикт: **принято.** `gateOf`, `artistPositionIn`, `admissionOf`, `contractThresholds` чистые; единственный внешний вход — порог (`context.ts:347, 412`), он уходит в параметр, порядок причин гейта не меняется.
