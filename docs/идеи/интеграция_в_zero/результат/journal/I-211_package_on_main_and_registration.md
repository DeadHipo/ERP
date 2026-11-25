# I-211. Пакет ядра на ветке от `main`: перенос как есть и регистрация

Вариант Г, этап 2. zero-erp, ветка `feature/royalty-engine-main`, коммит `eb278815` поверх `fc70a980`.

## Утверждение

1. `packages/royalty-engine` взят целиком с `feature/royalty-engine` (`58d24377`): 71 файл, без правок.
   Модуль `apps/backend/src/earnings`, миграция и пакет паритета старой ветки не перенесены.
2. Регистрация — в файлах `main`, не в версиях старой ветки: `apps/backend/package.json` (+1),
   `pnpm-lock.yaml` (+19), `Dockerfile.backend` (+9), `knip.jsonc` (+4; на `main` файл переименован из `knip.json`),
   `scripts/production-deploy.sh` (1 строка).
3. `pnpm-lock.yaml` дополнен руками и принят `pnpm install --offline --frozen-lockfile`. Чужие строки не тронуты.
4. `turbo.json`, `pnpm-workspace.yaml`, `tsconfig.base.json`, CI, `vitest.config.ts` бэкенда не менялись.

## Варианты

Для lock-файла:
1. `pnpm install --offline --no-frozen-lockfile`. В прошлой фазе он переписал чужие записи (I-154); здесь это
   было бы условием остановки.
2. Дописать две записи руками по образцу `packages/ui-registry-core`, проверить `--frozen-lockfile`.

Для `scripts/production-deploy.sh`:
1. Не трогать. Тогда правка только в `packages/royalty-engine` не пересоберёт образ бэкенда: в образе старое ядро.
2. Добавить путь пакета в `service_paths backend`.

## Выбрано

Lock — вариант 2. Скрипт выката — вариант 2: одно слово в списке путей; скрипт не запускался.

## Доказательства

- `git diff --stat fc70a980 eb278815`: 76 файлов, +8 146, −1.
- `pnpm-lock.yaml:93-95` (зависимость бэкенда), `:397-412` (блок пакета); `apps/backend/package.json:47`;
  `knip.jsonc:96-99`; `Dockerfile.backend:10,21,26,84-86,98-100`; `scripts/production-deploy.sh:1262`.
- `pnpm install --offline --frozen-lockfile` после правок: код 0, «Already up to date», создана ссылка
  `apps/backend/node_modules/@zero-erp/royalty-engine`.
- Пакет: build, typecheck, lint — код 0; тесты 13 файлов / 201 тест (слои 62, гашение 16, записанные случаи 109,
  манифест 4, вход пакета 10).
- ERP `engine-sync.ts --check`: 37 скопировано, 18 адаптировано, 0 проблем.
- Живой контроль `compare.ts --engine`: 0 расхождений на 748 497 единицах, 55 строках сверки, 2 162 псевдонимах,
  1 331 владельце (`2026-11-25-g/stage2/engine-control/summary.json`).
- Шесть гейтов на дереве коммита: все код 0; числа тестов бэкенда, предупреждений lint и api-contract равны
  замеру I-210; typecheck 9 задач из 9 (`2026-11-25-g/stage2/gates/_summary.txt`).

## Что сломается, если неверно

- `Dockerfile.backend` не собирался: если `decimal.js` не найдётся в рабочем слое, бэкенд упадёт при первом
  `require` пакета. Проверяется первой сборкой образа.
- Ссылка в образе назначена на `decimal.js@10.6.0`: при смене версии в lock-файле её надо поправить.
- `service_paths` не знает и про `packages/ui-registry-core` — это состояние `main`, не правилось.
- Бэкенд пакет ещё не импортирует: до этапа 5 зависимость формально лишняя.

## Аудит

Вердикт: принято (независимый проверяющий этапа 2, 2026-11-25).
Пакет равен `feature/royalty-engine` байт в байт (71 файл, пустой diff); в lock-файле только строки пакета;
тесты 13 / 201, живой контроль 0 и шесть гейтов воспроизведены; `Dockerfile.backend` и `production-deploy.sh` запуском не проверены.
