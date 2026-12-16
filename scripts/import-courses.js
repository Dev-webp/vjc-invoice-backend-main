#!/usr/bin/env node
/**
 * Import course records from the PHP course finder endpoint
 * (crm.vjcoverseas.com/courseFinder/fetch.php) into `course_programs`.
 *
 * - POSTs action=fetch_data, paginates per_page records at a time
 * - Upserts on source_program_id (safe to re-run)
 * - Tracks progress in course_import_runs
 * - Preserves the full raw API record in raw_record (JSONB)
 *
 * Usage:
 *   IMPORT_MAX_PAGES=1 node scripts/import-courses.js   # one-page test
 *   node scripts/import-courses.js                      # full import
 *
 * Env (.env):
 *   SOURCE_API_URL   endpoint URL
 *   SOURCE_COOKIE    optional PHP session cookie (never commit)
 */

require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const pool = require('../src/config/db');

const API_URL = process.env.SOURCE_API_URL;

const PER_PAGE = 12;
const DELAY_MS = 500;
const MAX_RETRIES = 3;
const MAX_PAGES = Number(process.env.IMPORT_MAX_PAGES || 0);

// Source API field -> destination PostgreSQL field
const FIELD_MAP = {
  country: 'country_id',
  countryName: 'country_name',
  university: 'university_id',
  universityName: 'university_name',

  course: 'course_name',
  level: 'level_id',
  course_level: 'course_level',
  duration: 'duration',
  intake: 'intake',
  campus: 'campus',

  applicationFee: 'application_fee',
  tutionFee: 'tuition_fee',
  expected_commission: 'expected_commission',
  currencyName: 'currency_name',

  ielts_score: 'ielts_score',
  ielts_band: 'ielts_band',
  TOEFLScore: 'toefl_score',
  TOEFLBand: 'toefl_band',
  PTEScore: 'pte_score',
  PTEBand: 'pte_band',
  DuolingoScore: 'duolingo_score',
  gpa_score: 'gpa_score',

  AppDeadline: 'application_deadline',
  entry: 'entry_requirements',
  Scholarship: 'scholarship',
  website: 'course_website',

  created_by: 'source_created_by',
  created_date: 'source_created_date',
  updated_by: 'source_updated_by',
  updated_date: 'source_updated_date',
  isActive: 'is_active',
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchCoursePage(page) {
  const params = new URLSearchParams({
    action: 'fetch_data',
    sortBy: 'best_match',
    per_page: String(PER_PAGE),
    page: String(page),

    country: '',
    university: '',
    course_name: '',
    proficiency_test_score: '',
    proficiency_test_name: '',
    eligible_Student: '',
    entry_requirement: '',

    ielts_score: '',
    ielts_band: '',
    toefl_score: '',
    toefl_band: '',
    pte_score: '',
    pte_band: '',
    duolingo_score: '',
    gpa_score: '',
  });

  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    try {
      const headers = {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      };
      if (process.env.SOURCE_COOKIE) headers.Cookie = process.env.SOURCE_COOKIE;

      const response = await fetch(API_URL, {
        method: 'POST',
        headers,
        body: params.toString(),
        signal: AbortSignal.timeout(30000),
      });

      if (!response.ok) throw new Error(`HTTP ${response.status}`);

      // Endpoint may serve JSON with a text/html content-type — parse body directly
      const data = await response.json();
      if (!Array.isArray(data.records)) throw new Error('Invalid API response: records array missing');
      if (typeof data.count !== 'number') throw new Error('Invalid API response: count missing or invalid');

      return data;
    } catch (error) {
      console.error(`Page ${page}, attempt ${attempt}:`, error.message);
      if (attempt === MAX_RETRIES) throw error;
      await sleep(2000 * attempt);
    }
  }
}

