# Этап 5. Модуль `earnings` в zero-erp на ядре ERP

Дата: 2026-11-24. Коммиты: ERP `28a0d66`, zero-erp `82bf249` (`freeze.md`).
Ссылки `файл:строка` — на эти коммиты. Пути zero-erp даны от корня его репозитория, пути ERP — от `packages/backend/`,
если не сказано иначе. Решения этапа: `journal/I-110…I-122`.

Имена таблиц модуля (`EarningsOperation`, `EarningsHold`, `LabelAlias` и другие) взяты из `adapter_map.csv` и журнала.
Окончательные имена и поля даёт `schema_delta.prisma` (этап 4). Где документ зависит от добавки, это сказано.

Всё, что сказано о настоящих данных zero-erp, — **вывод из схемы и кода**. Данных у нас нет. Такие места помечены
словом «вывод».

## 0. Коротко

- Модуль `earnings` — один вертикальный срез: контроллер, сервис, читатели Prisma и ClickHouse. Он только читает.
- Ядро — пакет `packages/royalty-engine` (I-013). Модуль собирает `CalculationInput`, зовёт ядро, отдаёт результат.
- Флаг `EARNINGS_ENGINE_ENABLED`, по умолчанию выключен. Маршруты есть в коде всегда. При выключенном флаге каждый
  отвечает 404 (образец — кабинет) (I-111).
- Строки Believe в zero-erp — те же сырые строки с теми же 12 знаками. Единицы ядра даёт один запрос к
  `believe_backstage` через индекс публикации, нормализация и склейка ключей — функциями ядра (I-112).
- Три маршрута чтения отдают типы ядра: `ArtistMoney`, `CItem`, `UnitResult` (I-113). Модели чтения ERP (группы
  очереди, сводка трека) в пакет не входят и в фазе 2 не повторяются.
- Все чтения идут под лейблом запроса: книга лейбла = строки его файлов. Справочники читаются по всей `Company`
  (I-114).
- Права: один новый ключ `earnings.view`, субъект CASL `EarningsCalculation` (I-115).
- В `FinancialEntry` модуль не пишет ничего, ни в фазе 2, ни после (I-116). Старая книга ядром не читается.
- Версия сплита от `believe_recon` считается сразу, её деньги ждут в C `split_unconfirmed` (I-117).
- Три находки, которые ломают гейты, если их не учесть: тест-опись читателей ClickHouse, тест связей с `Participant`,
  гейт уникальных ключей с `labelId` (I-112, I-118).
- Одна находка по безопасности: `127.0.0.1` в zero-erp не значит «локальная база». По коду стража zero-erp на нём
  бывают туннели в prod (вывод из кода; на машине песочницы 2026-11-25 из шести портов не слушал ни один) (I-121).

## 1. Раскладка модуля

### 1.1 `apps/backend/src/earnings`

| Файл | Что в нём |
|---|---|
| `earnings.module.ts` | `@Module`: `imports: [PrismaModule]`, контроллер, сервис, читатели. Ничего не экспортирует |
| `earnings.controller.ts` | четыре `@Get` (§3). Гарды и политика на классе |
| `earnings.service.ts` | флаг, область запроса, сборка входа, вызов ядра, форма ответа |
| `earnings-config.ts` | `isEarningsEngineEnabled(config?)`, `earningsDefaultThresholdCents(config?)` |
| `readers/reference.reader.ts` | PostgreSQL → `labels`, `labelAliases`, `artists`, `owners`, `documents`, `contracts`, `knownPairs`, `splits`, `splitShares`, `participations` |
| `readers/publishing.reader.ts` | PostgreSQL → `PublishingRows` (таблицы модуля I-048, I-049) |
| `readers/balance.reader.ts` | PostgreSQL → `BalanceInput`: `operations`, `admission`, `contracts`, `cuts`; реклама `ads` |
| `readers/believe-units.reader.ts` | ClickHouse → `units`, `believeFiles` (§2) |
| `readers/input-checks.ts` | правила `data_rules.md`: отказ или счётчик (I-072) |
| `readers/prisma-decimal.ts` | `Prisma.Decimal` → строка; `bigint` и `Date` → строки входа |
| `earnings-read-report.ts` | тип отчёта чтения: счётчики и нарушения |
| `*.spec.ts` рядом с каждым файлом | юнит-тесты на моках `DatabaseHubService` |

Правила раскладки:
- Репозиториев и маппер-классов нет (`.cursor/rules/architecture.mdc:13-15`). Читатель — обычный класс
  с `this.db.erp.<model>.findMany(...)`.
- DTO отдельно нет. Схемы Zod лежат в `packages/shared/src/schemas/earnings.schema.ts` и экспортируются из
  `packages/shared/src/index.ts` (`.cursor/rules/backend.mdc:14-16`, `domain-boundaries.mdc:27-29`).
- Каждый читатель и сервис собирается без контейнера Nest: конструктор берёт объект с полями `erp` и `clickhouse`
  (`DatabaseHubService`, `apps/backend/src/database-hub/database-hub.service.ts:172, 200`). Это нужно приёмке
  14.3.5: её скрипт создаёт `PrismaClient` и клиент ClickHouse сам, приложение не запускает.
- Все чтения PostgreSQL одного запроса идут в одной транзакции
  `this.db.erp.$transaction(fn, { isolationLevel: 'RepeatableRead' })` (D-012, `data_rules.md` раздел 4, I-061).
  Поэтому читатели читают чужие таблицы напрямую, а не через сервисы доменов. Это осознанное исключение из
  `domain-boundaries.mdc:18` (I-110).
- Модуль ничего не пишет. В коде модуля нет `create`, `update`, `upsert`, `delete`, `$executeRaw`. Это проверяет
  тест (§10.6).

Регистрация: `EarningsModule` добавляется в `imports` `apps/backend/src/app.module.ts` рядом с `FinanceModule`
(`app.module.ts:123`). Модуль `finance` не меняется.

### 1.2 Пакет `packages/royalty-engine`

Формат — по I-013 и `engine_contract.md` §5.2. Конкретно:

| Файл | Содержимое |
|---|---|
| `package.json` | `name: @zero-erp/royalty-engine`, `private`, `main: ./dist/index.js`, `types: ./dist/index.d.ts`; скрипты `build: tsc`, `clean`, `lint: eslint src/`, `typecheck: tsc --noEmit && tsc -p tsconfig.spec.json --noEmit`, `test: vitest run`; `dependencies: { "decimal.js": "10.6.0" }`; `devDependencies: typescript ^5, vitest ^3` — как `packages/shared/package.json` |
| `tsconfig.json` | копия `packages/shared/tsconfig.json` без `DOM` в `lib` |
| `tsconfig.spec.json` | копия `packages/shared/tsconfig.spec.json` (обязателен: `quality-gates.mdc:39-45`) |
| `vitest.config.ts` | копия `packages/shared/vitest.config.ts` |
| `src/` | код ядра, скопированный из ERP скриптом; тесты `*.spec.ts`; фикстуры только синтетические |
| `ENGINE_MANIFEST.json` | версия ядра и sha256 дерева `src`; тест сверяет (I-013) |

Что меняется вокруг пакета:

| Место | Правка | Зачем |
|---|---|---|
| `apps/backend/package.json` | `"@zero-erp/royalty-engine": "workspace:*"` в `dependencies` (рядом со строкой 47) | импорт из backend |
| `pnpm-lock.yaml` | обновляется `pnpm install` | CI и Docker ставят с `--frozen-lockfile` (`.github/workflows/verify.yml:20`, `Dockerfile.backend:16`) |
| `Dockerfile.backend` | после строки 10: `COPY packages/royalty-engine/package.json ./packages/royalty-engine/`; после 19: `COPY packages/royalty-engine/ ./packages/royalty-engine/`; после 23: `RUN cd packages/royalty-engine && npx tsc`; в рантайме рядом с 78–80: `dist`, `package.json`, `node_modules` пакета | иначе образ не соберётся и не найдёт `decimal.js` |
| `knip.json` | рабочее пространство `packages/royalty-engine` с `entry: ["src/index.ts"]` | как у `packages/shared` (`knip.json:12-15`) |
| `turbo.json`, `pnpm-workspace.yaml`, `tsconfig.base.json` | не меняются | задачи общие, `packages/*` уже в рабочем пространстве |
| `apps/backend/vitest.config.ts` | не меняется | backend берёт `@zero-erp/ui-registry-core` без алиаса, через `node_modules` и `dist`; так же возьмёт ядро. `turbo` собирает `^build` до `test`, `lint`, `typecheck` (`turbo.json`) |
| `.github/workflows/verify.yml` | не меняется | шаги снапшотов (строки 23–26) ядро не импортируют; остальное идёт через turbo |
| `Dockerfile.frontend` | не меняется | фронт ядро не импортирует |

