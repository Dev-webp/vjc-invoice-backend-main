#!/usr/bin/env node
/**
 * Import German programs from the DAAD "International Programmes in Germany"
 * database (official, free) into the `programs` table.
 *
 * Source: https://www2.daad.de/deutschland/studienangebote/international-programmes/en/
 * API:    .../api/solr/en/search.json (public JSON endpoint used by the site)
 *
 * Usage:
 *   node scripts/import-daad.js --survey
 *   node scripts/import-daad.js --dry-run
 *   node scripts/import-daad.js
 *
 * Options:
 *   --survey       Fetch all pages, show courseType distribution, no DB writes
 *   --dry-run      Parse and print sample rows
 *   --max-pages N  Cap API pages (default: all)
 *   --refetch      Ignore cached pages in backend/data/daad-*.json
 */

require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const fs = require('fs');
const path = require('path');
const pool = require('../src/config/db');

const API = 'https://www2.daad.de/deutschland/studienangebote/international-programmes/api/solr/en/search.json';
const CACHE_DIR = path.join(__dirname, '..', 'data');
const PAGE_SIZE = 1000;

const COLUMNS = [
  'country', 'university', 'name', 'campus', 'level', 'duration_months', 'intakes',
  'tuition_fee', 'currency', 'application_fee', 'entry_requirements',
  'ielts_score', 'ielts_band', 'toefl_score', 'pte_score', 'duolingo_score',
  'gpa_score', 'website', 'is_active',
];

// ─── args ───────────────────────────────────────────────────────────────────
function parseArgs(argv) {
  const opts = { survey: false, dryRun: false, maxPages: Infinity, refetch: false };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--survey') opts.survey = true;
    else if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--refetch') opts.refetch = true;
    else if (a === '--max-pages') opts.maxPages = Math.max(1, parseInt(argv[++i], 10) || Infinity);
    else if (a === '-h' || a === '--help') { console.log('Usage: node scripts/import-daad.js [--survey|--dry-run|--max-pages N|--refetch]'); process.exit(0); }
    else { console.error(`Unknown option: ${a}`); process.exit(1); }
  }
  return opts;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchPage(offset, attempt = 0) {
  const cacheFile = path.join(CACHE_DIR, `daad-page-${offset}.json`);
  if (!optsGlobal.refetch && fs.existsSync(cacheFile)) {
    return JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
  }
  const url = `${API}?q=&limit=${PAGE_SIZE}&offset=${offset}`;
  for (let tryN = 0; tryN < 5; tryN++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      fs.mkdirSync(CACHE_DIR, { recursive: true });
      fs.writeFileSync(cacheFile, JSON.stringify(data));
      return data;
    } catch (e) {
      if (tryN === 4) throw e;
      await sleep(2000 * (tryN + 1));
    }
  }
}
let optsGlobal = {};

async function fetchAll(maxPages) {
  const all = [];
  let offset = 0, page = 0, total = Infinity;
  while (offset < total && page < maxPages) {
    const data = await fetchPage(offset);
    const courses = data.courses || [];
    total = data.numResults ?? total;
    all.push(...courses);
    console.log(`  page ${page + 1}: +${courses.length} (total ${all.length}/${total})`);
    if (!courses.length) break;
    offset += PAGE_SIZE;
    page++;
    await sleep(400);
  }
  return all;
}

// ─── mapping ────────────────────────────────────────────────────────────────
// courseType observed in API records -> our LEVELS
const TYPE_LEVEL = {
  1: 'Bachelor',
  2: 'Master',
  3: 'PhD',
  4: 'PhD',          // cross-faculty graduate / research schools
  5: 'Foundation',   // prep courses
  6: 'ESL Program',  // language courses
  7: 'Short Term Programs',
  56: 'ESL Program',
};

const INTAKE_MAP = [
  [/winter/i, 'October'],
  [/summer/i, 'April'],
];

