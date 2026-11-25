# I-179. Пакет паритета в zero-erp: тесты, гейты, регистрации

Фаза 2, задача 4 (§14.3.4): пакет паритета в zero-erp. Коммиты: ERP `6afcf3c`, zero-erp `feature/royalty-engine` `2200de00` поверх `2ba27699`.
Пути zero-erp — от корня репозитория, пути ERP — от корня ERP.

## Утверждение

- Новый тест один: `apps/backend/src/earnings/parity-kit.spec.ts` (59 тестов). Он импортирует `guard.ts`, `runner.ts`
  и `keys.ts` из `apps/backend/scripts/earnings-parity`; так эти три файла попадают в `tsc` (`tsconfig.spec.json`).
- Существующие тесты zero-erp не менялись. Опись читателей ClickHouse
  (`src/imports/clickhouse-consumer-inventory.spec.ts`) обходит `apps/backend/scripts`, но в пакете нет
  `FROM believe_backstage`: пакет ClickHouse не читает, строка в опись не нужна.
- `knip.json`, `package.json`, `Dockerfile.backend`, lockfile не менялись. Зависимостей нет: только `node:*`.
- `pnpm lint` бэкенда — это `eslint src/`: скрипты он не видит. Три своих файла проверены `eslint` отдельно, 0 замечаний.
  `compare.ts` и `export.sql` — копии, их не проверяет ни `tsc`, ни `eslint` zero-erp.
- В ERP новый файл `packages/backend/scripts/zero-sandbox/parity-sync.ts` и `parity_kit/MANIFEST.json`.

## Варианты

Тест рядом со скриптом (vitest его не найдёт: `include` — `src/**` и `test/**`), в `apps/backend/test`, в `src/earnings`.

## Выбрано

`src/earnings`: папка модуля, к которому пакет относится. Импорт из `scripts` в спеке уже есть в zero-erp
(`src/participants/provision-contract-blanks.spec.ts`).

## Доказательства

Гейты zero-erp после задачи 4 (логи `phase2/task4/gates/`), все с кодом 0:

| Гейт | Результат |
|---|---|
| `pnpm typecheck` | 9 из 9 задач |
| `pnpm lint` | 0 ошибок; предупреждения backend 356, frontend 61, shared 6 — как до задачи |
| `pnpm verify:all` | 12 из 12 |
| `pnpm registry:snapshot -- --check` | 0 |
| `pnpm api-contract:snapshot -- --check` | 738 маршрутов, 13 511 полей — как до задачи |
| `pnpm test` | backend 627 файлов + 1 пропущен / 4 569 тестов + 2 пропущено (было 626 / 4 510: +1 файл, +59 тестов); shared 82 / 636; frontend 129 / 652; royalty-engine 13 / 201; ui-registry-core 4 / 24; cabinet-mcp 1 / 2 |

ERP: `npm run typecheck` 0; `eslint` по `parity-sync.ts` 0. Полный `npm run lint` и тесты ERP в задаче 4 не запускались:
ядро и тесты ERP не менялись.

Что держит тест: манифест и версия; список файлов папки; нет загрузки `.env`; `export.sql` — одна транзакция только
для чтения, без пишущих операторов, `COPY` только в stdout, умолчания `off`, читает ровно четырнадцать таблиц и каталог;
страж; отказы скрипта без запуска `psql`; аргументы и окружение `psql`; удаление файла при сбое и при неверной `meta`.

## Что сломается, если неверно

- Тест читает `export.sql` регулярными выражениями: новая форма запроса в пакете (например, `FROM` из функции)
  сделает тест красным — это сигнал пересмотреть список таблиц, не ошибка пакета.
- Скрипт не проверен с `psql`, установленным на машине (`--psql` по умолчанию): на этой машине `psql` есть только
  в контейнере, живые прогоны шли через `docker exec`. Путь без контейнера покрыт только тестом с подменой запуска.

## Аудит

Вердикт: **принято.** 59 тестов пакета паритета зелёные у ревьюера; существующие тесты задачей не менялись.

Ревью фазы 2 (§14.4), 2026-11-25; подробности — `phase2_review.md`.
