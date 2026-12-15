-- Course programs imported from the PHP course finder endpoint
-- (crm.vjcoverseas.com/courseFinder/fetch.php). TEXT columns preserve raw
-- source values ("Waiver", "ASAP", "NULL", empty strings) without loss.

CREATE TABLE IF NOT EXISTS course_programs (
    id BIGSERIAL PRIMARY KEY,

    -- Original source identifier
    source_program_id TEXT NOT NULL UNIQUE,

    -- Country and university
    country_id TEXT,
    country_name TEXT,
    university_id TEXT,
    university_name TEXT,

    -- Course details
    course_name TEXT,
    level_id TEXT,
    course_level TEXT,
    duration TEXT,
    intake TEXT,
    campus TEXT,

    -- Fees
    application_fee TEXT,
    tuition_fee TEXT,
    expected_commission TEXT,
    currency_name TEXT,

    -- English proficiency
    ielts_score TEXT,
    ielts_band TEXT,
    toefl_score TEXT,
    toefl_band TEXT,
    pte_score TEXT,
    pte_band TEXT,
    duolingo_score TEXT,
    gpa_score TEXT,

    -- Admissions
    application_deadline TEXT,
    entry_requirements TEXT,
    scholarship TEXT,
    course_website TEXT,

    -- Source metadata
    source_created_by TEXT,
    source_created_date TEXT,
    source_updated_by TEXT,
    source_updated_date TEXT,
    is_active TEXT,

    -- Preserve complete original API record
    raw_record JSONB,

    -- Import tracking
    imported_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    last_synced_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_course_country
ON course_programs(country_name);

CREATE INDEX IF NOT EXISTS idx_course_university
ON course_programs(university_name);

CREATE INDEX IF NOT EXISTS idx_course_level
ON course_programs(course_level);

CREATE INDEX IF NOT EXISTS idx_course_duration
ON course_programs(duration);

CREATE INDEX IF NOT EXISTS idx_course_active
ON course_programs(is_active);

CREATE INDEX IF NOT EXISTS idx_course_name
ON course_programs USING GIN (to_tsvector('english', course_name));

-- Import run tracking
CREATE TABLE IF NOT EXISTS course_import_runs (
    id BIGSERIAL PRIMARY KEY,
    status TEXT NOT NULL DEFAULT 'running',
    total_source_records BIGINT DEFAULT 0,
    imported_records BIGINT DEFAULT 0,
    failed_records BIGINT DEFAULT 0,
    last_page INTEGER DEFAULT 0,
    total_pages INTEGER DEFAULT 0,
    started_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    completed_at TIMESTAMPTZ,
    error_message TEXT
);
