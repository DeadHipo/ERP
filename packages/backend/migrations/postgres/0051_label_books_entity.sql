-- Книги лейбла (docs/идеи/книги_лейбла, D-425): книга — отдельная сущность. Лейбл остаётся брендом (алиасы, права,
-- договоры, каталог), книга — кошелёк: все финансы лейбла за свою часть истории. У лейбла одна основная книга и
-- сколько угодно других; каждая денежная запись несёт book_id рядом с label_id, и label_id записи всегда равен
-- лейблу её книги (проверяет сервис). Кабинет — аккаунт Believe лейбла (labels.label_accounts, как раньше); в книгу
-- он входит строкой labels.book_cabinets, один кабинет может входить в несколько книг своего лейбла.
-- Внешних ключей между модулями нет (D-121): book_id в других схемах проверяет фасад.

CREATE TABLE labels.books (
    org_id      text NOT NULL,
    id          text PRIMARY KEY,
    label_id    text NOT NULL REFERENCES labels.labels (id),
    name        text NOT NULL CHECK (name <> ''),
    is_main     boolean NOT NULL DEFAULT false,
    created_at  timestamptz NOT NULL DEFAULT now(),
    created_by  text NOT NULL
);
-- имя книги уникально в организации: суммы «по книгам» в ответах подписаны именем
CREATE UNIQUE INDEX books_org_name ON labels.books (org_id, name);
CREATE UNIQUE INDEX books_one_main ON labels.books (label_id) WHERE is_main;
CREATE INDEX books_label ON labels.books (org_id, label_id);

CREATE TABLE labels.book_cabinets (
    org_id      text NOT NULL,
    book_id     text NOT NULL REFERENCES labels.books (id),
    account     text NOT NULL CHECK (account <> ''),
    created_at  timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (org_id, book_id, account)
);

-- основная книга каждого лейбла носит его имя; её кабинеты — аккаунты лейбла
INSERT INTO labels.books (org_id, id, label_id, name, is_main, created_at, created_by)
SELECT org_id, gen_random_uuid()::text, id, name, true, now(), 'migration' FROM labels.labels;

INSERT INTO labels.book_cabinets (org_id, book_id, account, created_at)
SELECT a.org_id, b.id, a.account, a.created_at
FROM labels.label_accounts a JOIN labels.books b ON b.label_id = a.label_id AND b.is_main;

-- book_id в денежных таблицах: существующие строки уходят в основную книгу своего лейбла
ALTER TABLE public.source_files        ADD COLUMN book_id text;
ALTER TABLE pubv2.files                ADD COLUMN book_id text;
ALTER TABLE settlements.operations     ADD COLUMN book_id text;
ALTER TABLE settlements.holds          ADD COLUMN book_id text;
ALTER TABLE settlements.payout_answers ADD COLUMN book_id text;
ALTER TABLE settlements.cuts           ADD COLUMN book_id text;
ALTER TABLE ads.expenses               ADD COLUMN book_id text;
ALTER TABLE audit.actions              ADD COLUMN book_id text;

UPDATE public.source_files t        SET book_id = b.id FROM labels.books b WHERE b.label_id = t.label_id AND b.is_main;
UPDATE pubv2.files t                SET book_id = b.id FROM labels.books b WHERE b.label_id = t.label_id AND b.is_main;
UPDATE settlements.operations t     SET book_id = b.id FROM labels.books b WHERE b.label_id = t.label_id AND b.is_main;
UPDATE settlements.holds t          SET book_id = b.id FROM labels.books b WHERE b.label_id = t.label_id AND b.is_main;
UPDATE settlements.payout_answers t SET book_id = b.id FROM labels.books b WHERE b.label_id = t.label_id AND b.is_main;
UPDATE settlements.cuts t           SET book_id = b.id FROM labels.books b WHERE b.label_id = t.label_id AND b.is_main;
UPDATE ads.expenses t               SET book_id = b.id FROM labels.books b WHERE b.label_id = t.label_id AND b.is_main;
UPDATE audit.actions t              SET book_id = b.id FROM labels.books b WHERE b.label_id = t.label_id AND b.is_main;

-- запись с лейблом всегда несёт книгу, запись без лейбла (старая форма истории и тестов) — без книги
ALTER TABLE public.source_files        ADD CONSTRAINT source_files_book   CHECK ((book_id IS NULL) = (label_id IS NULL));
ALTER TABLE settlements.operations     ADD CONSTRAINT operations_book     CHECK ((book_id IS NULL) = (label_id IS NULL));
ALTER TABLE settlements.holds          ADD CONSTRAINT holds_book          CHECK ((book_id IS NULL) = (label_id IS NULL));
ALTER TABLE settlements.payout_answers ADD CONSTRAINT payout_answers_book CHECK ((book_id IS NULL) = (label_id IS NULL));
ALTER TABLE pubv2.files                ALTER COLUMN book_id SET NOT NULL;
ALTER TABLE settlements.cuts           ALTER COLUMN book_id SET NOT NULL;
ALTER TABLE ads.expenses               ALTER COLUMN book_id SET NOT NULL;

CREATE INDEX source_files_book ON public.source_files (book_id) WHERE status = 'loaded';
CREATE INDEX operations_book ON settlements.operations (book_id);
CREATE INDEX actions_book ON audit.actions (book_id);

-- срез принадлежит книге: имя уникально в книге
DROP INDEX settlements.cuts_name;
DROP INDEX settlements.cuts_label;
CREATE UNIQUE INDEX cuts_name ON settlements.cuts (org_id, book_id, name);
CREATE INDEX cuts_book ON settlements.cuts (org_id, book_id, cut_date);
