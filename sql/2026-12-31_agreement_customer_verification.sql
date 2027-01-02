-- Customer email verification and immutable signing evidence for agreements.
ALTER TABLE agreements
  ADD COLUMN IF NOT EXISTS signed_ip TEXT,
  ADD COLUMN IF NOT EXISTS signer_email TEXT,
  ADD COLUMN IF NOT EXISTS consent_text TEXT,
  ADD COLUMN IF NOT EXISTS signed_file_sha256 TEXT;

CREATE TABLE IF NOT EXISTS agreement_signing_otps (
  id BIGSERIAL PRIMARY KEY,
  agreement_id INTEGER NOT NULL REFERENCES agreements(id),
  customer_email TEXT NOT NULL,
  otp_hash TEXT NOT NULL,
  sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  attempt_count SMALLINT NOT NULL DEFAULT 0 CHECK (attempt_count BETWEEN 0 AND 5),
  requested_ip TEXT,
  verified_at TIMESTAMPTZ,
  session_hash TEXT,
  session_expires_at TIMESTAMPTZ,
  session_used_at TIMESTAMPTZ,
  invalidated_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS agreement_signing_otps_rate_idx
  ON agreement_signing_otps (agreement_id, sent_at DESC);
CREATE INDEX IF NOT EXISTS agreement_signing_otps_session_idx
  ON agreement_signing_otps (agreement_id, session_hash)
  WHERE session_hash IS NOT NULL;

CREATE TABLE IF NOT EXISTS customer_contact_change_events (
  id BIGSERIAL PRIMARY KEY,
  customer_id INTEGER NOT NULL,
  changed_by INTEGER,
  changed_by_role TEXT NOT NULL,
  change_reason TEXT NOT NULL,
  old_email TEXT,
  new_email TEXT,
  old_phone TEXT,
  new_phone TEXT,
  changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS customer_contact_change_events_idx
  ON customer_contact_change_events (customer_id, changed_at DESC);

CREATE OR REPLACE FUNCTION customer_contact_change_events_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'Customer contact change history cannot be changed'
    USING ERRCODE = '23000';
END $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS customer_contact_change_events_append_only_trg
  ON customer_contact_change_events;
CREATE TRIGGER customer_contact_change_events_append_only_trg
  BEFORE UPDATE OR DELETE ON customer_contact_change_events
  FOR EACH ROW EXECUTE FUNCTION customer_contact_change_events_append_only();

-- Signed rows are immutable. Generated rows still transition to Signed or Cancelled.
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

  IF OLD.status = 'Signed' THEN
    RAISE EXCEPTION 'A signed agreement is permanently locked' USING ERRCODE = '23000';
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
    RAISE EXCEPTION 'A generated agreement is locked: its details and PDF cannot change'
      USING ERRCODE = '23000';
  END IF;

  IF OLD.status = 'Generated' AND NEW.status NOT IN ('Generated','Signed','Cancelled') THEN
    RAISE EXCEPTION 'Invalid agreement status change' USING ERRCODE = '23000';
  END IF;

  IF NEW.status = 'Signed' AND (NEW.signed_file_data IS NULL OR NEW.sign_method IS NULL) THEN
    RAISE EXCEPTION 'A signed agreement needs the signed file and the signing method'
      USING ERRCODE = '23000';
  END IF;

  RETURN NEW;
END $$ LANGUAGE plpgsql;
