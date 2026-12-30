ALTER TABLE agreements
  ADD COLUMN IF NOT EXISTS applicant_index INTEGER NOT NULL DEFAULT 0 CHECK (applicant_index >= 0),
  ADD COLUMN IF NOT EXISTS service_line_key TEXT NOT NULL DEFAULT 'primary';

DROP INDEX IF EXISTS agreements_one_live_uidx;

CREATE UNIQUE INDEX agreements_one_live_uidx
  ON agreements (invoice_id, service_key, applicant_index, service_line_key)
  WHERE status <> 'Cancelled';
