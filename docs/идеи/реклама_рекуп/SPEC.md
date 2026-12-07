# SPEC: реклама — расход как факт, правила no-recoup, носитель невозмещённого (шаги R1–R7)

К `GOAL.md`. Коротко для владельца — `README.md`. Аудиты первой редакции — `аудит/01_код.md`, `02_деньги.md`,
`03_экраны_и_данные.md`; эта редакция их учитывает (ссылки вида «А1-3» = аудит 01, находка 3). Третья редакция
(2026-12-07, вечер): расход упрощён до факта, записи Main не переносятся (§1 п. 8–10).
Пути бэкенда от `packages/backend/`, фронта от `packages/frontend/`.
Решения владельца — §1; открытые вопросы — §8 (до ответа — рекомендация, отмеченная в D-записи).

## 0. Перед началом

```bash
R=/Users/nearlydeadhipo/Desktop/0to8/ERP
W=$R/.claude/worktrees/ads-recoup
git -C $R worktree add -b feature/ads-recoup $W feature/fable-003
cd $W && ln -s $R/.env .env && mkdir -p data/test-tmp && npm ci
```

Прочитай: `CLAUDE.md` (корень), `src/facade/CLAUDE.md`, `src/modules/ads/CLAUDE.md`, `tests/CLAUDE.md`, `packages/frontend/CLAUDE.md`;
D-025, D-150, D-155…D-157, D-169, D-171, D-181, D-203, D-217, D-231…D-233, D-311, D-328, D-330, D-332 в `docs/97_принятые_решения.md`;
код `src/facade/ads.ts`, `ads-api.ts`, `calculation.ts` (блок «Advertising» и `Modules`), `modules.ts`, `sublabel-report.ts`,
`scope.ts` (`scoped()`), `buyout-closing.ts` (как подменяют `modules.buyoutItems`), `src/modules/ads/*`,
`src/modules/links/schema.ts` (`sublabelTerms`), `src/api/routes/ads.ts`, `src/api/audit.ts`, `scripts/zero-sandbox/core.ts`
(заглушка `ads`), фронт `src/pages/ads/*`, `pages/catalog/track/TrackPage.tsx`, `pages/artists/ArtistPage.tsx`,
P36 (условия саблейблов: превью с классами new / closes / unchanged — образец).

Исходный прогон на базовом коммите: typecheck, lint, `REQUIRE_STACK=1 npm test`. Красный — Стоп.

## 1. Решения владельца (2026-12-07)

1. **Расход — только факт:** ISRC, месяц, сумма, лейбл-плательщик, комментарий. Вносится руками или вставкой (отчёт
   агентства `isrc / дата / spend` — опция, не основа).
2. **По умолчанию списываем всё.** Расход делится по сплиту месяца (D-155: без MC и строк владельцев-лейблов, нормировано на
   оставшихся), с каждого артиста его часть списывается на 100 %.
3. **Правило no-recoup — исключение, а не перекрытие сплита.** Сплит решает деление, правило — только сколько артист
   возмещает из своей части. Ключ: псевдоним × ISRC × период. **ISRC обязателен.**
4. **Процент**, а не флаг: 0…100 (0 = ничего не списывать).
5. **Основание** — необязательный комментарий. Документа нет.
6. **Невозмещённое** — на носителя: выбранного в правиле; по умолчанию — саблейбл ISRC; иначе лейбл-плательщик.
   **Носитель — только отчёты**, в деньгах невозмещённое — доля лейбла (§8-1 отвечен).
7. Часть артиста с правилом на других артистов не переносится.
8. **В `ads.expenses` остаются только** `id`, `org_id`, `isrc` (обязателен), `month`, `amount_pico` (12 знаков, п. 11), `label_id`, `comment`,
   `deactivated_at`, `deactivated_reason`. Убираются `external_ref`, `source`, `recovery_percent`, `artist_id`, `scope`,
   `migration`, `bearer_sublabel_id` (носитель — только в правилах). Защиты от повтора нет: повтор исправляется деактивацией.
9. **Записи Main не переносятся.** Владелец: дамп → удалить все записи рекламы → загрузить заново через API из выгрузки
   (вторым шагом, его; §5).