`packages/shared` от ядра не зависит. Причина: `scripts/api-contract/snapshot.ts:4` импортирует исходники
`packages/shared` напрямую, до сборки пакетов, а `domain-boundaries.mdc:39` запрещает логику в `shared`. Поэтому
списки значений, нужные схемам Zod (`EARNINGS_C_REASONS`, причины гейта), повторены в `shared` константами.
Тест backend `earnings-constants.spec.ts` сверяет их со списками ядра (I-119).

Импорт в backend: `import { computeCalculation, artistBalance, cItems, … } from '@zero-erp/royalty-engine'`.
`Decimal` ядра и `Prisma.Decimal` — разные конструкторы (I-006). Через границу числа идут только строкой.

### 1.3 Флаг `EARNINGS_ENGINE_ENABLED`

- Чтение: `earnings-config.ts`, по образцу `apps/backend/src/cabinet/cabinet-config.ts:6-9`:
  `config?.get<string>('EARNINGS_ENGINE_ENABLED') ?? process.env.EARNINGS_ENGINE_ENABLED ?? ''`, включено при
  `'true'` или `'1'`. Всё остальное, включая пустое, — выключено.
- Поведение выключенного: модуль и контроллер зарегистрированы, каждый обработчик первым делом зовёт
  `assertEnabled()`, тот бросает `NotFoundException` (образец `cabinet.controller.ts:57-61`). Ответ 404. Ни одного
  запроса к базе обработчик не делает.
- Почему не «модуль не подключён»: снапшот контракта API строится из текста контроллеров, а не из работающего
  приложения (`apps/backend/src/deploy/api-contract.ts:129-148`, `scripts/api-contract/snapshot.ts:22-27`). Маршрут
  в снапшоте есть при любом значении флага. Условная регистрация дала бы расхождение «в контракте есть, в приложении
  нет» и другой граф модулей в тестах (I-111).
- Порядок гардов: `JwtAuthGuard`, `LabelContextGuard`, `PoliciesGuard` отрабатывают до обработчика. Поэтому без
  токена ответ 401, без права 403, и только с правом и выключенным флагом 404. Существование маршрута гард не
  скрывает; данных он не отдаёт.
- При выключенном флаге модуль не имеет `OnModuleInit`, фоновых задач, очередей и подписок. Запуск приложения
  не меняется.
- В окружение флаг попадает через `env_file` сервиса `backend` (`docker-compose.prod.yml:120`). В списки `environment:` его не вносить.
  Файлы `.env*` в фазе 2 не читать; в `.env.example` строку можно дописать в конец без чтения файла.

## 2. Как ядро читает строки Believe в zero-erp

### 2.1 Что там хранится

| Что | zero-erp | ERP | Вывод |
|---|---|---|---|
| Таблица строк | ClickHouse `believe_backstage` (`apps/backend/scripts/migrate-clickhouse-believe-v2.ts:219-250`) | `believe.rows` (`migrations/clickhouse/0001_believe.sql:13-40`) | те же сырые строки отчёта, построчно, без склейки |
| Сумма | `net_revenue Decimal(18, 12)` (`:243`) | 12 знаков | масштаб совпадает (I-030) |
| Количество | `quantity Int32` (`:237`) | до 494 915 448 в живой базе ERP | помещается |
| Ключ файла | `import_job_id UUID` | `file_id` | 1:1 |
| Лейбл файла | `label_id UUID` в каждой строке | `source_files.label_id` | это книга (D-169, I-065) |
| Сортировка | `ORDER BY (reporting_month, label_id, sales_month, platform, isrc)`, партиции по `reporting_month` (`:248-249`) | у ERP проекция `units_by_label` (D-122, D-124) | чтение по списку ISRC в zero-erp индекс не использует |
| «Файл в силе» | индекс публикации `believe_backstage_published`: одна строка на `(label_id, platform, reporting_month)` (`apps/backend/scripts/migrate-clickhouse-believe-published.ts:20-29`); в PostgreSQL `ImportJob.status = loaded` и `verifiedAt` не пуст (`apps/backend/src/imports/import-lifecycle.service.ts:25-28, 43-45`) | `public.source_files`, статус `loaded` | один файл на лейбл и месяц; аккаунта в ключе нет |
| Нормализация ISRC и UPC | хранится как в файле | нормализуется при загрузке (`src/modules/sources/believe-format.ts:170-171`) | нормализовать до образования единицы (I-030, правка аудита) |
| Аккаунт | в строках нет; есть имя файла `ImportJob.fileName` (`schema.prisma:1885`) | из имени файла (`believe-format.ts:49-62`) | адаптер разбирает имя файла тем же правилом |

Это те же строки, что у ERP, если в zero-erp загружены те же файлы (вывод: какие файлы загружены на самом деле,
покажет пакет паритета).

### 2.2 Запрос единиц

Один запрос на вызов. Он лежит в `readers/believe-units.reader.ts`:

```sql
SELECT
  toString(facts.import_job_id)   AS jobId,
  facts.isrc                      AS isrcRaw,
  facts.upc                       AS upcRaw,
  toString(facts.reporting_month) AS reportingMonth,
  toString(facts.sales_month)     AS salesMonth,
  facts.label_name                AS labelName,
  toString(sum(facts.net_revenue)) AS netText
FROM believe_backstage AS facts
INNER JOIN believe_backstage_published AS published FINAL
  ON published.label_id = facts.label_id
 AND published.import_job_id = facts.import_job_id
 AND published.reporting_month = facts.reporting_month
WHERE facts.label_id IN ({labelIds:Array(String)})
GROUP BY facts.import_job_id, facts.isrc, facts.upc, facts.reporting_month, facts.sales_month, facts.label_name
```

Правила:
- Соединение с индексом публикации — то же, что у действующего читателя (`apps/backend/src/finance/finance-calculations.service.ts:28-33`).
  Неопубликованная загрузка в расчёт не попадает.
- Имена результата не совпадают с именами колонок. Иначе ClickHouse подставит алиас в `WHERE`
  (ERP `src/modules/sources/columnar.ts:286`).
- Сумма читается текстом. `sum(Decimal(18,12))` в ClickHouse точна. Через `Number` сумма не проходит (I-060).
- Формат ответа `JSONCompactEachRow`: единиц сотни тысяч (D-122).
- После чтения адаптер: (1) нормализует `isrcRaw` и `upcRaw` функциями ядра `normalizeIsrc`, `normalizeUpc`;
  (2) складывает строки с равным нормализованным ключом `(jobId, isrc, upc, reportingMonth, salesMonth, labelName)`
  в `bigint` пико; (3) сортирует по `isrc, upc, reportingMonth, salesMonth, labelName, jobId` сравнением по кодам
  символов. Так единица образуется после нормализации, как требует аудит I-030, и правило нормализации одно — код
  ERP, а не его пересказ на SQL (I-112).
- Функции `normalizeIsrc`, `normalizeUpc` (ERP `src/shared/identifiers.ts`) и `parseBelieveFileName`
  (`believe-format.ts:49-62`) сегодня лежат вне списка файлов ядра (`engine_contract.md` §1.1). Их надо добавить в
  пакет как чистые функции. Это дополнение к контракту (I-112).
- `account` единицы = аккаунт из `ImportJob.fileName`. Имя не разобралось → отказ: ключ единицы и строка сверки
  иначе изменятся (I-030).
- Список опубликованных заданий сверяется с PostgreSQL в той же транзакции чтения: каждое `jobId` из ответа
  ClickHouse должно быть заданием этого лейбла со статусом `loaded` и непустым `verifiedAt`. Расхождение → отказ.
