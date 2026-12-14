#!/usr/bin/env node
/**
 * Import UK programs from the HESA Discover Uni dataset (C26061) into `programs`.
 *
 * Source: https://www.hesa.ac.uk/data-and-analysis/discover-uni-dataset (CC BY 4.0)
 * Expects the extracted CSV folder (e.g. on_2026_12_08_13_14_54/).
 *
 * Usage:
 *   node scripts/import-discoveruni.js --dir "C:\path\to\on_2026_12_08_13_14_54" --survey
 *   node scripts/import-discoveruni.js --dir "C:\path\to\on_2026_12_08_13_14_54" --dry-run
 *   node scripts/import-discoveruni.js --dir "C:\path\to\on_2026_12_08_13_14_54"
 *
 * Options:
 *   --dir PATH        Folder containing the dataset CSVs (required)
 *   --survey          Show KISLEVEL/KISMODE distribution, no DB writes
 *   --dry-run         Parse and print sample rows
 *   --max-records N   Cap course rows for testing
 */

require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const fs = require('fs');
const path = require('path');
const pool = require('../src/config/db');

const COLUMNS = [
  'country', 'university', 'name', 'campus', 'level', 'duration_months', 'intakes',
  'tuition_fee', 'currency', 'application_fee', 'entry_requirements',
  'ielts_score', 'ielts_band', 'toefl_score', 'pte_score', 'duolingo_score',
  'gpa_score', 'website', 'is_active',
];

// ─── args ───────────────────────────────────────────────────────────────────
function parseArgs(argv) {
  const opts = { dir: null, survey: false, dryRun: false, maxRecords: Infinity };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dir') opts.dir = argv[++i];
    else if (a === '--survey') opts.survey = true;
    else if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--max-records') opts.maxRecords = Math.max(1, parseInt(argv[++i], 10) || Infinity);
    else if (a === '-h' || a === '--help') { console.log('Usage: node scripts/import-discoveruni.js --dir <csv-folder> [--survey|--dry-run|--max-records N]'); process.exit(0); }
    else { console.error(`Unknown option: ${a}`); process.exit(1); }
  }
  if (!opts.dir) { console.error('--dir is required'); process.exit(1); }
  return opts;
}

// ─── CSV ────────────────────────────────────────────────────────────────────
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

const loadCsv = (dir, name) => {
  const p = path.join(dir, name);
  console.log(`Reading ${name}…`);
  return parseCsv(fs.readFileSync(p, 'utf8').replace(/^﻿/, ''));
};

// ─── level mapping ──────────────────────────────────────────────────────────
// HESA KISLEVEL codes observed in C26061; refined after --survey.
const LEVEL_MAP = {
  '01': 'Bachelor',        // first degree (tbc)
  '02': 'Bachelor',
  '03': 'Bachelor',        // first degree
  '04': 'Foundation',      // foundation degree
  '05': 'PG Diploma',      // postgraduate diploma/certificate (tbc)
  '06': 'Master',
  '07': 'Short Term Programs',
};
const mapLevel = (code) => LEVEL_MAP[String(code || '').trim()] || null;

const MODE_LABEL = { '01': 'Full-time', '02': 'Part-time', '03': 'Both' };

