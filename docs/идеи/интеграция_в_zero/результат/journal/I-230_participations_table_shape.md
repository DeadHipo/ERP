# I-230. Таблица участий: участник — скалярная колонка без связи Prisma

Вариант Г, этап 4. Файл `apps/backend/prisma/schema.prisma` zero-erp, модель `RoyaltyParticipation`.

## Утверждение

Таблица `royalty_participations` — строка участия ядра один к одному, плюс лейбл и источник строки:

| Колонка | Тип | Зачем |
|---|---|---|
| `id` | `TEXT`, uuid | ключ; он же `ruleId` начисления |
| `label_id` | `TEXT`, FK на `labels`, `RESTRICT` | тенант; компания — через лейбл |
| `participant_id` | `TEXT`, без FK | получатель |
| `isrc` | `TEXT` | трек, как его называют строки отчёта |
| `percent` | `DECIMAL(9,6)` | процент ERP без потери знаков |
| `base` | перечисление `net`, `bucket` | база ядра |
| `funded_from` | перечисление `top`, `artist_pool`, `artist_share`, `label_share` | из какой доли |
| `from_participant_id` | `TEXT NULL`, без FK | чья строка сплита платит (`artist_share`) |
| `valid_from`, `valid_to` | `DATE`, конец исключён, `NULL` = открыто | период, первые числа месяцев |
| `source_system`, `source_object_id` | `TEXT` | откуда строка и её id там |
| `created_by_id`, `created_at`, `updated_at` | как у `RoyaltyAgreement` | соглашение `main` |

Уникальный ключ `(label_id, source_system, source_object_id)`. Индексы `(label_id, isrc)` и `(participant_id)`.

## Варианты

Участник:
1. Связь Prisma на `Participant` + строка в `LIVING_PARTICIPANT_FK_COLUMNS` + триггер `erp_reject_merged_participant_fk`
   в миграции + строка в `PARTICIPANT_MERGE_RELATION_ALLOWLIST` и перенос строк при слиянии.
2. Скалярная колонка без связи и без внешнего ключа; слитого участника читатель ведёт к победителю сам.

Компания:
1. Колонка `company_id` в таблице.
2. Только `label_id`; компания — через лейбл, как у остальных моделей с лейблом.

Процент: `Decimal(5,2)` как у строки сплита, либо `Decimal(9,6)` как в ERP.

Имена периода: `effective_from` / `effective_to` (так у сплитов `main`) либо `valid_from` / `valid_to` (так у ядра).

## Выбрано

Участник — вариант 2. Компания — вариант 2. Процент — `Decimal(9,6)`. Период — `valid_from` / `valid_to`.

- Вариант 1 правит два файла `main` и требует триггер, которого `prisma migrate diff` не выдаёт. Миграция перестала
  бы быть «только то, что сгенерировано». Ещё он требует решить, как слияние переносит строки участий: это запись в
  чужом домене.
- Слитый участник читается так: читатель берёт `participants.merged_into_id` из того же снимка и ведёт получателя и
  источник к победителю цепочки (`royalty-input.ts:391-392`). Строка таблицы при слиянии не меняется. Счётчик
  `participation_of_merged` говорит, сколько строк прочитано через слияние.
- Участник, которого нет среди участников компании лейбла, не читается; счётчик `participation_unknown_participant`.
  Это же правило — изоляция компаний: без внешнего ключа её держит читатель.
- `company_id` нет ни у одной соседней модели (`RoyaltyAgreement`, `EarningRule`, `EarningRun`): запрос называет
  компанию через лейбл (`royalty-participations.reader.ts:16`).
- У 15 из 357 участий ERP процент точнее двух знаков. `Decimal(5,2)` их бы округлил. Запрет «не расширять процент
  сплита» (§4) — о строках сплита; их колонка не тронута.
- Имена `valid_from` / `valid_to` — имена строки участия ядра и задания этапа. Смысл тот же, что у `effective_*`
  сплитов: конец исключён.
- Источник строки — пара `source_system` + `source_object_id`, как у `SettlementItem` (`schema.prisma:3729`).

## Доказательства

- Модель: `apps/backend/prisma/schema.prisma:3386-3435`; обратная связь у `Label` — `:200`.
- Тесты, которые задела бы связь: `participants/living-participant-fk.spec.ts:8-16`,
  `participants/participant-merge.service.spec.ts:49-72`, список `participant-merge.service.ts:31`.
  Оба файла списков не тронуты; оба теста зелёные в гейте `test`.
- Гейт уникальных ключей: `scripts/dev/verify-multi-label.sh:117-158`; ключ содержит `labelId` (`schema.prisma:3431`).
- Рабочая копия после загрузки: 321 строка; участника нет в `participants` — 0; участник слит — 0; ISRC не трек
  лейбла строки — 0; процент точнее двух знаков — 15.
- Тесты: `royalty-input.spec.ts` — «reads a merged participant as its survivor, recipient and source alike»,
  «does not read a row whose participant is not a participant of the company»; `royalty-calculation.service.spec.ts`
  — «a participation of a merged participant is paid to the survivor», «a participation counts for its label only,
  and never for another company».

## Что сломается, если неверно

- База не запретит участие на слитую или удалённую карточку. Если читатель перестанет вести слитых к победителю,
  деньги уйдут на слитый ник.
- Если участника удалят физически, строка перестанет читаться молча для денег; видно только по счётчику
  `participation_unknown_participant`.
- Если `main` потребует `effective_*` или связь на участника при слиянии ветки, меняется модель и миграция.

## Аудит

Вердикт: **принято**. Модель и миграция соответствуют записи; списки слияния и гейты `main` не тронуты, `verify:all` 20 из 20 и тесты зелёные в прогоне проверяющего. Колонка участника без внешнего ключа и имена `valid_*` — вопрос слияния в `main`, не этого этапа. В рабочей копии у всех 321 строки участник принадлежит компании лейбла (пересчитано SQL).
