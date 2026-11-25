# I-025. Реестр документов и документ строки

## Утверждение
Документы ERP, подтверждающие сплиты и участия, не ложатся в `ParticipantContract`. Нужны таблица модуля
`EarningsDocument` и ссылки на неё: `Split.documentId`, `SplitParticipant.documentId`, поле участия.

## Варианты
1. Каждый документ → `ParticipantContract`, ссылка `Split.sourceContractId`.
2. Таблица модуля для документов; `Split.sourceContractId` не трогать.
3. Статус и вид положить прямо на `Split` и `SplitParticipant`.

## Выбрано
Вариант 2. `EarningsDocument`: `id`, `companyId`, `labelId?`, `kind` (10 видов ERP), `hasFile`,
`requiresApproval`, `approvedAt`, `participantContractId?`. Статус считается правилом ERP. Для вида `contract`
документ ссылается на `ParticipantContract`; адаптер проверяет `completed ⇔ approved`.

## Доказательства
- ERP: статус — `packages/backend/src/modules/owners/service.ts:112-118`; виды —
  `packages/shared/src/document-kinds.ts`; документ строки важнее документа версии —
  `src/facade/layers/split.ts:23`; категория по виду и статусу — `src/facade/layers/categorise.ts`.
- zero-erp: у договора обязательны ник, лейбл, `pandadocStatus` — `apps/backend/prisma/schema.prisma:552-559`;
  виды в коде — `apps/backend/src/participants/contract-kinds.ts:1`; у `SplitParticipant` ссылки на документ нет —
  `schema.prisma:1407-1424`.
- Живая база ERP: документов сплитов и участий 90: одобрены 57, `assumption` 31 (не одобряются), без файла 2.
  Без владельца: 45 из 45 `assumption`, 26 из 45 `buyout`, 3 из 3 `label_decision`.
- Документ версии у 13 657 версий; свой документ у 534 строк, у 318 он другой.

## Что сломается, если неверно
- При варианте 1 документ без владельца не создать; `assumption` стал бы «договором», который нельзя подписать.
  Деньги C `assumption` и `split_unconfirmed` перепутаются с B.
- Без документа строки 318 строк получат статус документа версии: часть B станет C или наоборот.
- При варианте 2 у договоров два места статуса; расхождение ловит проверка адаптера.

## Аудит

Вердикт: **принято.** Пересчитано: 90 документов сплитов и участий (57 одобрены, 31 `assumption`, 2 без файла); документ версии у 13 657 версий, свой документ у 534 строк, у 318 он другой; без владельца 45 из 45 `assumption`, 26 из 45 `buyout`, 3 из 3 `label_decision`.
