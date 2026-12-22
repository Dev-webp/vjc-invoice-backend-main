-- Additional fee items per service. Management adds, renames and removes these
-- in Service Master. They carry no GST and no discount. Removed items are
-- deactivated (active = FALSE), never deleted, so old invoices keep their history.
CREATE TABLE IF NOT EXISTS item_addons (
  id          SERIAL PRIMARY KEY,
  item_id     INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  label       TEXT NOT NULL,
  amount      NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (amount >= 0),
  active      BOOLEAN NOT NULL DEFAULT TRUE,
  sort_order  INTEGER NOT NULL DEFAULT 0,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS item_addons_item_idx ON item_addons (item_id);
