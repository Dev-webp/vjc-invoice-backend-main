-- Step 4: link an invoice to the discount approval it was made from.
-- Run once against the invoice database, after the discount_requests migration.
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS discount_request_id INTEGER REFERENCES discount_requests(id);
-- An approval can be used by at most one invoice (enforced by the database, not just code).
CREATE UNIQUE INDEX IF NOT EXISTS invoices_discount_request_once
  ON invoices (discount_request_id) WHERE discount_request_id IS NOT NULL;
