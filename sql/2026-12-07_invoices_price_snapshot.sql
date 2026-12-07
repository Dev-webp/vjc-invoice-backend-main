-- Step 1: store the server-computed pricing snapshot on each invoice.
-- Run once against the invoice database before deploying this change.
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS price_snapshot JSONB;
