-- Реестр выкупов мастера (D-321): сделка (сторона договора, документ вида buyout или «ждёт договора») и её позиции
-- ISRC × псевдоним продавца. Позиция не пишет версии сплита: фасад накладывает её на ответ модуля сплитов при чтении
-- (facade/buyouts-overlay.ts). Деньги берут месяц start_date целиком (M52); конца у позиции нет, ошибочную отменяют.
-- FOREIGN KEY только внутри схемы (D-121).

CREATE SCHEMA IF NOT EXISTS buyouts;

CREATE TABLE IF NOT EXISTS buyouts.deals (
  org_id        text NOT NULL,
  id            text PRIMARY KEY,
  owner_id      text NOT NULL,           -- owners.owners, сторона договора
  label_id      text,                    -- лейбл-покупатель (из документа)
  document_id   text,                    -- owners.documents вида buyout; NULL = «ждёт договора»
  note          text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  created_by    text NOT NULL,
  cancelled_at  timestamptz, cancelled_by text, cancel_reason text,
  CHECK ((cancelled_at IS NULL) = (cancelled_by IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS deals_document ON buyouts.deals (org_id, document_id) WHERE document_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS buyouts.items (
  org_id         text NOT NULL,
  id             text PRIMARY KEY,
  deal_id        text NOT NULL REFERENCES buyouts.deals (id),
  isrc           text NOT NULL CHECK (isrc ~ '^[A-Z]{2}[A-Z0-9]{3}[0-9]{7}$'),
  artist_id      text NOT NULL,          -- owners.artists, псевдоним продавца
  bought_points  numeric(9,6) CHECK (bought_points IS NULL OR (bought_points > 0 AND bought_points <= 100)),  -- NULL = вся доля
  buyout_date    date NOT NULL,          -- дата выкупа (любой день)
  start_date     date NOT NULL,          -- с какой даты действует; по умолчанию = buyout_date, галочка «с самого начала» = 1970-01-01
  source         text NOT NULL CHECK (source IN ('manual','migration')),
  created_at     timestamptz NOT NULL DEFAULT now(),
  created_by     text NOT NULL,
  cancelled_at   timestamptz, cancelled_by text, cancel_reason text,
  CHECK (start_date <= buyout_date)
);
CREATE UNIQUE INDEX IF NOT EXISTS items_key ON buyouts.items (org_id, isrc, artist_id, buyout_date) WHERE cancelled_at IS NULL;
CREATE INDEX IF NOT EXISTS items_deal ON buyouts.items (org_id, deal_id);
CREATE INDEX IF NOT EXISTS items_isrc ON buyouts.items (org_id, isrc) WHERE cancelled_at IS NULL;
