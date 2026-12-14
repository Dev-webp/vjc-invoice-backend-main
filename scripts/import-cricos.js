#!/usr/bin/env node
/**
 * Import Australian programs from the CRICOS register (data.gov.au) into `programs`.
 *
 * Sources (CC BY 2.5 AU):
 *   Courses:      resource 48cacf69-2082-415e-9595-f17d0c3a4af0
 *   Institutions: resource 7f6941f3-5327-4db7-b556-5f16d77f63c1
 *
 * Usage:
 *   node scripts/import-cricos.js --survey          # print level distribution, no DB writes
 *   node scripts/import-cricos.js --dry-run         # parse + print sample rows
 *   node scripts/import-cricos.js                   # import everything
 *   node scripts/import-cricos.js --max-records 500 # cap for testing
 *   node scripts/import-cricos.js --courses-file data/cricos-courses.csv --institutions-file data/cricos-institutions.csv
 *
 * Options:
 *   --survey        Show Course Level -> mapped-level counts and exit
 *   --dry-run       Parse and print rows without inserting
 *   --max-records N Stop after N course records (default: all ~25k)
 *   --include-expired  Also import courses marked Expired = Yes
 *   --courses-file PATH      Use a downloaded CRICOS Courses CSV instead of the API
 *   --institutions-file PATH Use a downloaded CRICOS Institutions CSV instead of the API
 */

require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const axios = require('axios');
const fs = require('fs');
const path = require('path');
const pool = require('../src/config/db');

const CKAN = 'https://data.gov.au/data/api/3/action';
const COURSES_RESOURCE = '48cacf69-2082-415e-9595-f17d0c3a4af0';
const INSTITUTIONS_RESOURCE = '7f6941f3-5327-4db7-b556-5f16d77f63c1';

const COLUMNS = [
  'country', 'university', 'name', 'campus', 'level', 'duration_months', 'intakes',
  'tuition_fee', 'currency', 'application_fee', 'entry_requirements',
  'ielts_score', 'ielts_band', 'toefl_score', 'pte_score', 'duolingo_score',
  'gpa_score', 'website', 'is_active',
];

// ─── args ───────────────────────────────────────────────────────────────────
function parseArgs(argv) {
  const opts = { survey: false, dryRun: false, maxRecords: Infinity, includeExpired: false, coursesFile: null, institutionsFile: null, refresh: false };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--survey') opts.survey = true;
    else if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--include-expired') opts.includeExpired = true;
    else if (a === '--refresh') opts.refresh = true;
    else if (a === '--max-records') opts.maxRecords = Math.max(1, parseInt(argv[++i], 10) || Infinity);
    else if (a === '--courses-file') opts.coursesFile = argv[++i];
    else if (a === '--institutions-file') opts.institutionsFile = argv[++i];
    else if (a === '-h' || a === '--help') { console.log('Usage: node scripts/import-cricos.js [--survey|--dry-run|--max-records N|--include-expired|--courses-file F|--institutions-file F]'); process.exit(0); }
    else { console.error(`Unknown option: ${a}`); process.exit(1); }
  }
  return opts;
}

// ─── helpers ────────────────────────────────────────────────────────────────
const money = (v) => {
  if (v == null || v === '') return null;
  const n = Number(String(v).replace(/[^0-9.\-]/g, ''));
  return Number.isFinite(n) ? n : null;
};

function mapLevel(raw) {
  const l = String(raw || '').toLowerCase();
  if (/phd|doctor/.test(l)) return 'PhD';
  if (/bachelor/.test(l)) return 'Bachelor';
  if (/master/.test(l)) return 'Master';
  if (/graduate (diploma|certificate)|grad\.? ?(dip|cert)/.test(l)) return 'PG Diploma';
  if (/foundation/.test(l)) return 'Foundation';
  if (/english|elicos|esl|eap/.test(l)) return 'ESL Program';
  if (/diploma|associate/.test(l)) return 'UG Diploma';
  if (/senior secondary|year 12|certificate\s*(i{1,3}v?|iv|v?)\b|vocational|vet\b/.test(l)) return 'Short Term Programs';
  return null;
}

