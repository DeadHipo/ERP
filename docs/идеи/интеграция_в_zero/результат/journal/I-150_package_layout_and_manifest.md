# I-150. Пакет повторяет пути ERP; манифест по файлам, три режима

Фаза 2, пункт 14.3.1. Уточняет I-013. Коммиты: ERP `6afcf3c`, zero-erp `82bf249` (ветка `feature/royalty-engine`).
Пути zero-erp — от `packages/royalty-engine/`, пути ERP — от корня репозитория.

## Утверждение

1. Код ядра лежит в пакете по тем же относительным путям, что в ERP: `src/facade/…`, `src/facade/layers/…`,
   `src/shared/…`, `src/modules/<модуль>/…`. Списки из `@erp/shared` лежат в `src/erp-shared/`.
2. Файл манифеста называется `MANIFEST.json` (так в задании фазы 2), а не `ENGINE_MANIFEST.json`, как в
   `zero_module.md` §1.2. В нём запись на каждый файл, а не один хэш дерева `src`.
3. У файла один из трёх режимов: `verbatim` — байт в байт; `imports` — изменены только спецификаторы
   `@erp/shared/<x>` на относительный путь; `adapted` — написан в пакете из части файла ERP, с причиной.
4. Копию и манифест делает скрипт ERP `packages/backend/scripts/zero-sandbox/engine-sync.ts`; `--check` сверяет
   пакет с текущим ERP.

## Варианты

1. Плоская раскладка пакета с переписыванием всех относительных импортов. Тогда каждый файл отличается от ERP.
2. Зеркало путей ERP: относительные импорты (`../../shared/money`, `../modules/settlements`) остаются как есть.
3. Один хэш дерева `src` (I-013). Не говорит, какой файл изменён и какой совпадает с ERP.

## Выбрано

Вариант 2 с манифестом по файлам. Типы и чистые правила модулей лежат в `src/modules/<модуль>/index.ts`: файл
ядра импортирует `'../modules/splits'` той же строкой, что в ERP.

## Доказательства

- Запуск `engine-sync.ts` 2026-11-25: 34 файла `verbatim`, 3 `imports`, 17 `adapted`; ERP `6afcf3cb…`.
- `imports`: `src/facade/layers/types.ts`, `src/facade/payout-gate.ts`, `src/facade/balance.ts` — по одному
  спецификатору `@erp/shared/…`.
- `verbatim` в том числе: все слои, кроме `types.ts`; `recoup.ts`; `ads.ts`; `as-of.ts`; `period.ts`;
  `pubv2-song-artist.ts`; `pubv2-isrc-terms.ts`; `shared/money.ts`; `shared/errors.ts`;
  `modules/settlements/recoup-types.ts`; `operation-kinds.ts`; `document-kinds.ts`; `tests/layers/world.ts`;
  девять тестов слоёв и `recoup` (у тестов меняется только имя: `*.test.ts` → `*.spec.ts`).
- Тест `src/manifest.spec.ts` (4 проверки): хэш каждого файла равен записанному; у `verbatim` хэш копии равен
  хэшу источника ERP; у `imports` обратная замена спецификаторов даёт хэш источника; каждый `.ts` в `src` и `tests`
  либо в манифесте, либо в списке своих файлов пакета (`index.ts`, `input.ts`, `codec.ts`, три теста).
- `engine-sync.ts --check`: запуск описан в `README.md` песочницы.

## Что сломается, если неверно

- Правка файла ядра в zero-erp без ERP: `manifest.spec.ts` падает (хэш не совпал).
- Правка файла в ERP без копии: `engine-sync.ts --check` называет файл; для `adapted` — «источник изменился»,
  дальше человек переносит правку руками.
- Тест пакета не видит ERP: расхождение копии с ERP ловит только `--check` и контроль на живых данных (I-153).
- `adapted`-файлы написаны руками: их равенство ERP доказывают не хэши, а записанные случаи (I-152) и контроль (I-153).

## Аудит

Вердикт: **принято.** Хэши пересчитаны ревьюером: 55 файлов манифеста, 0 несовпадений; источники на `6afcf3c` равны заморозке `28a0d66` и рабочему дереву ERP; `engine-sync.ts --check` — 37 скопировано, 18 адаптировано, 0 проблем.

Ревью фазы 2 (§14.4), 2026-11-25; подробности — `phase2_review.md`.
