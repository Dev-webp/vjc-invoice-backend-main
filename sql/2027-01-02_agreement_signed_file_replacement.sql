-- Allow chairman uploads to replace a signed PDF without losing the prior evidence.
CREATE TABLE IF NOT EXISTS agreement_signed_file_revisions (
  id BIGSERIAL PRIMARY KEY,
  agreement_id INTEGER NOT NULL REFERENCES agreements(id) ON DELETE RESTRICT,
  signed_file_data BYTEA,
  signed_file_name TEXT,
  signed_file_mime TEXT,
  signed_file_sha256 TEXT,
  sign_method TEXT,
  signer_name TEXT,
  signed_by INTEGER,
  signed_at TIMESTAMPTZ,
  archived_by INTEGER NOT NULL,
  archived_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS agreement_signed_file_revisions_agreement_idx
  ON agreement_signed_file_revisions (agreement_id, id);

CREATE OR REPLACE FUNCTION agreement_signed_file_revisions_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'Signed agreement file history cannot be changed'
    USING ERRCODE = '23000';
END $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS agreement_signed_file_revisions_append_only_trg
  ON agreement_signed_file_revisions;
CREATE TRIGGER agreement_signed_file_revisions_append_only_trg
  BEFORE UPDATE OR DELETE ON agreement_signed_file_revisions
  FOR EACH ROW EXECUTE FUNCTION agreement_signed_file_revisions_append_only();

CREATE OR REPLACE FUNCTION agreements_lock_guard() RETURNS trigger AS $$
DECLARE
  replacement_actor_text TEXT;
  replacement_actor INTEGER;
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
    IF NEW.status = 'Cancelled'
       AND ROW(
         NEW.id, NEW.agreement_no, NEW.customer_id, NEW.lead_id, NEW.invoice_id,
         NEW.service_key, NEW.applicant_index, NEW.service_line_key, NEW.template_version,
         NEW.fields, NEW.stamp_paper_no, NEW.stamp_paper_date, NEW.pdf_data, NEW.pdf_sha256,
         NEW.generated_by, NEW.generated_at, NEW.sign_method, NEW.signed_file_data,
         NEW.signed_file_name, NEW.signed_file_mime, NEW.signed_by, NEW.signed_at,
         NEW.signed_ip, NEW.signer_email, NEW.consent_text, NEW.signed_file_sha256,
         NEW.sign_token, NEW.signature_image, NEW.signer_name, NEW.scan_data,
         NEW.scan_name, NEW.scan_mime, NEW.replaces_id, NEW.created_by, NEW.created_at
       ) IS NOT DISTINCT FROM ROW(
         OLD.id, OLD.agreement_no, OLD.customer_id, OLD.lead_id, OLD.invoice_id,
         OLD.service_key, OLD.applicant_index, OLD.service_line_key, OLD.template_version,
         OLD.fields, OLD.stamp_paper_no, OLD.stamp_paper_date, OLD.pdf_data, OLD.pdf_sha256,
         OLD.generated_by, OLD.generated_at, OLD.sign_method, OLD.signed_file_data,
         OLD.signed_file_name, OLD.signed_file_mime, OLD.signed_by, OLD.signed_at,
         OLD.signed_ip, OLD.signer_email, OLD.consent_text, OLD.signed_file_sha256,
         OLD.sign_token, OLD.signature_image, OLD.signer_name, OLD.scan_data,
         OLD.scan_name, OLD.scan_mime, OLD.replaces_id, OLD.created_by, OLD.created_at
       ) THEN
      RETURN NEW;
    END IF;

    replacement_actor_text := current_setting('vjc.signed_file_replaced_by', true);
    IF NEW.status = 'Signed'
       AND current_setting('vjc.allow_signed_file_replacement', true) = 'on'
       AND ROW(
         NEW.id, NEW.agreement_no, NEW.customer_id, NEW.lead_id, NEW.invoice_id,
         NEW.service_key, NEW.applicant_index, NEW.service_line_key, NEW.template_version,
         NEW.status, NEW.fields, NEW.stamp_paper_no, NEW.stamp_paper_date, NEW.pdf_data,
         NEW.pdf_sha256, NEW.generated_by, NEW.generated_at, NEW.sign_token,
         NEW.scan_data, NEW.scan_name, NEW.scan_mime, NEW.cancelled_by, NEW.cancelled_at,
         NEW.cancel_reason, NEW.replaces_id, NEW.created_by, NEW.created_at
       ) IS NOT DISTINCT FROM ROW(
         OLD.id, OLD.agreement_no, OLD.customer_id, OLD.lead_id, OLD.invoice_id,
         OLD.service_key, OLD.applicant_index, OLD.service_line_key, OLD.template_version,
         OLD.status, OLD.fields, OLD.stamp_paper_no, OLD.stamp_paper_date, OLD.pdf_data,
         OLD.pdf_sha256, OLD.generated_by, OLD.generated_at, OLD.sign_token,
         OLD.scan_data, OLD.scan_name, OLD.scan_mime, OLD.cancelled_by, OLD.cancelled_at,
         OLD.cancel_reason, OLD.replaces_id, OLD.created_by, OLD.created_at
       )
       AND NEW.signed_file_data IS NOT NULL
       AND NEW.signed_file_data IS DISTINCT FROM OLD.signed_file_data
       AND substring(NEW.signed_file_data FROM 1 FOR 4) = decode('25504446', 'hex')
       AND octet_length(NEW.signed_file_data) <= 15728640
       AND NEW.signed_file_name IS NOT NULL
       AND NEW.signed_file_mime = 'application/pdf'
       AND NEW.signed_file_sha256 ~ '^[0-9a-f]{64}$'
       AND NEW.signed_file_sha256 = encode(digest(NEW.signed_file_data, 'sha256'), 'hex')
       AND NEW.sign_method IN ('Physical', 'Uploaded')
       AND NEW.signature_image IS NULL
       AND NEW.signed_ip IS NULL
       AND NEW.signer_email IS NULL
       AND NEW.consent_text IS NULL
       AND replacement_actor_text ~ '^[1-9][0-9]*$'
       AND replacement_actor_text = NEW.signed_by::TEXT THEN
      replacement_actor := replacement_actor_text::INTEGER;
      IF OLD.signed_file_data IS NOT NULL THEN
        INSERT INTO agreement_signed_file_revisions (
          agreement_id, signed_file_data, signed_file_name, signed_file_mime,
          signed_file_sha256, sign_method, signer_name, signed_by, signed_at, archived_by
        ) VALUES (
          OLD.id, OLD.signed_file_data, OLD.signed_file_name, OLD.signed_file_mime,
          OLD.signed_file_sha256, OLD.sign_method, OLD.signer_name, OLD.signed_by,
          OLD.signed_at, replacement_actor
        );
      END IF;
      RETURN NEW;
    END IF;

    RAISE EXCEPTION 'A signed agreement cannot be changed except for a controlled replacement or cancellation'
      USING ERRCODE = '23000';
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
