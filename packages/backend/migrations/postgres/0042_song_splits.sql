-- Сплит песни паблишинга v2 (D-287): решение оператора «деньги этой песни делятся между этими псевдонимами».
-- Песня отчёта часто зарегистрирована на подставного автора, а её деньги принадлежат артистам: одному, нескольким,
-- либо не всем (доля внешнего соавтора остаётся лейблу). Версия сплита действует с месяца valid_from до valid_to
-- (не включая); строки версии — псевдонимы и их доли песни в процентах (сумма не больше 100, остаток — лейблу).
-- Версия без строк = вся песня лейблу (выкуп). Процент автора по-прежнему берётся из условий владельца псевдонима
-- (links.publishing_terms): доля песни × процент владельца. Пока у песни нет версии на дату отчёта, действует связь
-- песни или автора с владельцем (D-279, D-183). История решений — в audit.

CREATE TABLE IF NOT EXISTS links.song_splits (
    org_id         text NOT NULL,
    id             text PRIMARY KEY,
    song_id        text NOT NULL,
    -- автор песни (песня никогда не меняет автора, D-190): для чтения без модуля pubv2.
    songwriter_id  text NOT NULL,
    valid_from     date NOT NULL,
    valid_to       date,
    -- manual: оператор задал сам; import: загружено из распределения прошлых периодов.
    source         text NOT NULL CHECK (source IN ('manual', 'import')),
    note           text,
    decided_by     text NOT NULL,
    created_at     timestamptz NOT NULL,
    CHECK (valid_to IS NULL OR valid_to > valid_from)
);

CREATE UNIQUE INDEX IF NOT EXISTS song_splits_start ON links.song_splits (org_id, song_id, valid_from);

CREATE TABLE IF NOT EXISTS links.song_split_rows (
    org_id     text NOT NULL,
    split_id   text NOT NULL,
    artist_id  text NOT NULL,
    -- доля песни в процентах: больше 0, не больше 100.
    share      numeric(9, 6) NOT NULL CHECK (share > 0 AND share <= 100),
    PRIMARY KEY (org_id, split_id, artist_id)
);
