# I-313. Чипы: причина ожидания, слой доли, категория; подписи причин по смыслу ERP

Экраны royalty, этап 2.

## Утверждение

1. Три перечисления показываются чипами: причина ожидания (11 значений схемы), слой доли (`split`, `top`, `carve`),
   категория (`B`, `C`).
2. Цвета — функции в `packages/shared/src/royalty-chip.ts`; обёртки — `components/ui/royalty-chips.tsx`; подписи —
   `utils/royalty-labels.ts` и ключи `royalty.reasons.*`, `royalty.layers.*`, `royalty.categories.*` в `ru` и `en`.
3. У причины две подписи: короткая (чип, плитка) и предложение (подсказка чипа и плитки, строка над очередью).
   Предложение совпадает по смыслу с подписью ERP (`packages/shared/src/reasons.ts`).
4. Цвет причины: нет документа — `warning`; нет привязки или записи в каталоге — `danger`; допущение — `accent`.

## Варианты

1. Одна длинная подпись ERP в чипе.
2. Короткая подпись в чипе и предложение в подсказке (выбрано).

## Выбрано

Вариант 2: подпись ERP длиной до 60 знаков в ячейке таблицы обрезается.

| причина | ERP (`reasons.ts`) | предложение `ru` |
|---|---|---|
| `split_unconfirmed` | split row without an approved document | Строка сплита без утверждённого документа |
| `rule_unconfirmed` | top, carve or sublabel rule without an approved document | Правило «верх» или «вычет» без утверждённого документа |
| `assumption` | assumption (a decision not yet backed by an approved document) | Допущение: решение, которое ещё не подтверждено утверждённым документом |
| `artist_without_owner` | artist without an owner | У артиста нет владельца |
| `owner_unconfirmed` | owner not confirmed | Владелец не подтверждён |
| `label_unmapped` | Believe label string not mapped to a label | Строка лейбла из отчёта Believe не сопоставлена ни с одним лейблом |
| `no_split` | ISRC without a split: the label share waits | У ISRC нет сплита: доля лейбла ждёт |
| `unknown_pair` | ISRC/UPC pair not in the catalogue | Пары ISRC и UPC нет в каталоге |
| `no_isrc` | line without ISRC | Строка отчёта без ISRC |
| `publishing_terms_unconfirmed` | publishing terms without an approved document | Условия паблишинга без утверждённого документа |
| `writer_unmapped` | writer not linked to an owner | Автор не привязан к владельцу |

В `rule_unconfirmed` нет слова «саблейбл»: схема zero-erp знает слои `split`, `top`, `carve`, правила саблейбла в
ядре нет с D-232.

## Доказательства

- Спек `packages/shared/src/royalty-chip.spec.ts` (5 тестов): цвет есть у каждой причины схемы и ни у одной лишней;
  слои и категории равны перечислениям схемы раскладки трека.
- Спек `apps/frontend/src/utils/royalty-labels.spec.ts` (7 тестов): подпись и предложение у каждой причины в `ru` и
  `en`; в локалях нет причины, которой нет в схеме; ключевые слова смысла в русских предложениях; набор ключей
  `royalty.*` в `ru` и `en` одинаков (123 ключа).
- Поле `kind` доли не показывается: в схеме это свободная строка, не перечисление.

## Что сломается, если неверно

- Новая причина в ядре без строки в локалях: чип покажет сырой код (запасной путь), тест локалей упадёт.
- `es` и `pt` берут английские подписи (ответ §10.9).

## Аудит

**Принято** — три перечисления показаны чипами; подписи 11 причин совпадают по смыслу с `packages/shared/src/reasons.ts` ERP.

Независимая проверка этапов 2–3, 2026-11-25, коммит `1dfb6082`. Сверено построчно: 11 из 11 причин, `ru` и `en`. Наборы новых ключей в `ru` и `en` равны: по 126 ключей (123 под `royalty.*` и три вне: `sidebar.financesRoyalty`, `artists.card.tabs.royalty`, `settings.access.permissions.royalty.view`); удалённых и изменённых ключей 0; переменные `{{…}}` совпадают; ключей, которые код зовёт, но локаль не знает, 0; лишних ключей 0.
