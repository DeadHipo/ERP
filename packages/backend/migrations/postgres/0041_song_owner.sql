-- Владелец песни паблишинга v2 (D-279): решение оператора «эта песня этого автора принадлежит этому владельцу».
-- Нужна для песен, зарегистрированных «за артиста» на чужого автора (writer-of-record): связь автора с владельцем
-- остаётся для всех его песен, связь песни заменяет её только для этой песни. Одна строка на песню; новое решение
-- заменяет старое, история — в audit.

CREATE TABLE IF NOT EXISTS links.song_owner (
    org_id         text NOT NULL,
    song_id        text NOT NULL,
    -- автор песни (песня никогда не меняет автора, D-190): для чтения без модуля pubv2.
    songwriter_id  text NOT NULL,
    owner_id       text NOT NULL,
    -- recommended: владелец был в подсказке по ISRC или названию; manual: оператор выбрал сам.
    source         text NOT NULL CHECK (source IN ('recommended', 'manual')),
    decided_by     text NOT NULL,
    decided_at     timestamptz NOT NULL,
    PRIMARY KEY (org_id, song_id)
);
