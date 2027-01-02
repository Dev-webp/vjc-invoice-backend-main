ALTER TABLE agreement_templates
  ADD COLUMN IF NOT EXISTS source_content JSONB;
