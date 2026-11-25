# Вариант Г. Этап 1: опись всего, что зависит от прогонов начислений zero-erp

Дата: 2026-11-25. Ветка `feature/royalty-engine-main` = локальная `main` `fc70a980`. Код только читался.
Все пути — от корня zero-erp, строки — на `fc70a980`. Здесь только счётчики. Имён и сумм по людям нет.

Пометки: **[код]** — вывод из кода ветки; **[дамп]** — вывод из локальной копии prod `parity_work_2026_11_25`
(только чтение, 2026-11-25). К настоящему prod не подключались. Значения флагов на prod не читались: файлы `.env*`
zero-erp закрыты правилом §9.

Журнал решений этапа: I-200…I-204.
Этап 6 (выключатель) дописал §1.6, колонку в §2 и пометки в §2.2 и §7; журнал I-245…I-253.

## 0. Коротко

- Прогон создаётся только по HTTP: семь пишущих маршрутов `/earnings/*`, один `/finance/earnings/post`. Крона нет.
  Экрана запуска во фронте нет. Очередь одна: `earnings-run`.
- Выключатель встаёт в четыре места: методы `EarningsService`, начало `EarningsProcessor.process`, два места рядом
  с существующим `assertEarningsPostingEnabled`. Маршруты и модуль остаются: снапшот контракта API не меняется.
- В копии prod прогонов 8, проведённых 0. Групп начислений, выписок, запусков расчётов, выплат — 0 **[дамп]**.
  Выключение не отнимает у книги ничего.
- Два живых следствия уже есть сегодня и остаются: шесть лейбло-месяцев с живым прогоном блокируют замену отчёта
  Believe (`earnings_exist`); непроведённые прогоны блокируют слияние участников (`unposted_earning_run`).
- Их читатель строк Believe идёт через Cube по HTTP. Нашему ядру хватает их группировки, но Cube локально нет, и он
  добавляет лишнее измерение. Рекомендация: новый метод в `BelieveClickhouseRepository` с тем же фильтром публикации.
- Гейтов на `main` семь, не шесть. Седьмой (`db:verify-migrations`) локально запустить нельзя: он делает
  `prisma migrate deploy`, это запрещено §9.

## 1. Пишущая сторона: что создаёт, пересчитывает, проводит, заменяет и исправляет прогон

### 1.1 Маршруты

Контроллер `apps/backend/src/earnings/earnings.controller.ts:26-29`: `JwtAuthGuard`, `LabelContextGuard`,
`PoliciesGuard`, `@TenantScoped()`, префикс `earnings`.

| № | Маршрут | Контроллер | Метод сервиса (`earnings.service.ts`) | Что пишет | Право (CASL) |
|---|---|---|---|---|---|
| W1 | `POST /earnings/runs` | `:32-40` | `start` `:96-126` | `earning_runs` (`:515-529`), задание в очередь (`:124`) | `manage EarningRun` |
| W2 | `POST /earnings/runs/corrections` | `:42-50` | `createCorrection` `:128-169` | прогон-исправление (`:149-165`), задание (`:167`) | `manage EarningRun` |
| W3 | `POST /earnings/runs/:id/replace` | `:110-119` | `replace` `:171-187`, `supersede` `:532-588` | старый прогон `superseded` (`:555-563`), новый `draft` (`:570-587`), задание | `manage EarningRun` |
| W4 | `POST /earnings/runs/:id/post` | `:94-102` | `post` `:235-261`, `postCorrection` `:263-364` | группы и проводки начислений, строки книги; для исправления — `earning_run_currency_closes` (`:314`) | `manage EarningRun` |
| W5 | `POST /earnings/runs/:id/reconcile-settlement` | `:84-92` | `reconcileSettlement` `:366-369` → `reconcile-settlement.service.ts:62-111` | выписки (`:175`), запуск расчётов (`:90`) | `manage EarningRun` |
| W6 | `POST /earnings/months/open` | `:52-60` | `openMonth` `:196-213` | `earnings_month_openings`: снимает замок проведённого месяца | `manage EarningRun` |
| W7 | `POST /earnings/runs/:id/reference-classification` | `:62-70` | `attachReferenceClassification` `:216-224` | JSON сверки в строке прогона | `manage EarningRun` |
| W8 | `POST /finance/earnings/post` | `finance/finance.controller.ts:68-79` | `EarningsPostingService.post` `finance/earnings-posting.service.ts:300-309` | проводка готового пакета мимо `EarningsService` | `create EarningsAccrualGroup` |

Читающие маршруты того же контроллера: `GET /earnings/runs/:id` (`:72-76`), `/projection` (`:78-82`),
`/unresolved` (`:104-108`); `GET /finance/earnings/groups/:earningRunId/:currency`
(`finance/finance.controller.ts:81-92`). Они ничего не пишут и остаются.

Рядом в папке `earnings` живёт SoundOn (`earnings/soundon/soundon-snapshot.controller.ts:22`, четыре маршрута
`/earnings/soundon/*`). Он не читает и не пишет `earning_runs` **[код: поиск по `earnings/soundon/*.ts`]**.
В список выключения не входит.

### 1.2 Очередь и воркер

- Очередь `earnings-run`: имя `earnings/earnings.constants.ts:2`, регистрация `earnings/earnings.module.ts:48`.
- Постановка задания — только `EarningsService.enqueue` (`earnings.service.ts:623-631`). Его зовут W1, W2, W3.
- Воркер `EarningsProcessor` (`earnings/earnings.processor.ts:9-33`). В провайдеры попадает только на узле
  sync-worker (`earnings.module.ts:34`, `:60`).
- Работа: `EarningsRunExecutor.execute` (`earnings/earnings-run.executor.ts:109-121`): заморозка строк, опознание,
  снимок сплитов, раскладка, проверка.
- **Автопроводка**: после `validated` (`earnings-run.executor.ts:1070`) метод `autopost` (`:1077-1097`) зовёт
  `EarningsService.post` от имени автора прогона. Работает только при `FINANCE_BOOK_AUTOPOST_ENABLED=true` и
  `EARNINGS_POSTING_ENABLED=true` (`:1078`).
- Реестры, где очередь прибита: `sync-worker/sync-family.registry.ts:180-186` (семейство `earnings`, проверка
  `queue-consumer`), `tenancy/access-point-queues.ts:16`, `sync-worker/topology/sync-topology.manifest.ts:22`.
- Крона, планировщика и `upsertJobScheduler` в `earnings`, `earning-rules`, `finance-book`, `statements`,
  `settlement`, `payouts`, `cutover` нет **[код: поиск]**. Автоимпорт отчётов Believe прогон не запускает: он только
  спрашивает, есть ли прогон (§2, R10).

### 1.3 Флаги

| Флаг | Где читается | Что закрывает |
|---|---|---|
| `EARNINGS_POSTING_ENABLED` | `finance/earnings-posting.service.ts:81-89`; вызовы `earnings.service.ts:236`, `finance/finance.controller.ts:77` | проводку W4, W8; иначе `403 posting_disabled` |
| `FINANCE_BOOK_AUTOPOST_ENABLED` | `earnings/earnings-run.executor.ts:1078` | автопроводку |
| `SETTLEMENT_POSTING_ENABLED` | `settlement/settlement.service.ts:139-147` | подтверждение фактов и гашение |
| `PAYOUTS_ENABLED` | `payouts/payout-rules.ts:11-13`, `payouts/payout.service.ts:77` | запись выплат |
| `EARNINGS_CUTOVER_ENABLED` | `cutover/cutover-rules.ts:34-36`, `cutover/amount-due.ts:28`, `finance/position-snapshot.ts:73,159,191` | источник суммы к оплате |
| `SYNC_WORKER_OWNER` и семейство `earnings` | `earnings/earnings.module.ts:34`, `common/sync-worker-owner.ts` | регистрацию воркера |

Соглашение о флагах на `main` **[код]**: чистая функция `xEnabled(env = process.env)`, истина только при литерале
`'true'`; рядом `assertX()` с `HttpException({ code }, 403)`. Центральной схемы переменных нет:
`ConfigModule.forRoot` без валидации (`app.module.ts:95-98`). Флаг читается из `process.env` напрямую, потому что
модули решают состав провайдеров при декорировании класса (`common/sync-worker-owner.ts:22-24`).