- `believeFiles[]` = `{ id: ImportJob.id, sha256: ImportJob.fileHash, reportingMonth, fileName }`.
- Сужение: `labelIds` всегда. Область единиц `isrcs` (D-161) — условие в SQL на выражение
  `upperUTF8(replaceRegexpAll(facts.isrc, '[-\\s]', '')) IN ({isrcs:Array(String)})`. Оно повторяет `normalizeIsrc`
  (ERP `src/shared/identifiers.ts:7-9`: убрать дефисы и пробелы, верхний регистр) только для ASCII: `\s` в ClickHouse
  (RE2) — пять ASCII-пробелов, в JS — ещё и юникодные (неразрывный пробел и другие), и `upperUTF8` не равен
  `toUpperCase` на редких буквах. ISRC с таким символом отбор по области не найдёт, а полный расчёт найдёт: читатель
  обязан считать такие ISRC в отчёте чтения (правка аудита I-112). Выражение только отбирает строки;
  ключ единицы всё равно строит шаг (1). После шага (1) адаптер отбрасывает единицы вне списка. Если выражение
  разойдётся с `normalizeIsrc`, пропадут строки; это ловит тест «расчёт по области = полный расчёт, ограниченный
  областью» (§10.6).

### 2.3 Что нужно зарегистрировать

`apps/backend/src/imports/clickhouse-consumer-inventory.spec.ts:89-99` падает на каждом новом файле с текстом
`FROM believe_backstage`, которого нет в его списках. Новый читатель вносится в список `PRODUCT` (`:11-21`) и обязан
содержать строку `believe_backstage_published` (`:47-54`). Это правка существующего теста. По §14.4 она требует записи
в журнале: I-112.

### 2.4 Чего нет и что из этого следует

- В ключе индекса публикации нет аккаунта. Два аккаунта Believe на один лейбл дадут один файл на месяц; деньги
  второго в расчёт не попадут (I-030). В ERP сейчас 2 аккаунта на 2 лейбла, конфликта нет.
- Проекции единиц нет. Агрегация идёт по сырым строкам: цена в §9.
- В песочнице строки лежат в формате ERP. Чтобы приёмка 14.3.5 прошла через настоящий читатель, в локальном
  ClickHouse нужна база `zero_sandbox` с таблицами `believe_backstage` и `believe_backstage_published` по DDL
  zero-erp, заполненная из `believe.rows`. Это шаг скрипта приёмки, не модуля.

## 3. Что ядро отдаёт

### 3.1 Общие правила маршрутов

- Префикс контроллера `earnings`. Все маршруты — `GET`.
- Класс: `@UseGuards(JwtAuthGuard, LabelContextGuard, PoliciesGuard)`, `@TenantScoped()`,
  `@CheckPolicies((ability) => ability.can('read', 'EarningsCalculation'))`, `@ApiTags('earnings')`,
  `@ApiBearerAuth()`.
- Лейбл — только из заголовка `X-Label-Id` (`@CurrentLabel('labelId')`). В параметрах и теле лейбла нет.
- Параметры запроса проверяет `@Query(new ZodValidationPipe(schema))`. `@UsePipes` на обработчике с несколькими
  аргументами запрещён (`backend.mdc:17`).
- Деньги в JSON — точные десятичные строки, как их отдаёт `Decimal` ядра. Целые центы — числа. `bigint` в ответе
  нет. Ни одна сумма не проходит `roundMoney` и `Number` (I-060).
- Юридических имён в ответах нет. Строки очереди и раскладки несут только id. Единственное имя — `pseudonym`
  в `ArtistMoney`: это имя участника из самой zero-erp. Экран потом соединит id с карточками своими запросами.
- Каждый ответ несёт `meta`: `{ calculatedAt: string; engineVersion: string; labelId: string; units: number }`.
  Отчёт чтения (счётчики строк и проверок) считает всю компанию, поэтому в ответ под лейблом не входит: он пишется
  в лог сервера (I-195).
- Отказ адаптера (I-072) — ответ 409: `{ code: 'earnings_input_refused', violations: [{ rule: string; code: string }] }`.
  Число нарушений и id записей (не больше 20 на проверку) — только в логе сервера: нарушение может стоять в книге
  другого лейбла (I-195).
- Чужая или неизвестная запись — 404, не 403 (`multitenancy-new-modules.mdc:26`).

### 3.2 Баланс ника

`GET /earnings/participants/:participantId/balance?from=YYYY-MM&to=YYYY-MM&basis=report|sales`

- Схема запроса: `earningsPeriodQuerySchema` — все поля необязательные; `basis` по умолчанию `report`.
- Ответ: `{ meta, balance: ArtistMoney }`. `ArtistMoney` — тип ядра (`facade/balance.ts:1131-1186`), поля не
  переименовываются: `total.position`, `positionByArea`, `byLabel`, `settlement`, `ownerGate`, `paidByYear` и прочие.
- Как считается: `participantId` = id ника ядра (I-007). Адаптер разрешает цепочку `mergedIntoId`. Область единиц —
  досягаемость ника `reachOf` (I-010) под лейблом запроса. Операции — владельца ника под этим лейблом. Вызов —
  `artistBalance(calc, artistId, ops, filter, index, view)` с видом «книга лейбла».
- Гейт в ответе (`ownerGate`) считает `gateOf` ядра с порогом `EARNINGS_PAYOUT_THRESHOLD_CENTS` (по умолчанию 5000,
  D-175) и порогом договора (I-047).
- 404: ник не из `Company` лейбла запроса или у ника нет строки `ParticipantLabel` с этим лейблом.

### 3.3 Очереди C

Два маршрута: сводка по причинам и строки одной причины.

`GET /earnings/waiting?from=&to=&basis=`
- Ответ: `{ meta, amount: string, reasons: [{ reason: CReason; amount: string; items: number }] }`.
- Причины — все значения `C_REASONS`, по порядку списка; причина без строк отдаётся с нулём.
- Считается суммой `cItems(calc, filter)` ядра (`facade/queue.ts:21-68`). Та же функция даёт `C_waiting` сверки,
  поэтому сводка и сверка не расходятся (D-141).

`GET /earnings/waiting/:reason?month=YYYY-MM&_start=0&_end=50&from=&to=&basis=`
- `:reason` проверяется по `EARNINGS_C_REASONS`; неизвестная → 400.
- Ответ в формате списка zero-erp (`backend.mdc:20-22`): `{ meta, amount: string, data: Row[], total: number }`.
- `Row`: `{ source: 'believe' | 'b17'; account: string; month: string; reason: CReason; amount: string;
  isrc: string | null; upc: string | null; labelName: string | null; artistId: string | null; ownerId: string | null;
  layer: string | null; ruleId: string | null; documentId: string | null; work: string | null }`.
  Это `CItem` без вложенных объектов: поля взяты из `unit`, `allocation` и `pub`.
- Порядок строк: `month, source, isrc, upc, artistId, ruleId`, сравнение по кодам символов (I-008).
- `_end − _start` не больше 500.

Группировку «что чинить» (ERP `facade/queue.ts:70` и дальше) модуль не делает: она вне пакета
(`engine_contract.md` §1.1) и нужна экранам, а не фазе 2.

### 3.4 Раскладка трека

`GET /earnings/tracks/:isrc?month=YYYY-MM&trace=true|false`

- `:isrc` нормализуется `normalizeIsrc`.
- Ответ: `{ meta, isrc: string, totals: { net: string; notOurs: string; waiting: string; ours: string },
  units: UnitResult[] }`.
- `UnitResult` — тип ядра (`facade/calculation.ts:44-69`): ключ единицы, `net`, `bookLabelId`, `ourLabelId`,
  `labelShare`, `labelShareCategory`, `allocations[]` (`artistId`, `ownerId`, `layer`, `kind`, `ruleId`, `documentId`,
  `percent`, `amount`, `category`, `reason`, `assumption`), `shortfalls`, `ours`; при `trace=true` ещё `layers`
  (состояние после каждого слоя, `CalculateOptions.traceIsrc`).
