# I-005. Списки причин C и причин гейта — без zod

Этап 1, контракт ядра. Коммиты: ERP `28a0d66`, zero-erp `82bf249`. Пути ERP — от `packages/backend/`.

## Утверждение

`C_REASONS` / `CReason` и причины гейта (`PayoutGate`) выносятся в файл без zod. Ядро не зависит от zod. `api-responses.ts` строит свои `z.enum` из этих списков.

## Варианты

1. Ядро зависит от `@erp/shared/api-responses`. Нельзя: там zod 4, в zero-erp zod 3.
2. Ядро объявляет свои копии списков. Две правды.
3. Списки в ядре, схемы ответа строятся из них.

## Выбрано

Вариант 3.

## Доказательства

- `src/facade/layers/types.ts:1`: `CReason` из `@erp/shared/api-responses`.
- `src/facade/payout-gate.ts:1`: `PayoutGate` оттуда же.
- `packages/shared/src/api-responses.ts:186–201`: `C_REASONS`, `z.enum`, `z.partialRecord` (в zod 3 такого метода нет).
- `packages/shared/src/api-responses.ts:1273–1286`: схема гейта и её восемь причин.
- ERP: zod 4.6.7 (`packages/shared/package.json`); zero-erp: `zod ^3`, в `pnpm-lock.yaml` 3.25.76.
- `packages/shared/src/operation-kinds.ts`, `document-kinds.ts`: zod не импортируют, переезжают как есть.

## Что сломается, если неверно

Если список в ядре и схема ответа разойдутся, API ERP отдаст причину, которой нет в схеме: поймает `tests/api-contract.test.ts`. Если ядро всё же потянет zod 4, пакет не установится рядом с zod 3 без второй копии.

## Аудит

Вердикт: **принято.** `C_REASONS` (11 значений) и восемь причин гейта стоят на указанных строках; ERP zod 4.6.7, zero-erp zod 3.25.76 в lock.