### 1.4 Права и экраны

- Ключи: `finance.earnings.view`, `finance.earnings.manage`, `finance.earnings.post`
  (`packages/shared/src/permissions/index.ts:13-15`; роль финансового менеджера `:160-162`; копия в
  `apps/backend/prisma/seed.ts:34-36`, `:179-181`).
- CASL: `common/casl/casl-ability.factory.ts:241-246` (`view` → `read EarningRun`), `:247` (`post` →
  `create EarningsAccrualGroup`), `:262-267` (`manage` → `manage EarningRun`); суперадмин `:535`, `:543`, `:668`, `:676`.
- Фронт: один экран сверки прогона, только чтение: маршрут `apps/frontend/src/App.tsx:258-262`
  (`finances/runs/:id`, право `finance.earnings.view`), запрос `GET /api/earnings/runs/:id`
  (`features/earnings/earning-run-compare-page.tsx:41`). Ссылки на этот маршрут в интерфейсе нет **[код: поиск]**.
- Фронт: приём месяца книги: `features/finances/finances-page.tsx:151` (право `finance.earnings.post`),
  `features/finances/finance-api.ts:210`, `finance-accept-month-modal.tsx:29`.
- Матрица прав: `features/settings/access/access-settings-page.tsx:77`, `:114-115`.
- Экрана, который запускает, заменяет или проводит прогон, во фронте нет **[код: поиск по `apps/frontend/src`]**.
  Прогоны запускают запросом к API.

### 1.5 Куда ставить выключатель (умолчание §11.1: код не удаляется)

Одна чистая функция `royaltyEngineEnabled(env = process.env)` и `assertEarningRunsAllowed()` в файле без зависимостей
Nest (предложение: `apps/backend/src/royalty/royalty-flag.ts`). При выключенном флаге функция возвращает `false`, и
ни одна ветка `main` не меняется.

| Что выключаем | Место | Почему здесь |
|---|---|---|
| W1, W2, W3, W5, W6, W7 | первая строка методов `EarningsService`: `start` `:96`, `createCorrection` `:128`, `replace` `:171`, `reconcileSettlement` `:366`, `openMonth` `:196`, `attachReferenceClassification` `:216` | метод сервиса закрывает и HTTP, и внутренние вызовы; контроллер и его декораторы не трогаются |
| W4 и автопроводка | `EarningsService.post` `:236`, рядом с `assertEarningsPostingEnabled()` | автопроводка идёт через этот же метод (`earnings-run.executor.ts:1092`); её отказ уже ловится и пишется в лог (`:1094-1096`) |
| W8 | `finance/finance.controller.ts:77`, рядом с `assertEarningsPostingEnabled()` | единственный вход мимо `EarningsService` |
| очередь | `EarningsProcessor.process`, после `handleTopologyProbe` (`earnings.processor.ts:18-19`), до `execute` (`:23`): при включённом флаге — запись в лог и выход | воркер остаётся зарегистрированным. Снять его из провайдеров (`earnings.module.ts:60`) нельзя без последствий: семейство `earnings` объявляет проверку `queue-consumer` (`sync-family.registry.ts:184`) |

Чего этим не трогаем:
- Набор маршрутов: `api-contract.snapshot.json` не меняется (маршруты читаются из исходников,
  `scripts/api-contract/snapshot.ts:22-27`).
- `EarningsModule` в `app.module.ts:143`, `finance-book.module.ts:9`, `believe/believe.module.ts:144`.
- `POST /finance/book/months/:periodMonth/accept`: это приём строк книги, включая ручные. Без групп начислений он
  не зовёт расчёты (`finance-book.service.ts:157-159`). Он потребитель (§2, R3), не создатель прогона.
- `EarningsService.settleAccepted` (`:372-379`): его зовёт только приём месяца, и только для принятых групп.
- Маршруты правил и политик (`earning-rules/earning-rules.controller.ts`): они прогон не создают. Запись правила
  двигает границу публикации, от неё прогон становится устаревшим. Ядро эти правила не читает (§11.5).

Код отказа — на усмотрение этапа 6. Существующий образец: `403` с `{ code: 'posting_disabled' }`.

### 1.6 Выключатель как сделан (этап 6, 2026-11-25)

Строки — на ветке `feature/royalty-engine-main` после этапа 6. Журнал: I-245…I-253.

Помощник: `apps/backend/src/royalty/earning-runs-switch.ts` — `earningRunsSwitchedOff()` и
`assertEarningRunsAllowed()`. Флаг читает только `royalty/royalty-flag.ts`. Отказ: `409` с
`{ code: 'royalty_engine_owns_accruals' }`. При выключенном флаге ни одна ветка `main` не меняется.

| Что закрыто | Место на ветке | Ответ при включённом флаге |
|---|---|---|
| W1 `start` | `earnings/earnings.service.ts:102` | 409 |
| W2 `createCorrection` | `:139` | 409 |
| W3 `replace` | `:184` | 409 |
| W6 `openMonth` | `:205` | 409 |
| W7 `attachReferenceClassification` | `:226` | 409 |
| W4 `post` и автопроводка | `:246`, перед `assertEarningsPostingEnabled()` | 409; автопроводка пишет `autopost_failed` |
| W5 `reconcileSettlement` | `:378` | 409 |
| обход: приём месяца → `settleAccepted` | `:400` (`settlePosted`) | `outcome: 'failed'` с кодом, сверка не вызвана |
| обход: приём месяца с группой начислений | `finance-book/finance-book.service.ts:130-132` | 409 до первой записи |
| W8 `POST /finance/earnings/post` | `finance/finance.controller.ts:78` | 409 |
| очередь `earnings-run` | `earnings/earnings.processor.ts:22-27`, после пробы топологии | лог `earning_run_skipped`, задание завершено, прогон не исполнен и не изменён |

Не закрыто намеренно: все чтения; `POST /settlement/runs` и факты расчётов (R7); правила и политики начислений;
`/earnings/soundon/*`. Маршруты, модуль, реестры очередей и снапшот контракта API не менялись.

## 2. Потребители вне пишущей стороны

Колонка «С выключенными прогонами» добавлена этапом 6 (2026-11-25): поведение при `ROYALTY_ENGINE_ENABLED=true`,
проверено чтением кода ветки с выключателем (§1.6). Потребители на наше число не переведены. Файлы потребителей
этап 6 не менял, кроме приёма месяца (R3). «Существующие строки» в копии prod — восемь прогонов; групп, выписок,
ревизий и расчётов 0 **[дамп]**.

Что читается: `earning_runs` (R), `earning_allocations` (A), `earning_source_lines` (L), снимки сплитов (S),
группы и проводки начислений (G), ревизии `exact_earning_revisions` (E), выписки (St).