- Область: единицы этого ISRC из файлов лейбла запроса. `month` сужает отчётный месяц.
- В ERP `GET /tracks/:isrc/money` менеджеру лейбла закрыт: там деньги ISRC по всем книгам
  (`tests/helpers/manager-answers.ts:28`). Здесь чтение ограничено книгой лейбла запроса, поэтому оно открыто
  обладателю `earnings.view` на этом лейбле (I-114).
- ISRC без единиц в книге лейбла → 200 с пустым `units`. 404 здесь не нужен: ISRC — не запись арендатора.

### 3.5 Позже, вне фазы 2

| Что | Чем отдаётся | Условие |
|---|---|---|
| Выписка для кабинета | `GET /cabinet/earnings` под `CabinetJwtAuthGuard` и `CabinetParticipantGuard` (`apps/backend/src/cabinet/cabinet.controller.ts:92-98`); тело — проекция `ArtistMoney` без чужих ников и без внутренних причин; суммы по всем книгам `Company` | после cutover; набор полей — отдельное решение |
| Payable владельца и гейт | `ownerBalance` + `gateOf` ядра: `payableShown`, `payout.allowed`, `payout.reason` | маршрут `GET /earnings/performers/:id/balance` вместе с экранами |
| Кнопка выплаты | запись `EarningsOperation` вида `payout` со снимком `EarningsPayoutSnapshot` (I-045); гейт — та же функция, что в чтении | отдельный этап; ключ идемпотентности и блокировка баланса — из PLAN-09 |
| Сверка `A = B + C + наше` | `reconcile(calc)` по источнику, аккаунту и месяцу | вместе с экраном «Обзор» |
| Ведомость | `payroll` ERP вне пакета; переносится с экранами | — |

## 4. `FinancialEntry`: что пишется и что нет

Решение I-116, оно продолжает I-040, I-042, I-061.

**Никогда не пишется в `FinancialEntry`:**
- начисления (доход ника по строкам отчёта) — они пересчитываются (D-012);
- строка «к выплате» — `payable` есть формула (D-050);
- деньги C и «наше»;
- раскладка рекламы по никам — её считает ядро из записи рекламы (I-066);
- операции ядра (девять видов) — их дом `EarningsOperation` (I-040).

**Что пишется:** ничего. В фазе 2 модуль не пишет вообще. После cutover модуль пишет только в свои таблицы.
Проекции операций в `FinancialEntry` нет и не планируется. Причины:
- экран финансов берёт «к выплате» как сумму последней строки «расход `royalties`»
  (`apps/backend/src/finance/finance.service.ts:659-665, 709`). Любая выплата ядра, записанная туда, подменит это
  число;
- `FinancialEntry.participantId` обязателен (`schema.prisma:1572`), а выплата кнопки и возврат идут без ника
  (I-040);
- у книги нет уникального ключа источника (`schema.prisma:1596`): повтор проекции создаст дубль.

Если экрану финансов понадобятся операции ядра, он читает их из модуля `earnings`, а не из книги.

**Старая книга, уже импортированная в `FinancialEntry`:**
- ядро её не читает: ни `finance_import`, ни `ad_expense`, ни `manual`, ни остальные источники
  (`schema.prisma:1556-1566`) (I-042);
- результат ядра и баланс старой книги ни в одном отчёте и ни в одном ответе не складываются;
- строки книги не удаляются и не правятся; экран финансов работает как сейчас;
- на cutover импорт листа останавливается, после этого книга заморожена;
- входящий остаток — одна корректировка на позицию (ник × книга) в `EarningsOperation`, отнесённая к срезу
  (`EarningsCut`). Правило дельты — из PLAN-10 (`docs/architecture/artist-earnings/plans/plan-10-legacy-cutover.md:24-27`);
  в ERP так уже сделано (D-203). Нулевая дельта не пишется;
- двойного счёта нет по построению: начисление существует только как результат расчёта, а старая книга входит
  в позицию ровно одной строкой дельты.

Расхождение с буквой §12.2 («`FinancialEntry` остаётся для операций») названо в аудите I-040 и уходит вопросом
владельцу (§12, вопрос 1).

## 5. Права и изоляция

### 5.1 Соответствие ERP → zero-erp

| ERP | zero-erp | Замечание |
|---|---|---|
| организация (D-170), `org_id` в каждой строке | `Company` | расчёт читает строго одну `Company`; строка чужой `Company` → отказ (`data_rules.md` раздел 2) |
| свой лейбл, книга (D-168, D-169) | `Label` | книга = `label_id` строки Believe; таблицы модуля несут `labelId` или `companyId` |
| `org_admin` | `LabelRole.owner`, `admin` на лейбле; `isSuperAdmin` | в zero-erp нет роли «на всю компанию»: права выдаются по лейблам через `UserLabel` |
| `label_manager` со своими лейблами (`auth.user_labels`) | `UserLabel` с ролью `label_manager` | совпадает по смыслу |
| действие `read_money`, область `label` | ключ `earnings.view` + `LabelContextGuard` | — |
| действия `write`, `approve`, `pay`, `admin` | будущие ключи `earnings.manage`, `earnings.approve`, `earnings.pay` | в фазе 2 не заводятся: маршрутов записи нет |
| `reader` (токен MCP) | нет | не переносится |
| `support` с грантом | `isSuperAdmin` | грантов на срок в zero-erp нет |
| «Все» (вся организация) | `X-Label-Id: __all__` с `@AllowAllLabelsList()` | в фазе 2 не включается: ответ 403 от гарда (`apps/backend/src/common/guards/label-context.guard.ts:46-53`) |

### 5.2 Что добавить (I-115)

1. `packages/shared/src/permissions/index.ts`: ключ `'earnings.view': 'Просмотр расчёта роялти (ядро)'` в
   `PERMISSIONS`. В `ROLE_PERMISSIONS`: `OWNER` и `ADMIN` получают его сами (они берут все ключи, строки 86–91);
   явно добавить в `LABEL_MANAGER` и `FINANCE_MANAGER`. Остальным ролям — нет.
2. `apps/backend/src/common/casl/casl-ability.factory.ts`:
   - в `AppSubjects`: `EarningsCalculation: { id: string };` — субъект без модели, как
     `FinanceCalculationDashboard` (строка 110);
   - в `PERMISSION_TO_CASL`: `'earnings.view': [{ action: 'read', subject: 'EarningsCalculation' }]`;
   - `can('manage', 'EarningsCalculation')` в двух блоках супер-админа: `createForUser` (рядом со строкой 461)
     и `createForUserGlobal`.
3. `apps/backend/prisma/seed.ts`: тот же ключ и те же роли в его копии списков. Равенство проверяет
   `apps/backend/src/permissions/seed-vs-shared.spec.ts:56, 63`.
4. `apps/frontend/src/locales/{en,ru}/common.json` → `settings.access.permissions.earnings.view`; строка в
   `PERMISSION_GROUPS` файла `apps/frontend/src/features/settings/access/access-settings-page.tsx`
   (`permissions.mdc:28-30`). Это не экран модуля, а реестр прав; без него матрица доступа покажет сырой ключ.
5. Тесты: `packages/shared/src/permissions/index.spec.ts` (ключ есть; есть у `label_manager` и `finance_manager`;
   нет у `promo_manager`), `casl-ability.factory.spec.ts` (ключ даёт `read` на субъект; супер-админ; глобальный
   режим), `apps/backend/test/earnings.rbac.e2e.spec.ts` по образцу `test/support.rbac.e2e.spec.ts`.

Пункта «сайдбар» и «маршрут фронта» нет: экранов в фазе 2 нет.

### 5.3 Изоляция по лейблу и компании (I-114)

- Контроллер несёт `LabelContextGuard` и `@TenantScoped()`. Без `@TenantScoped()` запрос без `X-Label-Id` получил
  бы объединённую ability по всем лейблам (`apps/backend/src/common/casl/policies.guard.ts:83-97`,
  `multitenancy-new-modules.mdc:14-16`). С гардом лейбла это вторая линия, но правило zero-erp требует её.
- Субъект `EarningsCalculation` в CASL условий по `labelId` не несёт: CASL в zero-erp даёт право на вид данных
  в контексте лейбла, а строки отбирает сервис (`casl-ability.factory.ts:507-519`). Отбор по лейблу делает сервис
  `earnings`.
