-- Minimal stand-in for the production tables, used only by the database tests.
-- Column names match what the application reads and writes.
CREATE TABLE IF NOT EXISTS invoices (
  id SERIAL PRIMARY KEY,
  invoice_number TEXT,
  customer_id INTEGER,
  customer_name TEXT,
  items JSONB,
  invoice_date DATE,
  paid_date DATE,
  payment_date DATE,
  subtotal NUMERIC(14,2) DEFAULT 0,
  tax_percent NUMERIC(6,2) DEFAULT 0,
  tax_type TEXT,
  tax_amount NUMERIC(14,2) DEFAULT 0,
  discount NUMERIC(14,2) DEFAULT 0,
  total_amount NUMERIC(14,2) DEFAULT 0,
  grand_total NUMERIC(14,2) DEFAULT 0,
  paid_amount NUMERIC(14,2) DEFAULT 0,
  balance_amount NUMERIC(14,2) DEFAULT 0,
  status TEXT DEFAULT 'Pending',
  price_snapshot JSONB,
  sent_to_ops BOOLEAN DEFAULT FALSE,
  created_by INTEGER,
  lead_id INTEGER,
  is_discount_only BOOLEAN DEFAULT FALSE,
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS payments (
  id SERIAL PRIMARY KEY,
  payment_no TEXT,
  invoice_id TEXT,
  amount_due NUMERIC(14,2) DEFAULT 0,
  amount_received NUMERIC(14,2) DEFAULT 0,
  paid_date DATE,
  status TEXT,
  created_by INTEGER,
  updated_at TIMESTAMPTZ DEFAULT NOW()
);
