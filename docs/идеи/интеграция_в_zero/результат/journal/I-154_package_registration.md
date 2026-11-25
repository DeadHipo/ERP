# I-154. Регистрация пакета в zero-erp: что изменено и что не проверено запуском

Фаза 2, пункт 14.3.1. Исполняет I-119. Коммиты: ERP `6afcf3c`, zero-erp `82bf249`. Пути — от корня zero-erp.

## Утверждение

1. Кроме нового каталога `packages/royalty-engine` изменены четыре файла: `apps/backend/package.json`,
   `pnpm-lock.yaml`, `Dockerfile.backend`, `knip.json`. Существующие тесты не менялись.
2. `pnpm-lock.yaml` дополнен руками: 19 строк (зависимость backend и блок пакета). `pnpm install --offline
   --frozen-lockfile` принимает его.
3. Тесты ERP лежат в `tests/` пакета, рядом с `src/`, а не в `src/`: их импорты `'../../src/facade/layers'`
   остаются байт в байт. Поэтому `vitest.config.ts` включает `tests/**/*.spec.ts`, `tsconfig.spec.json` — `tests/**`,
   скрипт `lint` — `eslint src/ tests/`.

## Варианты

Для lock-файла:
1. `pnpm install --offline --no-frozen-lockfile`. Запуск переписал 84 строки: `vite` под `vitest` 7.3.1 → 6.4.1
   для всех пакетов.
2. Дописать блок руками по образцу `packages/ui-registry-core` и проверить `--frozen-lockfile`.

## Выбрано

Вариант 2: чужие зависимости не трогаются.

## Доказательства

- `git diff --stat` zero-erp: `Dockerfile.backend` +9, `apps/backend/package.json` +1, `knip.json` +4,
  `pnpm-lock.yaml` +19.
- `pnpm install --offline --frozen-lockfile`: код 0.
- `require('@zero-erp/royalty-engine')` из `apps/backend/node_modules`: 132 экспорта, `Decimal.precision` = 40.
- Гейты после изменений против базовой линии: `turbo typecheck --continue` — те же 3 ошибки фронта, 8 задач из 9;
  `turbo lint --continue` — те же 2 ошибки backend, предупреждения 356 / 61 / 6, у пакета 0;
  `pnpm test` — код 0, backend 612 файлов и 4 334 теста, пакет 13 файлов и 201 тест;
  `verify:all` — 12 из 12; оба снапшота — код 0.
- Пакет на TypeScript 5.9.3 (свой) собирается; `tsconfig.spec.json` проходит и на 6.0.3 (компилятор backend).

## Что сломается, если неверно

- `Dockerfile.backend` не проверен сборкой образа: Docker в фазе 2 запрещён. Добавлены копирование, `tsc` пакета,
  копирование `dist`, `package.json`, `node_modules` и ссылка на `decimal.js@10.6.0` в хранилище pnpm. Если путь
  хранилища в образе другой, `require('decimal.js')` из пакета упадёт при старте backend, когда модуль начнёт
  импортировать ядро. Проверить первой сборкой образа.
- `knip` не запускался (не гейт).
- Под TypeScript 6.0.3 `tsconfig.json` пакета даёт ошибку устаревания `moduleResolution: node` — как у
  `packages/shared`; пакеты собираются своим TypeScript 5.

## Аудит

Вердикт: **принято.** Четыре файла регистрации проверены по диффу; `pnpm-lock.yaml` — 19 строк. Образ Docker не собирался: backend импортирует пакет при старте и при выключенном флаге, поэтому сборка образа — первая проверка до слияния (в `phase2_review.md`, условия).

Ревью фазы 2 (§14.4), 2026-11-25; подробности — `phase2_review.md`.