10. Открыты `facade/ads.ts` и `facade/calculation.ts` — только под это (§8-0 отвечен).
11. Ответы §8 (2026-12-07): саблейбл ISRC несёт **весь** кусок; владелец — только юридическая сторона, реклама ложится на
    псевдоним; правила — только администраторы; срез к рекламе не привязываем (владелец пересоберёт срез, чтобы свести всё в
    ноль на момент); точность суммы — как у денег везде (12 знаков, в базе тоже); минус после отмены правила — нормально.

## 2. Правила расчёта (точно)

### 2.1 Списание (`allocateAd`)

Статусы расхода: `allocated` | `no_split` | `no_artist` (`pre_allocated` исчезает вместе с `artist_id`).
Для части `part` артиста `a` расхода `ad` по ISRC `i`, месяц `m = monthStart(ad.month)`:

1. `bought` = выкупленное из части (D-330, `takeBought`), `charged = part − bought`.
2. `term` = неотменённое правило `(a, i)`, у которого `valid_from ≤ m < valid_to` (или `valid_to` пусто). Не больше одного (R1).
3. `percent` = `term.recovery_percent`, если правило есть; иначе 100.
4. `recovered = pct(charged, percent)` — та же функция квантования (`exact.ts`), одно умножение.
5. `unrecovered` части = `part − recovered` (вычитанием); из него `bought` — за выкуп, остальное — по правилу.

Итог записи: `unrecovered = amount − Σ recovered`.

Не меняется:
- деление (`distribute` по весам сплита, MC и строки владельцев-лейблов вне деления, D-155, D-233); участия
  (participations) рекламу не несут — правило на псевдоним, который на ISRC только участник, ничего не делает;
- `no_split` / `no_artist`: вся сумма невозмещённая;
- позиции артистов (`adPositionsByOwner`, D-157), охват (`owner-scope.ts`), `balance.ts`, слои;
- часть псевдонима **без владельца** (§8-3): списание считается на псевдоним всегда (`recovered` части), владелец на него
  не влияет. Позиция в книге появляется, когда у псевдонима есть владелец (`adPositionsByOwner` ключует по владельцу,
  `ads.ts:177`), — так же, как его роялти ждёт в C `artist_without_owner`; расчёт с нуля сам поставит списание, как только
  владелец назначен, ничего не теряется. На карточке псевдонима (P12) и в `POST /money/ads/query` списание видно всегда, у части флаг
  `noOwner`, в итогах страницы рекламы — «на псевдонимах без владельца» отдельной суммой (А2-1). Убрать владельца из денег целиком
  (позиции по псевдониму без владельца) — отдельная задача, не эта (позиции, `balance.ts`, выплата).

**Равенство с прежним** (тест; А1-6, А2-9): на расходе с ISRC и без правил новый `allocateAd` даёт те же `parts`
(`artistId`, `ownerId`, `weight`, `amount`, `recovered`), `unrecovered`, `status` и позиции, что прежний на той же записи
с `recoveryPercent = 100`, `artistId = null`. Новые поля части: `termId: null`, `percent: 100`, `bought`, `unrecovered`, `noOwner`.

Правило ничего не меняет и при создании даёт предупреждение (не отказ), если в месяцы его периода псевдоним на ISRC:
не строка сплита (`not_in_split`; в т. ч. только участник), строка MC (`mc_row`), строка владельца-лейбла (`label_row`),
строка с долей 0 (`zero_share`), продавец всей доли (`bought_whole`).

**Задним числом.** Правило действует на все месяцы периода, в т. ч. прошлые. Создание правила увеличивает payable
артиста; закрытие задним числом и отмена — уменьшают; позиция может уйти в минус, выплаченное не защищено (D-155, D-181).
Срез «Кабинет 15.10» к рекламе не привязываем: владелец пересоберёт срез, чтобы свести всё в ноль на момент (§8-5);
предупреждений `before_cut` нет. `asOf` правила не режет:
действуют правила «сейчас», как статусы документов (D-173).

### 2.2 Носитель невозмещённого (только отчёты)

Новый чистый файл `facade/ad-bearer.ts` (вне `calculate()` и вне `ads.ts`; `boundaries.test.ts` не даёт `ads.ts` читать
условия саблейблов — А1-7):

```ts
adBearerPieces(result: AdResult, payerLabelId: string,
               termById: (id: string) => RecoupTerm | undefined,
               sublabelTermAt: (isrc: string, month: string) => { sublabelId: string; percent: Decimal } | undefined)
  → { amount, bearer: { kind: 'label' | 'sublabel'; id }, cause: 'term' | 'bought' | 'no_split' | 'no_artist', artistId | null, termId | null }[]
```

