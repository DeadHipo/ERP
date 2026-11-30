# finance-ops (zero-erp, нерасчётная часть финансов) — спецификация для агента

Источник: `/Users/nearlydeadhipo/Desktop/0to8/zero-erp`, ветка `feature/erp-balance`; `finance`, `payouts`,
`settlement`, `finance-book`, `cutover` совпадают с `main` (`69e40afb`); `erp-balance` есть **только** в ветке
`feature/erp-balance` (коммиты `acd12497`, `53e11f86`, в `main` нет). Пути относительно `apps/backend/src/`, схема —
`apps/backend/prisma/schema.prisma`. Номера строк — на этом состоянии.

Граница: операции, книга как журнал, выплаты, удержания, авансы, импорт расходов, валюты, cutover. **Не описано:**
начисления (`earnings`, `earning-rules`, `packages/royalty-engine`), проводка начислений
(`finance/earnings-posting.service.ts`), гашение как алгоритм (`settlement/settlement-rules.ts`, бюджеты
`RecoupmentBudget*`), полнота валюты прогона (`finance/currency-completeness.ts`), позиция как формула
(`finance/position-read.ts`, `position-snapshot.ts`). Они упоминаются только там, где от них зависит операция.

## 1. Модель данных (Prisma)

Книга:
- `FinancialEntry` → `financial_entries` (`:2791-2828`): `label_id`, `participant_id` (участник zero-erp; у нас ник
  через `links.zero_participant`, D-302), `direction` (`income|expense`), `category` (`royalties, publishing, advance,
  advertising, sample, other, recoupment`), `amount` Decimal(14,2) (положительная), `currency` (по умолчанию `USD`,
  3 буквы), `period_month` (первое число, может быть NULL), `occurred_on`, `recoupable`, `counted`, `review_state`
  (`to_review|checked`; `to_review` пишет только проводка начислений, всегда `counted=false` — CHECK в SQL),
  `source_type` (`manual, transaction, ad_expense, payout, advance, adjustment, import_job, finance_import, other,
  earnings_run, settlement, legacy_opening`), `source_id`, `comment`, `created_by_id`.
- `FinancialEntryVersion` → `financial_entry_versions` (`:2839-2853`): `entry_id` (SET NULL при удалении проводки),
  `version`, `change_type` (`create|update|delete|rollback`), `snapshot` Json.
- `FinanceImportBatch` / `FinanceImportRow` → `finance_import_batches` / `finance_import_rows` (`:4643-4708`):
  источник `google_sheet|csv|api`, статусы партии `draft…confirmed|failed`, строки с `matched_participant_id`,
  `direction`, `category`, `amount`, `external_id`, `row_hash`.
- `FinanceTrackRecoupOverride` → `finance_track_recoup_overrides` (`:2961-2979`): участник × месяц × трек →
  `recoupable` (нет строки = правило каталога `Track.recoupable`, затем релиза, затем `true`; `finance/finance-recoup.ts:4-14`).
- `FinanceRecoupPolicy` → `finance_recoup_policies` (`:4716-4739`): участник × месяц × категория × источник →
  `recoupable`; в коде читается только слиянием участников (`participants/participant-merge*.ts`) — похоже на остаток.
- `FinanceMonthAcceptance` → `finance_month_acceptances` (`:2942-2959`): приём месяца, `totals` по валютам.
- Раскладка рекламы: `AdExpenseTrackBatch` / `AdExpenseTrackLine` / `AdExpenseTrackAllocation`
  (`:2981-3058`): партия на лейбл × месяц (`draft|active|superseded`, `file_sha256`, `total_amount`), строки файла
  (`matched|ambiguous|unmatched|no_split|foreign_label`, `isrc`, `track_id`, `amount`), доли участников по сплиту.
  «Никогда не пишет строки книги» (комментарий модели `:2995`).

Settlement (`:3937-4207`): `SettlementTerm` + неизменяемые `SettlementTermVersion` (вид, ставка и scope гашения,
приоритет, начало); `SettlementItem` — ревизия факта (`advance, buyout_payment, bonus, fixed_fee,
recoupable_expense, additional_obligation, overpayment, period_correction`; статусы `planned → confirmed |
cancelled | superseded`; цепочка `predecessor_id`/`chain_root_id`; ключ `(label, source_system, source_object_id,
source_revision)`); `SettlementPosting` (подтверждение/сторно → проводка книги); `SettlementSourceState`
(наблюдения внешнего статуса); `RecoupmentBudget*`, `RecoupmentApplication`, `SettlementRun` — гашение.

