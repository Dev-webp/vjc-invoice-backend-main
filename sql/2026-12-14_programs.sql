-- Programs / course finder catalog
CREATE TABLE IF NOT EXISTS programs (
  id                SERIAL PRIMARY KEY,
  country           TEXT NOT NULL,
  university        TEXT NOT NULL,
  name              TEXT NOT NULL,
  campus            TEXT,
  level             TEXT NOT NULL,
  duration_months   INTEGER,
  intakes           TEXT[],
  tuition_fee       NUMERIC,
  currency          TEXT DEFAULT 'AUD',
  application_fee   NUMERIC,
  entry_requirements TEXT,
  ielts_score       NUMERIC,
  ielts_band        NUMERIC,
  toefl_score       NUMERIC,
  pte_score         NUMERIC,
  duolingo_score    NUMERIC,
  gpa_score         NUMERIC,
  website           TEXT,
  is_active         BOOLEAN DEFAULT TRUE,
  created_at        TIMESTAMPTZ DEFAULT NOW(),
  updated_at        TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_programs_active ON programs (is_active);
CREATE INDEX IF NOT EXISTS idx_programs_country ON programs (country);
CREATE INDEX IF NOT EXISTS idx_programs_university ON programs (university);
CREATE INDEX IF NOT EXISTS idx_programs_level ON programs (level);
CREATE INDEX IF NOT EXISTS idx_programs_tuition ON programs (tuition_fee);

-- Upsert key used by POST /api/programs and the Scorecard importer
CREATE UNIQUE INDEX IF NOT EXISTS programs_dedupe_key
  ON programs (university, name, (COALESCE(campus, '')), level);