// ─── CKAN fetch ─────────────────────────────────────────────────────────────
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchPage(resourceId, offset, limit) {
  for (let attempt = 1; attempt <= 10; attempt++) {
    try {
      const { data } = await axios.get(`${CKAN}/datastore_search`, {
        params: { resource_id: resourceId, limit, offset },
        timeout: 120000,
      });
      return data.result;
    } catch (e) {
      if (attempt === 10) throw e;
      const wait = Math.min(45000, 2000 * attempt * attempt);
      console.log(`\n  page @${offset} failed (${e.response?.status || e.code || e.message}); retry ${attempt}/10 in ${wait / 1000}s`);
      await sleep(wait);
    }
  }
}

async function fetchAll(resourceId, cacheFile) {
  let records = [];
  let done = false;
  if (cacheFile && fs.existsSync(cacheFile)) {
    const cached = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
    if (Array.isArray(cached)) { records = cached; done = true; }
    else { records = cached.records || []; done = !!cached.done; }
    console.log(`Cache ${cacheFile}: ${records.length} records${done ? ' (complete)' : ' (partial, resuming)'}`);
    if (done) return records;
  }
  let offset = records.length;
  for (;;) {
    const result = await fetchPage(resourceId, offset, 500);
    const recs = result.records || [];
    records.push(...recs);
    offset += recs.length;
    const total = result.total || 0;
    process.stdout.write(`\r  fetched ${records.length}/${total}`);
    if (cacheFile) fs.writeFileSync(cacheFile, JSON.stringify({ records, done: false }));
    if (recs.length < 500 || offset >= total) { done = true; break; }
  }
  console.log('');
  if (cacheFile) fs.writeFileSync(cacheFile, JSON.stringify({ records, done: true }));
  return records;
}

// ─── CSV file loading ───────────────────────────────────────────────────────
function parseCsv(text) {
  const rows = [];
  let row = [], field = '', inQ = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQ) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else inQ = false;
      } else field += ch;
    } else if (ch === '"') inQ = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.length > 1 || row[0] !== '') rows.push(row);
      row = [];
    } else field += ch;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  const [header, ...body] = rows;
  return body.map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] ?? ''])));
}

function loadCsv(file) {
  const p = path.resolve(file);
  console.log(`Reading ${p}`);
  return parseCsv(fs.readFileSync(p, 'utf8').replace(/^﻿/, ''));
}

// ─── row mapping ────────────────────────────────────────────────────────────
function toRow(course, inst) {
  const level = mapLevel(course['Course Level']);
  if (!level) return null;

  const university = (inst && (inst['Trading Name'] || inst['Institution Name'])) || course['Institution Name'];
  if (!university) return null;

  const city = inst && inst['Postal Address City'];
  const state = inst && inst['Postal Address State'];
  const campus = [city, state].filter(Boolean).join(', ') || null;

  const weeks = money(course['Duration (Weeks)']);
  const durationMonths = weeks ? Math.max(1, Math.round((weeks / 52) * 12)) : null;

  // CRICOS "Tuition Fee" is the total course tuition; annualise for /yr display.
  const totalTuition = money(course['Tuition Fee']);
  const tuitionFee = totalTuition != null && weeks ? Math.round(totalTuition / (weeks / 52)) : totalTuition;

  const bits = [];
  if (course['CRICOS Course Code']) bits.push(`CRICOS: ${course['CRICOS Course Code']}`);
  if (course['VET National Code']) bits.push(`VET: ${course['VET National Code']}`);
  const field = course['Field of Education 1 Detailed Field'] || course['Field of Education 1 Broad Field'];
  if (field) bits.push(field);
  if (course['Expired'] === 'Yes') bits.push('CRICOS listing expired');

  return {
    country: 'Australia',
    university: String(university).trim(),
    name: String(course['Course Name'] || '').trim(),
    campus,
    level,
    duration_months: durationMonths,
    intakes: null,
    tuition_fee: tuitionFee,
    currency: 'AUD',
    application_fee: null,
    entry_requirements: bits.length ? bits.join(' · ') : null,
    ielts_score: null,
    ielts_band: null,
    toefl_score: null,
    pte_score: null,
    duolingo_score: null,
    gpa_score: null,
    website: (inst && inst['Website']) || null,
    is_active: true,
  };
}