async function saveCourses(records) {
  if (!records.length) return 0;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const sourceFields = Object.keys(FIELD_MAP);
    const destinationFields = sourceFields.map((f) => FIELD_MAP[f]);
    const columns = ['source_program_id', ...destinationFields, 'raw_record', 'last_synced_at'];
    const placeholders = columns.map((_, i) => `$${i + 1}`);
    const updateFields = [...destinationFields, 'raw_record', 'last_synced_at'];
    const updateClause = updateFields.map((f) => `${f} = EXCLUDED.${f}`).join(', ');

    const sql = `
      INSERT INTO course_programs (${columns.join(', ')})
      VALUES (${placeholders.join(', ')})
      ON CONFLICT (source_program_id) DO UPDATE SET ${updateClause}`;

    for (const record of records) {
      if (!record.id) throw new Error('A source course record is missing its ID');
      const values = [
        String(record.id),
        ...sourceFields.map((f) => {
          const v = record[f];
          return v === null || v === undefined ? null : String(v);
        }),
        JSON.stringify(record),
        new Date(),
      ];
      await client.query(sql, values);
    }

    await client.query('COMMIT');
    return records.length;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function updateImportProgress(runId, imported, failed, page, totalPages) {
  await pool.query(
    `UPDATE course_import_runs
     SET imported_records = $1, failed_records = $2, last_page = $3, total_pages = $4
     WHERE id = $5`,
    [imported, failed, page, totalPages, runId]
  );
}

(async () => {
  if (!API_URL) throw new Error('SOURCE_API_URL is missing in .env');

  let runId, imported = 0, failed = 0, totalPages = 0, totalRecords = 0;

  try {
    console.log('Starting course import...');

    const firstPage = await fetchCoursePage(1);
    totalRecords = firstPage.count;
    totalPages = Math.ceil(totalRecords / PER_PAGE);
    const pagesToRun = MAX_PAGES > 0 ? Math.min(totalPages, MAX_PAGES) : totalPages;

    // Resume: if the latest run died mid-way (status still 'running'),
    // skip pages it already completed. Imported rows are upserted anyway,
    // so re-fetching them would only waste time.
    const latestRun = await pool.query(
      `SELECT id, last_page, status FROM course_import_runs ORDER BY id DESC LIMIT 1`
    );
    const startPage =
      latestRun.rows[0] && latestRun.rows[0].status === 'running' && latestRun.rows[0].last_page > 0
        ? Math.min(latestRun.rows[0].last_page + 1, pagesToRun + 1)
        : 1;
    if (startPage > 1) console.log(`Resuming from page ${startPage} (previous run reached page ${latestRun.rows[0].last_page})`);

    const run = await pool.query(
      `INSERT INTO course_import_runs (status, total_source_records, total_pages)
       VALUES ('running', $1, $2) RETURNING id`,
      [totalRecords, totalPages]
    );
    runId = run.rows[0].id;

    console.log('Total source records:', totalRecords);
    console.log('Total pages:', totalPages, '| pages to run:', pagesToRun, '| start page:', startPage);

    for (let page = startPage; page <= pagesToRun; page++) {
      try {
        const data = page === 1 ? firstPage : await fetchCoursePage(page);
        if (data.count !== totalRecords) throw new Error('Source record count changed during import');

        const saved = await saveCourses(data.records);
        imported += saved;
        await updateImportProgress(runId, imported, failed, page, pagesToRun);
        console.log(`Page ${page}/${pagesToRun} | Saved ${saved} | Total processed ${imported}`);
      } catch (error) {
        failed++;
        await updateImportProgress(runId, imported, failed, page - 1, pagesToRun);
        throw new Error(`Import stopped at page ${page}: ${error.message}`);
      }
      await sleep(DELAY_MS);
    }

    const finalStatus = pagesToRun < totalPages ? 'partial' : 'completed';
    await pool.query(
      `UPDATE course_import_runs SET status = $1, completed_at = CURRENT_TIMESTAMP WHERE id = $2`,
      [finalStatus, runId]
    );

    console.log(`Course import ${finalStatus}!`);
    console.log('Records processed:', imported);
  } catch (error) {
    console.error('Import failed:', error.message);
    if (runId) {
      await pool.query(
        `UPDATE course_import_runs SET status = 'failed', error_message = $1 WHERE id = $2`,
        [error.message, runId]
      );
    }
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
})();