| № | Потребитель | Где | Что читает | Что делает без прогона | С выключенными прогонами (этап 6, код ветки) | Каким заданием переводится |
|---|---|---|---|---|---|---|
| R1 | Проекция прогона | `earnings/earning-run-projection.ts:482` (`loadProjectionAllocations`), вызовы `earnings.service.ts:226-232`, `settlement/settlement-pending.ts:47-49`, `settlement/settlement-report.service.ts:281-292`, `finance/earnings-posting.service.ts:503` | A, L | нечего проецировать: `404 run_not_found` | работает на существующих строках: `GET /earnings/runs/:id/projection` открыт (ветка: `earnings.service.ts:236`); новых раскладок нет | позиции и книга на нашем числе |
| R2 | Проводка в книгу | `finance/earnings-posting.service.ts:300-309`, проверка прогона `:364-365`, `:492-503` | R, A, S, G | не вызывается; группы не появляются | отказ: оба входа отвечают 409 до сервиса проводки (ветка: `earnings.service.ts:246`, `finance/finance.controller.ts:78`); чтение группы `GET /finance/earnings/groups/…` работает | книга на нашем числе |
| R3 | Приём месяца книги | `finance-book/finance-book.service.ts:95-169`; группы `:134-142`, `:175-195`; расчёты `:157-159` | G, R | принимает только ручные строки; `runIds` пуст, расчёты не зовёт | ручной месяц принимает как раньше; месяц с группой начислений прогона — отказ 409 до первой записи (ветка: `finance-book.service.ts:130-132`); расчёты не зовёт | книга на нашем числе |
| R4 | Строки книги с раскладкой по трекам | `finance/finance-tracks.service.ts:76-78`, `:214-219`, `:257`; `finance/finance-tracks.read.ts:93-94`, `:188` | G, R, A, L | у строк нет `earningRunId`; таблица треков пуста | работает на существующих строках (только чтение); новых строк `earnings_run` нет | книга на нашем числе |
| R5 | Публикация выписок | `earnings/reconcile-settlement.service.ts:62-111`, `:113-185`; `statements/statement-projection.service.ts:79-91`, `:353`; `statements/exact-earning-revision.service.ts:42-58` | R, G, E, St | `409 month_not_posted` (`reconcile-settlement.service.ts:69`); выписок нет | отказ: `reconcileSettlement` — 409 (ветка: `earnings.service.ts:378`); через приём месяца — код в ответе без вызова сверки (`:400`). Уже опубликованные выписки читаются | выписки на нашем числе |
| R6 | Внешний API выписок | `external-api/external-api-access.service.ts:101`, `:138`, `:171-173` | St | пустые списки | работает на существующих строках; новых выписок нет | выписки на нашем числе |
| R7 | Расчёты и гашение | `settlement/settlement.service.ts:725-742` (ревизии из принятых групп), `:1362-1383` (месяц признания из прогона); `settlement/settlement-pending.ts:159-180`, `:186-228` | E, G, R | ревизий нет: гашение из начислений не идёт; открытых пар нет | работает на существующих строках: `POST /settlement/runs` и факты выключателем не закрыты (их флаг — `SETTLEMENT_POSTING_ENABLED`); новых ревизий нет — их пишет только проводка (`finance/earnings-posting.service.ts:780`) | расчёты на нашем числе |
| R8 | Отчёт «к оплате за месяц» | `settlement/settlement-report.service.ts:67`, `:163-172`, `:195`, `:281-309` | G, R, A | строки без начислений | работает на существующих строках (только чтение) | расчёты на нашем числе |
| R9 | Позиция, сумма к оплате, выплата | `finance/position-read.ts:121`, `finance/position-snapshot.ts:67`, `payouts/payout.service.ts:488-493`, `cutover/cutover.service.ts:437`, `cutover/amount-due.ts:28` | G, E через `pendingSettlementPairs` | открытых пар нет: проверка `settlement_pending` проходит; сумма к оплате считается без роялти | работает на существующих строках; новых групп и ревизий нет, роялти в сумму к оплате не добавляется | позиции и выплаты (следующее задание) |
| R10 | Замена отчёта Believe | `imports/import-lifecycle.service.ts:283-285` (`earnings_exist`), `imports/imports.service.ts:477-480`, `believe/royalty-reports/royalty-reports-finalizer.service.ts:103`, `royalty-reports-finalizer.ts:440-444`, `royalty-reports-discovery.service.ts:90`; функции `earnings/has-earning-runs.ts:10-34` | R | месяц с живым прогоном не заменяется автоматически; нужен `allowEarningsReplace` | работает как раньше: месяц с живым прогоном отвечает `earnings_exist`; снять блок заменой прогона нельзя (W3 — 409) | задание об удалении прогонов (§11.1) |
| R11 | Замок проведённого месяца | `earnings/posted-month-lock.ts:22-44`; вызовы `splits/track-split-state.service.ts:1094-1106`, `earning-rules/earning-rules.service.ts:106,144`, `earning-rules/earning-policies.service.ts:96,139` | G, `earnings_month_openings` | групп нет: замок никогда не срабатывает | работает на существующих группах; «открыть» месяц нельзя (W6 — 409): месяц с группой остаётся под замком | позиции: замок периода по нашей выплате |
| R12 | Устаревание прогона | `earnings/earning-run-staleness.ts:533` (`assessEarningRunStale`), `:781`, `:801`; вызовы `earnings.service.ts:273`, `:549`, `:639`, `finance/earnings-posting.service.ts:498-499` | R, L, S и текущие сплиты | старые прогоны показывают `stale`; заменить их нельзя (W3 выключен) | работает на существующих строках: старые прогоны показывают `stale`; замена — 409 | не переводится: уходит вместе с прогонами |
| R13 | Слияние участников | `participants/participant-merge.service.ts:179`, `:194`, `:808-831`, `:834-867`; список FK `participants/living-participant-fk.ts:31-33` | A, S, G | участник из непроведённого прогона не сливается: `unposted_earning_run` | работает как раньше: отказ `unposted_earning_run` для участников восьми прогонов | задание об удалении прогонов |
| R14 | Удаление импринта | `catalog/attribution/attribution-port.service.ts:265-269` | L | импринт со строками прогона не удаляется: `consumer_link` | работает как раньше: отказ `consumer_link` для импринта со строками прогона | задание об удалении прогонов |
| R15 | ИИ-агент: сверка среза | `ai-agent/modules/analytics/finance-slice-check.service.ts:121-131`, `:151-153` | A, L, R | сверяет только старые прогоны | работает на существующих строках | позже: модели Cube на нашем числе |
| R16 | Модели Cube | `infra/ai/cube/model/FinanceRuns.js:31-36`, `FinanceAllocations.js:47-64`, `FinanceAppliedSplits.js:41`; права `scripts/ops/cube-erp-ro-grants.sql:31-34` | R, A, L, S | замирают на восьми прогонах; ответы агента о начислениях — старые черновики | работают на существующих строках; новых нет | позже: модели Cube на нашем числе |
| R17 | Экран сверки прогона | `apps/frontend/src/features/earnings/earning-run-compare-page.tsx:41` | R (поле сверки) | показывает только старые прогоны | показывает существующие прогоны; приложить сверку нельзя (W7 — 409) | экраны (вне задания) |
| R18 | Блокировка каталога | `earnings/earning-identity-lock.ts:31-48`; вызовы в `participants`, `tracks`, `releases`, `catalog`, `believe`; гейт `scripts/dev/verify-earning-identity-lock.sh` | ничего из прогона: совещательный замок | работает как раньше | работает как раньше: от выключателя не зависит | не переводится |
| R19 | Скрипты | `apps/backend/scripts/ai-finance-eval/questions.ts:57-270`, `scripts/earnings-backtest/*.ts` | R, A, L | читают старые прогоны | читают существующие строки; `EarningsRunExecutor` скрипты не зовут (поиск) | не переводятся |
| R20 | Сдвиг начала версии сплита | `splits/track-split-state.service.ts:1007-1013`; функция `earnings/earning-run-staleness.ts:139-182` (`splitStartDependency`) | L, G, `earnings_month_openings` | групп нет: отказа `split_history_posted` нет; строки восьми старых прогонов читаются, новых не появляется | работает на существующих строках и группах; новых строк нет | позиции: замок периода по нашей выплате (вместе с R11) |
| R21 | Статус валюты прогона | `earnings/earning-run-currency.ts:36-98` (`currencyAnchorId`, `runIsFullyPosted`); вызовы `settlement/settlement-pending.ts:79`, `:107`, `settlement/settlement-report.service.ts:208`, `:312` | R, G, `earning_run_currency_closes` | закрытий валют 0 **[дамп]**; читается только вместе с R7 и R8 | работает на существующих строках; закрытия валют не пишутся (их пишет `postCorrection`, он за отказом `post`) | вместе с R7, R8 |

Чистые библиотеки без чтения базы (в таблицу не входят, от выключателя не зависят) **[код: поиск проверяющего]**:
`packages/shared/src/artist-earnings/*` (типы и расчёт пакета проводки), `packages/shared/src/schemas/earning-run.schema.ts`,
`earnings-posting.schema.ts`, поле `earningRunId` в `finance-book.schema.ts:39`, `finance-entry.schema.ts:86`,
`settlement.schema.ts:142`; `apps/backend/src/artist-earnings-contracts/ports.ts` и `fakes.ts` (порты и подделки для
тестов, в `AppModule` не регистрируются); `settlement/settlement-rules.ts:309-490`, `settlement/settlement-period.ts:42`,
`statements/statement-publication.ts:18-175` (чистые функции над уже прочитанными строками);
`splits/commercial-window.ts` (берёт только чистую `selectEffectiveSplit`); `earnings/standard-split.calculator.ts`;
`test-harness/finance-book-accept.ts` (тип для тестов); право `create EarningsAccrualGroup` на приёме месяца
(`finance-book/finance-book.controller.ts:29`); строка исключения в `scripts/dev/verify-multi-label.sh:72`.