- `Company` = `Label.companyId` лейбла запроса. Не `user.companyId`: супер-админ ходит в чужие компании.
- Единицы: только файлы лейбла запроса (`labelIds = [L]`). Это «книга лейбла» ERP (`src/facade/label-scope.ts:4-9`).
- Операции, реклама, холды, срезы: строки с `labelId = L`. Строки паблишинга: файлы лейбла `L`
  (`underLabel`, `label-scope.ts:29-31`).
- Справочники (ники, владельцы, сплиты, участия, документы, алиасы лейблов): вся `Company`. Сплит ищется по ISRC
  в компании (I-065); без справочников соседних лейблов результат книги изменился бы.
- Наружу из справочников соседнего лейбла уходят только id (ник, правило, документ) в строках раскладки книги `L`.
  Ни имён, ни сумм других книг в ответе нет.
- Тест изоляции обязателен (`multitenancy-new-modules.mdc:43-45`): пользователь лейбла A не получает ни одной
  суммы книги B; ник компании без `ParticipantLabel` на A — 404; чужая компания — 404.

### 5.4 Что видит менеджер лейбла

С `earnings.view` на лейбле `L`: позицию и баланс ника в книге `L`; очереди C книги `L`; раскладку трека в книге `L`.

Не видит: книги других лейблов; итоги компании; `payableShown` владельца по всем книгам; старую книгу сверх того, что
ему уже даёт `finance.entry.read`. Действий `approve`, `pay`, `admin` у него нет, как в D-171: маршрутов записи
в модуле нет вообще.

## 6. Автозамена сплитов из Believe (`believe_recon`)

### 6.1 Какие версии ядро считает

| Версия в zero-erp | Что делает адаптер | Деньги |
|---|---|---|
| `status` `current` или `superseded`, `trackId` задан, `releaseId` пуст | читает; выбор на дату — правило zero-erp (`apps/backend/src/splits/split-as-of.ts:21, 53-55`, I-029) | по строкам версии |
| `proposed`, `draft`, `dismissed` | не читает | не влияют |
| `origin = believe_recon`, документа нет | читает как версию без документа (I-062) | считаются сразу, ждут в C `split_unconfirmed` |
| `origin = user`, документ (`sourceContractId`) утверждён | читает с документом | B |
| `origin = composition_overlay` | читает как версию; документ — по тем же полям | по общему правилу |
| только строка `isLabelShare = 100` | «100 % лейбл» (I-067) | «наше» |
| версии на дату нет | флаг `splitExpectation` не читается (I-067) | C `no_split`, ждёт вся сумма единицы |
| начало версии не первого числа | не округляет, пишет счётчик; версия действует со следующего отчётного месяца (I-029) | — |

«Считается сразу» значит: доля ника видна в его позиции как ожидающая, с причиной. Выплатить её нельзя, пока
у версии или строки нет утверждённого документа. Сам `status = current` и сам `authority` ничего не подтверждают.

### 6.2 Что автозамена меняет во времени (вывод из кода)

- Автозамена, которая меняет голову, создаёт версию с началом в день наблюдения: `effectiveFrom` = полночь UTC дня
  `observedAt` (`apps/backend/src/splits/track-split-state.service.ts:248-254, 515-524`). Прежняя голова закрывается
  тем же днём (`:236-239`). Первая версия трека (головы нет, `:222-226`) начинается в день обработки: дата не
  передаётся, по умолчанию `new Date()` (`:520`) (правка аудита I-117).
- Голову с `authority = manual` автозамена не трогает: новое наблюдение ложится в `proposed`
  (`apps/backend/src/splits/apply-observation-matrix.ts:28-34`).
- Значит, автозамена не меняет ни одного окна в прошлом. Отчёт за месяц M приходит после M, а версия, начатая
  в день D, действует с первого числа следующего за D месяца. Деньги уже посчитанных месяцев автозамена не сдвигает.

### 6.3 Риски

1. **Трек без истории.** Если первой версией трека стала автозамена, она начинается в день наблюдения. Все отчётные
   месяцы раньше этого дня версии не имеют и уходят в `no_split` целиком. Исправить это через API zero-erp нельзя:
   версия раньше головы запрещена (`track-split-state.service.ts:417`). Сколько таких треков, неизвестно (вывод).
   Нужен счётчик в пакете паритета: единицы с отчётным месяцем раньше начала первой версии трека, в деньгах.
   От него зависит выбор ветки плана: перенос истории сплитов ERP закрывает этот риск.
2. **Ручная правка задним числом.** Оператор может создать версию с началом раньше сегодняшнего дня, но не раньше
   головы. Месяцы между новым началом и сегодня пересчитаются по новой версии. Это поведение ERP (D-012): выплата
   заморожена снимком, пересчёт меняет заработанное, позиция может уйти в минус.
3. **Жёсткое удаление версии** (`apps/backend/src/splits/splits.service.ts:906, 959`). После удаления месяцы версии
   считаются по другой версии или уходят в `no_split`. В ERP версия не удаляется.
4. **Версия без документа в B.** Если адаптер примет `current` за подтверждение, деньги автозамены станут
   выплачиваемыми (I-062).

Что закрывает риски 2 и 3 до первой выплаты через ядро:
- снимок выплаты хранит отпечаток версий сплита по каждому оплаченному ISRC и месяцу
  (`EarningsPayoutSnapshot.payload`);
- сигнал оператору «версия под оплаченным месяцем изменилась» строится сравнением отпечатка с текущими версиями;
- правило процесса из §11 задания: дата, после которой сплиты правят только в zero-erp.

В фазе 2 выплат нет, поэтому сигнал и снимок — задача этапа с кнопкой выплаты, не фазы 2.

## 7. Экраны оператора

Проектирования нет, только список и порядок. «Нет» в столбце zero-erp — вывод из списка модулей и маршрутов
(`apps/backend/api-contract.snapshot.json`).

| № | Экран ERP | Вопрос оператора | В zero-erp сейчас | Приоритет |
|---|---|---|---|---|
| 1 | P2 «Очередь ожидания (C)» | что ждёт, почему, что починить | нет | 1 |
| 2 | P12 «Псевдоним»: баланс и позиция | сколько заработал и сколько можно платить нику | нет (экран финансов читает старую книгу) | 1 |
| 3 | P10 «Владелец»: баланс, допуск, кнопка выплаты | можно ли платить владельцу и что мешает | нет | 1 |
| 4 | P20 «Операции» и P29 «Импорт операций» | девять видов операций, документ-основание | книга `FinancialEntry` другого смысла | 1 |
| 5 | P6 «Трек», вкладка денег | чей каждый доллар ISRC по слоям и правилам | нет | 1 |
| 6 | P1 «Обзор» / сверка | сошлось ли `A = B + C + наше` по аккаунту и месяцу | дашборд выручки без раскладки | 1 |
| 7 | допуск: получатель, холды, ответ «платить» | кто получатель, что удерживает выплату | способы оплаты есть, холдов и ответов нет | 1 |
| 8 | P16 «Участия» | доли сверх сплита (D-126) | нет | 2 |
| 9 | P13/P14 «Документы»: что подтверждает и сколько ждёт | какие деньги ждут этот документ | договоры есть, связи с деньгами нет | 2 |
| 10 | P22 «Реклама» | расход по ISRC и месяцу, процент возмещения | импорт рекламы в книгу | 2 |
| 11 | P34/P35 «Срезы» | входящий остаток и граница cutover | нет | 2 |
| 12 | P17 «Лейблы»: алиасы строк Believe | к какому лейблу относится строка отчёта | нет | 2 |
| 13 | отметка MC на строке сплита (D-216) | кто не несёт рекламу и вычеты пула | роль `mc` есть, правила нет | 2 |
| 14 | P21 «Сигналы», ведомость | что сломалось в данных; выгрузка к оплате | частично дайджесты сплитов | 2 |
| 15 | P32 «Паблишинг v2» и сплит песни | файлы B17, связи, условия, сплит песни | нет | 3 |
| 16 | P36/P37 «Саблейблы», отчёт | условия саблейбла | нет | 3 |