Σ amount = `result.unrecovered` точно (остаток — вычитанием, на крупнейший кусок). Куски: по каждой части до двух —
`bought` и `term` (`part − recovered − bought`); нулевые не выдаются (А2-2); запись `no_split` / `no_artist` — один кусок.

Носитель куска:
- кусок `bought` (за выкупленную долю) — **всегда лейбл-плательщик** (§8-8): выкупленное — доля лейбла, ни правило продавца,
  ни саблейбл ISRC его не несут; так и при выкупе всей доли;
- куски `term`, `no_split`, `no_artist`:
  1. носитель правила (`bearer_sublabel_id`) — только для куска `term`;
  2. саблейбл ISRC: условие `links.sublabel_terms`, действующее на `m` (одно на ISRC в месяц, D-217); несёт **весь кусок**
     (§8-2), не свою долю по условию;
  3. лейбл-плательщик.

Где читается:
- `sublabel-report.ts`: расходы саблейбла = куски с `bearer = этот саблейбл` (вместо записей с `bearerSublabelId`);
  набор ISRC суженного расчёта = ISRC условий саблейбла + ISRC правил с `bearer_sublabel_id` = этот саблейбл (А2-8).
- `POST /money/ads/query` (R4): `grain: bearer` и итог «на псевдонимах без владельца» — по кускам; `adsSummary` / `adSummary`
  уходят вместе с `GET /ads/summary`.
- `getAd`: части с `percent`, `termId`, `bought`, `noOwner`; куски с носителем и причиной.

## 3. Шаги

### R1. Таблицы и модуль (D-340)

Миграция `migrations/postgres/0048_ads_fact_and_recoup_terms.sql`:

```sql
-- 1) расход — только факт; таблица должна быть пустой (порядок выкладки §5): иначе отказ
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM ads.expenses) THEN
    RAISE EXCEPTION 'ads.expenses is not empty: dump and delete the records first (docs/идеи/реклама_рекуп/SPEC.md §5)';
  END IF;
END $$;
ALTER TABLE ads.expenses DROP CONSTRAINT IF EXISTS expenses_org_external_ref_key;
ALTER TABLE ads.expenses
  DROP COLUMN IF EXISTS external_ref, DROP COLUMN IF EXISTS source, DROP COLUMN IF EXISTS recovery_percent,
  DROP COLUMN IF EXISTS artist_id, DROP COLUMN IF EXISTS scope, DROP COLUMN IF EXISTS migration,
  DROP COLUMN IF EXISTS bearer_sublabel_id;
ALTER TABLE ads.expenses ALTER COLUMN isrc SET NOT NULL, ALTER COLUMN label_id SET NOT NULL;
-- сумма с точностью денег (§1 п. 11): пико-доллары (12 знаков), как суммы отчётов (`payable_pico`)
ALTER TABLE ads.expenses DROP COLUMN IF EXISTS amount_cents;
ALTER TABLE ads.expenses ADD COLUMN IF NOT EXISTS amount_pico bigint NOT NULL CHECK (amount_pico > 0);
ALTER TABLE ads.expenses ADD CONSTRAINT expenses_isrc_format CHECK (isrc ~ '^[A-Z]{2}[A-Z0-9]{3}[0-9]{7}$');
DROP INDEX IF EXISTS ads.expenses_artist;

-- 2) правила no-recoup
CREATE TABLE IF NOT EXISTS ads.recoup_terms (
  org_id             text NOT NULL,
  id                 text PRIMARY KEY,
  artist_id          text NOT NULL,                 -- owners.artists, псевдоним
  isrc               text NOT NULL CHECK (isrc ~ '^[A-Z]{2}[A-Z0-9]{3}[0-9]{7}$'),
  recovery_percent   numeric(5,2) NOT NULL CHECK (recovery_percent >= 0 AND recovery_percent <= 100),
  valid_from         date NOT NULL CHECK (extract(day FROM valid_from) = 1),
  valid_to           date CHECK (valid_to IS NULL OR (extract(day FROM valid_to) = 1 AND valid_to > valid_from)),  -- исключительно
  bearer_sublabel_id text,                          -- labels.sublabels; NULL = по умолчанию (§2.2)
  comment            text NOT NULL DEFAULT '',
  created_at         timestamptz NOT NULL DEFAULT now(),
  created_by         text NOT NULL,
  closed_at          timestamptz, closed_by text,
  cancelled_at       timestamptz, cancelled_by text, cancel_reason text
);
CREATE INDEX IF NOT EXISTS recoup_terms_isrc ON ads.recoup_terms (org_id, isrc) WHERE cancelled_at IS NULL;
CREATE INDEX IF NOT EXISTS recoup_terms_artist ON ads.recoup_terms (org_id, artist_id) WHERE cancelled_at IS NULL;
```