### 2.1 Что перестаёт работать на ветке при включённом флаге

1. Новый месяц не получает прогон: нет заморозки строк, раскладки и черновых итогов по валютам.
2. Проводка начислений в книгу не идёт. Строк книги с источником `earnings_run` не появляется. Сегодня их 0 **[дамп]**.
3. Выписки не публикуются. Внешний API выписок отдаёт пусто. Сегодня выписок 0 **[дамп]**.
4. Гашение авансов из начислений не идёт. Сегодня запусков расчётов 0, бюджетов 0 **[дамп]**.
5. Сумма к оплате и позиция считаются без роялти: только ручные строки книги и срез. Сегодня выплат 0 **[дамп]**.
6. Устаревший прогон нельзя заменить, месяц нельзя «открыть», сверку прогона нельзя приложить.
7. Модели Cube и сверка агента замирают на восьми прогонах.

Что **не** меняется: импорт отчётов, каталог, сплиты, ручная книга, реклама, срез, удержания выплат, маршруты чтения.

### 2.2 Что остаётся и при выключенных прогонах

- **Замена отчёта.** Живой прогон есть у 6 лейбло-месяцев (6 прогонов `review_required`, 2 `superseded`)
  **[дамп]**. Для них автозамена отчёта отвечает `earnings_exist`. Заменить прогон, чтобы снять блок, будет нельзя.
- **Слияние участников.** Все 8 прогонов не проведены, раскладок 605 821 **[дамп]**. Участник из них не сливается.
  Правило в коде: «удалите прогоны до слияния» (`participant-merge.service.ts:833`). В очереди 103 слияния со
  статусом `pending` **[дамп]**. Из них в прогоны упирается 0: ни один проигравший участник ожидающего слияния
  не стоит в раскладках и составах прогонов (пересчёт проверяющего на `parity_2026_11_25`). Всего в восьми прогонах
  записано 2 062 участника: любое будущее слияние, где проигравший — один из них, получит отказ.
- Оба следствия снимает только удаление строк прогонов. Это отдельное задание (§11.1).
- **После этапа 6** оба следствия остаются как есть: выключатель данных не трогает. Добавляется третье: прогон,
  который стоял в очереди в момент включения флага, остаётся в своём статусе и считается живым (I-248). В копии prod
  таких нет.

## 3. Как `main` читает строки Believe

### 3.1 Таблицы ClickHouse

База по умолчанию `default_db` (`apps/backend/src/clickhouse/clickhouse.module.ts:17`,
`docker/clickhouse/init-db.sh:3`). Миграций ClickHouse в репозитории нет: таблицы создают разовые скрипты.

`believe_backstage` — строки отчётов. DDL: `apps/backend/scripts/migrate-clickhouse-believe-v2.ts:218-251`; тот же
текст в `scripts/local/royalty-autoimport-e2e.sh:129-161`.

```
reporting_month Date, label_id UUID, import_job_id UUID, sales_month Date,
platform, country_region, label_name, artist_name, release_title, track_title, upc, isrc,
release_catalog_nb, streaming_subscription_type, release_type, sales_type   -- LowCardinality(String)
quantity Int32, client_payment_currency LowCardinality(String),
unit_price, mechanical_fee, gross_revenue, net_revenue Decimal(18, 12), client_share_rate Decimal(9, 8)
ENGINE = MergeTree  PARTITION BY toYYYYMM(reporting_month)
ORDER BY (reporting_month, label_id, sales_month, platform, isrc)
```

`believe_backstage_published` — индекс публикации, одна строка на лейбл, платформу и месяц. DDL:
`apps/backend/scripts/migrate-clickhouse-believe-published.ts:20-30`.

```
label_id UUID, platform LowCardinality(String), reporting_month Date, import_job_id UUID,
published_at DateTime DEFAULT now()
ENGINE = ReplacingMergeTree(published_at)  ORDER BY (label_id, platform, reporting_month)
```

Представление `believe_backstage_artist_participation`
(`apps/backend/scripts/migrate-clickhouse-believe-artist-participation.ts:78`) нужно дашбордам. Нашему ядру не нужно.
Старт приложения проверяет наличие обеих таблиц и представления
(`imports/scripts/clickhouse-bootstrap.service.ts:19-24`, `:38`). Приложение в этом задании не запускается.

Имена таблиц — константы `imports/loaders/believe-clickhouse.tables.ts:4-6`.

### 3.2 Публикация

- Опубликованный импорт в PostgreSQL: `status = 'loaded'` и `verified_at IS NOT NULL`
  (`imports/import-lifecycle.service.ts:20-23`).
- Публикация пишет строку индекса ClickHouse (`import-lifecycle.service.ts:317`, `:375`, `:598`;
  `believe-clickhouse.repository.ts:289-309`). Замена переводит старый импорт в `replaced` (`:291`).
- Проверка для прогона: `ImportLifecycleService.isPublicationComplete` (`:417-435`): импорт опубликован в
  PostgreSQL, месяц совпал, и строка индекса есть (`believe-clickhouse.repository.ts:380-388`, запрос `:37-44`).
- Замок месяца импорта: `lockImportMonth` (`import-lifecycle.service.ts:46-67`); прогон берёт его в режиме
  `shared` (`earnings.service.ts:608`).
- Правило для продуктовых читателей: строки читаются только через соединение с индексом публикации
  (`believe-clickhouse.repository.ts:413-420`) или через список опубликованных импортов
  (`import-lifecycle.service.ts:69-79`).

### 3.3 Читатель их прогона

- Порт: `BelieveRevisionReader` (`earnings/believe-revision.reader.ts:8-22`): `isPublished` идёт в ClickHouse,
  `readFactPage` и `readFactControl` — в Cube по HTTP (`earnings/believe-earning-cube.ts:141-154`,
  `cube/cube-client.ts:44-55`, адрес из `CUBE_API_URL`).
- Модель Cube `infra/ai/cube/model/BelieveEarningFacts.js:12-44`: один импорт, `GROUP BY` по девяти полям:
  `label_id`, `import_job_id`, начало отчётного месяца, начало месяца продаж, валюта, ISRC, UPC, `label_name`,
  `artist_name`. Сумма — `toString(sum(net_revenue))`. Платформа, страна и тип продажи в ключ не входят
  (`earnings/believe-facts.ts:7-10`). Фильтра по индексу публикации в модели нет: публикацию проверяет вызывающий.
- Заморозка: `earnings/believe-source-freeze.ts:93-128` пишет `earning_source_lines` с ключом строки, суммой,
  месяцем продаж, ISRC, подсказками `upc` и `labelName`, измерением `artistName`
  (`earnings-run.executor.ts:202-225`). Страницы по 10 000 строк (`believe-facts.ts:32`).
- В копии prod замороженных строк 252 356, валюта у всех `USD` **[дамп]**.

### 3.4 Что нужно нашему ядру и что брать

Единица ядра ERP: файл (импорт), ISRC, UPC, отчётный месяц, месяц продаж, строка лейбла; сумма в пико
(`результат/engine_contract.md`, таблица `units[]`; запрос ERP `packages/backend/src/modules/sources/columnar.ts`,
`ORDER BY isrc, upc, reporting_month, sales_month, label_name, file_id`). Платформа и страна ядру не нужны
**[код ERP: в `facade/layers` и `calculation.ts` их нет]**.

Вывод: их сгруппированные факты содержат весь ключ ядра. Но брать их через Cube не стоит:

1. Cube — отдельный HTTP-сервис. Локально его нет, поднимать новый контейнер запрещено §9. Приёмку этапа 7 через
   него не пройти.
2. Группировка Cube мельче на `artist_name`. Единицы пришлось бы складывать заново.
3. Модель не фильтрует по индексу публикации.

**Рекомендация для этапа 3.** Один новый метод чтения в существующем классе
`apps/backend/src/imports/loaders/believe-clickhouse.repository.ts` (клиент — `DatabaseHubService.clickhouse`,
`:71-73`). Запрос по образцу `PUBLISHED_LABEL_NAMES_SQL` (`:25-34`):

- `FROM believe_backstage AS facts INNER JOIN believe_backstage_published AS published FINAL` по `label_id`,
  `import_job_id`, `reporting_month`;
