# I-250. W8 закрыт в контроллере; что выключатель не закрывает

Вариант Г, этап 6.

## Утверждение

1. `POST /finance/earnings/post` (W8) закрыт в `finance/finance.controller.ts:78`, перед
   `assertEarningsPostingEnabled()`. `EarningsPostingService` не тронут.
2. `EarningsPostingService.post` зовут три места: `earnings.service.ts` (`post`, `postCorrection`) и этот маршрут.
   Все три закрыты. Ревизии начислений пишет только проводка (`finance/earnings-posting.service.ts:780`): новых
   ревизий при включённом флаге нет.
3. Выключатель намеренно не закрывает:
   - `POST /settlement/runs`, подтверждение и отмена фактов, условия расчётов (`settlement/*.controller.ts`):
     это потребитель R7. Работает на уже записанных ревизиях; их флаг — `SETTLEMENT_POSTING_ENABLED`;
   - правила и политики начислений (`earning-rules`): прогон не создают;
   - `/earnings/soundon/*`: таблицы прогонов не читает и не пишет;
   - чтения прогонов и групп.

## Варианты

1. Проверка в контроллере (предложение `g_map.md` §1.5).
2. Проверка внутри `EarningsPostingService.post`.

## Выбрано

Вариант 1. Вариант 2 закрыл бы все входы одним местом, но правит файл с высоким риском слияния (8 коммитов `main`
за 30 дней) и файл, чей исходный текст читает его спек (`earnings-posting.service.spec.ts:985`).

## Доказательства

- Тест `finance/finance.controller.switch.spec.ts` (3 теста): флаг включён — 409 при открытой и закрытой
  проводке, сервис проводки не вызван; чтение группы открыто; флаг выключен — 403 `posting_disabled` и вызов
  сервиса с теми же аргументами.
- Мутация: без строки — 1 красный (`stage6/dev/mutation-finance.controller.log`).
- Поиск вызовов: `posting.post(` — `earnings.service.ts` дважды; `earningsPostingService.post` — `finance.controller.ts`.

## Что сломается, если неверно

- Новый вызов `EarningsPostingService.post` из другого места пройдёт мимо выключателя. Проверки на это нет.
- Расчёты по уже принятым группам остаются доступны (`POST /settlement/runs`). В копии prod ревизий и принятых
  групп 0. Если на prod они есть, расчёт по числу прогона возможен и при включённом флаге: это уходит в задание
  «расчёты на нашем числе».

## Аудит

**принято.** Вызовов `EarningsPostingService.post` три (`earnings.service.ts:268`, `:371`, `finance.controller.ts:80`), все за отказом. Замечание: теста, который прибивает список вызывающих, нет.