Имена индексов и ограничений сверь с живой схемой (`\d ads.expenses`), миграция должна быть идемпотентной.

Даты правила: на экране и в API — **«с месяца» и «по месяц включительно»** (`from`, `to` в `YYYY-MM`); в базе `valid_to` =
месяц после `to` (исключительно, D-025). Закрытие: `lastMonth` включительно → `valid_to = lastMonth + 1 месяц` (А1-15, А3-Б2).

Модуль `ads`: Drizzle-таблицы в `schema.ts` (расход без удалённых полей; `recoupTerms`), репозиторий через `org-scope.ts`.
Сервис расходов: `create(items[])` (ISRC и лейбл обязательны, сумма > 0 до 12 знаков, хранится в пико; `centsToDecimal` в `allocateAd` → пико), `deactivate`, `list`, `get`; `update`
меняет только лейбл и комментарий. Сервис правил:
- `createTerms(items[])` — одна транзакция, всё или ничего; **замена с месяца**: новое правило на пару `(artist, isrc)`,
  начинающееся позже открытого действующего, закрывает его на месяц своего начала (как условия саблейблов, D-217); любое
  другое пересечение — `409 recoup_term_overlap`; совпадающее с действующим — `unchanged`, не пишется (А3-Б1);
- `closeTerm(id, lastMonth)` — `empty_period`, если раньше `valid_from`; позже уже закрытого — нельзя;
- `cancelTerm(id, reason)` — пересчитывает и прошлое; закрытое им правило **не открывается**;
- `updateTermComment(id, comment)` — единственная правка;
- `listTerms(filter: { artistId?, isrc?, isrcs?, at?, bearerSublabelId?, includeCancelled? })`, `activeTerms()`.

**Форма для расчёта** (А1-1): `Modules.adTerms: { activeTerms(): Promise<readonly RecoupTerm[]> }` — как `Modules.buyouts`;
открыть в `facade/modules.ts`; заглушки `adTerms: { activeTerms: () => Promise.resolve([]) }` в `scripts/zero-sandbox/core.ts`
и везде, где `Modules` собирают вручную (`grep -rn "buyouts: {" src scripts tests`); строка в `boundaries.test.ts`.

**Все, кто читает удалённые поля** — перевести или убрать (`grep -rn "recoveryPercent\|recovery_percent\|pre_allocated\|bearerSublabelId\|externalRef\|external_ref\|\.scope\b\|migration" src scripts ../frontend/src ../shared/src` в части рекламы): `ads-api.ts`, `sublabel-report.ts`, сигналы (`adOutsideBook`, «реклама без лейбла»), `as-of.ts`,
проверки аудита D-150, `api-schemas.ts` / `api-responses.ts`, MCP-описания, загрузчик `scripts/mvp/load.ts` (шаг рекламы из
Main — удалить шаг), `assign-label-books --step ads`, `scripts/zero-sandbox/*` (загрузка рекламы в песочницу), `scripts/reconcile/*`
и прочие скрипты над записями Main — удалить или перевести; что удалено — перечислить в D-340.

Инфраструктура: `tests/org-scope.test.ts` (счётчик таблиц); `scripts/zero-sandbox/transfer.ts` (`NO_HOME`);
`src/modules/ads/CLAUDE.md`; `engine-sync --check`, если есть.

Тесты модуля: расход без ISRC / лейбла — отказ; правила: месяц, «по месяц» включительно, замена с месяца, пересечение
(в пакете и с существующим), `unchanged`, закрытие, отмена, изоляция организаций; миграция на непустой таблице — отказ.

### R2. Деньги (D-340)

Только это:
- `facade/calculation.ts`: прочитать `m.adTerms.activeTerms()` в том же `db.snapshot`, что и расходы (если расходы есть);
  передать в `AdContext` `termAt(artistId, isrc, month)`.
- `facade/ads.ts`: §2.1 — убрать ветку `pre_allocated` и процент записи; `AdContext.termAt` — необязательный (тесты
  собирают `AdContext` литералом); `AdPart` получает `termId`, `percent`, `bought`, `unrecovered`, `noOwner`.