- `WHERE facts.label_id = {label:UUID}` и, по выбору, список импортов или месяцев;
- `GROUP BY import_job_id, reporting_month, sales_month, isrc, upc, label_name`, сумма `toString(sum(net_revenue))`;
- отдельно — контроль: число строк и сумма по импорту, чтобы сверить с `import_jobs.rows_loaded` и с итогом файла.

Сверка ключа с ядром (проверяющий): представление ERP `believe.units` группирует по `file_id, isrc, upc,
reporting_month, sales_month, label_name` (`ERP packages/backend/migrations/clickhouse/0003_units_by_label.sql:27`).
Все шесть полей есть в DDL `believe_backstage` (§3.1); `file_id` ↔ `import_job_id`. Платформы и страны в ключе
ядра нет: `platform` и `country_region` читает только экран «откуда сумма» (`columnar.ts:450-455`). Ключ полон.

Что читатель обязан учесть сам (из кода модели Cube, `BelieveEarningFacts.js:27-36`): их модель приводит месяцы к
первому числу (`toStartOfMonth`) и обрезает пробелы у `isrc`, `upc`, `label_name`. Прямой `GROUP BY` по сырым
колонкам этого не делает. На локальной копии таблицы наполняются из ClickHouse ERP, там значения уже приведены;
на настоящих данных zero-erp это не проверено (ClickHouse в дамп не входит). Читатель считает строки, где сырое
значение отличается от приведённого, и приводит ISRC к верхнему регистру (правило входа ядра).
Индекс публикации упорядочен по `(label_id, platform, reporting_month)`: после `FINAL` на лейбл и месяц остаётся
одна строка — последний опубликованный импорт. Соединение по трём полям строк не размножает.

Почему этот класс: он уже в списке разрешённых файлов описи читателей ClickHouse
(`imports/clickhouse-consumer-inventory.spec.ts:29`). Новый файл с `FROM believe_backstage` попадает под тест
`:91-102`: его надо вписать в `PRODUCT` (`:11-21`), и он обязан содержать строку `believe_backstage_published`
(`:49-56`, `:73-78`).

Ловушки запроса, уже записанные в коде `main`:
- псевдоним результата нельзя называть как колонку: ClickHouse подставит псевдоним в `WHERE`
  (`BelieveEarningFacts.js:9-10`, `believe-clickhouse.repository.ts:222-223`);
- деньги выходят строкой, не числом (`believe-earning-cube.ts:36-45`);
- в папке `apps/backend/src/earnings` ни один файл не может содержать слово `believe_backstage`
  (`earnings/believe-earning-cube.spec.ts:117-121`). Наш читатель живёт вне этой папки.

Валюта: ядро считает в долларах. В копии prod иной валюты нет **[дамп: замороженные строки]**. Читатель обязан
считать строки с другой валютой и не ронять расчёт (именованная опция этапа 3).

Локальное наполнение (этап 3): в базе ClickHouse `zero_sandbox` или `parity_work_*` нужны только две таблицы §3.1.
`import_job_id` и `label_id` берутся из `import_jobs` рабочей копии: 49 опубликованных импортов, по одному на
лейбл и месяц, `destination_table` один **[дамп]**. Строки в ClickHouse ERP есть для 48 из них: 49-й импорт
(сентябрь 2026, второй лейбл) в ERP не загружен (`результат/real_money.md:16-17`). Эталон приёмки — 48 лейбло-месяцев.

## 4. Гейты `main`, которые задевает новый пакет, модуль, таблица, право, маршрут и скрипт

Гейтов семь (`.cursor/rules/quality-gates.mdc:8-18`, CI `.github/workflows/verify.yml:34-61`):
`pnpm test`, `pnpm typecheck`, `pnpm verify:all`, `pnpm lint`, `pnpm registry:snapshot -- --check`,
`pnpm api-contract:snapshot -- --check`, `pnpm --filter @zero-erp/backend db:verify-migrations`.

Седьмой гейт поднимает базу из `prisma/ci-baseline` и делает `prisma migrate deploy`
(`apps/backend/scripts/verify-migrations-match-schema.ts:92-93`). По §9 это запрещено, локально он не запускается.
Замена для этапа 4: `prisma migrate diff --from-schema-datamodel <схема main> --to-schema-datamodel <новая схема>
--script` должен дать текст, равный файлу миграции. Это записывается как ограничение, не как зелёный гейт.

### 4.1 Новый пакет `packages/royalty-engine`

| Что | Файл | Зачем |
|---|---|---|
| рабочее пространство | `pnpm-workspace.yaml:2-3` | `packages/*` уже включён, правка не нужна |
| зависимость бэкенда | `apps/backend/package.json:47-48` (рядом с `@zero-erp/shared`) | `workspace:*` |
| замок | `pnpm-lock.yaml` | только строки нашего пакета (`pnpm install --offline`) |
| сборка | `turbo.json:4-21`: `typecheck`, `test`, `lint` зависят от `^build` | пакету нужны скрипты `build`, `typecheck`, `test`, `lint` |
| тесты бэкенда | `apps/backend/vitest.config.ts:7` (псевдоним `@zero-erp/shared` на `dist`) | если пакет отдаёт `dist`, нужен такой же псевдоним или сборка до тестов |
| спеки под тайпчеком | `.cursor/rules/quality-gates.mdc:44-52` | `tsconfig.spec.json` в пакете; исключать спеки запрещено |
| образ бэкенда | `Dockerfile.backend:8-11` (манифесты), `:18-23` (исходники и `tsc`), `:75-80` (копия `dist` в рабочий образ), `:90-92` (ссылки `node_modules`) | иначе образ не найдёт пакет. В этом задании образ не собирается: правка нужна для полноты ветки |
| CI | `.github/workflows/verify.yml:35-36` | пакеты `shared` и `ui-registry-core` собираются до проверок снапшотов; наш нужен там, только если его импортирует `scripts/api-contract` или `packages/shared` |
| knip | `knip.jsonc:91-103` | запись рабочего пространства; knip в CI не входит |
| один мажор `@types/node` | `package.json:6-8`, `.cursor/rules/quality-gates.mdc:56-60` | свою версию не объявлять |

`Dockerfile.frontend:8-9` копирует не все пакеты, и это работает: фронту наш пакет не нужен.

### 4.2 Новый модуль и маршруты

