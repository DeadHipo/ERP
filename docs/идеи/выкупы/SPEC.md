# SPEC: реестр выкупов мастера, шаги B1–B7 (+ B8 уборка позже)

К `GOAL.md`. Решения владельца — `план.md` §1 и §9 (v3: выкуп накладывается при чтении сплитов, сплит не меняется). Разделы плана §3.2–§3.3 (запись версий, защита при записи, документы строк) **для мастера заменены §9** и не делаются. Паблишинг (§3.2.4) и правило рекламы (§9, «на потом») — вне задачи.

Пути бэкенда от `packages/backend/`, фронта от `packages/frontend/`.

## 0. Перед началом

```bash
R=/Users/nearlydeadhipo/Desktop/0to8/ERP
W=$R/.claude/worktrees/buyouts
git -C $R worktree add -b feature/buyouts $W feature/fable-003
cd $W && ln -s $R/.env .env && mkdir -p data/test-tmp && npm ci
```

Прочитай: `CLAUDE.md` (корень), `src/facade/CLAUDE.md`, `tests/CLAUDE.md`, `packages/frontend/CLAUDE.md`; D-027, D-095, D-126, D-173, D-181, D-303, D-320 в `docs/97_принятые_решения.md`; код `src/facade/modules.ts`, `src/facade/zero-splits-source.ts`, `src/modules/splits/{index,service,repository}.ts`.

Исходный прогон на базовом коммите: typecheck, lint, `REQUIRE_STACK=1 npm test`. Красный — Стоп.

## 1. DoD шага

typecheck, lint, `REQUIRE_STACK=1 npm test` (с замком и последовательно, если машина нагружена: `tests/CLAUDE.md`), `npm run build:client`; для B5 ещё `ZERO_SPLITS_FILE= npm run e2e`. D-запись + строка `docs/agents/03_decision_index.md`. Номера: D-321 — модель и наложение (B1–B3), D-322 — API и экран (B4–B5), D-323 — перенос (B6); B7 — правка CLAUDE.md, без D.

## 2. Шаги

### B1. Схема и модуль `buyouts`

Миграция `migrations/postgres/0045_buyouts.sql` (идемпотентно, как соседние):

```sql
CREATE SCHEMA IF NOT EXISTS buyouts;

CREATE TABLE IF NOT EXISTS buyouts.deals (
  org_id        text NOT NULL,
  id            text PRIMARY KEY,
  owner_id      text NOT NULL,           -- owners.owners, сторона договора
  label_id      text,                    -- лейбл-покупатель (из документа)
  document_id   text,                    -- owners.documents вида buyout; NULL = «ждёт договора»
  note          text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  created_by    text NOT NULL,
  cancelled_at  timestamptz, cancelled_by text, cancel_reason text,
  CHECK ((cancelled_at IS NULL) = (cancelled_by IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS deals_document ON buyouts.deals (org_id, document_id) WHERE document_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS buyouts.items (
  org_id         text NOT NULL,
  id             text PRIMARY KEY,
  deal_id        text NOT NULL REFERENCES buyouts.deals (id),
  isrc           text NOT NULL CHECK (isrc ~ '^[A-Z]{2}[A-Z0-9]{3}[0-9]{7}$'),
  artist_id      text NOT NULL,          -- owners.artists, псевдоним продавца
  bought_points  numeric(9,6) CHECK (bought_points IS NULL OR (bought_points > 0 AND bought_points <= 100)),  -- NULL = вся доля
  buyout_date    date NOT NULL,          -- дата выкупа (любой день)
  start_date     date NOT NULL,          -- с какой даты действует; по умолчанию = buyout_date, галочка «с самого начала» = 1970-01-01
  source         text NOT NULL CHECK (source IN ('manual','migration')),
  created_at     timestamptz NOT NULL DEFAULT now(),
  created_by     text NOT NULL,
  cancelled_at   timestamptz, cancelled_by text, cancel_reason text,
  CHECK (start_date <= buyout_date)
);
CREATE UNIQUE INDEX IF NOT EXISTS items_key ON buyouts.items (org_id, isrc, artist_id, buyout_date) WHERE cancelled_at IS NULL;
CREATE INDEX IF NOT EXISTS items_deal ON buyouts.items (org_id, deal_id);
CREATE INDEX IF NOT EXISTS items_isrc ON buyouts.items (org_id, isrc) WHERE cancelled_at IS NULL;
```

