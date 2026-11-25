# I-319. Что изменено в существующих файлах `main` (этапы 2–3)

Экраны royalty, этапы 2–3.

## Утверждение

Бэкенд, схемы, миграции, снимок API и снимок реестра интерфейса не тронуты. Изменены 15 существующих файлов:

| файл | что |
|---|---|
| `apps/frontend/src/App.tsx` | 3 ленивых импорта, 4 маршрута под `RoleRoute permission="royalty.view"` |
| `constants/sidebar.ts` | группа «Финансы» с пунктом «Начисления» (I-311) |
| `components/layout/types.ts` | необязательное поле `collapsedLabelKey` |
| `utils/filter-sidebar-items.ts` | две строки: подпись свёрнутого единственного ребёнка |
| `features/layout/path-to-active-id.ts` | одна строка: `/finances/royalty…` → `finances-royalty` |
| `features/settings/access/access-settings-page.tsx` | `'royalty.view'` в `PERMISSION_GROUPS` (долг из `g_review.md`) |
| `locales/ru/common.json`, `locales/en/common.json` | по 187 новых строк и одна изменённая: `royalty.*`, `sidebar.financesRoyalty`, `artists.card.tabs.royalty`, `settings.access.permissions.royalty.view` |
| `components/ui/index.ts` | экспорт трёх чипов |
| `features/artists/card/artist-card-tabs.ts` | вкладка `royalty`, `visibleArtistCardTabs` |
| `features/artists/card/artist-card-layout.tsx` | ряд вкладок из видимых, иконка |
| `features/artists/card/artist-card-routes.tsx` | маршрут вкладки с проверкой права |
| `features/artists/card/artist-card-tabs.spec.ts` | **существующий тест**: ожидаемый список вкладок плюс `'royalty'`; новый тест видимости (I-317) |
| `features/catalog/tracks/track-detail-page.tsx` | ленивый раздел «Начисления» (I-318) |
| `packages/shared/src/index.ts` | экспорт `royalty-chip`, `royalty-money` |

Списки гейтов и остальные тесты `main` не менялись.

## Варианты

Нет: каждая правка — регистрация новой части (маршрут, пункт меню, право, вкладка, раздел, экспорт).

## Выбрано

Единственная правка логики общего кода — `filter-sidebar-items.ts` (I-311). Единственная правка существующего
теста — `artist-card-tabs.spec.ts` (I-317).

## Доказательства

- `git diff --stat` ветки против `1866a0de`: числа — в записи I-320.
- Снимок API: гейт `api-contract-snapshot-check` — код 0 без публикации. Снимок реестра интерфейса: гейт
  `registry-snapshot-check` — код 0 без публикации (фича вне `features/cabinet`).
- Локали правились вставкой текста, а не пересборкой файла: в `git diff` каждого файла только добавленные строки и одна
  строка с добавленной запятой.

## Что сломается, если неверно

- Ключ `royalty` верхнего уровня в локалях новый; пересечений с существующими ключами нет (до правки
  `grep '"royalty": {'` в `common.json` — 0 строк).
- `es` и `pt` новых ключей не получили: они берут `en` (ответ §10.9).

## Аудит

**Принято** — в коммите 55 файлов, все под `apps/frontend/src` и `packages/shared/src`; существующих файлов изменено 15, как в таблице.

Независимая проверка этапов 2–3, 2026-11-25, коммит `1dfb6082`. `git diff --name-only 1866a0de 1dfb6082`: вне этих двух папок — 0 файлов; `apps/backend`, `packages/shared/src/schemas` и снимки — 0 изменений. Гейты снимков в моём прогоне: API 941 маршрут / 19 076 полей, реестр интерфейса — хэш равен закоммиченному. В добавленных строках нет имён, адресов почты и UUID; ISRC в спеках — выдуманный `QZES72512345`.
