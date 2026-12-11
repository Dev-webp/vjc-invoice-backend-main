ALTER TABLE discount_requests
  ADD COLUMN IF NOT EXISTS discount_code TEXT,
  ADD COLUMN IF NOT EXISTS used_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS used_invoice_id INTEGER;

CREATE UNIQUE INDEX IF NOT EXISTS discount_requests_discount_code_uidx
  ON discount_requests(discount_code)
  WHERE discount_code IS NOT NULL;
