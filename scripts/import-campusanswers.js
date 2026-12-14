#!/usr/bin/env node
/**
 * Import Canadian programs from CampusAnswers (machine-readable catalog portal,
 * crawled from official college websites) into the `programs` table.
 *
 * Source: https://campusanswers.org/api/colleges.json
 *         https://campusanswers.org/<slug>/api/programs.json
 *
 * Coverage: Canadian colleges/polytechnics/Cégeps (no research universities).
 *
 * Usage:
 *   node scripts/import-campusanswers.js --survey
 *   node scripts/import-campusanswers.js --dry-run
 *   node scripts/import-campusanswers.js
 *
 * Options:
 *   --country <name>  Only import colleges in this country (default: Canada)
 *   --survey          Show credential distribution, no DB writes
 *   --dry-run         Print sample rows
 *   --refetch         Ignore cached JSON in backend/data/campusanswers/
 */

require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const fs = require('fs');
const path = require('path');
const pool = require('../src/config/db');

const BASE = 'https://campusanswers.org';
const CACHE_DIR = path.join(__dirname, '..', 'data', 'campusanswers');

const COLUMNS = [
  'country', 'university', 'name', 'campus', 'level', 'duration_months', 'intakes',
  'tuition_fee', 'currency', 'application_fee', 'entry_requirements',
  'ielts_score', 'ielts_band', 'toefl_score', 'pte_score', 'duolingo_score',
  'gpa_score', 'website', 'is_active',
];

// ─── args ───────────────────────────────────────────────────────────────────
function parseArgs(argv) {
  const opts = { country: 'Canada', survey: false, dryRun: false, refetch: false };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--country') opts.country = argv[++i];
    else if (a === '--survey') opts.survey = true;
    else if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--refetch') opts.refetch = true;
    else if (a === '-h' || a === '--help') { console.log('Usage: node scripts/import-campusanswers.js [--country Canada] [--survey|--dry-run|--refetch]'); process.exit(0); }
    else { console.error(`Unknown option: ${a}`); process.exit(1); }
  }
  return opts;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchJson(url, cacheFile) {
  if (!optsGlobal.refetch && cacheFile && fs.existsSync(cacheFile)) {
    return JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
  }
  for (let t = 0; t < 5; t++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (cacheFile) {
        fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
        fs.writeFileSync(cacheFile, JSON.stringify(data));
      }
      return data;
    } catch (e) {
      if (t === 4) throw e;
      await sleep(1500 * (t + 1));
    }
  }
}
let optsGlobal = {};

// ─── mapping ────────────────────────────────────────────────────────────────
const MONTHS = ['January','February','March','April','May','June','July','August','September','October','November','December'];

function mapLevel(p) {
  const creds = (p.credentials && p.credentials.length ? p.credentials : (p.credential ? [p.credential] : [])).map((s) => String(s).toLowerCase());
  const name = String(p.name || '').toLowerCase();
  const has = (...words) => creds.some((c) => words.some((w) => c.includes(w)));

  if (has('phd', 'doctoral', 'doctorate')) return 'PhD';
  if (has('master', 'mba', 'graduate')) return /bachelor|undergrad/.test(name) ? 'Bachelor' : 'Master';
  if (has('degree', 'bachelor')) {
    if (/master|mba|graduate/.test(name)) return 'Master';
    if (/phd|doctor/.test(name)) return 'PhD';
    return 'Bachelor';
  }
  if (has('postgraduate', 'post-graduate', 'graduate')) return 'PG Diploma';
  if (has('diploma')) return /graduate|postgraduate/.test(name) ? 'PG Diploma' : 'UG Diploma';
  if (has('certificate')) return /graduate|postgraduate/.test(name) ? 'PG Diploma' : 'Short Term Programs';
  if (has('apprentice')) return null; // not a study-abroad credential
  return null;
}

function parseMonths(text) {
  if (!text) return null;
  const s = String(text).toLowerCase();
  const found = new Set();
  const rules = [
    [/fall|autumn|sept/, 'September'], [/winter/, 'January'],
    [/spring/, 'May'], [/summer/, 'July'],
  ];
  for (const [re, m] of rules) if (re.test(s)) found.add(m);
  return found.size ? [...found] : null;
}

