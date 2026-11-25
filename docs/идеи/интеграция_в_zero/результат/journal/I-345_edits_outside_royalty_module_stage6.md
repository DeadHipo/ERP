# I-345. Правки вне модуля royalty в этой правке

Экраны royalty, правка после этапа 5.

## Утверждение

1. **zero-erp, `apps/backend/src/imports/loaders/believe-clickhouse.repository.ts`** (файл `main`). Только два
   метода royalty: `publishedRoyaltyUnits` и `publishedRoyaltyControl` получили необязательный второй аргумент
   `PublishedRoyaltyRead { client?, timeoutMs? }`; добавлены тип и помощник `royaltyReadSettings`, импорт типа
   `ClickHouseClient`. Без аргумента запрос тот же, что раньше. Остальные методы и общий клиент не тронуты.
2. **zero-erp, `clickhouse.module.ts`, `database-hub`** не менялись.
3. **zero-erp, локали** `apps/frontend/src/locales/{ru,en}/common.json`: три новых ключа в `royalty.state`;
   существующие ключи не менялись.
4. **ERP, скрипты стенда** (не ядро): `packages/backend/scripts/zero-sandbox/real/stand-guard.ts` — стенд явно
   задаёт `ROYALTY_UNITS_TIMEOUT_MS=180000` и `ROYALTY_FINGERPRINT_REUSE_MS=5000` (умолчания кода, названные
   вслух); `packages/backend/tests/zero-stand-guard.test.ts` — одна проверка этих значений.
5. Ядро ERP (`packages/backend/src`, `packages/shared`) не менялось. Схема базы, снимок API и снимок реестра
   zero-erp не менялись: новых маршрутов и полей схем нет, 503 — не поле схемы.

## Доказательства

- `git diff --stat cd4b1eb6..HEAD` в zero-erp: вне `apps/backend/src/royalty` и
  `apps/frontend/src/features/royalty` — один файл репозитория и два файла локалей.
- Гейты `api-contract:snapshot --check` и `registry:snapshot --check` — I-346.

## Что сломается, если неверно

- Слияние с `main`, где изменены те же два метода репозитория, даст конфликт в одном месте.

## Аудит

Независимое ревью этапа 6, 2026-11-26, коммит zero-erp `93bbb1bd`. Логи — `data/mvp-load/integration-zero/2026-11-25-s/stage6review/` (вне репозитория).

**Принято.** Правки вне модуля — минимальные и не меняют поведение без нового аргумента.

- `git diff --stat cd4b1eb6..93bbb1bd` вне `src/royalty` и `features/royalty`: файл репозитория ClickHouse и два файла локалей.
- Локали против `71c83d61` (мой подсчёт): добавлено по 129 ключей в `ru` и `en`, удалено 0, изменено 0.
- Гейты `registry:snapshot --check` и `api-contract:snapshot --check` в моём запуске — код 0 (941 маршрут, 19 076 полей).
- ERP: изменены два файла скриптов стенда, +5 строк; ядро ERP не тронуто.