Даты в базе как введены; деньги берут месяц `start_date` целиком (первое число месяца, как M52: выкуп 15.03 действует на отчёт марта). Конца у позиции нет: ошибочную позицию отменяют (`cancelled_at`), это пересчитывает и прошлое. `FOREIGN KEY` только внутри схемы (D-121). Ни поля `area`, ни `song_id`: паблишинг позже отдельной миграцией. «Весь каталог» не вид позиции (план §9.3): всегда пара ISRC × псевдоним.

Модуль `src/modules/buyouts/{schema,repository,service,index}.ts` + `CLAUDE.md` (Drizzle `pgSchema('buyouts')`). Сервис: `createDeal`, `updateDeal` (документы, примечание), `cancelDeal`, `addItems`, `cancelItem`, `listDeals(filter)`, `getDeal`, `activeItems()` (все неотменённые позиции неотменённых сделок, с полями сделки, нужными наложению). Отмена сделки отменяет её позиции.

Инфраструктура (иначе тесты упадут): `src/shared/org-scope.ts` хелперы в репозитории; `tests/org-scope.test.ts` (`MODULES`, счётчик таблиц); `src/shared/private-stores.ts` `MODULE_SCHEMAS`; `src/facade/modules.ts` `openModules`; `scripts/zero-sandbox/transfer.ts` списки `NO_HOME` / `OUTSIDE_CORE`.

Тесты модуля: CRUD, уникальность ключа, отмена, `start_date <= buyout_date`, изоляция организаций.

### B2. Наложение при чтении сплитов

Новый файл `src/facade/buyouts-overlay.ts`: чистая функция + обёртка репозитория сплитов, по образцу `zero-splits-source.ts`.

**Где стоит.** `openModules` собирает чтения модуля сплитов цепочкой: репозиторий → `zeroSplitsWrap` (если `ZERO_SPLITS_FILE`) → `buyoutsWrap` (всегда). Так наложение видит и версии zero-erp, и свои. `calculation.ts` и слои читают модуль как раньше.

**Два экземпляра сервиса сплитов.** `openModules` отдаёт `splits` (с наложением: деньги, отчёты, экраны чтения) и `splitsRaw` (без `buyoutsWrap`, но с `zeroSplitsWrap`): все записи фасада (`createSplit`, `changeSplit`, `confirmSplit`, `assumeSplits`, импорт сплитов, `buyout`, участия) и чтение для форм редактирования идут через `splitsRaw`. Иначе форма покажет действующую долю и запишет её как подписанную. Обёртка `buyoutsWrap` на всякий случай отказывает в записи по синтетическому id (`409 split_id_synthetic`).

**Какие позиции действуют.** Неотменённая позиция неотменённой сделки, у которой `document_id IS NULL` («ждёт договора», план в17, умолчание) или документ утверждён (`owners.getDocument` → `approvedAt`). Сделка с неутверждённым документом не действует. Продавец — `artist_id` через `owners.artistIndex()`: в версии наложение ищет все id, которые разрешаются в тот же живой id (D-095).

