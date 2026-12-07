-- Customer first: a lead must have a customer record before a discount or invoice.
-- Run ONCE after 2026-12-08_payment_verification_and_controls.sql.
ALTER TABLE customers ADD COLUMN IF NOT EXISTS lead_id INTEGER REFERENCES leads(id);
-- One customer per lead.
CREATE UNIQUE INDEX IF NOT EXISTS customers_one_per_lead
  ON customers (lead_id) WHERE lead_id IS NOT NULL;
ALTER TABLE discount_requests ADD COLUMN IF NOT EXISTS customer_id INTEGER REFERENCES customers(id);