Не переносятся, у zero-erp есть свои: каталог треков и релизов (P5, P7, P8), редактор сплитов (P15, P28), реестр
участников (P11), загрузка отчётов (P19), вход, организации, пользователи (P23–P27). Редактору сплитов zero-erp
понадобятся процент до 6 знаков и документ строки.

## 8. PLAN-00…PLAN-10: что берём и что закрываем

Планы лежат в `docs/architecture/artist-earnings/plans/`. Их кода в `apps/backend/src` нет (вывод: папки `earnings`
нет, прогон расчёта есть только моделями `schema.prisma:1806-1850`). Разбор сделан по разделам «Ожидаемый
результат» и «Out of Scope» каждого плана.

| План | Суть (строки) | Берём | Закрываем |
|---|---|---|---|
| PLAN-00 общие контракты (`plan-00…:23-31`) | денежные типы, ключи идемпотентности, манифест группы | ключ идемпотентности для будущих команд записи | денежные типы и округления: у ядра свои (пико, 12 знаков); манифест группы проводок |
| PLAN-01 правила начисления (`plan-01…:20-26`) | политика лейбла, версии правил, резолвер | ничего | целиком: правила ядра — слои, сплиты, участия, документы |
| PLAN-02 ядро начислений (`plan-02…:21-28`) | прогон с замороженными строками ревизии, доли и неразрешённый остаток | «одна опубликованная ревизия на лейбл и месяц» — она уже есть как индекс публикации | прогоны и их статусы: начисления не хранятся (D-012) |
| PLAN-03 каталог, импринты (`plan-03…:20-28`) | импринт и алиас; никнейм книги; перенос локального сплита | алиас имени лейбла = `LabelAlias` (I-031); отчёт несопоставленных имён | перенос сплита «без переписывания истории»: он не даёт перенести историю ERP (§6.3, риск 1) |
| PLAN-04 особые калькуляторы (`plan-04…:20-27`) | доля импринта, дополнительная доля, выкуп | ничего | целиком: участия (D-126), вычеты, «100 % лейбл» |
| PLAN-05 источник SoundOn (`plan-05…:20-27`) | снимок ревизии, карта токенов, фиксированные доли | позже, как новый порт единиц | не закрывается, откладывается: вне задания |
| PLAN-06 проводка в книгу (`plan-06…:24-33`) | первое начисление и дельты исправлений в `FinancialEntry` | ничего | целиком (I-116) |
| PLAN-07 выписки и внешний API (`plan-07…:21-27`) | неизменяемая выписка проведённой группы; привязка внешнего аккаунта; событие без сумм | привязку аккаунта к участнику; правило «событие без сумм»; выключенный по умолчанию внешний вход; чтение только своего участника | выписку как копию проводок: выписка = пересчёт; неизменен только снимок выплаты |
| PLAN-08 взаиморасчёты (`plan-08…:22-31`) | условие, факт, гашение, сумма к оплате из книги | ничего | целиком: гашение — `recoup.ts`, сумма к оплате — формула ядра (I-064) |
| PLAN-09 выплаты (`plan-09…:21-30`) | выплата с ключом, завершение, сторно, блокировка баланса | ключ идемпотентности; переходы «создана → завершена / отменена / аннулирована»; чтение остатка под блокировкой | проводку выплаты в книгу |
| PLAN-10 cutover (`plan-10…:22-31`) | сухой прогон, цель = старая книга + признанный долг, одна дельта, подпись | сухой прогон без записи; снимок и отпечаток старой книги; одна дельта на позицию, нулевая не пишется; остановка импорта листа до включения; подпись после всех участников; повтор среза возвращает прежний результат | место записи дельты: не `FinancialEntry`, а `adjustment` в `EarningsOperation`, отнесённая к срезу (D-203) |

Единица дельты у PLAN-10 — участник лейбла. У ядра — позиция «ник × книга». Это совпадает: участник = ник,
лейбл = книга.

## 9. Производительность

### 9.1 Что измерено в ERP

| Что | Число | Источник |
|---|---|---|
| строк Believe, единиц, файлов | 79 464 937; 749 555; 48 | I-030, пересчёт аудита |
| полный расчёт на всех единицах | 7–11 с на вызов | D-161 (`docs/97_принятые_решения.md:2215`) |
| агрегация единиц по сырым строкам | 1,7 с на сервере ClickHouse, 2,65 с с передачей | D-122 (`:1639`) |
| то же через проекцию | 0,14 с | D-122 |
| раскладка 721 975 единиц в JS | 2,8–3,0 с | D-122 |
| справочники PostgreSQL | около 0,15 с | D-122 |
| баланс по досягаемости | 0,46–0,55 с | D-164 (`:2253`) |
| трек | 0,21 с | D-164 |
| очередь C за период | 4,0 с | D-164 |

### 9.2 Что будет в zero-erp (выводы)

- Объём того же порядка, если загружены те же файлы (вывод). Число единиц на лейбл — то же.
- Проекции единиц нет. Каждое чтение единиц лейбла агрегирует сырые строки: 2–3 с (вывод из 1,7–2,65 с ERP без
  проекции).
- Ключ сортировки начинается с месяца и лейбла (`migrate-clickhouse-believe-v2.ts:249`). Отбор по лейблу индекс
  использует, отбор по списку ISRC — нет. Поэтому баланс ника и трек не станут быстрее полной агрегации лейбла:
  2–3 с вместо 0,2–0,5 с в ERP (вывод).
- Справочники через Prisma: десятки тысяч версий сплитов и строк. Оценка 0,3–1 с (вывод; у ERP 0,15 с на прямом SQL).
- Очередь C и сверка — полный расчёт книги лейбла: 6–12 с (вывод: агрегация + раскладка + справочники).
- Раскладка синхронная. 750 тысяч единиц — около 3 с без возврата в цикл событий. В zero-erp тот же процесс
  обслуживает весь API. Сервис обязан считать циклом `prepare` → `unitResult` → `finish` (I-002) и отдавать цикл
  событий каждые 50 000 единиц, как обёртка ERP (`src/facade/calculation.ts:221-222`).
- Память: сотни тысяч объектов единиц. Два полных расчёта разом удваивают расход. Сервис держит по одному полному
  расчёту на лейбл одновременно (внутрипроцессная очередь).

### 9.3 Где позже может стоять кэш, не храня начислений

Правило: кэшируется вход или весь расчёт как производная величина с ключом по отпечатку входа. Начисление,
баланс и «к выплате» в таблицы не пишутся. Выплата всегда считает заново, мимо кэшей.

| Место | Что кэшируется | Ключ и сброс |
|---|---|---|
| ClickHouse | проекция единиц на `believe_backstage`, как `units_by_label` ERP (D-122, D-124) | часть данных, сбрасывать не надо; это DDL домена `imports` zero-erp |
| Redis или память процесса | агрегированные единицы опубликованного задания | `import_job_id` + `loadGeneration`; опубликованное задание неизменно |
| память процесса | `CalculationInput` справочников компании | отпечаток: счётчик версий, который поднимает каждая запись в сплиты, участия, документы, операции |
| память процесса, секунды | весь `Calculation` книги лейбла для пачки запросов одного экрана | (лейбл, отпечаток входа); не переживает запись |

В фазе 2 кэшей нет.

## 10. Чек-лист фазы 2

Порядок — по §14.3. Каждый пункт называет файлы. Имена таблиц добавки — из `schema_delta.prisma`.

### 10.0 До первой команды

1. Рабочее дерево zero-erp чистое, ветка `feature/royalty-engine` от `dev`. Иначе стоп.
2. Прочитать правила `.cursor/rules/*.mdc` из §14.3.
3. Безопасность базы (I-121), строже §14.2:
   - `DATABASE_URL` задаётся в командной строке каждой команды, которой нужна база;
   - разрешён только хост `127.0.0.1` или `localhost`, порт **5432**, база `zero_sandbox` или `zero_test_*`;
   - порты `15432`, `15433`, `15532`, `25432`, `25433`, `25434` на `127.0.0.1` — туннели в prod и другие стенды
     (`apps/backend/scripts/guard-database-url.sh:45`, `apps/backend/src/test-harness/int-urls.ts:16`). Запрещены;
   - без `DATABASE_URL` Prisma сама читает `.env` рядом со схемой. Поэтому переменная задаётся всегда, даже для
     `prisma generate` (значение-заглушка `postgresql://x@127.0.0.1:5432/zero_sandbox`);
   - не запускать `pnpm --filter @zero-erp/backend test:int` и `test:int:required`: скрипт делает `prisma db push`
     (`apps/backend/scripts/run-int-tests.sh:49`);
   - не запускать приложение: `ConfigModule` грузит `.env` (`apps/backend/src/app.module.ts:64-83`), а
     `PermissionsService` при старте пишет права в базу (`apps/backend/src/permissions/permissions.service.ts:106-131`);
   - ClickHouse: только `127.0.0.1`, база `zero_sandbox`; `CLICKHOUSE_HOST`, `CLICKHOUSE_DATABASE` — в командной
     строке.
