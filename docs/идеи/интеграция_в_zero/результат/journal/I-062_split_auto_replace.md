# I-062. Версия сплита без документа: автозамена из Believe (D-026, D-028)

## Утверждение
D-026 требует документа для любого изменения сплита, D-028 отправляет сплит без утверждённого документа в C
`split_unconfirmed`. В zero-erp действующая версия может быть создана автозаменой из Believe без документа.

## Варианты
1. Правило данных на чтении: версия без утверждённого документа считается, но её деньги ждут в C; `origin =
   believe_recon` само не подтверждает.
2. Считать версию `current` подтверждённой по факту статуса.

## Выбрано
Вариант 1. D-026 помечено «конфликт с zero-erp»; проверка адаптера записана в строках D-026 и D-028.

## Доказательства
- ERP `packages/backend/src/facade/layers/categorise.ts:6`, `:18`: неутверждённый документ строки → `split_unconfirmed`.
- zero-erp `apps/backend/src/splits/track-split-state.service.ts:224`: `createObservationRow(tx, input, 'current', 'believe_recon')`.
- zero-erp `prisma/schema.prisma:1288-1292`: `SplitAuthority.believe_recon` — «who may auto-replace the canonical head».
- zero-erp `prisma/schema.prisma:1363-1392`: `sourceContractId` и `sourceContractWorkId` необязательны.
- Согласие, а не конфликт: конец периода в zero-erp тоже исключающий (`apps/backend/src/splits/split-as-of.ts:17-37`), как D-025.

## Что сломается, если неверно
При варианте 2 деньги по версиям без документа уйдут в B и станут выплачиваемыми. Автозамена задним числом изменит
версию, по которой уже посчитаны и выплачены деньги (риск §11 спецификации).

## Аудит

Вердикт: **принято.** Версия без утверждённого документа считается и ждёт в C `split_unconfirmed`; `believe_recon` ничего не подтверждает.

- Ссылки на месте: `categorise.ts:6, 18`; `track-split-state.service.ts:224`; `schema.prisma:1288-1292, 1363-1392`; `split-as-of.ts:17-37`.
- Адаптер это делает: проверка D-026 «версии без документа» — счётчик (`adapter.ts:517`). Живая база: 25 322 версии, с документом 13 657.
