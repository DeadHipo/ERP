# I-119. Подключение пакета ядра к backend; `shared` от ядра не зависит

Этап 5, модуль в zero-erp. Уточняет I-013. Коммиты: ERP `28a0d66`, zero-erp `82bf249`.
Пути zero-erp — от корня репозитория.

## Утверждение

1. Backend берёт `@zero-erp/royalty-engine` как зависимость рабочего пространства, без алиаса в vitest: через
   `node_modules` и `dist`, как `@zero-erp/ui-registry-core`.
2. Меняются `apps/backend/package.json`, `pnpm-lock.yaml`, `Dockerfile.backend`, `knip.json`. Не меняются
   `turbo.json`, `pnpm-workspace.yaml`, `tsconfig.base.json`, `apps/backend/vitest.config.ts`, CI, `Dockerfile.frontend`.
3. `packages/shared` не зависит от ядра. Списки значений для схем Zod (причины C, причины гейта) повторены в `shared`;
   тест backend сверяет их со списками ядра.
4. Расширение `sharePercent` до `Decimal(9, 6)` снапшот контракта API не меняет.

## Варианты

Для подключения к тестам:
1. Алиас в `apps/backend/vitest.config.ts` на `dist` пакета (как для `shared`).
2. Без алиаса, через `node_modules`.

Для списков значений:
1. `shared` импортирует ядро.
2. Схемы принимают `z.string()`, значение проверяет сервис.
3. Списки повторены в `shared`, равенство держит тест.

## Выбрано

Подключение — вариант 2: меньше правок, и образец в репозитории есть. I-013 называл алиас возможным; он не нужен.

Списки — вариант 3. Вариант 1 тянет ядро во фронт и в скрипт снапшота, который импортирует исходники `shared`
до сборки пакетов; правило zero-erp запрещает логику в `shared`. Вариант 2 нарушает правило «строгая проверка Zod
на входе».

## Доказательства

- Зависимость и разрешение без алиаса: `apps/backend/package.json:47` (`@zero-erp/ui-registry-core`);
  `apps/backend/vitest.config.ts:5-9` (алиас есть только для `shared`).
- `turbo`: `test`, `lint`, `typecheck` зависят от `^build`: `turbo.json`.
- Образ: пакеты перечислены поимённо — `Dockerfile.backend:8-10, 18-19, 22-23, 75-80`; установка с
  `--frozen-lockfile` — `:16`; рантайм копирует `node_modules` пакетов — `:54, 80`.
- CI: `pnpm install --frozen-lockfile` — `.github/workflows/verify.yml:20`; снапшоты до сборки остальных пакетов —
  `:21-26`.
- Скрипт снапшота импортирует исходники `shared`: `scripts/api-contract/snapshot.ts:4`; в контракт входят маршруты
  и поля схем Zod, схема Prisma не входит: `:29-32`; `apps/backend/src/deploy/api-contract.ts:31-37`.
- Запрет логики в `shared`: `.cursor/rules/domain-boundaries.mdc:38`; схемы только в `shared`:
  `.cursor/rules/architecture.mdc:32-33`.
- `sharePercent` в схеме Prisma: `apps/backend/prisma/schema.prisma:1414`; во входной схеме Zod — строка с двумя
  знаками: `packages/shared/src/schemas/split.schema.ts:68`.
- `tsconfig.spec.json` обязателен в каждом пакете: `.cursor/rules/quality-gates.mdc:39-45`.
- `knip`: `knip.json:12-15`.
- `decimal.js` 10.6.0 уже есть в lock транзитивно: `engine_contract.md` §5.1.
- Списки без zod в ядре: I-005.

## Что сломается, если неверно

- Пакет не в `Dockerfile.backend` — образ не собирается или падает на `require('@zero-erp/royalty-engine')`.
  Гейты этого не ловят: они образ не строят (`.cursor/rules/quality-gates.mdc:29`).
- Lock не обновлён — CI падает на установке.
- Прямой запуск `pnpm --filter @zero-erp/backend exec vitest` без сборки пакета не найдёт `dist`. Через `pnpm test`
  (turbo) сборка идёт сама.
- Списки в `shared` и в ядре разошлись — маршрут отвергнет причину, которую ядро отдаёт. Тест равенства обязателен.
- Если позже Zod-схему `sharePercent` расширят до 6 знаков, тип поля в снапшоте не изменится (остаётся `string`):
  гейт контракта это изменение не увидит, его надо проверять руками.
- Сборка и линт ядра на TypeScript 5.9 и ESLint 9 запуском не проверены: вывод из чтения конфигураций.

## Аудит

Вердикт: **принято с правкой.** Подключение пакета и повтор списков в `shared` приняты; запрет логики в `shared` стоит в `domain-boundaries.mdc:39`, не `:38`.

- Ссылки существуют: `apps/backend/package.json:47`, `vitest.config.ts:5-9`, `turbo.json`, `Dockerfile.backend:8-10, 16, 18-19, 22-23, 54, 75-80`, `verify.yml:20, 21-26`, `snapshot.ts:4, 29-32`, `api-contract.ts:31-37`, `architecture.mdc:32-33`, `schema.prisma:1414`, `split.schema.ts:68`, `quality-gates.mdc:29, 39-45`, `knip.json:12-15`.
- `domain-boundaries.mdc:38` — про копии типов Prisma; логика в `shared` запрещена строкой 39.
- Что изменено: в `zero_module.md` §1.2 ссылка исправлена на `:39`.
- Расширение `sharePercent` снапшот контракта не видит: в него входят маршруты и поля Zod. Сборка ядра на TypeScript 5.9 запуском не проверена: названо.