// ─── row mapping �─��──────────────────────────────────────────────────────────
function toRow(course, inst, locs, locNames) {
  const level = mapLevel(course.KISLEVEL);
  if (!level) return null;

  const university = (inst && (inst.FIRST_TRADING_NAME || inst.LEGAL_NAME)) || '';
  const name = String(course.TITLE || '').trim();
  if (!university || !name) return null;

  // campuses: COURSELOCATION rows for this course -> LOCATION names
  const campusSet = new Set();
  for (const loc of locs) {
    const nm = locNames.get(loc.LOCID);
    if (nm) campusSet.add(nm);
  }
  const campus = campusSet.size ? [...campusSet].slice(0, 3).join(', ') : null;

  const bits = [];
  if (course.HONOURS === '1') bits.push('Honours');
  const mode = MODE_LABEL[String(course.KISMODE || '').trim()];
  if (mode && mode !== 'Full-time') bits.push(mode);
  if (course.KISCOURSEID) bits.push(`KIS: ${course.KISCOURSEID}`);

  return {
    country: 'United Kingdom',
    university: String(university).trim(),
    name,
    campus,
    level,
    duration_months: null,
    intakes: null,
    tuition_fee: null,
    currency: 'GBP',
    application_fee: null,
    entry_requirements: bits.length ? bits.join(' · ') : null,
    ielts_score: null,
    ielts_band: null,
    toefl_score: null,
    pte_score: null,
    duolingo_score: null,
    gpa_score: null,
    website: course.CRSEURL || course.ASSURL || (inst && inst.PROVURL) || null,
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
  const opts = parseArgs(process.argv);
  const dir = path.resolve(opts.dir);

  const courses = loadCsv(dir, 'KISCOURSE.csv');
  console.log(`${courses.length} KISCOURSE rows`);

  if (opts.survey) {
    const byLevel = {}, byMode = {};
    for (const c of courses) {
      byLevel[c.KISLEVEL] = (byLevel[c.KISLEVEL] || 0) + 1;
      byMode[c.KISMODE] = (byMode[c.KISMODE] || 0) + 1;
    }
    console.log('\nKISLEVEL distribution:');
    Object.entries(byLevel).sort().forEach(([k, v]) => console.log(`  ${k}: ${v} -> ${LEVEL_MAP[k] || 'SKIP'}`));
    console.log('\nKISMODE distribution:');
    Object.entries(byMode).sort().forEach(([k, v]) => console.log(`  ${k}: ${v} (${MODE_LABEL[k] || '?'})`));
    await pool.end();
    return;
  }

  const institutions = loadCsv(dir, 'INSTITUTION.csv');
  const courseLocs = loadCsv(dir, 'COURSELOCATION.csv');
  const locations = loadCsv(dir, 'LOCATION.csv');

  const instKey = (r) => `${r.PUBUKPRN}|${r.UKPRN}`;
  const instByKey = new Map(institutions.map((r) => [instKey(r), r]));

  // Provider lookup by UKPRN — prefer the self-published row (PUBUKPRN == UKPRN).
  // PUBUKPRN is often a partner college publishing on behalf of the real provider.
  const instByUkprn = new Map();
  for (const r of institutions) {
    const k = r.UKPRN;
    const existing = instByUkprn.get(k);
    if (!existing || (r.PUBUKPRN === r.UKPRN && existing.PUBUKPRN !== existing.UKPRN)) {
      instByUkprn.set(k, r);
    }
  }
  const findInst = (c) => instByUkprn.get(c.UKPRN) || instByKey.get(instKey(c));

  const locNames = new Map(locations.map((l) => [l.LOCID || l.id || '', l.LOCATION || l.NAME || l.LOCNAME || '']));
  // fallback: print first location row keys if names empty
  if (locations.length && ![...locNames.values()].some(Boolean)) {
    console.log('LOCATION columns:', Object.keys(locations[0]).join(','));
  }

  const locsByCourse = new Map();
  for (const l of courseLocs) {
    const key = `${l.PUBUKPRN}|${l.UKPRN}|${l.KISCOURSEID}|${l.KISMODE}`;
    if (!locsByCourse.has(key)) locsByCourse.set(key, []);
    locsByCourse.get(key).push(l);
  }

  const seen = new Set();
  const rows = [];
  let skipped = 0;
  // FT (KISMODE 01) before PT so the full-time variant wins dedupe
  const input = (opts.maxRecords === Infinity ? courses : courses.slice(0, opts.maxRecords))
    .slice()
    .sort((a, b) => String(a.KISMODE).localeCompare(String(b.KISMODE)));
  for (const c of input) {
    const key = `${c.PUBUKPRN}|${c.UKPRN}|${c.KISCOURSEID}|${c.KISMODE}`;
    const row = toRow(c, findInst(c), locsByCourse.get(key) || [], locNames);
    if (!row) { skipped++; continue; }
    const dkey = [row.university, row.name, row.campus || '', row.level].join('|');
    if (seen.has(dkey)) { skipped++; continue; }
    seen.add(dkey);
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
  console.error(err);
  process.exit(1);
});
