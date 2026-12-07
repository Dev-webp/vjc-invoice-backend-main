-- Step 2: services master — pricing mode, GST rate, SAC, versions, deactivate, audit.
-- Run once against the invoice database before deploying this change.

ALTER TABLE items ADD COLUMN IF NOT EXISTS price_mode TEXT NOT NULL DEFAULT 'exclusive'
  CHECK (price_mode IN ('exclusive', 'inclusive'));
-- No default for the rate: every service must state its GST rate explicitly.
ALTER TABLE items ADD COLUMN IF NOT EXISTS gst_rate_bp INTEGER;
ALTER TABLE items ADD COLUMN IF NOT EXISTS sac TEXT;
ALTER TABLE items ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE items ADD COLUMN IF NOT EXISTS effective_from DATE;
ALTER TABLE items ADD COLUMN IF NOT EXISTS active BOOLEAN NOT NULL DEFAULT TRUE;

-- One row per version of a service's pricing. Old rows are never changed.
CREATE TABLE IF NOT EXISTS item_versions (
  id             SERIAL PRIMARY KEY,
  item_id        INTEGER NOT NULL REFERENCES items(id),
  version        INTEGER NOT NULL,
  price          NUMERIC(14, 2) NOT NULL,
  price_mode     TEXT NOT NULL,
  gst_rate_bp    INTEGER NOT NULL,
  sac            TEXT,
  effective_from DATE,
  changed_by     INTEGER,
  changed_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (item_id, version)
);

-- Append-only record of who changed what.
CREATE TABLE IF NOT EXISTS audit_log (
  id         SERIAL PRIMARY KEY,
  entity     TEXT NOT NULL,
  entity_id  INTEGER,
  action     TEXT NOT NULL,
  actor_id   INTEGER,
  details    JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
