ALTER TABLE discount_requests
  ADD COLUMN IF NOT EXISTS service_lines JSONB NOT NULL DEFAULT '[]'::jsonb;