**Правило на версию `[a, b)` ISRC с позициями** (позиции сортированы по `start_date`):
- граница позиции `g` = первое число месяца `start_date` (1970-01-01 = с самого начала); действует до конца (∞);
- версия режется на кусках по всем `g`, попавшим строго внутрь `(a, b)`; первый кусок сохраняет id версии, остальные получают синтетический id `<id>~<YYYY-MM>` (детерминированный); `getSplit` / `sharesOf` понимают синтетические id;
- в каждом куске, для каждой позиции, у которой `g` не позже начала куска: сумма долей продавца по всем его id → вся доля (`bought_points IS NULL`): каждая строка продавца получает `percent = '0'`; часть: суммарная доля уменьшается на `bought_points` (не ниже 0), уменьшение снимается со строк продавца по порядку id; несколько позиций одного продавца складываются (второй транш);
- строка остаётся в версии с `0` (как прежние версии выкупа ERP), документ и `isMc` строки не меняются; документ версии не меняется;
- освободившаяся доля никуда не пишется: остаток сплита — доля лейбла (так уже работает слой split);
- если продавца в куске нет — ничего (позиция для экрана: `seller_not_in_split`).

**D-320.** Если задан `ZERO_BUYOUTS_FILE`, `zeroSplitsWrap` по-прежнему выбрасывает строки списка (поведение не меняем, файл удалит владелец после переноса); наложение поверх ничего не меняет на этих парах.

**Кэш.** Индекс `Map<isrc, позиции>` на организацию; сбрасывается любой записью модуля `buyouts` (счётчик версии в сервисе) и утверждением / отменой утверждения документа (проще: перечитывать позиции в каждом `db.snapshot` — их сотни, один запрос; выбери и обоснуй в D-записи).

**Границы.** `tests/boundaries.test.ts`: добавить `buyouts` как модуль, который читает только `buyouts-overlay.ts` (и фасадные методы реестра), явным исключением с отсылкой на D-321. `calculation.ts` и слои по-прежнему его не импортируют.

### B3. Тесты денег

`tests/buyouts-overlay.test.ts` (чистая функция) и `tests/buyouts-money.test.ts` (через фасад, `newFacade()`):
1. А 25 / Б 25 / лейбл 50, выкуп А целиком с 2026-03: до марта А получает, с марта А 0, Б 25, лейбл 75; в базе сплит прежний.
2. «С самого начала» (`start_date = 1970-01-01`): А 0 во всех месяцах; уже выплаченное А даёт отрицательную позицию (D-181), ошибки нет.
3. Частичный: А 25, выкуплено 12 → 13; поздняя версия А 30 → 18; позиция без продавца в версии — ничего.
4. Версия, начавшаяся до месяца `start_date` и идущая дальше, режется; синтетический id читается `getSplit`; запись по нему — `409`.
5. MC и Б не меняются; участие `artist_share` из доли А получает 0 (поведение текущих слоёв, зафиксировать тестом, не чинить).
6. Слияние: строка со слитым id продавца тоже выкуплена.
7. `start_date` 15.03, `buyout_date` 20.04: А 0 с отчёта марта; отмена позиции возвращает А долю во всех месяцах.
8. Документ не утверждён → не действует; `document_id IS NULL` → действует.
9. Без позиций `calculate()` побайтно прежний (`tests/catalog.test.ts` как образец); `tests/layers/exactness.test.ts`, `golden.test.ts` без изменений.
10. **Равенство с D-320:** мир с `ZERO_SPLITS_FILE` и `ZERO_BUYOUTS_FILE` против мира с тем же файлом сплитов, без файла выкупов, и позиций реестра «вся доля, с самого начала» на те же пары → `calculate()` равен по деньгам (B / C / наше по единице и балансы владельцев); строки с `0` вместо выброшенных допустимы, суммы — нет.
11. Форма редактирования (`splitsRaw`) видит подписанные доли; `changeSplit` после выкупа пишет подписанные доли, не нули.

### B4. API

Схемы в `packages/shared/src/api-schemas.ts` / `api-responses.ts`; маршруты `src/api/routes/buyouts.ts`; `operations.ts` с `access: 'org'` и `ability`; строки в `tests/helpers/manager-answers.ts`; сценарий `tests/api-contract.test.ts`; запись audit (`src/api/audit.ts`).