function parseIntakes(beginning) {
  if (!beginning) return null;
  const months = new Set();
  for (const [re, m] of INTAKE_MAP) if (re.test(beginning)) months.add(m);
  return months.size ? [...months] : null;
}

function parseDuration(text) {
  if (!text) return null;
  const s = String(text).toLowerCase();
  let m = s.match(/(\d+(?:\.\d+)?)\s*semester/);
  if (m) return Math.round(parseFloat(m[1]) * 6);
  m = s.match(/(\d+(?:\.\d+)?)\s*year/);
  if (m) return Math.round(parseFloat(m[1]) * 12);
  m = s.match(/(\d+)\s*month/);
  if (m) return parseInt(m[1], 10);
  return null;
}

function parseTuition(fees, costString) {
  const src = `${fees || ''} ${costString || ''}`;
  if (/no tuition/i.test(src)) return 0;
  const m = src.replace(/\./g, '').replace(',', '.').match(/(\d[\d\s]*)\s*(?:€|eur|euro)/i);
  if (m) return parseInt(m[1].replace(/\s/g, ''), 10);
  return null;
}

function langRequirements(c) {
  const bits = [];
  const langs = Array.isArray(c.languages) ? c.languages : [];
  if (langs.length) bits.push(`Language: ${langs.join(', ')}`);
  for (const [field, label] of [['languageLevelGerman', 'German'], ['languageLevelEnglish', 'English']]) {
    const lv = c[field];
    if (Array.isArray(lv) && lv.length) bits.push(`${label} ${lv.join('/')}`);
    else if (typeof lv === 'string' && lv) bits.push(`${label} ${lv}`);
  }
  return bits.length ? bits.join(' · ') : null;
}

function toRow(c) {
  const level = TYPE_LEVEL[c.courseType];
  if (!level) return null;
  const university = String(c.academy || '').trim();
  const name = String(c.courseNameShort || c.courseName || '').trim();
  if (!university || !name) return null;
  const link = c.link ? `https://www2.daad.de${c.link}` : 'https://www2.daad.de/deutschland/studienangebote/international-programmes/en/';
  return {
    country: 'Germany',
    university,
    name,
    campus: c.city || null,
    level,
    duration_months: parseDuration(c.programmeDuration),
    intakes: parseIntakes(c.beginning),
    tuition_fee: parseTuition(c.tuitionFees, c.costString),
    currency: 'EUR',
    application_fee: null,
    entry_requirements: langRequirements(c),
    ielts_score: null, ielts_band: null, toefl_score: null,
    pte_score: null, duolingo_score: null, gpa_score: null,
    website: link,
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
  console.log('Fetching DAAD International Programmes…');
  const courses = await fetchAll(optsGlobal.maxPages);
  console.log(`${courses.length} courses fetched`);

  if (optsGlobal.survey) {
    const byType = {};
    for (const c of courses) byType[c.courseType] = (byType[c.courseType] || 0) + 1;
    console.log('\ncourseType distribution:');
    Object.entries(byType).sort((a, b) => a[0] - b[0]).forEach(([k, v]) =>
      console.log(`  ${k}: ${v} -> ${TYPE_LEVEL[k] || 'SKIP'}`));
    await pool.end();
    return;
  }

  const seen = new Set();
  const rows = [];
  let skipped = 0;
  for (const c of courses) {
    const row = toRow(c);
    if (!row) { skipped++; continue; }
    const dkey = [row.university, row.name, row.campus || '', row.level].join('|');
    if (seen.has(dkey)) { skipped++; continue; }
    seen.add(dkey);
    rows.push(row);
  }

  console.log(`Parsed -> ${rows.length} program row(s), ${skipped} skipped`);
  if (optsGlobal.dryRun) {
    console.table(rows.slice(0, 10));
    if (rows.length > 10) console.log(`... and ${rows.length - 10} more`);
  } else {
    await insertRows(rows);
    console.log('Done.');
  }
  await pool.end();
})().catch((e) => { console.error(e); process.exit(1); });