| Гейт | Что требует | Файл для правки |
|---|---|---|
| регистрация | модуль в `imports` | `apps/backend/src/app.module.ts:50`, `:143` (рядом с `EarningsModule`) |
| реестр точек доступа (`verify:all` → `scripts/dev/verify-access-points.sh`, и тест `tenancy/access-point-gate.spec.ts:102`) | каждый файл с `@Controller(` или `@Processor(` обязан иметь запись (`tenancy/access-point-gate.ts:16-30`, `:72-77`) | `apps/backend/src/tenancy/access-points.registry.ts`: строка по образцу `:86` (`kind: 'http'`, `class: 'tenant'`, `resolver: 'resolveSelectedLabel'`, `method: 'header'`, `controllerName`). Поле `sectionId` не ставить: иначе раздел попадёт в политику членства (`packages/shared/src/membership-scope.ts:133-143`, тест `tenancy/membership-phase.spec.ts:67-69`) |
| контракт API | маршруты и поля Zod-схем `@zero-erp/shared` (`scripts/api-contract/snapshot.ts:22-32`) | `pnpm api-contract:snapshot -- --publish`, закоммитить `apps/backend/api-contract.snapshot.json`. Новые маршруты и необязательные поля — «additive» |
| мультитенантность (`.cursor/rules/multitenancy-new-modules.mdc`) | `LabelContextGuard` + `@TenantScoped()` на контроллере; лейбл из `@CurrentLabel()`, не из тела; чужой id — `404`; тест «чужой лейбл не видит строку» | образец `earnings/earnings.controller.ts:26-28`; хелперы `common/tenant-record.ts:12-35` |
| режим «все лейблы» | `X-Label-Id: __all__` принимается только с явной меткой (`common/guards/label-context.guard.ts:48-58`) | метку не ставить: запрос без одного лейбла получит `403` |
| сырой SQL по каталогу | блок `$queryRaw` с `FROM releases` или `FROM tracks` обязан упоминать `label_id` (`scripts/dev/verify-multi-label.sh:161-197`) | писать `label_id` явно |
| запись в каталог | файл, который пишет `track`, `release`, `releaseTrack`, `imprint`, `participantAlias`, обязан звать `lockEarningIdentity` (`scripts/dev/verify-earning-identity-lock.sh:25-42`) | модуль только читает: не задевает |
| `releaseTrack.create` без `labelId` | `scripts/dev/verify-release-track-label.sh:12-35` | не задевает |
| границы доменов (`.cursor/rules/domain-boundaries.mdc:14-18`) | чужие таблицы — через сервис их домена | читатель каталога и сплитов — осознанное исключение: одна транзакция `REPEATABLE READ` только на чтение (§5 этапа 3). Записать в журнал этапа 3 |
| архитектура (`.cursor/rules/architecture.mdc:12-15`, `:31-34`) | без обёрток-репозиториев; Zod-схемы только в `packages/shared`; деньги — строки | схемы ответов модуля — в `packages/shared/src/schemas/`, экспорт из `packages/shared/src/index.ts` |
| очередь BullMQ | `sync-family.registry.ts`, `tenancy/access-point-queues.ts`, тест `sync-family.registry.spec.ts:50` (число процессоров прибито: 34) | модуль очередей не заводит: не задевает |
| реестр UI | `pnpm registry:snapshot -- --check` | экранов нет: не задевает |
| модели Cube | `scripts/dev/verify-cube-catalog.sh` | моделей не добавляем: не задевает |
| читатели «нет действующего сплита» (`verify:all` → `scripts/dev/verify-split-expectation-readers.sh`) | любой файл `apps/backend/src` с `splits: { none:` или с SQL `NOT EXISTS (… FROM splits … status = 'current'` обязан быть в списке скрипта и упоминать `splitExpectation` | читателю ядра такой предикат не нужен (он читает версии, а не их отсутствие); не писать его в этих двух формах |
| писатели действующей версии (`scripts/dev/verify-split-expectation-writers.sh`) | функция, где за 180 знаков до `status: 'current'` стоит `.create(` или `.update(`, обязана звать `enforceSplitExpectationBeforeCurrentHead` | модуль не пишет сплиты; фильтр по статусу писать списком (`status: { in: [...] }`), не рядом с `.create(` / `.update(` |
| текстовые id в `WHERE` (`scripts/dev/verify-erp-text-where-uuid.sh`) | в перечисленных файлах запрещено `= $n::uuid`; в списке `earnings/earnings.service.ts` и `earnings-run.executor.ts` | выключатель в этих файлах SQL не добавляет: не задевает. В своих запросах id сравнивать как текст (`::text[]`), по образцу `participant-merge.service.ts` |

### 4.3 Новое право `royalty.view`

Чек-лист `.cursor/rules/permissions.mdc:32-68`. Файлы:

1. `packages/shared/src/permissions/index.ts:5-20` (`PERMISSIONS`) и `ROLE_PERMISSIONS` (финансовый менеджер
   `:154-167`). Тест реестра: `packages/shared/src/permissions/index.spec.ts`.
2. `apps/backend/prisma/seed.ts:24-41` и `:122-186`: своя копия обоих списков. Тест
   `apps/backend/src/permissions/seed-vs-shared.spec.ts:56-78` требует совпадения ключей, описаний и ролей.
   Сид в этом задании не запускается (§9); правится только текст.
3. `apps/backend/src/common/casl/casl-ability.factory.ts`: строка в `PERMISSION_TO_CASL` (`:201` и далее).
   Новый предмет CASL нужен только для новой модели Prisma. Модуль только читает: можно дать `read` на
   существующий предмет или на предмет новой таблицы участий. Для нового предмета — импорт (`:34-52`), тип
   (`:126-145`) и два блока суперадмина (`:535-555`, `:668-688`). Тест `casl-ability.factory.spec.ts`.
4. Переводы: `apps/frontend/src/locales/{ru,en}/common.json`, раздел `settings.access.permissions` (рядом с
   `earnings`, `ru:6227`, `en:6213`).
5. Матрица прав: `apps/frontend/src/features/settings/access/access-settings-page.tsx:77` (группа просмотра).
   Пункты 4 и 5 — правки фронта. Без них ключ не виден в матрице, гейты при этом зелёные **[код: теста на полноту
   `PERMISSION_GROUPS` поиском не найдено]**.
6. Боковое меню и маршрут фронта не нужны: экрана нет.

Ключ, которого нет ни в одной роли, закрыт для всех, кроме суперадмина (`permissions.mdc:117-118`).
Роли `owner` и `admin` получают все ключи автоматически (`seed.ts:123-124`).

### 4.4 Новая таблица Prisma (участия)

| Гейт | Что требует | Что делать |
|---|---|---|
| домен в схеме (`.cursor/rules/domain-boundaries.mdc:9-12`, `prisma.mdc`) | свой раздел `// ── Domain: … ──`, `@@map("snake_case")`, `id`, `createdAt`, `updatedAt`, деньги и проценты — `Decimal`, индекс по колонке лейбла | раздел после `// ── Domain: Earnings ──` (`schema.prisma:2990`) |
| уникальные ключи (`scripts/dev/verify-multi-label.sh:117-158`) | у модели с полем `labelId` каждый `@unique` и `@@unique` содержит `labelId` | включить `labelId` в ключ; иначе запись в `ALLOWLIST_UNIQUES` (`:18-91`) с условием и тестом |
| живой участник (`participants/living-participant-fk.spec.ts:8-16`, `:18-43`) | каждая связь Prisma на `Participant` стоит в `LIVING_PARTICIPANT_FK_COLUMNS` (`living-participant-fk.ts:5-47`) или в исключениях (`:55-…`); для колонки из списка в миграциях должен быть триггер `erp_reject_merged_participant_fk` `ON <таблица>` | два пути, выбор за этапом 4 (I-203): связь + строка списка + триггер в той же миграции, либо колонка участника без связи Prisma |
| список связей слияния (`participants/participant-merge.service.spec.ts:49-72`) | каждое поле-связь в `model Participant` (строка с `[]` или `@relation`) стоит в `PARTICIPANT_MERGE_RELATION_ALLOWLIST` (`participant-merge.service.ts:31`, проверка `:794-796`) | связь Prisma на `Participant` требует ещё и строки в этом списке и решения, как слияние переносит строки участий; колонка без связи этот тест не задевает |
| классификатор миграций (`apps/backend/src/deploy/migration-class.ts`, `scripts/migration-online-class.sh`) | см. ниже | — |
| миграции ↔ схема | седьмой гейт | локально не запускается (см. начало §4) |
| правило миграций (`.cursor/rules/prisma-erp-migrations.mdc:15-27`) | файл миграции коммитится; `db push`, `migrate dev`, сид на общую базу запрещены | у нас строже: применяется только `psql` к `parity_work_*` |
| права Cube | `scripts/ops/cube-erp-ro-grants.sql:31-34` | не трогать: новая таблица Cube не видна |

Классификатор миграций, классы (`migration-class.ts:3-8`, `:723-758`):

- `expand_rollback_safe` — «безопасные»: `CREATE TABLE` без `REFERENCES`, `GENERATED`, `IDENTITY`, `AS SELECT`,
  `PARTITION`, `INHERITS` и без хвоста после списка колонок (`:764-783`); `CREATE TYPE … AS ENUM`;
  `CREATE SEQUENCE`; `COMMENT ON`; `ADD COLUMN` базового типа, допускающая `NULL` (`:746-748`, типы `:10-37`).
- Индекс и внешний ключ на таблице, созданной в том же файле, идут в основной транзакции (тест
  `deploy/migration-class.spec.ts:189`). На существующей таблице индекс строится `CONCURRENTLY` вне транзакции
  (`:196`), внешний ключ добавляется `NOT VALID` и проверяется потом (`:313`).
- Триггер и его функция принимаются только на таблицах из того же файла (`:232`).
- `expand_forward_only`: `ALTER TYPE … ADD VALUE`, `DROP NOT NULL`.
- `reject`: `INSERT`, `UPDATE`, `DELETE`, `RENAME`, `CASCADE`, блок `DO` (кроме «посчитай и упади»), одиночный
  `SET NOT NULL`, `CREATE INDEX CONCURRENTLY` в тексте (`:731-741`, `:753`).