Выплаты (`:4209-4322`): `Payout` — `earned_by_participant_id` и `payee_participant_id` (получатель может быть
другим), `paid_from_label_id`, `method` (`tipalti, easytuff, paypal, bank, other`), `provider_account_id`,
`provider_reference`, `idempotency_key` (`UNIQUE (label_id, idempotency_key)`), `ledger_amount/currency`,
`paid_amount/currency`, `fx_rate` (18,8), `status` (`draft, sent, completed, cancelled, failed`),
`replaces_payout_id`, `exceed_reason`, `annulment_reason/at/by`. «Денежное содержимое не меняется после вставки».
`PayoutPosting` (`completed|reversal` → проводка книги, пара уникальна). `PayoutHold` — участник, `reason`,
`release_reason`, `effective_from/to` (даты), кто поставил/снял; одна неснятая на лейбл × участника (частичный
индекс `payout_holds_one_active`, `prisma/migrations/20261024180000_payout_holds/migration.sql:24`).

Cutover (`:4324-4458`): `CutoverRun` (лейбл × дата, `snapshot`, отпечатки источника и книги, `confirmed_at`,
`signed_at`, `import_frozen`, `source_enabled`), `CutoverLegacyLine` (строка старой книги: `external_id`,
`nickname`, `currency`, `balance`), `CutoverLegacyDebt` (долг старой книги: вид `advance, advertising, sample,
buyout_installment, overpayment`), `CutoverAcceptance` (принятая разница с автором), `CutoverPosting` (дельта
открытия на участника × валюту → проводка `legacy_opening`), `CutoverFact` (связь с фактом settlement).

Счётчики prod (дамп 2026-11-25, `ERP/docs/идеи/интеграция_в_zero/результат/real_money.md`, `real_data.md`):
`financial_entries` 13 413 (finance_import 11 530, ad_expense 1 883; `earnings_accrual_postings` 0);
выплат, выписок и запусков cutover — 0. Строки `manual`, `settlement_items`, `payout_holds` не считались — открытый
вопрос 2.

## 2. HTTP (префикс `/api`, везде `JwtAuthGuard`, `LabelContextGuard`, `PoliciesGuard`; лейбл — из контекста)

`finance/finance.controller.ts` (`@Controller('finance')`, `:56-57`):
| Метод | Путь | CASL | Сервис |
|---|---|---|---|
| GET | `/finance/entries?from&to` (`:94`) | read FinancialEntry | `findEntries` (≤ `ENTRY_LIMIT` 50 000, иначе 400) |
| GET | `/finance/entries/:id` (`:241`) | read | с треками |
| GET | `/finance/entries/:id/tracks`, `/ad-tracks` (`:249`, `:256`) | read | субтаблицы |
| POST | `/finance/entries` (`:276`) | create FinancialEntry | `createEntry` |
| PATCH | `/finance/entries/:id` (`:286`) | update | `updateEntry` |
| DELETE | `/finance/entries/:id` (`:297`) | delete | `removeEntry` |
| GET | `/finance/entries/:id/history` (`:318`) | update | версии |
| POST | `/finance/entries/:id/rollback` `{version}` (`:324`) | update | откат |
| POST | `/finance/entries/:id/restore` (`:344`) | update | восстановление удалённой |
| GET | `/finance/participants/:participantId/history` (`:335`) | update | история участника |
| POST | `/finance/entries/:id/recoup` (`:263`) | update | флажки гашения трека |
| GET | `/finance/users` (`:105`) | read | пользователи лейбла для поля «автор» |
| GET | `/finance/balance`, `/finance/balances`, `/finance/balances/:participantId/diagnostics` (`:307`, `:219`, `:230`) | read | баланс/«К выплате» |
| GET | `/finance/imports/finance`, `/imports/finance/diagnostics` (`:117`, `:123`) | read FinanceImportBatch | партии импорта |
| POST | `/finance/imports/:id/confirm` (`:129`) | update FinanceImportBatch | `confirmBatch` |
| GET | `/finance/ad-expenses/template` (`:140`) | read FinanceImportBatch | шаблон колонок |
| POST | `/finance/ad-expenses` (`:158`) | create FinanceImportBatch | `createAdExpense` |
| POST | `/finance/ad-expenses/tracks/preview` (`:168`, multipart `file`, `periodMonth`) | update FinancialEntry | черновик раскладки |
| GET | `/finance/ad-expenses/tracks`, `/tracks/:batchId` (`:185`, `:193`) | read | партии |
| PATCH | `/finance/ad-expenses/tracks/lines/:id` `{trackId}` (`:200`) | update | трек строки |
| POST | `/finance/ad-expenses/tracks/:batchId/confirm` (`:211`) | update | активация |
| POST | `/finance/earnings/post`, GET `/finance/earnings/groups/...`, GET `/finance/calculations/revenue-series` | — | расчёт, вне границы |