4. `pnpm install` нужен дважды: в начале (нужны `node_modules`) и после добавления пакета. Сеть — только реестр npm.

### 10.1 Пакет ядра (§14.3.1)

Создать `packages/royalty-engine/` по §1.2. Затем:
- `src/` — копия ядра из ERP по `engine_contract.md` §1 и §6, плюс `normalizeIsrc`, `normalizeUpc`,
  `parseBelieveFileName` (I-112);
- тесты: `layers/*` с `exactness`, `recoup` — сменой путей; `golden`, `scope`, `position` — записями входа и ответа
  (I-009). Имена `*.spec.ts`. Фикстуры синтетические;
- `src/manifest.spec.ts` сверяет sha256 дерева `src` с `ENGINE_MANIFEST.json`;
- правки вокруг: `apps/backend/package.json`, `pnpm-lock.yaml`, `Dockerfile.backend`, `knip.json` (§1.2).

Проверка: `pnpm --filter @zero-erp/royalty-engine build && pnpm --filter @zero-erp/royalty-engine test && pnpm --filter @zero-erp/royalty-engine typecheck && pnpm --filter @zero-erp/royalty-engine lint`.

### 10.2 Добавка схемы (§14.3.2)

- `apps/backend/prisma/schema.prisma`: модели добавки в новой секции `// ── Domain: Earnings ──`
  (`domain-boundaries.mdc:9-12`); у каждой `id`, `createdAt`, `updatedAt`, `@@map("snake_case")`, индекс по `labelId`
  (`.cursor/rules/prisma.mdc`).
- `apps/backend/prisma/migrations/<timestamp>_royalty_engine/migration.sql` — из `prisma migrate diff` от старой
  схемы к новой; применять только к `zero_sandbox` через `psql`.
- `sharePercent` → `Decimal(9, 6)` (`schema.prisma:1414`).
- Схемы Zod со `sharePercent` не менять: `packages/shared/src/schemas/split.schema.ts:68` ограничивает ввод двумя
  знаками. Ослабить его — отдельное решение вместе с редактором сплитов.

Три гейта, которые добавка заденет:

| Гейт | Что требует | Что сделать |
|---|---|---|
| `apps/backend/src/participants/living-participant-fk.spec.ts:8-16` | каждая связь Prisma с `Participant` названа в `LIVING_PARTICIPANT_FK_COLUMNS` или `…_EXCLUSIONS` | колонки ников в таблицах модуля — скаляры без связи Prisma с `Participant`, либо строка в `…_EXCLUSIONS` с причиной (I-118). В `…_COLUMNS` вносить нельзя: тест требует триггер в уже применённой миграции (`:31-34`) |
| `scripts/dev/verify-multi-label.sh:97-138` | у модели с полем `labelId` каждый `@unique` и `@@unique` содержит `labelId` | ключи добавки включают `labelId`; исключение (например, `LabelAlias`: `companyId + aliasNorm`, I-031) — строка в `ALLOWLIST_UNIQUES` с условием и тест, который это условие держит (`multitenancy-new-modules.mdc:41`) |
| `api-contract:snapshot --check` | снапшот видит маршруты и схемы Zod `@zero-erp/shared`, но не `schema.prisma` (`scripts/api-contract/snapshot.ts:29-32`) | расширение `sharePercent` снапшот не меняет: тип поля в Zod остаётся `string`. Вопрос «ломающее ли расширение» из §14.3.2 не возникает |

`prisma generate` после правки схемы: `DATABASE_URL=<заглушка> pnpm --filter @zero-erp/backend db:generate`
(базу не трогает, разрешён `prisma-erp-migrations.mdc:33-35`). Без него `pnpm typecheck` backend не пройдёт
(`quality-gates.mdc:47`).

### 10.3 Модуль (§14.3.3)

Создать:
- `packages/shared/src/schemas/earnings.schema.ts`: `EARNINGS_C_REASONS`, `EARNINGS_GATE_REASONS`,
  `earningsPeriodQuerySchema`, `earningsWaitingQuerySchema`, `earningsWaitingReasonParamSchema`,
  `earningsTrackQuerySchema`; все поля запроса необязательные; экспорт из `packages/shared/src/index.ts`;
- `apps/backend/src/earnings/*` по §1.1;
- права по §5.2 (семь файлов и три теста);
- `apps/backend/src/app.module.ts`: импорт и строка `EarningsModule`;
- `apps/backend/src/imports/clickhouse-consumer-inventory.spec.ts`: путь читателя единиц в `PRODUCT` (I-112).

Что читатели обязаны соблюдать, чтобы гейты `verify:all` остались зелёными:

| Гейт | Правило для кода модуля |
|---|---|
| `verify-split-expectation-readers.sh:52-57` | не писать `splits: { none: … }` и `NOT EXISTS (… FROM splits … status = 'current')`. Отсутствие версии ядро находит само, по входу |
| `verify-split-expectation-writers.sh:39-41, 68` | не писать `status: 'current'` рядом с `.create(` или `.update(`. Версии читать фильтром `status: { in: ['current', 'superseded'] }` |
| `verify-multi-label.sh:141-169` | `$queryRaw` с `FROM releases` или `FROM tracks` обязан содержать `label_id`. Проще — без сырого SQL: `findMany` |
| `verify-erp-text-where-uuid.sh` | в сыром SQL по таблицам ERP не писать `= $1::uuid` |
| `rg '!user\??\.isSuperAdmin' apps/backend/src` (`permissions.mdc:79-85`) | в контроллере и сервисе нет проверок супер-админа |

### 10.4 Пакет паритета (§14.3.4)

`apps/backend/scripts/earnings-parity/`: `export.sql`, `export_erp.ts`, `compare.ts`, `README.md`, `guard.ts`.
`guard.ts` — та же проверка, что в 10.0.3: хост, порт 5432, имя базы; иначе выход с кодом 1 до первого запроса.
Папка `apps/backend/scripts` входит в обход теста-описи читателей ClickHouse
(`clickhouse-consumer-inventory.spec.ts:43`): скрипт с `FROM believe_backstage` вносится в `PRODUCT` или
`ALLOWED_NON_READERS`. Образ копирует `apps/backend/scripts` целиком (`Dockerfile.backend:83`): в папке не должно
быть данных и выгрузок.

### 10.5 Приёмка на песочнице (§14.3.5)

- В ERP: `packages/backend/scripts/zero-sandbox/accept-module.ts`. В zero-erp: `apps/backend/scripts/earnings-parity/dump-engine.ts`.
- `dump-engine.ts` создаёт `PrismaClient` и клиент ClickHouse из переменных командной строки, собирает читатели
  и сервис `earnings` без Nest, пишет в файл вне репозитория `resultOf(calc)`, сверку и балансы всех ников.
- `accept-module.ts` запускает его с `DATABASE_URL=postgresql://…@127.0.0.1:5432/zero_sandbox`, считает то же в ERP,
  сравнивает байт в байт. Допуск 0.
- До запуска: миграция добавки применена к `zero_sandbox` через `psql`; в ClickHouse `zero_sandbox` есть таблицы
  формата zero-erp (§2.4); перенос создал `ParticipantLabel` для каждой пары (ник, лейбл), где у ника есть деньги
  или операции (§3.2). Сейчас это не сделано: `transfer.ts` таблицу не пишет, в `zero_sandbox` в `participant_labels`
  0 строк при 3 105 парах (ник, лейбл) со строками сплитов (пересчёт аудита I-114, 2026-11-25). Без этого шага
  правило §3.2 ответит 404 на каждый ник.

