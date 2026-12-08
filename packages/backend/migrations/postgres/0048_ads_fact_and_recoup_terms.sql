-- D-340 (docs/идеи/реклама_рекуп/SPEC.md R1): рекламный расход — только факт (ISRC, месяц, сумма в пико, лейбл-плательщик,
-- комментарий); исключение из списания — правило no-recoup (псевдоним × ISRC × период, процент 0…100) в ads.recoup_terms.
-- Записи Main не переносятся: перед миграцией владелец делает дамп и удаляет все записи ads.expenses (SPEC §5),
-- на непустой таблице миграция отказывает. Идемпотентна.

-- 1) расход — только факт; таблица должна быть пустой
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM ads.expenses) THEN
    RAISE EXCEPTION 'ads.expenses is not empty: dump and delete the records first (docs/идеи/реклама_рекуп/SPEC.md §5)';
  END IF;
END $$;
ALTER TABLE ads.expenses DROP CONSTRAINT IF EXISTS expenses_org_external_ref_key;
ALTER TABLE ads.expenses DROP CONSTRAINT IF EXISTS expenses_isrc_or_artist;
ALTER TABLE ads.expenses DROP CONSTRAINT IF EXISTS expenses_isrc_scope;
ALTER TABLE ads.expenses
  DROP COLUMN IF EXISTS external_ref, DROP COLUMN IF EXISTS source, DROP COLUMN IF EXISTS recovery_percent,
  DROP COLUMN IF EXISTS artist_id, DROP COLUMN IF EXISTS scope, DROP COLUMN IF EXISTS migration,
  DROP COLUMN IF EXISTS bearer_sublabel_id;
ALTER TABLE ads.expenses ALTER COLUMN isrc SET NOT NULL, ALTER COLUMN label_id SET NOT NULL;
-- сумма с точностью денег: пико-доллары (12 знаков), как суммы отчётов (`payable_pico`)
ALTER TABLE ads.expenses DROP COLUMN IF EXISTS amount_cents;
ALTER TABLE ads.expenses ADD COLUMN IF NOT EXISTS amount_pico bigint NOT NULL CHECK (amount_pico > 0);
-- формат ISRC уже проверяет expenses_isrc_check (0012); пустое значение больше невозможно
DROP INDEX IF EXISTS ads.expenses_artist;

-- 2) правила no-recoup: сколько псевдоним возмещает из своей части расхода по ISRC в периоде
CREATE TABLE IF NOT EXISTS ads.recoup_terms (
  org_id             text NOT NULL,
  id                 text PRIMARY KEY,
  artist_id          text NOT NULL,                 -- owners.artists, псевдоним
  isrc               text NOT NULL CHECK (isrc ~ '^[A-Z]{2}[A-Z0-9]{3}[0-9]{7}$'),
  recovery_percent   numeric(5,2) NOT NULL CHECK (recovery_percent >= 0 AND recovery_percent <= 100),
  valid_from         date NOT NULL CHECK (extract(day FROM valid_from) = 1),
  -- исключительно (D-025): «по месяц включительно» = valid_to − 1 месяц
  valid_to           date CHECK (valid_to IS NULL OR (extract(day FROM valid_to) = 1 AND valid_to > valid_from)),
  bearer_sublabel_id text,                          -- labels.sublabels; NULL = по умолчанию (саблейбл ISRC, иначе плательщик)
  comment            text NOT NULL DEFAULT '',
  created_at         timestamptz NOT NULL DEFAULT now(),
  created_by         text NOT NULL,
  closed_at          timestamptz, closed_by text,
  cancelled_at       timestamptz, cancelled_by text, cancel_reason text,
  CHECK ((cancelled_at IS NULL) = (cancelled_by IS NULL)),
  CHECK ((closed_at IS NULL) = (closed_by IS NULL))
);
CREATE INDEX IF NOT EXISTS recoup_terms_isrc ON ads.recoup_terms (org_id, isrc) WHERE cancelled_at IS NULL;
CREATE INDEX IF NOT EXISTS recoup_terms_artist ON ads.recoup_terms (org_id, artist_id) WHERE cancelled_at IS NULL;