| Операция | ability |
|---|---|
| `GET /buyouts?ownerId=&artistId=&isrc=&state=` | `read_money`, splits, org |
| `GET /buyouts/:id` (сделка, позиции с состоянием для экрана, операции цены по документам) | `read_money`, splits, org |
| `POST /buyouts` | `approve`, splits, org |
| `PATCH /buyouts/:id` (документы, примечание) | `approve`, splits, org |
| `POST /buyouts/:id/items` (список пар) | `approve`, splits, org |
| `POST /buyouts/:id/cancel`, `POST /buyouts/items/:id/cancel` (причина обязательна) | `approve`, splits, org |

Проверки фасада при создании позиции: ISRC есть хотя бы в одной версии сплита (иначе предупреждение `no_split`, не отказ); псевдоним принадлежит `owner_id` сделки (псевдоним без владельца — `422 artist_without_owner`); документ — вида `buyout` и того же владельца (или без владельца); `start_date <= buyout_date`; галочка «с самого начала» на экране ставит `start_date = 1970-01-01`; активное участие `artist_share`, финансируемое из доли продавца, на этом ISRC после `g` → `422 buyout_funds_participation` (план в6).

Состояние позиции для экрана (вычисляется): `active` / `waiting_document` (сделка без документа — действует, но помечена) / `inactive_document` (документ не утверждён) / `seller_not_in_split` / `no_split` / `cancelled`.

Чтение сплитов (`splitsOf`, `listSplits`, каталог сплитов): к строке добавляется `buyout?: { dealId, itemId, buyoutDate, startDate, boughtPoints, signedPercent, state }` и `percent` = действующая доля; без цены и документа. Только для ISRC, уже прошедших фильтр зрителя (`mayTouch` / `scopeOf(viewer)`).

`POST /splits/buyout` и `S.buyoutBody` **убрать** (выкуп только через реестр): `operations.ts`, `routes/splits.ts`, `manager-answers.ts`, `api-contract.test.ts`, `api-schemas.ts`; фронт — B5. `facade.buyout` остаётся внутренним (его зовут тесты и `scripts/e2e/scenarios/queue-documents.ts`).

### B5. Экран

- Страница «Выкупы» (`/buyouts`): список сделок (владелец, документ или «ждёт договора», число позиций, состояние, цена); фильтры. Карточка сделки: позиции (ISRC, трек, псевдоним, доля по сплиту, выкуплено, дата выкупа, действует с, состояние), добавить позиции списком (дата выкупа; «действует с» = она же, галочка «с самого начала»), отменить.
- Экран сплитов и вкладка правил трека: строка продавца показывает действующую долю, подписанную долю и метку «выкуплено с ДД.ММ.ГГГГ» (ссылка на сделку); у трека значок «выкуплен» (хотя бы одна действующая позиция).
- Кнопка «Выкуп» на вкладке правил трека открывает создание сделки с этим ISRC или добавление в существующую (вместо старого диалога `SplitDialogs.tsx`).
- `routes/paths.ts`, `api/client.ts`, `api/coverage.ts`, `i18n/ru/*`, пункт меню. e2e: новый спек (создать сделку, добавить позицию, метка на экране сплитов, отмена); `28-rules.spec.ts` переписать под новую кнопку.

### B6. Перенос (скрипт, пробный прогон на живой базе)

`scripts/buyouts/migrate.ts <registry.xlsx> <rp_buyouts.csv> [--apply] [--org <id>]`, пробный прогон по умолчанию, идемпотентен (ключ позиции), пишет только в схему `buyouts`, `source = 'migration'`. Отчёт в `data/mvp-load/buyouts/<дата>/` (не в git): csv по классам + `summary.json`.

