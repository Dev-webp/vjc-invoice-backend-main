ALTER TABLE discount_requests
  ADD COLUMN IF NOT EXISTS pax JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS additional_services JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS pass_through_expenses JSONB NOT NULL DEFAULT '[]'::jsonb;