Не трогать: слои, `balance.ts`, `owner-scope.ts`, `scope.ts`, остальное `calculation.ts`.

Тесты `tests/ads.test.ts` (переписать случаи с `artistId` / процентом записи на правила): пример владельца (200 $,
A 25 / B 25 / лейбл 50; A 0 % → A 0, B 100, невозмещено 100); 50 %; 100 %; правило + частичный выкуп (два куска); MC;
вне сплита; участник; доля 0; граница месяца; закрытое; отменённое; без владельца (`noOwner`); равенство с прежним (§2.1).
Golden со старыми ручными записями — перевести на правила с теми же ожидаемыми числами, где это возможно, иначе — новый
golden и запись в D-340, какой старый снят и почему. Новый golden: пример владельца через позиции артистов.
`exactness.test.ts` — без изменений.

### R3. Носитель (D-341)

`facade/ad-bearer.ts` (§2.2), `sublabel-report.ts`, `ads-api.ts`. `tests/ad-bearer.test.ts`: порядок носителей; два куска
«выкуп + правило»; Σ кусков = `unrecovered`; саблейбл ISRC по условию месяца; носитель по правилу на ISRC без условия
этого саблейбла попадает в его отчёт.

### R4. API (D-342)

`src/api/operations.ts` (`access: org`, `ability`), схемы `packages/shared/src/api-schemas.ts` / `api-responses.ts`
(каждое поле с `.describe()`), роуты в `src/api/routes/ads.ts` **до** `GET /ads/:id` (А1-20), `tests/helpers/manager-answers.ts`
(только добавлять; строки удалённых операций — убрать вместе с операцией), сценарий `tests/api-contract.test.ts`,
`packages/frontend/src/api/coverage.ts`.

Образцы (решение владельца 2026-12-07): каталог — как `GET /tracks/catalog` / `GET /releases/catalog` (страница ключей),
деньги — как `POST /money/master/query` (список ключей + разрез, `readOnly`), запись — **preview / apply**, как
`POST /releases/preview` и `/releases/preview/apply` (не `dryRun`). Деньги в ответах — десятичные строки.

**Таблица по ISRC и деньги рекламы**

| операция | ability | что |
|---|---|---|
| `GET /ads/catalog` | `read_money`, ads, label | страница ISRC, на которые есть активные расходы (под `?label=` — расходы, оплаченные лейблом). `q` — название (мета трека), псевдоним строки сплита или участия, ISRC — тот же подбор, что у `/tracks/catalog`; `artistId` — только переход с карточки артиста: ISRC, где у псевдонима есть строка сплита в любой версии (как `artistId` у `/splits/catalog`; у расхода артиста нет); `from` / `to`; `hasTerm` (есть действующее или закрытое правило no-recoup); `sort` `isrc` / `title` / `spend`, `dir`; страницы (50, до 500). В строке: `isrc`, `spend` (Σ сумм активных расходов — сложение фактов, без `calculate()`), `expenses` (число записей), `terms` (число правил), `firstMonth` / `lastMonth`. Названия — `POST /tracks/query` |
| `POST /money/ads/query` | `read_money`, ads, label; `readOnly` | раскладка рекламы. Тело: `isrcs?` (1…1000; **без него — всё** под фильтрами: итоги страницы), `from?` / `to?`, `artistIds?` (оставить строки этих псевдонимов), `grain`: `isrc` \| `month` \| `isrc,month` \| `artist` \| `artist,isrc` \| `artist,isrc,month` \| `bearer`. Строка: ключи разреза; `spend` (расход), `charged` (списано с артистов), `unrecovered` (не возмещено). В разрезах с `artist`: `artistId` (`null` — строка `no_split` / `no_artist`, вся сумма не возмещена), `part` (часть расхода по сплиту), `bought`, `charged`, `unrecovered`, `noOwner`; с `month` ещё `share` (подписанная доля месяца), `percent` (процент рекупа), `source` (`default` / `term` / `bought` / `mc` / `label_row` / `zero_share`), `termId`, `termComment`, носитель по §2.2. `bearer`: по носителю (саблейбл / лейбл-плательщик) — сумма невозмещённого и куски (`term` / `bought` / `no_split` / `no_artist`). `totals` — суммы всех строк |