Источники (план §4 и §9.4):
1. выкупы в версиях ERP: падение доли псевдонима в версии с документом вида `buyout` относительно предыдущей непустой версии ISRC (на 2026-12-01: 1 035 пар, 982 полных, 53 частичных) + три доп. случая плана §4.1 (а–в); `buyout_date` = `start_date` = `valid_from` версии, `bought_points` = разница (NULL, если стало 0); дата договора из реестра, если есть, — в `buyout_date`;
2. реестр «Выкупленные записи — сплиты после выкупа.xlsx» (1 032 ISRC, 20 договоров): сверка с (1); расхождения доли — в отчёт;
3. список обработчика `data/zero-sync/2026-12-02/buyouts/buyouts.csv` (1 665 пар): пары, которых нет в (1) и (2), — позиции «вся доля, с самого начала» (`start_date = 1970-01-01`, `buyout_date` из списка или месяц файла) в сделке продавца без документа («ждёт договора»); **кроме** пар, где трек вышел в месяц самого раннего выкупа продавца или позже (план §9.3: кандидаты ошибки «весь каталог»), — только в отчёт.

Сделки: по документу `buyout`; 19 пар legacy / новый — одна сделка на новом документе; legacy-документ и его операция `buyout` — в `note` и в отчёт (поля под него нет); `owner_id` — из документа или из псевдонимов позиций (один владелец, иначе в отчёт). «Уступка на компанию» A1–A5, 6 условий 0 % паблишинга, 54 пустые версии песен — только в отчёт. Проверки в отчёте: каждая операция `buyout` принадлежит сделке или legacy-документу из списка; каждая из 2 140 версий с документом `buyout` — источник позиции или в списке исключений.

**Сравнение денег** (в отчёт): пробный прогон в транзакции с откатом (как `scripts/pubv2/load-song-splits.ts`) — `calculate()` с позициями переноса против текущего (с `ZERO_BUYOUTS_FILE` из `.env`): Σ по псевдонимам и месяцам, топ расхождений. `--apply` агент не запускает.

### B7. Документы агента

`CLAUDE.md` (корень): модуль `buyouts` в «Architecture», строка про наложение в «Things that will bite you» (две копии сервиса сплитов, синтетические id, реестр — вход денег), команда переноса; `src/facade/CLAUDE.md`; `docs/agents/01_big_picture.md` по необходимости.

### B8. Уборка после переноса — НЕ в этом запуске

Делается отдельным запуском, только когда владелец сам применил перенос (`migrate.ts --apply`) на живой базе и сверил деньги. До этого агент B8 не трогает (GOAL «Нельзя»). D-запись своя (следующий свободный номер).

Убрать:
1. `facade.buyout` (`src/facade/splits.ts`) и `buyout` сервиса сплитов (`src/modules/splits/service.ts`) — выкуп больше не пишет версии сплита; тесты, которые его зовут, переписать на реестр; e2e-сценарий `scripts/e2e/scenarios/queue-documents.ts` — на сделку реестра.
2. `ZERO_BUYOUTS_FILE`: чтение и вырезание строк в `src/facade/zero-splits-source.ts` (D-320), его тесты, строки в `CLAUDE.md`; `scripts/zero-sync/buyouts-from-rp.ts`. Сам `.env` правит владелец.
3. Старые загрузчики выкупов: `scripts/stage3/apply-buyout-workbook.ts`, `scripts/stage2/load-buyouts.ts` и их строки в `CLAUDE.md` и рецептах (`docs/agents/04_recipes.md`).

Оставить:
- вид документа `buyout` (на нём сделки и операции цены) и операции `buyout`;
- признак `origin = 'buyout'` у старых версий сплитов — история;
- **старые версии сплитов с долей продавца 0 не трогать** (ответ владельца 2026-12-02: «0 так 0»): не восстанавливать подписанные доли, не удалять версии выкупа. Наложение реестра поверх них ничего не меняет.

Проверка: `calculate()` до и после уборки на частной базе с перенесёнными позициями — побайтно равен; DoD как в §1.

## 3. Отчёт

`отчёт_исполнения.md`: по шагу — коммит, D-номер, DoD, ревьюер; вопросы и стопы; числа B6 (позиции по классам, сделки, расхождения денег).
