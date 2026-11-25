# I-167. ClickHouse читается после закрытия снимка PostgreSQL и сверяется с заданиями снимка

Фаза 2, задача 3 (§14.3.3): модуль `apps/backend/src/earnings`. Коммиты: ERP `6afcf3c`, zero-erp `feature/royalty-engine` поверх `d14349b`.
Пути zero-erp — от корня репозитория, пути ERP — от `packages/backend/`.

## Утверждение

Одна транзакция `REPEATABLE READ` читает справочники, операции, паблишинг и опубликованные задания Believe. Запрос
к ClickHouse идёт после её закрытия. Каждое задание из ответа ClickHouse обязано быть опубликованным заданием снимка
(`status = loaded`, `verifiedAt` не пуст) под тем же лейблом; иначе отказ (`believe_job_not_published`,
`believe_job_under_other_label`). Опубликованное задание снимка без строк в индексе публикации — счётчик
`believe_file_without_units`.

`zero_module.md` §2.2 говорит «сверяется в той же транзакции чтения». Сверка идёт с тем же снимком, но транзакция
к этому времени закрыта.

## Варианты

1. Держать транзакцию PostgreSQL открытой на время запроса к ClickHouse.
2. Закрыть транзакцию, затем читать ClickHouse и сверять с прочитанным списком заданий.
3. Читать ClickHouse первым.

## Выбрано

Вариант 2. Снимок фиксируется первым запросом транзакции; всё, с чем сверяется ответ ClickHouse, к этому моменту уже
прочитано, поэтому открытая транзакция ничего не добавляет, а соединение держала бы 2–3 секунды. Вариант 3 пропускает
задание, опубликованное между чтениями: в PostgreSQL оно есть, строк нет, отказа нет.

## Доказательства

- Порядок чтений: `apps/backend/src/earnings/earnings-calculation.service.ts`, метод `read`.
- Признак опубликованного задания: `apps/backend/src/imports/import-lifecycle.service.ts:25-28`.
- Тесты: `believe-units.reader.spec.ts` — «refuses a job that is not a published load of the snapshot, or that stands
  under another label», «counts a published load without lines»; `earnings-isolation.spec.ts` — «reads PostgreSQL in
  one read-only REPEATABLE READ transaction».

## Что сломается, если неверно

- Задание, снятое с публикации между снимком и чтением ClickHouse, даёт расчёт без его единиц и только счётчик.
  Отказом это сделать нельзя: два аккаунта Believe на один лейбл дают то же самое законно (I-030: индекс публикации
  держит один файл на лейбл и месяц).
- Если статус `loaded` + `verifiedAt` в PostgreSQL перестанет значить «опубликовано», сверка начнёт отказывать на
  каждом вызове.

## Аудит

Вердикт: **принято.** Сверка заданий ClickHouse со снимком есть в коде (`believe_job_not_published`, `believe_job_under_other_label` — отказы). Окно между снимком и чтением названо.

Ревью фазы 2 (§14.4), 2026-11-25; подробности — `phase2_review.md`.
