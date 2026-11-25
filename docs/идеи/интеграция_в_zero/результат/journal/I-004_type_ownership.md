# I-004. Типы форм переезжают из модулей в ядро

Этап 1, контракт ядра. Коммиты: ERP `28a0d66`, zero-erp `82bf249`. Пути ERP — от `packages/backend/`.

## Утверждение

Типы `Scope`, `ScopeKind`, `IncomeItem`, `Position`, `RecoupResult`, `SplitAtDate`, `ParticipationAtDate`, `FundedFrom`, `ParticipationBase`, `LabelOfRecord`, `AdExpense`, `AdScope`, `SourceUnit`, `ActiveFile` объявляются в ядре. Модули ERP реэкспортируют их.

## Варианты

1. Ядро импортирует типы из модулей. Нельзя: в zero-erp этих модулей нет.
2. Копии типов в ядре и в модулях. Две правды, расходятся молча.
3. Владелец типа — ядро, модуль реэкспортирует.

## Выбрано

Вариант 3.

## Доказательства

- `src/facade/layers/types.ts:4–5`, `carve.ts:2`, `recoup.ts:2`, `src/facade/ads.ts:3–4`, `src/facade/balance.ts:4`, `src/facade/as-of.ts:2`: все импорты — `import type`.
- `src/modules/settlements/recoup-types.ts:3–4`: комментарий — формы в модуле, алгоритм в фасаде (D-127).
- `tests/boundaries.test.ts:63–78`: тест разрешает слоям формы четырёх модулей; список надо сузить.
- `OperationView` (`src/modules/settlements/service.ts:22–59`): баланс читает 17 полей из 26; в ядре объявляется узкий тип, модульный его расширяет.

## Что сломается, если неверно

Если модуль ERP меняет форму, а ядро нет, сломается тайпчек ERP — это желаемое поведение. Если узкий `OperationView` пропустил поле, которое читает баланс, пакет не соберётся.

## Аудит

Вердикт: **принято.** Пересчитано: в `OperationView` 26 полей, баланс и срез читают 17; все импорты форм в коде ядра — `import type`.