- `contract`: удаления. В нашей миграции их нет.

Следствие для этапа 4: обычная миграция Prisma «новая модель» (таблица, индексы, внешние ключи отдельными
`ALTER TABLE` на новой таблице) классифицируется как `expand_rollback_safe`. Перечисление (`enum`) в той же
миграции допустимо. Загрузка 357 строк — не миграцией (`INSERT` отклоняется), а отдельным загрузчиком.

### 4.5 Новый скрипт

- `knip.jsonc:60-67`: `apps/backend/scripts/**` — точки входа; файл не считается мёртвым кодом.
- Опись читателей ClickHouse сканирует `apps/backend/scripts` (`clickhouse-consumer-inventory.spec.ts:45`): скрипт с
  `FROM believe_backstage` обязан быть в одном из трёх списков.
- Сторожа адресов zero-erp: `apps/backend/scripts/guard-database-url.sh` (`package.json:18-24`) и
  `verify-migrations-match-schema.ts:23` знают порты `15432`, `15433`, `15532`, `25432`. Портов `25433` и `25434`
  в их списках нет. Наш сторож обязан знать все шесть (§9).
- Скрипт приёмки по §5 этапа 7 живёт в ERP, не в zero-erp.

### 4.6 Тесты: соглашения `main`

- `*.spec.ts` рядом с кодом, vitest (`apps/backend/vitest.config.ts:14-15`). `*.int.spec.ts` исключены из
  `pnpm test` и идут через `test:int` (`apps/backend/package.json:13`): нам запрещено.
- `apps/backend/test/*.e2e.spec.ts` входят в `pnpm test`: это контроллер с подменённой базой (образец
  `test/support.rbac.e2e.spec.ts`, `.cursor/rules/permissions.mdc:100-103`).
- В спеках запрещены `any`, `@ts-ignore`, `.skip`, удаление проверок (`quality-gates.mdc:68`).
- Спеки-описи, которые читают исходники и ломаются от регистрации: `clickhouse-consumer-inventory.spec.ts`,
  `living-participant-fk.spec.ts`, `seed-vs-shared.spec.ts`, `access-point-gate.spec.ts`, `membership-phase.spec.ts`,
  `sync-family.registry.spec.ts`, `artist-earnings-contracts/ports.spec.ts:373-413` (папка контрактов не
  регистрируется в `AppModule`, не трогает Prisma, без абсолютных путей), `earnings/believe-earning-cube.spec.ts`,
  `deploy/migration-class.spec.ts`.

## 5. Имена и столкновения

Проверено поиском по ветке и запросом к копии **[код]**, **[дамп]**.

| Имя по §11.2 | Занято? | Соседи с тем же началом |
|---|---|---|
| модуль `royalty`, папка `apps/backend/src/royalty` | свободно | `src/royalty-agreements` (`RoyaltyAgreementsModule`), `src/believe/royalty-reports` |
| маршруты `/royalty/*` | свободно | `/royalty-agreements` (`royalty-agreements.controller.ts:23`), `/sync/believe/royalty-reports` (`royalty-reports.controller.ts:24`). Префиксы Nest сравниваются по сегменту пути: столкновения нет |
| таблицы `royalty_*` | точных совпадений нет | `royalty_agreements`, `royalty_agreement_versions`, `royalty_agreement_parties` (`schema.prisma:2730`, `:2758`, `:2780`). В копии три таблицы на `royalty%` **[дамп]** |
| флаг `ROYALTY_ENGINE_ENABLED` | свободно | `ROYALTY_AUTOIMPORT_E2E`, `ROYALTY_E2E_*` (`scripts/local/royalty-autoimport-e2e.sh`), `BELIEVE_ROYALTY_REPORTS_*` |
| право `royalty.view` | свободно; в копии 75 ключей, на `royalty%` — 0 **[дамп]** | — |
| классы `Royalty*Module/Controller/Service` | свободны, кроме `RoyaltyAgreements*`, `RoyaltyReports*` | — |
| пакет `packages/royalty-engine` | в индексе git на `fc70a980` его нет | — |

Рекомендация: имя таблицы участий начинать с `royalty_engine_` или `royalty_participations`, не с
`royalty_agreement`. Модель Prisma — не `RoyaltyAgreement*`.

### 5.1 Файлы риска слияния

Файлы, которые тронет наша ветка и которые активно меняет `main`. Числа — коммиты `main` за 30 дней до
2026-11-25 (всего 340) и за 522 коммита от `dev` **[код: `git log`]**.

| Файл | 30 дней | от `dev` | Зачем трогаем |
|---|---|---|---|
| `apps/backend/api-contract.snapshot.json` | 50 | 94 | маршруты и схемы модуля; сгенерированный файл, при слиянии публикуется заново |
| `apps/frontend/src/locales/ru/common.json` (и `en`) | 51 | 92 | перевод права |
| `apps/backend/prisma/schema.prisma` | 40 | 74 | таблица участий |
| `apps/backend/prisma/migrations/` | 44 | 81 | новая папка; порядок по метке времени: при слиянии метку придётся обновить |
| `packages/shared/src/index.ts` | 19 | 56 | экспорт схем |
| `apps/backend/src/earnings/earnings-run.executor.ts` | 10 | 20 | не трогаем (автопроводка закрывается в `post`) |
| `apps/backend/src/earnings/earnings.service.ts` | 9 | 16 | выключатель |
| `apps/backend/src/tenancy/access-points.registry.ts` | 9 | 11 | строка контроллера |
| `apps/backend/src/finance/earnings-posting.service.ts` | 8 | 15 | не трогаем, если выключатель W8 в контроллере |
| `apps/backend/src/app.module.ts` | 4 | 16 | регистрация модуля |
| `apps/backend/src/participants/living-participant-fk.ts` | 4 | 13 | только при связи на участника |
| `apps/backend/prisma/seed.ts` | 3 | 13 | право |
| `apps/backend/package.json` | 3 | 3 | зависимость пакета |
| `packages/shared/src/permissions/index.ts` | 2 | 11 | право |
| `apps/backend/src/common/casl/casl-ability.factory.ts` | 2 | 14 | право |
| `apps/backend/src/finance/finance.controller.ts` | 2 | 3 | выключатель W8 |
| `apps/frontend/src/features/settings/access/access-settings-page.tsx` | 2 | 11 | право в матрице |
| `scripts/dev/verify-multi-label.sh` | 2 | 4 | только при исключении уникального ключа |
| `pnpm-lock.yaml` | 2 | 3 | строки пакета |
| `apps/backend/src/imports/loaders/believe-clickhouse.repository.ts` | 1 | 5 | метод читателя |
| `Dockerfile.backend`, `knip.jsonc` | 1 | 1 | пакет |
| `apps/backend/src/earnings/earnings.processor.ts` | 0 | 1 | выключатель очереди |
| `apps/backend/src/imports/clickhouse-consumer-inventory.spec.ts` | 0 | 1 | только при новом файле-читателе |

Самые тяжёлые — сгенерированный снапшот контракта, переводы и схема Prisma. Локальная `main` может отставать от
настоящей: `fetch` запрещён.

## 6. Модель данных для нашего читателя

Проверено на рабочей копии запросами только на чтение (сессия с `default_transaction_read_only = on`). Только
счётчики. Все числа — **[дамп]**; схема — `apps/backend/prisma/schema.prisma` **[код]**.

### 6.1 Версия сплита

- Модель `Split` (`schema.prisma:2139-2184`, таблица `splits`): `track_id` или `release_id`, `version`, `status`,
  `authority`, `origin`, `effective_from`, `effective_to` (оба `timestamp`), `believe_fingerprint`.
- Строки `SplitParticipant` (`:2186-2207`, `split_participants`): `participant_id` (пусто у доли лейбла),
  `role`, `share_percent Decimal(5,2)`, `is_label_share`, `payee_participant_id` (ссылка на строку сплита, не на
  участника), `assignment_origin`.
- Статусы (`:2049-2055`): `current`, `superseded`, `proposed`, `dismissed`, `draft`. Канон для расчёта —
  `current` и `superseded` (их движок: `earnings/earning-split-snapshot.ts:5`; образец ERP `adapter-main.ts:164`).
