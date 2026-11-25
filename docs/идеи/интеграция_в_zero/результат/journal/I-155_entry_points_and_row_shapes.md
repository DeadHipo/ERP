# I-155. Входы пакета: строки организации, оценка, узкие формы строк

Фаза 2, пункт 14.3.1. Уточняет `engine_contract.md` §2 и §3. Коммиты: ERP `6afcf3c`, zero-erp `82bf249`.
Пути — от `packages/royalty-engine/src/`.

## Утверждение

1. Кроме функций контракта (`prepare`, `unitResult`, `finish`, `computeCalculation`, `resultOf`, `reconcile`,
   `ownerBalance`, `artistBalance`, `gateOf`, `payoutGate`, `admissionOf`, `contractThresholds`,
   `buildPublishingSnapshot`, `reachOf`, `loadCalculationInput`, кодек) пакет даёт три функции над строками:
   `calculationInput(rows)` и `calculateFromRows(rows)` — вход с паблишингом до раскладки; `evaluate(calc, ref, rows,
   cfg)` — баланс и гейт каждого живого владельца и ника шагами `ownerPayables`, `artistBalances` и гейта ника ERP.
2. Формы строк допуска и операций сужены до читаемых полей (I-004): `OperationView` — 18 полей, `PayeeView` — 2,
   `HoldView` — 5, `PayoutAnswerView` — 4, `CutView` — 5. Более широкая строка ERP подходит как есть.
3. Индекс ников не несёт `status`: ни слой, ни баланс его не читают.
4. Условие паблишинга копируется перечислением восьми полей, а не `{ ...t }` без шести полей, как в ERP: лишние поля
   строки адаптера в расчёт не попадают.
5. Чистые правила модулей — функции над строками: `buildSplitIndex`, `covers`, `FUNDED_ORDER`, `buildLabelIndex`,
   `normalizeLabelString`, `documentStatus`, `computeConfirmedOwners`, `approvedContractLabel`, `resolve`,
   `buildArtistIndex`, `confirmedContracts`, `approvedContracts`, `knownPairKeys`, `normalizeIsrc`, `normalizeUpc`,
   `parseBelieveFileName`.
6. Порт `publishing()` без аргумента; `loadCalculationInput` при суженной области читает сплиты дважды: суженные для
   расчёта и все — для раскладки паблишинга (ники на ISRC, D-280), как в ERP.

## Варианты

1. Только функции контракта; оценку пишет модуль zero-erp.
2. Оценка в пакете, одна для модуля и для контроля.

## Выбрано

Вариант 2: шаги оценки уже сверены с ERP (`core.ts`, контроль = 0), вторая их запись в модуле не нужна.

## Доказательства

- `tsc` пакета проходит с узкими формами: баланс, срез и допуск других полей не читают.
- `input.ts`: `evaluate`; `packages/backend/scripts/zero-sandbox/core.ts` ERP: те же шаги.
- Контроль на живых данных через `evaluate` пакета: 0 расхождений (I-153).
- `facade/publishing-source.ts`, `termOf`; записанные раскладки: 194 совпали (I-152).

## Что сломается, если неверно

- Если баланс начнёт читать поле операции, которого нет в узкой форме, копия `balance.ts` не соберётся в пакете:
  форму надо расширить вместе с копией.
- `evaluate` считает без периода и по всем книгам. Баланс под лейблом, по области и по срезу модуль собирает из
  функций контракта (`underLabel`, `cutCalculation`, `gateOf` с областью); эти пути проверены записанными случаями.
- Порядок строк входа — обязанность адаптера (`engine_contract.md` §2.1). Строки сплита в ERP читаются без
  `ORDER BY`; контроль с порядком `split_id, artist_id` и записи с порядком таблицы дали 0, но порядок строк с
  равными суммами при раздаче остатка отдельно не проверялся.

## Аудит

Вердикт: **принято.** Модуль собирает баланс и гейт ника из функций контракта; сервисный уровень сравнён с ERP (6 ответов, 5 526 полей, 0).

Ревью фазы 2 (§14.4), 2026-11-25; подробности — `phase2_review.md`.
