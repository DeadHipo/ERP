-- Соответствие участника zero-erp нашему псевдониму (D-302): решение «участник сплитов zero-erp — это этот псевдоним
-- ERP». Нужно, чтобы сплиты zero-erp (главный источник сплитов по ISRC) сравнивались и переносились по id, а не по
-- имени. Одна строка на участника; новое решение заменяет старое. Деньги таблицу не читают.

CREATE TABLE IF NOT EXISTS links.zero_participant (
    org_id               text NOT NULL,
    -- id участника (participants.id) в zero-erp; непрозрачная строка, внешнего ключа нет.
    zero_participant_id  text NOT NULL,
    -- имя участника в zero-erp на момент решения: только для чтения человеком.
    zero_name            text NOT NULL,
    artist_id            text NOT NULL,
    -- name_isrc: то же имя и тот же ISRC в обеих системах; name: только то же имя; manual: оператор выбрал сам.
    source               text NOT NULL CHECK (source IN ('name_isrc', 'name', 'manual')),
    decided_by           text NOT NULL,
    decided_at           timestamptz NOT NULL,
    PRIMARY KEY (org_id, zero_participant_id)
);
