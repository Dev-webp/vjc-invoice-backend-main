-- Run after 2026-12-08_payment_verification_and_controls.sql.
BEGIN;

ALTER TABLE invoices
  ADD COLUMN IF NOT EXISTS paid_date DATE,
  ADD COLUMN IF NOT EXISTS refund_policy_acknowledged BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS refund_policy_acknowledged_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS refund_policy_acknowledged_by INTEGER;

ALTER TABLE payment_entries
  ADD COLUMN IF NOT EXISTS refund_policy_acknowledged BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS refund_policy_acknowledged_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS refund_policy_acknowledged_by INTEGER;

COMMIT;
