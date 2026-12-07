-- Link an invoice back to the lead it was created from (Convert to Sale / Discount Request).
-- Run this once against the invoice database before deploying this change.
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS lead_id INTEGER REFERENCES leads(id);
