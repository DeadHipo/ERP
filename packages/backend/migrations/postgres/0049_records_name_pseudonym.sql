-- D-362 (docs/идеи/операции_без_владельца/план.md, Ш4): финансовая запись всегда называет псевдоним.
-- Операция любого вида, холд и ответ «платить» получают обязательный artist_id (owners.artists). Владелец (owner_id)
-- остаётся в записи как юридическая сторона и в расчёте, колонка не удаляется.
-- Запись без псевдонима дополняется только тогда, когда у её владельца ровно один псевдоним (выбора нет);
-- если после этого остаётся хоть одна запись без псевдонима, миграция отказывает: псевдоним называет оператор.
-- Идемпотентна.

-- 1) ответ «платить» называет псевдоним
ALTER TABLE settlements.payout_answers ADD COLUMN IF NOT EXISTS artist_id text;

-- 2) единственный псевдоним владельца — там, где псевдоним не назван
WITH single AS (
    SELECT org_id, owner_id, min(id) AS artist_id
    FROM owners.artists
    WHERE owner_id IS NOT NULL
    GROUP BY org_id, owner_id
    HAVING count(*) = 1
)
UPDATE settlements.operations o SET artist_id = s.artist_id
FROM single s
WHERE o.artist_id IS NULL AND o.org_id = s.org_id AND o.owner_id = s.owner_id;

WITH single AS (
    SELECT org_id, owner_id, min(id) AS artist_id
    FROM owners.artists
    WHERE owner_id IS NOT NULL
    GROUP BY org_id, owner_id
    HAVING count(*) = 1
)
UPDATE settlements.holds h SET artist_id = s.artist_id
FROM single s
WHERE h.artist_id IS NULL AND h.org_id = s.org_id AND h.owner_id = s.owner_id;

WITH single AS (
    SELECT org_id, owner_id, min(id) AS artist_id
    FROM owners.artists
    WHERE owner_id IS NOT NULL
    GROUP BY org_id, owner_id
    HAVING count(*) = 1
)
UPDATE settlements.payout_answers a SET artist_id = s.artist_id
FROM single s
WHERE a.artist_id IS NULL AND a.org_id = s.org_id AND a.owner_id = s.owner_id;

-- возврат и прощение — псевдоним своей операции
UPDATE settlements.operations o SET artist_id = r.artist_id
FROM settlements.operations r
WHERE o.artist_id IS NULL AND o.operation_ref = r.id AND o.org_id = r.org_id AND r.artist_id IS NOT NULL;

-- 3) отказ, если псевдоним так и не назван
DO $$
DECLARE
    ops bigint; hs bigint; ans bigint;
BEGIN
    SELECT count(*) INTO ops FROM settlements.operations WHERE artist_id IS NULL;
    SELECT count(*) INTO hs FROM settlements.holds WHERE artist_id IS NULL;
    SELECT count(*) INTO ans FROM settlements.payout_answers WHERE artist_id IS NULL;
    IF ops + hs + ans > 0 THEN
        RAISE EXCEPTION 'records without a pseudonym: % operations, % holds, % answers; name the pseudonym first (docs/идеи/операции_без_владельца/план.md)', ops, hs, ans;
    END IF;
END $$;

-- 4) правило в базе
ALTER TABLE settlements.operations ALTER COLUMN artist_id SET NOT NULL;
ALTER TABLE settlements.holds ALTER COLUMN artist_id SET NOT NULL;
ALTER TABLE settlements.payout_answers ALTER COLUMN artist_id SET NOT NULL;
CREATE INDEX IF NOT EXISTS payout_answers_artist ON settlements.payout_answers (org_id, artist_id);
CREATE INDEX IF NOT EXISTS holds_artist ON settlements.holds (org_id, artist_id);