`POST /money/ads/query` считает один суженный `calculate()` (`scoped(modules, { isrcs, publishingLines: false })`; без
`isrcs` — `{ publishingLines: false }`) и берёт `calc.ads` этих ISRC, периода и плательщика; `scope.ts` не меняется
(расходы фильтруются после расчёта, как в `reports.ts`). Это **та же раскладка, что читает баланс**: тесты — `tests/scope.test.ts`
(суженный = полный), и на одном наборе данных Σ `charged` по псевдониму (`artistIds = [id]`, `grain: artist`, без `isrcs`)
= `adsCharged` в его балансе (`artistBalance`), Σ по владельцу = `adsCharged` владельца; Σ `bearer` = Σ `unrecovered`.

**Расходы — факт** (права как сейчас у `/ads`: `label`, `record`)

| операция | ability | что |
|---|---|---|
| `GET /ads` | `read_money`, ads, label | записи: `isrc`, `from` / `to`, `includeInactive`, страницы. Фильтры `artistId`, `ownerId`, `status` убрать (артист и статус — раскладка, а не запись: `POST /money/ads/query`) |
| `GET /ads/:id` | `read_money`, ads, record | запись и её раскладка (части, процент, источник, куски невозмещённого с носителем) |
| `POST /ads/preview` | `write`, ads, label; `preview: true` | `items[]` = `isrc`, `month`, `amount` (десятичная строка, до 12 знаков), `labelId`, `comment?` (удалённые поля — `400`). Ничего не пишет, без строки аудита. По строке: `new` или ошибка; предупреждения `no_split`, `outside_book` (`adOutsideBook`), `same_as` (на ISRC × месяц × сумма уже есть активная запись — подсказка о повторе, не отказ, с id записи); по строке и итогом — сколько это спишет с артистов и сколько останется невозмещённым (суженный `calculate()` по ISRC строк с черновыми расходами) |
| `POST /ads/apply` | `write`, ads, label | те же `items[]`; проверка повторяется в одной транзакции, запись всё или ничего (`201`, `created[]`); ошибка строки — `422 ads_invalid` с `details.rows` |
| `PATCH /ads/:id` | `write`, ads, record | только `labelId`, `comment`; сумму, месяц и ISRC не правят — деактивация и новая запись |
| `POST /ads/:id/deactivate` | `write`, ads, record | `reason` |

**Правила no-recoup** (А1-3, А3-Б7: у правила нет плательщика) — чтение `read_money` / `org`, запись `approve` / `org` (§8-4)

| операция | ability | что |
|---|---|---|
| `GET /ads/recoup-terms` | `read_money`, ads, org | фильтры `artistId`, `isrc`, `at`, `bearerSublabelId`, `includeCancelled`, страницы |
| `POST /ads/recoup-terms/preview` | `approve`, ads, org; `preview: true` | `items[]`, каждая строка — действие: `{ action: 'set', artistId, isrc, recoveryPercent, from, to?, bearerSublabelId?, comment? }` \| `{ action: 'close', id, lastMonth }` \| `{ action: 'cancel', id, reason }`. Ничего не пишет, без строки аудита. Класс строки: `new` / `closes <id>` / `unchanged` / `overlap` / `closes` / `cancels` / ошибка; предупреждения §2.1; по псевдониму × ISRC × месяцу «списывалось / станет» и изменение позиции |
| `POST /ads/recoup-terms/apply` | `approve`, ads, org | те же `items[]` и `expected[]` — классы, которые видел оператор; классификация повторяется в одной транзакции, всё или ничего (`201`, `created[]`, `closed[]`, `cancelled[]`); класс другой — `409 recoup_terms_changed` (`details.rows`: превью заново), пересечение — `409 recoup_term_overlap` |
| `PATCH /ads/recoup-terms/:id` | `approve`, ads, org | только `comment` (деньги не меняет, без превью) |

Закрытие и отмена — строки apply, а не отдельные кнопки: всё, что меняет деньги задним числом, идёт через превью
(рекомендация, принята владельцем вместе со списком 2026-12-07).

**Превью правил и расходов** (А1-5, А2-10): два суженных `calculate()` по ISRC черновика — с текущими и с черновыми правилами
/ расходами (подмена `modules.adTerms.activeTerms` и `modules.ads.list`, как `modules.buyoutItems` в `buyout-closing.ts`).