`finance-book/finance-book.controller.ts`: GET `/finance/book/months` (read FinancialEntry), POST
`/finance/book/months/:periodMonth/accept` (create EarningsAccrualGroup).

`payouts/payout.controller.ts` (`@Controller('payouts')`): POST `/payouts/holds`, POST `/payouts/holds/:id/release`
(manage PayoutHold), GET `/payouts/holds?on=` (read PayoutHold); POST `/payouts`, GET `/payouts/:id`,
GET `/payouts/:id/diagnostics`, POST `/payouts/:id/transition`, POST `/payouts/:id/provider-reference` (manage Payout).

`settlement/settlement.controller.ts` (`@Controller('settlement')`): GET `month-payable`, `period-breakdown`
(read SettlementItem); POST `terms`, `terms/:id/versions` (manage SettlementTerm); POST `items`, GET `items/:id`,
POST `items/:id/successor`, `items/:id/confirm`, `items/:id/cancel`, `source-states`, `runs`; GET `ready-to-pay`,
`participants/:participantId` (manage SettlementItem).

`cutover/cutover.controller.ts` (`@Controller('cutover')`, manage CutoverRun): POST `dry-run`, GET `amount-due`,
GET `:id`, GET `:id/diagnostics`, POST `:id/differences`, `:id/confirm`, `:id/sign`, `:id/rollback`;
POST `:id/source/enable|disable` — только `SuperAdminGuard`.

`erp-balance/erp-balance.controller.ts` (`@Controller('participants')`, read Participant): GET
`/participants/:id/erp-balance` — вызывает **нашу** ERP `GET /api/v1/zero/participants/:id/balance[?detail=1]`.

Фронт: только книга, `apps/frontend/src/features/finances/` (`finances-page.tsx`, `finance-api.ts`), маршрут
`/finances` (`App.tsx:247`, право `finances.view`). Экранов выплат, удержаний, settlement и cutover нет
(`/settings/tenancy/cutover` — другой, тенантный cutover).

Права (`packages/shared/src/permissions/index.ts:5-20`): `finances.view`, `finance.entry.read|write|delete`,
`finance.calculations.view|manage`, `settlement.manage`, `payout.manage`, `payout.hold.view|manage`,
`earnings.cutover`; роль `FINANCE_MANAGER` имеет все (`:151-167`).

## 3. Бизнес-правила

Книга:
- Ручной ввод — только `source_type = manual` (`finance/finance.service.ts:128-131`); категория `recoupment` только от
  системы (`ERP_ONLY_FINANCE_CATEGORIES`, `packages/shared/src/schemas/finance-entry.schema.ts:21`).
- Проводки модулей (`earnings_run, settlement, payout, legacy_opening`, `finance-entry.schema.ts:43-48`) не правятся
  (`finance.service.ts:185-187`); импортные — только `counted`, `recoupable`, `comment` (`:192-197`); строка
  `to_review` — `409 entry_under_review` (`:183`).
- Удаление — только ручной (`ensureManualEntry`, `:725-737`), **физическое** (`:270`), со снимком `delete`;
  восстановление — из последнего снимка `delete` (`:529-603`); откат — к версии из истории (`:624-662`).
- Идемпотентность ручной записи: `idempotencyKey` → `source_id`, режим `keyed`, конфликт → `409 ledger_entry_conflict`.
- Каждая засчитанная запись берёт блокировку баланса участника × валюты (`ledger-balance-lock.ts`) и проходит сторож
  cutover: после подписанного cutover запись засчитанной строки на дату ≤ дня cutover запрещена
  (`cutover/cutover-import-guard.ts`).
- Ручной «расход / роялти» означает выплату; удержание аванса — категория «Погашение аванса» (решение владельца
  zero-erp 2026-11-18, `docs/tasks/12_finance_book_review/README.md`).

