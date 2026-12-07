-- Step 6 (spec section 05): verified payments only, immutable issued invoices,
-- credit/debit notes, and collision-free invoice and payment numbers.
-- Run ONCE against the invoice database, after the 2026-12-07 migrations.
-- Check first: column types of invoices.id, payments.id and invoices.created_by
-- (the references below assume integer ids).
BEGIN;

-- ------------------------------------------------------------
-- 1. Numbering: sequences instead of "read the last row and add one".
--    Two requests at the same moment can no longer get the same number.
-- ------------------------------------------------------------
CREATE SEQUENCE IF NOT EXISTS invoice_number_seq;
CREATE SEQUENCE IF NOT EXISTS payment_no_seq;
CREATE SEQUENCE IF NOT EXISTS invoice_adjustment_seq;

-- Start each sequence after the highest number already issued (only if unused).
DO $$
BEGIN
  IF NOT (SELECT is_called FROM invoice_number_seq) THEN
    PERFORM setval('invoice_number_seq',
      COALESCE((SELECT MAX(substring(invoice_number FROM '^INV([0-9]+)$')::int)
                FROM invoices WHERE invoice_number ~ '^INV[0-9]+$'), 0) + 1, false);
  END IF;
  IF NOT (SELECT is_called FROM payment_no_seq) THEN
    PERFORM setval('payment_no_seq',
      COALESCE((SELECT MAX(substring(payment_no FROM '^PAY-([0-9]+)$')::int)
                FROM payments WHERE payment_no ~ '^PAY-[0-9]+$'), 0) + 1, false);
  END IF;
END $$;

-- Refuse to add the unique index if duplicate invoice numbers already exist.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM invoices WHERE invoice_number IS NOT NULL
             GROUP BY invoice_number HAVING COUNT(*) > 1) THEN
    RAISE EXCEPTION 'Duplicate invoice numbers exist; fix them before this migration';
  END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS invoices_invoice_number_unique
  ON invoices (invoice_number) WHERE invoice_number IS NOT NULL;

-- ------------------------------------------------------------
-- 2. Payments count only when verified.
--    A recorded receipt is kept, but does not change the invoice balance
--    until someone verifies it.
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS payment_entries (
  id                  BIGSERIAL PRIMARY KEY,
  invoice_id          INTEGER NOT NULL REFERENCES invoices(id) ON DELETE RESTRICT,
  payment_id          INTEGER REFERENCES payments(id) ON DELETE RESTRICT,
  amount              NUMERIC(14,2) NOT NULL CHECK (amount > 0),
  payment_mode        TEXT,
  reference           TEXT,
  paid_date           DATE,
  note                TEXT,
  verification_status TEXT NOT NULL DEFAULT 'Recorded'
                      CHECK (verification_status IN ('Recorded', 'Verified')),
  recorded_by         INTEGER,
  recorded_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  verified_by         INTEGER,
  verified_at         TIMESTAMPTZ,
  idempotency_key     TEXT,
  legacy              BOOLEAN NOT NULL DEFAULT FALSE
);
CREATE UNIQUE INDEX IF NOT EXISTS payment_entries_idempotency
  ON payment_entries (invoice_id, idempotency_key) WHERE idempotency_key IS NOT NULL;

-- Money already on invoices before this control existed is kept as verified
-- entries, so balances do not change. Marked legacy = true for the audit trail.
INSERT INTO payment_entries
  (invoice_id, amount, note, verification_status, verified_at, legacy)
SELECT i.id, i.paid_amount, 'Carried forward from before payment verification',
       'Verified', NOW(), TRUE
FROM invoices i
WHERE COALESCE(i.paid_amount, 0) > 0
  AND NOT EXISTS (SELECT 1 FROM payment_entries e WHERE e.invoice_id = i.id);

-- ------------------------------------------------------------
-- 3. Credit and debit notes (the only way to correct an issued invoice).
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS invoice_adjustments (
  id              BIGSERIAL PRIMARY KEY,
  note_number     TEXT NOT NULL UNIQUE,
  invoice_id      INTEGER NOT NULL REFERENCES invoices(id) ON DELETE RESTRICT,
  note_type       TEXT NOT NULL CHECK (note_type IN ('Credit', 'Debit')),
  amount          NUMERIC(14,2) NOT NULL CHECK (amount > 0),
  reason          TEXT NOT NULL CHECK (length(btrim(reason)) > 0),
  issued_by       INTEGER,
  issued_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  idempotency_key TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS invoice_adjustments_idempotency
  ON invoice_adjustments (invoice_id, idempotency_key) WHERE idempotency_key IS NOT NULL;

-- ------------------------------------------------------------
-- 4. Database guards. Application code cannot bypass these.
-- ------------------------------------------------------------

-- Issued invoices (Approved or Paid) cannot be edited in their financial fields
-- or deleted. Status changes and the OPS flag still work.
CREATE OR REPLACE FUNCTION guard_issued_invoice() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status IN ('Approved', 'Paid') THEN
      RAISE EXCEPTION 'Issued invoice % cannot be deleted; issue a credit note instead', OLD.invoice_number;
    END IF;
    RETURN OLD;
  END IF;

  IF OLD.status IN ('Approved', 'Paid') AND (
       NEW.invoice_number IS DISTINCT FROM OLD.invoice_number OR
       NEW.customer_id    IS DISTINCT FROM OLD.customer_id OR
       NEW.customer_name  IS DISTINCT FROM OLD.customer_name OR
       NEW.items::text    IS DISTINCT FROM OLD.items::text OR
       NEW.invoice_date   IS DISTINCT FROM OLD.invoice_date OR
       NEW.subtotal       IS DISTINCT FROM OLD.subtotal OR
       NEW.tax_percent    IS DISTINCT FROM OLD.tax_percent OR
       NEW.tax_type       IS DISTINCT FROM OLD.tax_type OR
       NEW.tax_amount     IS DISTINCT FROM OLD.tax_amount OR
       NEW.discount       IS DISTINCT FROM OLD.discount OR
       NEW.total_amount   IS DISTINCT FROM OLD.total_amount OR
       NEW.grand_total    IS DISTINCT FROM OLD.grand_total OR
       NEW.price_snapshot::text IS DISTINCT FROM OLD.price_snapshot::text
     ) THEN
    RAISE EXCEPTION 'Issued invoice % is immutable; use a credit or debit note', OLD.invoice_number;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS invoices_immutable ON invoices;
CREATE TRIGGER invoices_immutable
  BEFORE UPDATE OR DELETE ON invoices
  FOR EACH ROW EXECUTE FUNCTION guard_issued_invoice();

-- A verified payment entry can never be changed or removed. Reverse with a credit note.
CREATE OR REPLACE FUNCTION guard_verified_entry() RETURNS trigger AS $$
BEGIN
  IF OLD.verification_status = 'Verified' THEN
    RAISE EXCEPTION 'Verified payment % cannot be changed or deleted', OLD.id;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS payment_entries_guard ON payment_entries;
CREATE TRIGGER payment_entries_guard
  BEFORE UPDATE OR DELETE ON payment_entries
  FOR EACH ROW EXECUTE FUNCTION guard_verified_entry();

-- Credit and debit notes are permanent.
CREATE OR REPLACE FUNCTION forbid_change_adjustment() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'Credit and debit notes cannot be changed or deleted';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS invoice_adjustments_immutable ON invoice_adjustments;
CREATE TRIGGER invoice_adjustments_immutable
  BEFORE UPDATE OR DELETE ON invoice_adjustments
  FOR EACH ROW EXECUTE FUNCTION forbid_change_adjustment();

COMMIT;
