-- Service agreements: created from a lead after the invoice is approved.
-- Editable only while Draft. Once Generated the filled values and the PDF are locked.

-- Details the agreement needs that the customer record does not hold yet.
ALTER TABLE customers ADD COLUMN IF NOT EXISTS father_name     TEXT;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS date_of_birth   DATE;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS occupation      TEXT;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS passport_number TEXT;

CREATE SEQUENCE IF NOT EXISTS agreement_no_seq START 1;

-- One row per service template. The text lives in code (versioned);
-- the values that change over time (defaults) live here and are edited by the chairman.
CREATE TABLE IF NOT EXISTS agreement_templates (
  service_key  TEXT PRIMARY KEY,
  name         TEXT NOT NULL,
  version      INTEGER NOT NULL DEFAULT 1,
  defaults     JSONB NOT NULL DEFAULT '{}'::jsonb,
  active       BOOLEAN NOT NULL DEFAULT TRUE,
  updated_by   INTEGER,
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO agreement_templates (service_key, name, version, defaults)
VALUES ('GOC', 'Germany Opportunity Card', 1,
        '{"blocked_account_text":"Rs 14 - 15 lac","refund_days_text":"45-60 Working days","print_offset_x_mm":0,"print_offset_y_mm":0}')
ON CONFLICT (service_key) DO NOTHING;

CREATE TABLE IF NOT EXISTS agreements (
  id                SERIAL PRIMARY KEY,
  agreement_no      TEXT UNIQUE,
  customer_id       INTEGER NOT NULL,
  lead_id           INTEGER,
  invoice_id        INTEGER NOT NULL,
  service_key       TEXT NOT NULL REFERENCES agreement_templates(service_key),
  applicant_index   INTEGER NOT NULL DEFAULT 0 CHECK (applicant_index >= 0),
  service_line_key  TEXT NOT NULL DEFAULT 'primary',
  template_version  INTEGER NOT NULL,
  status            TEXT NOT NULL DEFAULT 'Draft'
                    CHECK (status IN ('Draft','Generated','Signed','Cancelled')),
  fields            JSONB NOT NULL DEFAULT '{}'::jsonb,
  stamp_paper_no    TEXT,
  stamp_paper_date  DATE,
  pdf_data          BYTEA,
  pdf_sha256        TEXT,
  generated_by      INTEGER,
  generated_at      TIMESTAMPTZ,
  sign_method       TEXT CHECK (sign_method IN ('Physical','Uploaded')),
  signed_file_data  BYTEA,
  signed_file_name  TEXT,
  signed_file_mime  TEXT,
  signed_by         INTEGER,
  signed_at         TIMESTAMPTZ,
  cancelled_by      INTEGER,
  cancelled_at      TIMESTAMPTZ,
  cancel_reason     TEXT,
  replaces_id       INTEGER REFERENCES agreements(id),
  created_by        INTEGER,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- One live agreement per invoice, service, applicant and assigned invoice line.
CREATE UNIQUE INDEX IF NOT EXISTS agreements_one_live_uidx
  ON agreements (invoice_id, service_key, applicant_index, service_line_key) WHERE status <> 'Cancelled';
CREATE INDEX IF NOT EXISTS agreements_customer_idx ON agreements (customer_id);
CREATE INDEX IF NOT EXISTS agreements_lead_idx ON agreements (lead_id);

CREATE TABLE IF NOT EXISTS agreement_events (
  id            BIGSERIAL PRIMARY KEY,
  agreement_id  INTEGER NOT NULL REFERENCES agreements(id),
  event         TEXT NOT NULL,
  actor_id      INTEGER,
  detail        JSONB,
  at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS agreement_events_agreement_idx ON agreement_events (agreement_id, at);

-- Lock rules.
--  Draft      : anything may change.
--  Generated  : only status -> Signed (with the signed file) or -> Cancelled.
--  Signed     : only status -> Cancelled.
--  Cancelled  : nothing.
-- The filled values, the PDF and its fingerprint never change after Generated.
CREATE OR REPLACE FUNCTION agreements_lock_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'Draft' THEN
      RAISE EXCEPTION 'A generated agreement cannot be deleted' USING ERRCODE = '23000';
    END IF;
    RETURN OLD;
  END IF;

  IF OLD.status = 'Draft' THEN
    RETURN NEW;
  END IF;

  IF OLD.status = 'Cancelled' THEN
    RAISE EXCEPTION 'A cancelled agreement cannot be changed' USING ERRCODE = '23000';
  END IF;

  IF NEW.agreement_no      IS DISTINCT FROM OLD.agreement_no
  OR NEW.customer_id       IS DISTINCT FROM OLD.customer_id
  OR NEW.invoice_id        IS DISTINCT FROM OLD.invoice_id
  OR NEW.service_key       IS DISTINCT FROM OLD.service_key
  OR NEW.template_version  IS DISTINCT FROM OLD.template_version
  OR NEW.fields            IS DISTINCT FROM OLD.fields
  OR NEW.stamp_paper_no    IS DISTINCT FROM OLD.stamp_paper_no
  OR NEW.stamp_paper_date  IS DISTINCT FROM OLD.stamp_paper_date
  OR NEW.pdf_data          IS DISTINCT FROM OLD.pdf_data
  OR NEW.pdf_sha256        IS DISTINCT FROM OLD.pdf_sha256
  OR NEW.generated_at      IS DISTINCT FROM OLD.generated_at
  OR NEW.generated_by      IS DISTINCT FROM OLD.generated_by THEN
    RAISE EXCEPTION 'A generated agreement is locked: its details and PDF cannot change' USING ERRCODE = '23000';
  END IF;

  IF OLD.status = 'Generated' AND NEW.status NOT IN ('Generated','Signed','Cancelled') THEN
    RAISE EXCEPTION 'Invalid agreement status change' USING ERRCODE = '23000';
  END IF;

  IF OLD.status = 'Signed' THEN
    IF NEW.status NOT IN ('Signed','Cancelled') THEN
      RAISE EXCEPTION 'Invalid agreement status change' USING ERRCODE = '23000';
    END IF;
    IF NEW.signed_file_data IS DISTINCT FROM OLD.signed_file_data
    OR NEW.sign_method      IS DISTINCT FROM OLD.sign_method
    OR NEW.signed_at        IS DISTINCT FROM OLD.signed_at THEN
      RAISE EXCEPTION 'A signed agreement cannot be changed' USING ERRCODE = '23000';
    END IF;
  END IF;

  IF NEW.status = 'Signed' AND (NEW.signed_file_data IS NULL OR NEW.sign_method IS NULL) THEN
    RAISE EXCEPTION 'A signed agreement needs the signed file and the signing method' USING ERRCODE = '23000';
  END IF;

  RETURN NEW;
END $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS agreements_lock_guard_trg ON agreements;
CREATE TRIGGER agreements_lock_guard_trg
  BEFORE UPDATE OR DELETE ON agreements
  FOR EACH ROW EXECUTE FUNCTION agreements_lock_guard();

-- The event history is append-only.
CREATE OR REPLACE FUNCTION agreement_events_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'The agreement history cannot be changed' USING ERRCODE = '23000';
END $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS agreement_events_append_only_trg ON agreement_events;
CREATE TRIGGER agreement_events_append_only_trg
  BEFORE UPDATE OR DELETE ON agreement_events
  FOR EACH ROW EXECUTE FUNCTION agreement_events_append_only();