Импорт Main (`finance/finance-income-expense-sheet.parser.ts`, провайдер
`google-sheets-sync/providers/finance-income-expense.provider.ts`):
- строки с флагом `IGNORE Reports` пропускаются; ник → участник по нормализованному алиасу; несопоставленные —
  `review_required`; категория `advertising` → источник `ad_expense`, прочие → `finance_import` (`:110`);
- из колонки «FIX Expense POSTED (без флажков)» — отдельная рекламная строка; `recoupable = !«ОБНУЛИТЬ ADS расход»` (`:148`);
- подтверждение партии (`finance/finance-imports.service.ts:33-…`) блокирует строки по возрастанию id, затем балансы.
- API рекламы (`:115-185`): дубль по `externalId` в партиях `api/ad-expense-api` возвращает прежнюю партию, иначе
  создаёт и сразу подтверждает одну строку.

Раскладка рекламы (`finance/ad-expense-tracks.service.ts`):
- файл Report Processor (CSV, десятичная запятая, строка `Total` сверяется с суммой — `ad-expense-tracks.parser.ts:10-33`);
- тот же файл как активная раскладка месяца → возвращается она (`:109-113`); строка чужого саблейбла —
  `foreign_label`; правка трека только в черновике (`:243-266`, `409 batch_not_draft`, `foreign_label`);
- активация переводит прежнюю активную раскладку месяца в `superseded` (`:269-290`);
- `entryAdTracks` сверяет долю участника в раскладке с суммой строки книги: `matches|differs` (`:293-372`).

Выплаты (`payouts/`):
- запись только при `PAYOUTS_ENABLED === 'true'` (`payout-rules.ts:11-13`), иначе `403 payouts_disabled`;
- переходы (`payout-rules.ts:15-39`): `draft→sent`, `sent→failed`, `draft|sent→cancelled`, `sent→completed`;
  `completed→cancelled` только с причиной аннулирования (сторно в книгу), иначе `annulment_required`; повтор — replay;
- проведение (`payout.service.ts:378-412`) требует источника суммы `erp` (подписанный cutover с включённым
  источником, иначе `cutover_not_enabled`), сумма больше готовой — только с `confirmExceed` и причиной
  (`payout_exceeds_ready`); открытый факт settlement — `settlement_pending` (`:488-493`); плательщик не из своих —
  `forbidden_payer` (`:239`); удержание — `payout_on_hold` (`:495-498`);
- проведённая выплата при действующем удержании только пишет событие в лог (`:393-401`).

Удержания (`payouts/payout-hold.ts`): начало не позже дня постановки (`hold_interval_invalid`), конец — между
началом и днём снятия; действует, если день внутри интервала; одно активное на участника (`hold_already_active`).

Сумма к оплате без cutover (`cutover/amount-due.ts:40-58`): **последняя засчитанная проводка «расход / роялти»
участника** — то есть число, пришедшее из Main.

Cutover (`cutover/cutover.service.ts`): `dry-run` принимает строки и долги старой книги (≤ 5 000,
`packages/shared/src/schemas/cutover.schema.ts:10-40`), строит снимок и отпечатки; разницы принимаются по ключу с
автором (`unexplained_difference` без этого); `confirm` пишет дельты открытия; `sign` проверяет, что источник не
менялся (`source_changed`); включение источника — суперадмин, требует подписи и заморозки импорта
(`import_still_writing`); `rollback` (с компенсацией гашений). Флаг `EARNINGS_CUTOVER_ENABLED` (`cutover-rules.ts:34-36`).

Settlement: подтверждение и гашение двигают деньги только при `SETTLEMENT_POSTING_ENABLED === 'true'`
(`settlement/settlement.service.ts:139-147`, иначе `403 posting_disabled`); `POST /settlement/runs` — проход гашения
по участнику × валюте (`:428`).

Валюты: у проводки, факта и выплаты своя валюта, суммы разных валют не складываются (`FinanceMonthAcceptance.totals`);
у выплаты — сумма книги, оплаченная сумма в своей валюте и курс (`fx_rate`). Справочника курсов нет.

## 4. Побочные эффекты и секреты (имена)

Флаги `EARNINGS_POSTING_ENABLED`, `FINANCE_BOOK_AUTOPOST_ENABLED`, `SETTLEMENT_POSTING_ENABLED`, `PAYOUTS_ENABLED`,
`EARNINGS_CUTOVER_ENABLED`; мост `ERP_URL`, `ERP_READ_TOKEN`. Почты, Telegram и платёжных систем в этих модулях нет;
внешнее — Google Sheets (импорт Main) и наш API (erp-balance).