### 10.6 Тесты модуля и база

- `pnpm test` живой базы не требует. В CI её нет (`.github/workflows/verify.yml` без сервисов). Тесты backend — файлы
  `src/**/*.spec.ts` и `test/**/*.spec.ts`; `*.int.spec.ts` исключены (`apps/backend/vitest.config.ts:14-15`).
- Поэтому тесты модуля — юнит-тесты на `makeDatabaseHubMock` (`apps/backend/src/test-utils/database-hub.mock.ts`)
  и e2e на `Test.createTestingModule` с подменой сервиса (образец `test/support.rbac.e2e.spec.ts`).
- Интеграционных тестов `*.int.spec.ts` модуль не добавляет: их запуск идёт через `prisma db push`.
- Обязательный набор:

| Тест | Что держит |
|---|---|
| `earnings-flag.spec.ts` | флаг выключен → каждый маршрут 404, ни одного обращения к `db` |
| `test/earnings.rbac.e2e.spec.ts` | без `earnings.view` 403; с ним 200; без `X-Label-Id` 403 |
| `earnings-isolation.spec.ts` | книга B не видна из A; ник без `ParticipantLabel` → 404; чужая компания → 404 |
| `readers/*.spec.ts` | каждое поле входа: строка Prisma → строка `CalculationInput` (по `adapter_map.csv`) |
| `readers/input-checks.spec.ts` | каждое правило `data_rules.md`: отказ или счётчик |
| `readers/believe-units.reader.spec.ts` | нормализация до склейки; порядок; сумма текстом; сверка заданий с PostgreSQL |
| `earnings-scope.spec.ts` | расчёт по области (ISRC, досягаемость) = полный расчёт, ограниченный областью |
| `earnings-read-only.spec.ts` | в исходниках модуля нет `.create(`, `.update(`, `.upsert(`, `.delete(`, `$executeRaw` |
| `earnings-constants.spec.ts` | списки причин в `shared` = списки ядра |
| `earnings-money-format.spec.ts` | суммы в ответе — строки; нет `Number(`, `toFixed`, `roundMoney` в модуле |

В тестах запрещены `any`, `@ts-ignore`, `.skip` (`quality-gates.mdc:62`).

### 10.7 Шесть гейтов: что каждому нужно от нового модуля

| Гейт | Что проверяет | Что сделать |
|---|---|---|
| `pnpm typecheck` | `tsc` по коду и по спекам каждого пакета | `tsconfig.spec.json` в пакете ядра; `db:generate` после правки схемы; `NODE_OPTIONS=--max-old-space-size=4096` при нехватке памяти (`verify.yml:31-34`) |
| `pnpm test` | vitest всех пакетов, после `^build` | юнит-тесты без базы; правки `clickhouse-consumer-inventory.spec.ts`, `seed.ts` (для `seed-vs-shared.spec.ts`) |
| `pnpm verify:all` | все `scripts/dev/verify-*.sh`; нужен `rg` | правила таблиц 10.2 и 10.3 |
| `pnpm lint` | `eslint src/` в каждом пакете | скрипт `lint` в пакете ядра; ошибок `js.recommended` и `tseslint.recommended` в коде ядра быть не должно (вывод из чтения конфигурации, `engine_contract.md` §5.1) |
| `pnpm registry:snapshot -- --check` | реестр UI кабинета (`scripts/ui-registry/snapshot.ts`) | ничего: модуль входы реестра не трогает. `--publish` не запускать: каждый запуск поднимает `registryVersion` (`quality-gates.mdc:19`) |
| `pnpm api-contract:snapshot -- --check` | маршруты из текста контроллеров и поля схем Zod `shared` | один раз `pnpm api-contract:snapshot -- --publish` после готовности маршрутов и схем; изменения только добавочные: 4 маршрута и поля новых схем. `--allow-breaking` не нужен. Декораторы маршрутов писать со строковым литералом в одинарных кавычках: парсер читает только такие (`api-contract.ts:129`) |

### 10.8 Все места регистрации одним списком

1. `packages/royalty-engine/**` (новый).
2. `apps/backend/package.json` — зависимость.
3. `pnpm-lock.yaml`.
4. `Dockerfile.backend`.
5. `knip.json`.
6. `apps/backend/prisma/schema.prisma` + файл миграции.
7. `scripts/dev/verify-multi-label.sh` — только если в добавке есть уникальный ключ без `labelId`.
8. `apps/backend/src/participants/living-participant-fk.ts` — только если в добавке есть связь Prisma с `Participant`.
9. `packages/shared/src/schemas/earnings.schema.ts` + `packages/shared/src/index.ts`.
10. `packages/shared/src/permissions/index.ts` + `index.spec.ts`.
11. `apps/backend/prisma/seed.ts`.
12. `apps/backend/src/common/casl/casl-ability.factory.ts` + `.spec.ts`.
13. `apps/frontend/src/locales/en/common.json`, `ru/common.json`, `features/settings/access/access-settings-page.tsx`.
14. `apps/backend/src/earnings/**` (новый) + `apps/backend/test/earnings.rbac.e2e.spec.ts`.
15. `apps/backend/src/app.module.ts`.
16. `apps/backend/src/imports/clickhouse-consumer-inventory.spec.ts`.
17. `apps/backend/scripts/earnings-parity/**` (новый).
18. `apps/backend/api-contract.snapshot.json` — публикуется один раз.

Правки существующих тестов: пункты 10, 12, 16. Причины — в I-112 и I-115. Других существующих тестов фаза 2
не меняет; если пришлось — запись в журнале (§14.4).

## 11. Риски

| Риск | Чем закрыт |
|---|---|
| туннель в prod на `127.0.0.1` | проверка порта и имени базы (10.0.3, I-121) |
| права пишутся в общую базу при старте приложения; dev и prod на одной базе с разным кодом удаляют ключи друг друга (`permissions.service.ts:116-125`) | фаза 2 приложение не запускает; для выката ветки на dev-сервер — вопрос 3 |
| трек без истории сплитов: месяцы до первой версии уходят в `no_split` | счётчик в пакете паритета; ветка «перенос истории» (§6.3) |
| два аккаунта Believe на лейбл | счётчик в пакете паритета (I-030) |
| ISRC в двух лейблах с разными сплитами | отказ адаптера (I-065) |
| слияние участников не переписывает таблицы модуля | чтение по `mergedIntoId`; до первой записи через модуль — включить таблицы в слияние (I-118) |
| полный расчёт занимает цикл событий API | отдача цикла каждые 50 000 единиц; один расчёт на лейбл (§9.2) |
| скорость без проекции: 2–3 с на любой вызов | проекция в ClickHouse позже (§9.3) |
| копия ядра разошлась с ERP | манифест и тест хэша (I-013) |
| линт и сборка ядра на TypeScript 5.9 не проверены запуском | первая команда 10.1 |

## 12. Вопросы владельцу

1. **Буква §12.2.** Ответ по умолчанию говорит: «`FinancialEntry` только для операций». Разбор показал: операции ядра
   в неё не ложатся (I-040), а запись туда меняет экран финансов (I-116). Решение этапа: операции живут
   в `EarningsOperation`, в `FinancialEntry` модуль не пишет никогда. Подтвердить.
2. **Кому дать `earnings.view` по умолчанию.** Решение: `owner`, `admin`, `label_manager`, `finance_manager`. Это
   повторяет D-171 (менеджер видит деньги своего лейбла). Альтернатива — только `owner` и `admin`.
3. **Выкат ветки на dev-сервер.** Он работает на базе prod. Новый ключ прав и миграция добавки попадут в общую базу.
   Фаза 2 этого не делает. Кто и когда разрешает первый выкат?
4. **Трек открыт менеджеру лейбла.** В ERP раскладка трека менеджеру закрыта, здесь открыта в пределах книги
   его лейбла (I-114). Подтвердить.
5. **История сплитов.** Если на настоящих данных у многих треков первая версия начинается позже первых денег
   (§6.3), нужен перенос истории ERP в обход API сплитов zero-erp. Это решает ветку плана, не фазу 2.