**Убираются:** `POST /ads` (его место — `/ads/apply`), `GET /ads/summary` (его итоги — `POST /money/ads/query` без `isrcs`,
по носителям — `grain: bearer`), `dryRun`; `/ads/recoup-view` и `/ads/recoup-terms/:id/close|cancel` прошлых редакций не
создаются. Баланс, позиции, ведомость, выплата — **без новых методов**: они читают ту же раскладку из `calculate()`;
отчёт саблейбла (`/sublabels/:id/report`) — свой метод, читает носителя §2.2.

### R5. Экраны (D-342)

По `packages/frontend/CLAUDE.md` (никакой арифметики денег в браузере — суммы только из ответов; testid; строки `i18n/ru/ads.ts`; `api/coverage.ts`):
- **Страница рекламы** (`AdsPage`): в шапке — `totals` из `POST /money/ads/query` без `isrcs` (за период, под лейблом):
  расход, списано, не возмещено, «на псевдонимах без владельца». Вкладки:
  - **«Треки»** — таблица как каталог треков / релизов: `GET /ads/catalog` (поиск по названию, псевдониму, ISRC; сортировка
    по сумме) + названия `POST /tracks/query` + деньги видимой страницы `POST /money/ads/query` (`grain: isrc`): ISRC,
    название, расход, списано, не возмещено, правил. Раскрытие строки — `grain: artist,isrc,month` этого ISRC;
  - **«Расходы»** — записи `GET /ads`; «Добавить» (форма) и «Добавить списком» (R6) — обе через preview → apply;
  - **«No-recoup»** — `GET /ads/recoup-terms`, фильтры (артист, ISRC, носитель, действует в месяце); закрыть / отменить
    — строкой apply через превью;
  - **«Носители»** — `grain: bearer`.
- **Формы расхода** (`AdDialogs`): ISRC, месяц, сумма, лейбл, комментарий → превью (что спишется с кого) → сохранить; поля
  процента, артиста, носителя (`BearerField`), ссылки, области убрать.
- **Карточка трека** (`TrackPage`), «Реклама»: таблица `POST /money/ads/query` (`isrcs: [isrc]`, `grain: artist,isrc,month`)
  с выбором месяца: артист, доля, часть расхода, «Рекуп» (100 % серым = по умолчанию; процент правила выделен; «MC» /
  «лейбл» / «выкуплено» / «доля 0»), списано, не возмещено, носитель, «ждёт владельца», комментарий правила. Щелчок по
  проценту → диалог правила (процент, с месяца, по месяц включительно, носитель-саблейбл, комментарий) → превью →
  сохранить. Ниже — расходы трека (`GET /ads?isrc=`) и правила трека (история, закрыть с месяца, отменить, комментарий).
- **Карточка артиста** (`ArtistPage`), «Реклама»: треки с рекламой (`GET /ads/catalog?artistId=`) и его деньги рекламы
  (`POST /money/ads/query`, `artistIds: [id]`, `grain: artist,isrc` или `artist,isrc,month`); итог = `adsCharged` его
  баланса. Раздел «No-recoup» — его правила; «Добавить» — треки, где он строка сплита не MC с долей > 0 хотя бы в одной
  версии (А3-Б4), с галочками → превью по строкам (`overlap` снимается галочкой) → apply.
- **Страница расхода** (`AdPage`, `GET /ads/:id`): у части — процент и причина («списывается», «no-recoup N %», «выкуплено»,
  «ждёт владельца»), куски невозмещённого с носителем.

e2e (следующий номер): расход руками через превью → правило на трек 0 % → превью → «0 %» в таблице трека → вкладка
«Треки»: списано и не возмещено, раскрытие по артистам; расход: у артиста 0, носитель; замена с месяца одним сохранением;
закрытие через превью; добавление с карточки артиста на два трека. Существующие e2e рекламы — перевести на новую форму.

### R6. Вставка списком (D-343)

**Опция, не основа.** «Добавить списком» (`pages/ads/parse-batch.ts` + `POST /ads/preview` → `POST /ads/apply`): колонки `ISRC; дата; сумма; [комментарий]`
(табы или `;`), лейбл — один на вставку, выбирается в диалоге. Строка в старом формате с процентом / ссылкой (больше
4 колонок или числовая 4-я колонка) — ошибка строки «колонки процента и ссылки больше нет» (не молчаливое чтение, А1-9).
- **Дата:** `YYYY-MM`, `YYYY-MM-DD`, `DD.MM.YYYY` → месяц.
- **Сумма:** убираются `$` и пробелы; `1 040,50` и `1,040.50` (если есть и запятая, и точка — последняя десятичная);
  до 12 знаков после запятой, без округления (§8-6); больше — ошибка строки; ошибочные строки показаны и не отправляются.