## 5. Что уже есть в нашей ERP

| zero-erp | ERP | Отличие |
|---|---|---|
| ручная проводка `FinancialEntry` | `settlements.operations` (девять видов, D-173), `POST /settlements/operations`, P20 | у нас вид хранится и решает правила; центы; только USD |
| версии / откат / восстановление проводки | модуль `audit` (D-140, D-150) + деактивация с причиной | у нас нет «отката к версии»; удаления нет — только деактивация |
| импорт Main | `scripts/mvp/load.ts main` (D-226, D-295), `POST /settlements/operations/import` (D-173) | у нас операции, у них ещё и доходы-начисления (их мы считаем сами) |
| `ad_expense` / API рекламы | модуль `ads`, `POST /ads` (D-156, D-157), D-309 | у нас по ISRC или нику, процент возврата вместо флага |
| раскладка рекламы по трекам | `ads` с ISRC и сплитом месяца (`facade/ads.ts`) | файл Report Processor у нас не читается |
| «К выплате» | `balance.ts` `payableShown` по позициям ников (D-181), гейт `payout-gate.ts` (D-176) | у нас пересчёт; у них число из книги/Main |
| `Payout` | кнопка `POST /owners/:id/payouts` (+ `artistId`, D-291), снимок, `allocation`, `facade/payment-service.ts` (заглушка) | у нас нет статусов отправки, ссылки платёжной системы, валюты и курса; отказ выплаты у нас — возврат (`kind = return`) или деактивация |
| `PayoutHold` | `settlements.holds` (D-176, на ник D-292) | у нас обязательны `owner_id`, `kind` (`decision, artist_request, question, dispute`), `blocks`, `reason`, `since`; есть `label_id`, `release_when`, сумма, `review_on`, `source`; конца интервала и ограничения «одно активное» нет |
| получатель ≠ заработавший | `settlements.payees` (канал, реквизит) | у нас получатель — реквизит владельца, не другой участник |
| авансы, выкуп, переплата (settlement) | виды `advance`, `buyout`, `forgiveness`, `deduction`, `return`, `credit`, `adjustment` | гашение у нас — слой `layers/recoup.ts`, не хранится |
| `FinanceTrackRecoupOverride` | scope аванса (список ISRC) и scope `isrc` рекламы | «трек не гасит в этом месяце» у нас нет |
| cutover | срез «Кабинет 15.10» (`settlements.cuts`, D-198, D-203…D-205) + `adjustment` | — |
| приём месяца | не нужен: начисления не хранятся | — |
| erp-balance | `GET /zero/participants/:id/balance` (D-304, D-307) | это наш мост |

## 6. Открытые вопросы владельцу

1. Ведётся ли сейчас ручной ввод в книге zero-erp (`source_type = manual`) — и кто его делает? Если да, эти
   записи надо перенести и сверить.
2. Счётчики prod, которых нет в наших заметках: `manual` проводки, `settlement_items`, `payout_holds`,
   `ad_expense_track_batches`, `finance_track_recoup_overrides` (владелец может дать из своего дампа).
3. Есть ли в книге не-USD проводки? Нужны ли нам исходная валюта и курс выплаты (у нас только USD)?
4. Нужен ли жизненный цикл выплаты (отправлена / проведена / отказ) и ссылка платёжной системы — или кнопка с
   доказательством оплаты (`payment_proof_id`) достаточна до настоящей платёжной системы (сейчас вне границы)?
5. «Трек не гасит аванс в этом месяце» (`FinanceTrackRecoupOverride`) — правило, которое нужно и нам (это изменение
   расчёта, отдельная D-запись), или артефакт Report Processor?
6. Раскладка рекламы Report Processor: остаётся источником (тогда импорт у нас) или заменена роликами промо
   (`../marketing/`)?
7. Удержания zero-erp: переносить на ник (D-292) как есть, или наши холды уже полны (загружены из пакета D-176)?
8. Холд zero-erp с началом в будущем и с концом интервала: у нас холд действует с `since` без конца. Грузить такие
   (с `review_on` = конец) или оставлять оператору?
9. Перезагрузка Main (`scripts/mvp/reset-operations-keep-credits.sql`) удаляет перенесённые `zero:fe:*` операции:
   повторять перенос после каждой перезагрузки (так в плане) или новым SQL сохранять их?
