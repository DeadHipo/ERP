# I-013. Где живёт пакет и как он попадает в zero-erp

Этап 1, контракт ядра. Коммиты: ERP `28a0d66`, zero-erp `82bf249`. Пути ERP — от `packages/backend/`.

## Утверждение

В zero-erp ядро — пакет `packages/royalty-engine`, собранный в CommonJS, как `packages/shared`. На время перехода исходник один, в ERP (`packages/engine`); в zero-erp он копируется скриптом с манифестом версии и sha256 дерева `src`.

## Варианты

1. Общий пакет в реестре npm. Нужен приватный реестр, которого нет.
2. Git-подмодуль или subtree. Усложняет оба репозитория.
3. Копия с манифестом и проверкой хэша тестом в обоих репозиториях.

## Выбрано

Вариант 3. Формат: `module: CommonJS`, `moduleResolution: node`, `main: ./dist/index.js`, тесты `src/**/*.spec.ts`.

## Доказательства

- zero-erp `apps/backend/tsconfig.json`: `module: CommonJS`; сборка `nest build`.
- zero-erp `packages/shared/package.json` и `tsconfig.json`: `main: ./dist/index.js`, `module: CommonJS`, `moduleResolution: node`, `build: tsc`.
- zero-erp `turbo.json`: `test`, `lint`, `typecheck` зависят от `^build`.
- zero-erp `apps/backend/vitest.config.ts:5–9`: `@zero-erp/shared` подключён алиасом на `dist`.
- zero-erp `Dockerfile.backend:8–10, 18–19, 22–23, 75–80`: пакеты перечислены поимённо.
- zero-erp `.cursor/rules/quality-gates.mdc`: каждому пакету нужен `tsconfig.spec.json`.
- ERP `packages/backend/tsconfig.json`: ESM, `noEmit`; относительные импорты ядра без расширений.
- В коде ядра нет `import.meta`, `toSorted`, `findLast`, `structuredClone` (поиск по файлам §1.1).
- TypeScript: ERP 6.0.3; zero-erp пакеты `^5` (в lock 5.9.3), backend 6.0.3.
- Спецификация §14.3: ERP пока считает своей копией.

## Что сломается, если неверно

Если копия в zero-erp разойдётся с ERP, два расчёта дадут разные деньги. Проверка хэша ловит это до сравнения. Если код ядра не соберётся на TypeScript 5.9 или в CommonJS, это видно на первой сборке пакета в фазе 2; до неё вывод сделан чтением.

## Аудит

Вердикт: **принято.** Формат пакета сверен с `packages/shared` zero-erp (CommonJS, `moduleResolution: node`), алиас vitest и строки Dockerfile на месте; вывод о сборке остаётся выводом из чтения до фазы 2.