// ─── DB ─────────────────────────────────────────────────────────────────────
async function insertRows(rows) {
  const updateCols = COLUMNS.filter((c) => c !== 'is_active');
  const setClause = updateCols.map((c) => `${c} = EXCLUDED.${c}`).join(', ');

  for (let i = 0; i < rows.length; i += 100) {
    const chunk = rows.slice(i, i + 100);
    const values = [];
    const params = [];
    chunk.forEach((row, idx) => {
      const base = idx * COLUMNS.length;
      values.push(`(${COLUMNS.map((_, j) => `$${base + j + 1}`).join(', ')})`);
      COLUMNS.forEach((c) => params.push(row[c] === undefined ? null : row[c]));
    });
    await pool.query(
      `INSERT INTO programs (${COLUMNS.join(', ')})
       VALUES ${values.join(', ')}
       ON CONFLICT (university, name, (COALESCE(campus, '')), level) DO UPDATE SET
         ${setClause}, is_active = TRUE, updated_at = NOW()`,
      params
    );
    console.log(`Inserted/updated ${Math.min(i + 100, rows.length)} / ${rows.length}`);
  }
}

// ─── main ───────────────────────────────────────────────────────────────────
(async () => {
  const opts = parseArgs(process.argv);

  const dataDir = path.join(__dirname, '..', 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  if (opts.refresh) {
    for (const f of ['cricos-institutions.json', 'cricos-courses.json']) {
      const p = path.join(dataDir, f);
      if (fs.existsSync(p)) fs.unlinkSync(p);
    }
  }

  const instRecords = opts.institutionsFile
    ? loadCsv(opts.institutionsFile)
    : await (console.log('Fetching CRICOS institutions…'), fetchAll(INSTITUTIONS_RESOURCE, path.join(dataDir, 'cricos-institutions.json')));
  const instByCode = new Map(instRecords.map((r) => [r['CRICOS Provider Code'], r]));
  console.log(`${instRecords.length} institutions`);

  const allCourses = opts.coursesFile
    ? loadCsv(opts.coursesFile)
    : await (console.log('Fetching CRICOS courses…'), fetchAll(COURSES_RESOURCE, path.join(dataDir, 'cricos-courses.json')));
  let courses = allCourses;
  if (opts.maxRecords !== Infinity) courses = courses.slice(0, opts.maxRecords);
  console.log(`${courses.length} course records`);

  if (opts.survey) {
    const counts = {};
    let skippedExpired = 0, skippedLevel = 0;
    for (const c of courses) {
      if (!opts.includeExpired && c['Expired'] === 'Yes') { skippedExpired++; continue; }
      const lvl = mapLevel(c['Course Level']) || `SKIP: ${c['Course Level']}`;
      counts[lvl] = (counts[lvl] || 0) + 1;
    }
    console.log('\nLevel mapping:');
    Object.entries(counts).sort((a, b) => b[1] - a[1]).forEach(([k, v]) => console.log(`  ${String(v).padStart(6)}  ${k}`));
    console.log(`\nExpired skipped: ${skippedExpired}`);
    await pool.end();
    return;
  }

  const seen = new Set();
  const rows = [];
  let skipped = 0;
  for (const c of courses) {
    if (!opts.includeExpired && c['Expired'] === 'Yes') { skipped++; continue; }
    const row = toRow(c, instByCode.get(c['CRICOS Provider Code']));
    if (!row || !row.name) { skipped++; continue; }
    const key = [row.university, row.name, row.campus || '', row.level].join('|');
    if (seen.has(key)) { skipped++; continue; }
    seen.add(key);
    rows.push(row);
  }

  console.log(`Parsed -> ${rows.length} program row(s), ${skipped} skipped`);
  if (opts.dryRun) {
    console.table(rows.slice(0, 10));
    if (rows.length > 10) console.log(`... and ${rows.length - 10} more`);
  } else {
    await insertRows(rows);
    console.log('Done.');
  }
  await pool.end();
})().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