function toRow(college, p) {
  const level = mapLevel(p);
  if (!level) return null;
  const university = college.name;
  const name = String(p.name || '').trim();
  if (!university || !name) return null;

  const prereq = Array.isArray(p.prerequisites) ? p.prerequisites.filter(Boolean).slice(0, 8) : [];
  const bits = [];
  if (prereq.length) bits.push(prereq.join('; '));
  if (p.delivery && p.delivery.length) bits.push(`Mode: ${p.delivery.join(', ')}`);

  const startDates = Array.isArray(p.start_dates) ? p.start_dates : [];
  const intakes = startDates.length ? [...new Set(startDates.map(parseMonths).filter(Boolean).flat())] : null;

  return {
    country: optsGlobal.country,
    university,
    name,
    campus: Array.isArray(p.campuses) && p.campuses.length ? String(p.campuses[0]) : null,
    level,
    duration_months: Number.isFinite(p.length_months) ? Math.round(p.length_months) : null,
    intakes: intakes && intakes.length ? intakes : null,
    tuition_fee: Number.isFinite(p.tuition_international) ? p.tuition_international : null,
    currency: 'CAD',
    application_fee: null,
    entry_requirements: bits.length ? bits.join(' · ') : null,
    ielts_score: null, ielts_band: null, toefl_score: null,
    pte_score: null, duolingo_score: null, gpa_score: null,
    website: p.source_url || `${BASE}${college.path}`,
    is_active: true,
  };
}

// ─── DB ─────────────────────────────────────────────────────────────────────
async function insertRows(rows) {
  const updateCols = COLUMNS.filter((c) => c !== 'is_active');
  const setClause = updateCols.map((c) => `${c} = EXCLUDED.${c}`).join(', ');
  for (let i = 0; i < rows.length; i += 200) {
    const chunk = rows.slice(i, i + 200);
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
    process.stdout.write(`\r  inserted ${Math.min(i + 200, rows.length)}/${rows.length}`);
  }
  console.log('');
}

// ─── main ───────────────────────────────────────────────────────────────────
(async () => {
  optsGlobal = parseArgs(process.argv);
  const registry = await fetchJson(`${BASE}/api/colleges.json`, path.join(CACHE_DIR, 'colleges.json'));
  const colleges = (registry.colleges || []).filter((c) => c.location && c.location.country === optsGlobal.country);
  console.log(`${colleges.length} ${optsGlobal.country} colleges`);

  const seen = new Set();
  const rows = [];
  let skipped = 0, fetched = 0;

  for (const college of colleges) {
    const cacheFile = path.join(CACHE_DIR, `${college.slug}-programs.json`);
    let programs;
    try {
      programs = await fetchJson(`${BASE}${college.endpoints.programs}`, cacheFile);
    } catch (e) {
      console.log(`\n  ! ${college.slug}: fetch failed (${e.message}), skipping`);
      continue;
    }
    fetched++;
    for (const p of Array.isArray(programs) ? programs : []) {
      const row = toRow(college, p);
      if (!row) { skipped++; continue; }
      const dkey = [row.university, row.name, row.campus || '', row.level].join('|');
      if (seen.has(dkey)) { skipped++; continue; }
      seen.add(dkey);
      rows.push(row);
    }
    process.stdout.write(`\r  ${college.slug}: ${rows.length} rows so far`);
    await sleep(250);
  }
  console.log(`\nFetched ${fetched}/${colleges.length} colleges -> ${rows.length} rows, ${skipped} skipped`);

  if (optsGlobal.survey) {
    const byLevel = {};
    rows.forEach((r) => { byLevel[r.level] = (byLevel[r.level] || 0) + 1; });
    console.log('\nLevel distribution:');
    Object.entries(byLevel).sort((a, b) => b[1] - a[1]).forEach(([k, v]) => console.log(`  ${k}: ${v}`));
    await pool.end();
    return;
  }

  if (optsGlobal.dryRun) {
    console.table(rows.slice(0, 10));
    if (rows.length > 10) console.log(`... and ${rows.length - 10} more`);
  } else {
    await insertRows(rows);
    console.log('Done.');
  }
  await pool.end();
})().catch((e) => { console.error(e); process.exit(1); });
