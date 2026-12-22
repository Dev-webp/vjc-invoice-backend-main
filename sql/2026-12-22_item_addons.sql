-- Additional fee: fixed amounts set by management in Service Master.
-- Consultant ticks them per invoice. They carry no GST and no discount.
ALTER TABLE items ADD COLUMN IF NOT EXISTS addon_insurance     NUMERIC(14, 2) NOT NULL DEFAULT 0;
ALTER TABLE items ADD COLUMN IF NOT EXISTS addon_vendor_visa   NUMERIC(14, 2) NOT NULL DEFAULT 0;
ALTER TABLE items ADD COLUMN IF NOT EXISTS addon_dummy_tickets NUMERIC(14, 2) NOT NULL DEFAULT 0;
