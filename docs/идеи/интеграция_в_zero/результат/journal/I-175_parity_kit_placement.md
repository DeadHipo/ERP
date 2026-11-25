# I-175. Пакет паритета в zero-erp: где лежит каждый файл и кто его запускает

Фаза 2, задача 4 (§14.3.4): пакет паритета в zero-erp. Коммиты: ERP `6afcf3c`, zero-erp `feature/royalty-engine` `2200de00` поверх `2ba27699`.
Пути zero-erp — от корня репозитория, пути ERP — от корня ERP.

## Утверждение

Пакет уровня 3 живёт в двух местах. Главная копия — ERP, `docs/идеи/интеграция_в_zero/результат/parity_kit/`.
Копия zero-erp — `apps/backend/scripts/earnings-parity/`.

| Файл | ERP | zero-erp | Кто запускает |
|---|---|---|---|
| `export.sql` | есть | копия байт в байт | сторона zero-erp (читает её базу) |
| `compare.ts` | есть | копия байт в байт | сторона ERP: у неё обе выгрузки. Копия в zero-erp даёт тот же результат |
| `keys.ts` | есть | копия байт в байт | импортируют `export_erp.ts`, `level3.ts` (ERP) и `runner.ts` (zero-erp, `saltCheck`) |
| `export_erp.ts` | есть | нет | сторона ERP: читает базу ERP модулями ERP |
| `README.md` | полное описание пакета | своё, короткое: запуск, отказ, настоящие данные | — |
| `MANIFEST.json` | есть | те же байты | пишет `parity-sync.ts` (I-176) |
| `guard.ts`, `runner.ts`, `run-export.ts` | нет | есть | сторона zero-erp (I-177, I-178) |

`README.md` ERP в zero-erp не копируется: в нём замеры живой базы ERP (число владельцев и ников, порядок выручки
мастера). Правило фазы 2 — в zero-erp нет ни имён, ни сумм живой базы. README zero-erp написан заново, без замеров.

## Варианты

1. Перенести пакет в zero-erp целиком, в ERP оставить ссылку.
2. Две копии общих файлов и манифест; `export_erp.ts` только в ERP.
3. В zero-erp только `export.sql` и скрипт запуска.

## Выбрано

Вариант 2. Вариант 1 ломает `level3.ts` ERP (он читает пакет по пути ERP) и уносит из ERP скрипт, который читает
ERP. Вариант 3 оставляет zero-erp без `compare.ts`: задание называет его в составе пакета, и команде zero-erp он
нужен, чтобы повторить сравнение на тех же двух файлах.

## Доказательства

- `zero_module.md` §10.4 называет состав папки: `export.sql`, `export_erp.ts`, `compare.ts`, `README.md`, `guard.ts`.
  Отступление: `export_erp.ts` не скопирован (он импортирует `packages/backend/src` ERP и в zero-erp не исполняется),
  добавлены `keys.ts`, `runner.ts`, `run-export.ts`, `MANIFEST.json`.
- `compare.ts` импортирует только `node:fs` и `node:path`; в zero-erp запускается тем же `tsx`.
- Прогон на песочнице: `compare.ts` ERP и `compare.ts` zero-erp на одних и тех же двух файлах дали одинаковый stdout,
  одинаковый `differences.csv` (`cmp`) и одинаковый `summary.json` (кроме `exported_at`), на сборке без добавки и
  на сборке с миграцией. Файлы: `data/mvp-load/integration-zero/2026-11-24/phase2/task4/{with,without}/`.
- В общих файлах нет замеров живой базы: `grep` по `USD`, «тыс», числам с разрядами в `compare.ts`, `keys.ts` пуст.
- `Dockerfile.backend` копирует `apps/backend/scripts` целиком: в папке только код и манифест, список файлов
  держит тест `src/earnings/parity-kit.spec.ts`.

## Что сломается, если неверно

- Если команда zero-erp ждёт `export_erp.ts` у себя: его там нет, выгрузку ERP делает сторона ERP.
- Если README zero-erp разойдётся с README ERP по смыслу (классы, пороги): источник — README ERP; README zero-erp
  на него ссылается и классы не повторяет.

## Аудит

Вердикт: **принято.** `parity-sync.ts --check` у ревьюера: версия 4, 3 общих файла, 0 проблем.

Ревью фазы 2 (§14.4), 2026-11-25; подробности — `phase2_review.md`.