- **До записи** — `POST /ads/preview`: `no_split`, `outside_book`, `same_as` предупреждениями; строки с `same_as` по
  умолчанию сняты галочкой.

Тесты: `parse-batch` (форматы, старый формат — ошибка), e2e: вставка трёх колонок; повторная вставка — все строки `same_as`.

### R7. Документы (без D)

`CLAUDE.md` корня (абзац в «Things that will bite you»: расход — факт, no-recoup, носитель, `Modules.adTerms`, миграция 0048
на пустой таблице), `src/modules/ads/CLAUDE.md`, `src/facade/CLAUDE.md`, `docs/agents/04_recipes.md`, `отчёт_исполнения.md`.

## 4. DoD шага

typecheck, lint, `REQUIRE_STACK=1 npm test` (с замком и последовательно на нагруженной машине, `tests/CLAUDE.md`),
`npm run build:client`; для R5–R6 ещё `ZERO_SPLITS_FILE= npm run e2e` (замок `data/test-tmp/e2e.lock`). D-запись в 97 +
строка в `docs/agents/03_decision_index.md`. D-340 — R1–R2, D-341 — R3, D-342 — R4–R5, D-343 — R6 (если заняты — следующие).

## 5. Вне задачи и порядок выкладки (владелец)

Вне задачи: перенос записей Main; загрузка из выгрузки по API (второй шаг владельца, отдельная задача); носитель в
деньгах; правило без ISRC; реклама паблишинга; загрузка файла xlsx/csv.

**Порядок выкладки** (А1-2; миграция откажет на непустой таблице):
1. дамп живой базы (`pg_dump`, как в D-338);
2. удалить все записи `ads.expenses` организации;
3. `npm run migrate:pg` (0048) на живой `erp`;
4. слияние ветки и перезапуск `api` / `stage`;
5. загрузка расходов через API из выгрузки (второй шаг).

**Что это сделает с деньгами** — сказать владельцу до шага 2 (§6): удаление 2 686 записей Main снимает все рекламные
списания с артистов (сейчас 799 644,09 $ возмещается артистами), позиции вырастут до загрузки новых данных; срез «Кабинет 15.10» владелец
пересоберёт после загрузки.

## 6. Проверка на живой базе (только чтение)

После R3: `scripts/ads/drop-impact.ts` (только чтение): по каждому псевдониму и книге — списание рекламой сейчас, позиция
сейчас и позиция без рекламы. Файл в `data/mvp-load/ads/<дата>/`, числа — в
`отчёт_исполнения.md`, чтобы владелец видел цену шага 2 до удаления.

## 7. Числа живой базы на 2026-12-07

2 686 активных записей рекламы (все из Main, разнесены на артиста вручную; 33 без ISRC), месяцы 2023-12…2026-08;
расходы 1 019 513,08 $, возмещено артистами 799 644,09 $, невозмещено 219 868,99 $. Условий саблейблов 900 (все 50 %,
без пересечений). Псевдонимов без владельца 836 (на 4 554 ISRC в действующем сплите не MC с долей > 0). MC-псевдонимов 69.

## 8. Вопросы владельцу

Отвечены 2026-12-07:
0. Открыть `ads.ts` и `calculation.ts` — да.
1. Носитель — только отчёты.
2. Саблейбл ISRC несёт весь кусок.
3. Владелец — юридическая сторона, реклама ложится на псевдоним (§2.1, «без владельца»).
4. Правила — только администраторы (`approve` / `org`).
5. Срез к рекламе не привязываем, владелец пересоберёт его.
6. Сумма — 12 знаков, в базе пико.
7. Минус после отмены правила задним числом — нормально.

Отвечен 2026-12-08:
8. Невозмещённое за выкупленную долю несёт **лейбл-плательщик**, за часть по правилу — саблейбл (носитель правила, иначе
   саблейбл ISRC, иначе плательщик). Пример: 200 $, A 25 / B 25, A продал половину доли, правило A 0 % с носителем X →
   A 0, B 100; в отчётах 50 $ — лейбл, 50 $ — X. Выкуп всей доли — весь кусок продавца на лейбле, в отчёт саблейбла ISRC
   он не попадает.