- Полномочие `authority` (`:2058-2061`): `manual`, `believe_recon` — кто вправе автоматически заменить голову.
  Происхождение `origin` (`:2064-2069`): `user`, `believe_recon`, `composition_overlay`, `catalog_policy`.

| Статус | Полномочие | Происхождение | Версий |
|---|---|---|---|
| `current` | `believe_recon` | `believe_recon` | 23 509 |
| `current` | `manual` | `user` | 5 211 |
| `current` | `manual` | `catalog_policy` | 341 |
| `current` | `manual` | `believe_recon` | 37 |
| `superseded` | `believe_recon` | `believe_recon` | 1 855 |
| `superseded` | `manual` | `user` | 203 |
| `proposed` | `manual` | `catalog_policy` | 378 |
| `proposed` | `believe_recon` | `believe_recon` | 207 |
| `dismissed` | `manual` | `composition_overlay` | 7 315 |

Всего 39 056 версий; канонических 31 156. Статуса `draft` нет.

- Все версии привязаны к треку: `track_id` пуст у 0, `release_id` заполнен у 0.
- У каждого трека со сплитом ровно одна версия `current`: 29 098 треков.
- Открытых по сроку (`effective_to` пуст) — 36 997.
- Правила данных на канонических версиях: время не полночь — 4; начало не первое число месяца — 5 164; конец не
  первое число — 1 409; пустой период (`effective_to <= effective_from`) — 467; участник дважды в версии — 11.
  Эти случаи читатель считает и не роняет расчёт (§5 этапа 3). Приведение дат к первому числу — правило §11.3.
- Строк сплитов 117 877; долей лейбла 37 027 (у всех `participant_id` пуст); строк с получателем
  (`payee_participant_id`) — 0; долей точнее двух знаков — 0.
- Роли строк: `artist` 73 103, `label` 37 028, `featured_artist` 7 728, `songwriter` 7, `producer` 6,
  `sublabel` 4, `other` 1. Роль `mc` есть в перечислении (`:2042`), строк с ней 0.
- `assignment_origin`: пусто 110 902, `operator` 6 015, `believe` 960.

### 6.2 Треки, лейблы, релизы

- `Track` (`schema.prisma:1612-1656`): `label_id` обязателен, ключ `@@unique([labelId, isrc])`. Трек принадлежит
  одному лейблу.
- Треков 30 927, без ISRC 0, лейблов 2. Один ISRC у двух лейблов — 0 случаев.
- Отметка `split_expectation` (`:2072-2076`): `required` 29 611, `house` 1 207, `bought_out` 109. Ядро её не читает.
- `ReleaseTrack` (`:1684-1699`): `label_id` допускает `NULL` «до команды заполнения» (`:1691-1692`).
  Строк 31 022; `label_id` пуст у 29 524; где заполнен, с лейблом трека и релиза не расходится (0 и 0); лейбл
  трека и лейбл релиза не расходятся ни в одной строке.
  Вывод для читателя: лейбл пары ISRC + UPC брать из `tracks.label_id`, не из `release_tracks.label_id`.
- Релизов 14 290, без UPC 0.

### 6.3 Участники, алиасы, слияния

- `Participant` (`:667`): `merged_into_id`. Участников 5 465, слитых 858. Читатель обязан вести слитого к
  победителю.
- `ParticipantAlias` (`:735`): 4 638 строк.
- `ParticipantMerge` (`:763`): `applied` 858, `pending` 103, `skipped` 1.
- `ParticipantLabel` (`:849`): 5 292 строки, 4 594 участника, 2 лейбла.

### 6.4 Импорты

- `ImportJob` (`:4459-4504`): `platform`, `status`, `source` (`manual`, `believe_auto`), `publish_guard` (JSON),
  `reporting_month`, `rows_loaded`, `verified_at`, ключ `@@unique([labelId, platform, fileHash])`.
- Импортов 49, все `believe` и `loaded`: 47 `manual`, 2 `believe_auto`. `publish_guard` заполнен у 2 (оба
  автоматические). Месяц пуст у 0. Двух загруженных импортов на один лейбл и месяц нет. `destination_table` один.
- Сторож публикации `publish_guard` (`imports/import-publish-guard.ts:7`): поле `allowEarningsReplace` — то самое,
  что снимает блок `earnings_exist` (§2, R10).

### 6.5 Импринты и тенантные таблицы

- `Imprint` (`:1764`): 1 строка, `active`, слитых 0. `ImprintAlias` (`:1796`): 4 строки. По §11.7 читатель их не
  читает: лейбл строки — лейбл импорта.
- Компаний 1, лейблов 2.
- Таблицы на `tenant%` и `membership%`: `tenant_bindings`, `tenant_journal_counters`, `tenant_journal_entries`,
  `tenant_published_generations`, `membership_scope_revisions`, `membership_scope_revision_imprints`. Наш читатель
  их не читает. Ограничение области пользователя импринтами (`tenancy/membership-scope.service.ts`) применяется к
  каталогу и к разделам с `sectionId`; у финансовых контроллеров `sectionId` нет
  (`tenancy/access-points.registry.ts:86-88`, `:98-99`).
- Всего таблиц в `public` — 242.

### 6.6 Цепочка прогонов

| Что | Строк |
|---|---|
| `earning_runs` | 8 (`review_required` 6, `superseded` 2; исправлений 0) |
| `earning_source_lines` | 252 356 |
| `earning_allocations` | 605 821 |
| `earning_run_split_snapshots` | 248 643 |
| `earning_run_split_compositions` | 54 524 |
| `earning_line_rules` | 236 608 |
| группы, проводки, открытия месяца, приёмы месяца, закрытия валют | 0, 0, 0, 0, 0 |
| выписки, ревизии, запуски расчётов, факты, бюджеты, выплаты, срезы | 0, 0, 0, 0, 0, 0, 0 |
| строки книги | 13 413: `finance_import` 11 530, `ad_expense` 1 883; с источником `earnings_run` — 0; все `checked` |
| правила начислений | 1 225 правил, 1 227 версий: `buyout` 933, `share_redistribution` 198, `additional_participation` 96 |
| политики лейбла, договорённости | 2 политики, 3 версии; `royalty_agreements` 0 |

## 7. Чего в описи нет

- Значения флагов на prod не читались. Из дампа видно только следствие: проводок 0.
- ClickHouse zero-erp в дамп не входит. DDL — из скриптов репозитория, не из живой базы.
- Гейты и установки не запускались: в том же дереве работает другой агент.
- Обход выключателя, оставленный намеренно: приём месяца книги с принятыми группами зовёт `settleAccepted` →
  `reconcile` (выписки и расчёты) мимо `reconcileSettlement` (`earnings.service.ts:372-389`). Групп 0 **[дамп]**, а
  новые при включённом флаге не появляются (W4, W8 закрыты). Если на настоящем prod группы есть, этот путь работает.
  **Этап 6:** путь закрыт. `settlePosted` при включённом флаге сверку не зовёт, а месяц с группой начислений прогона
  не принимается (§1.6, I-249).

## 8. Проверка (независимый проверяющий, 2026-11-25)

Пишущая сторона, потребители, имена и счётчики перепроверены поиском по дереву `fc70a980` (`git grep`) и запросами
только на чтение к исходной копии `parity_2026_11_25` (три записи в `commands.log`).

- Пишущая сторона: других мест, где создаётся, ставится в очередь, проводится, заменяется или исправляется прогон,
  не найдено. Записи в таблицы прогонов есть только в `earnings.service.ts`, `earnings-run.executor.ts`,
  `finance/earnings-posting.service.ts`, `finance-book/finance-book.service.ts:134` (отметка приёма группы).
  `EarningsRunExecutor.execute` зовёт только `earnings.processor.ts:23`; в очередь пишет только `earnings.service.ts:626`.
- Более 40 ссылок `файл:строка` из §1–§4 открыты: все существуют и говорят то, что написано.
- Счётчики §6 пересчитаны на `parity_2026_11_25`: все совпали.
- Добавлено проверяющим: потребители R20, R21 и абзац о чистых библиотеках (§2); счёт слияний (§2.2); сверка ключа
  единицы, приведение значений и 49-й импорт (§3.4); три гейта `verify:all` (§4.2); список связей слияния (§4.4);
  закрытия валют (§1.1, §6.6); обход через приём месяца (§7).
