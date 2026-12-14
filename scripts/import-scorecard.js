#!/usr/bin/env node
/**
 * Import programs from the US College Scorecard API into the `programs` table.
 *
 * Usage:
 *   node scripts/import-scorecard.js --api --cip 11 --levels 3,5 --max-pages 2
 *   node scripts/import-scorecard.js --file path/to/scorecard.json --dry-run
 *
 * Options:
 *   --api               Fetch from College Scorecard API (needs SCORECARD_API_KEY in .env)
 *   --file <path>       Import a saved JSON response instead of calling the API
 *   --cip <code>        Filter by CIP code, e.g. 11 or 11.07 (repeatable / comma-separated)
 *   --levels <list>     Credential levels to keep: 1-8 (default: 3,5 = Bachelor, Master)
 *   --state <code>      Filter schools by state, e.g. CA
 *   --per-page <n>      API page size (default 50, API max 100)
 *   --max-pages <n>     Max API pages to fetch (default 1)
 *   --max-rows <n>      Stop after this many program rows (default 5000)
 *   --dry-run           Parse and print rows without inserting
 */

require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const axios = require('axios');
const fs = require('fs');
const path = require('path');
const pool = require('../src/config/db');

const API_BASE = 'https://api.data.gov/ed/collegescorecard/v1/schools';
const FIELDS = [
  'id',
  'school.name',
  'school.city',
  'school.state',
  'latest.school.school_url',
  'latest.cost.tuition.in_state',
  'latest.cost.tuition.out_of_state',
  'latest.cost.attendance.academic_year',
  'latest.programs.cip_4_digit.code',
  'latest.programs.cip_4_digit.title',
  'latest.programs.cip_4_digit.credential.level',
  'latest.programs.cip_4_digit.credential.title',
].join(',');

const LEVEL_MAP = {
  1: 'UG Diploma',
  2: 'UG Diploma',
  3: 'Bachelor',
  4: 'PG Diploma',
  5: 'Master',
  6: 'PhD',
  7: 'PhD',
  8: 'PG Diploma',
};

const COLUMNS = [
  'country', 'university', 'name', 'campus', 'level', 'duration_months', 'intakes',
  'tuition_fee', 'currency', 'application_fee', 'entry_requirements',
  'ielts_score', 'ielts_band', 'toefl_score', 'pte_score', 'duolingo_score',
  'gpa_score', 'website', 'is_active',
];

// ─── args ───────────────────────────────────────────────────────────────────
function parseArgs(argv) {
  const opts = { api: false, file: null, cip: [], levels: ['3', '5'], state: null, perPage: 50, maxPages: 1, maxRows: 5000, dryRun: false };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === '--api') opts.api = true;
    else if (a === '--file') opts.file = next();
    else if (a === '--cip') opts.cip.push(...String(next()).split(',').map(s => s.trim()).filter(Boolean));
    else if (a === '--levels') opts.levels = String(next()).split(',').map(s => s.trim()).filter(Boolean);
    else if (a === '--state') opts.state = next();
    else if (a === '--per-page') opts.perPage = Math.min(100, Math.max(1, parseInt(next(), 10) || 50));
    else if (a === '--max-pages') opts.maxPages = Math.max(1, parseInt(next(), 10) || 1);
    else if (a === '--max-rows') opts.maxRows = Math.max(1, parseInt(next(), 10) || 5000);
    else if (a === '--dry-run') opts.dryRun = true;
    else if (a === '-h' || a === '--help') { console.log(require('fs').readFileSync(__filename, 'utf8').split('\n').slice(0, 20).join('\n')); process.exit(0); }
    else { console.error(`Unknown option: ${a}`); process.exit(1); }
  }
  return opts;
}

// ─── helpers ────────────────────────────────────────────────────────────────
const num = (v) => {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

function getPath(obj, p) {
  if (obj == null) return undefined;
  if (Object.prototype.hasOwnProperty.call(obj, p)) return obj[p];
  return p.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
}

function extractPrograms(result) {
  const latest = result.latest || result['latest'];
  let programs = latest && (latest.programs || latest['programs']);
  if (!programs) programs = getPath(result, 'latest.programs.cip_4_digit');
  if (!programs) programs = getPath(result, 'programs.cip_4_digit');
  if (!programs) return [];
  if (!Array.isArray(programs)) {
    if (typeof programs === 'object') programs = Object.values(programs);
    else return [];
  }
  return programs
    .map((p) => {
      const cip = (p && (p.cip_4_digit || p['cip_4_digit'])) || p || {};
      return {
        code: getPath(cip, 'code') || getPath(p, 'cip_4_digit.code'),
        title: getPath(cip, 'title') || getPath(p, 'cip_4_digit.title'),
        credLevel: getPath(cip, 'credential.level') || getPath(p, 'cip_4_digit.credential.level'),
        credTitle: getPath(cip, 'credential.title') || getPath(p, 'cip_4_digit.credential.title'),
      };
    })
    .filter((p) => p.title);
}

function toRow(result, prog, keepLevels) {
  const credLevel = String(prog.credLevel ?? '');
  if (keepLevels.size && !keepLevels.has(credLevel)) return null;
  const level = LEVEL_MAP[credLevel];
  if (!level) return null;

  const university = getPath(result, 'school.name') || getPath(result, 'latest.school.name') || getPath(result, 'cip_4_digit.school.name');
  if (!university) return null;

  const city = getPath(result, 'school.city') || getPath(result, 'latest.school.city');
  const state = getPath(result, 'school.state') || getPath(result, 'latest.school.state');
  const campus = [city, state].filter(Boolean).join(', ') || null;

  const tuition = num(getPath(result, 'latest.cost.tuition.out_of_state'))
    ?? num(getPath(result, 'latest.cost.attendance.academic_year'))
    ?? num(getPath(result, 'latest.cost.tuition.in_state'));

  return {
    country: 'United States',
    university: String(university).trim(),
    name: String(prog.title).trim(),
    campus,
    level,
    duration_months: null,
    intakes: null,
    tuition_fee: tuition,
    currency: 'USD',
    application_fee: null,
    entry_requirements: prog.credTitle ? `Credential: ${prog.credTitle}` : null,
    ielts_score: null,
    ielts_band: null,
    toefl_score: null,
    pte_score: null,
    duolingo_score: null,
    gpa_score: null,
    website: getPath(result, 'latest.school.school_url') || getPath(result, 'school.school_url') || null,
    is_active: true,
  };
}

function collectRows(results, keepLevels, maxRows) {
  const rows = [];
  const seen = new Set();
  let skipped = 0;
  for (const result of results) {
    for (const prog of extractPrograms(result)) {
      const row = toRow(result, prog, keepLevels);
      if (!row) { skipped++; continue; }
      const key = [row.university, row.name, row.campus || '', row.level].join('|');
      if (seen.has(key)) { skipped++; continue; }
      seen.add(key);
      rows.push(row);
      if (rows.length >= maxRows) return { rows, skipped, truncated: true };
    }
  }
  return { rows, skipped, truncated: false };
}

// ─── API ────────────────────────────────────────────────────────────────────
async function fetchFromApi(opts) {
  const apiKey = process.env.SCORECARD_API_KEY;
  if (!apiKey) throw new Error('SCORECARD_API_KEY is not set in backend/.env');

  const all = [];
  for (let page = 0; page < opts.maxPages; page++) {
    const params = {
      api_key: apiKey,
      fields: FIELDS,
      per_page: opts.perPage,
      page,
    };
    if (opts.cip.length) params['latest.programs.cip_4_digit.code'] = opts.cip.join(',');
    if (opts.levels.length) params['latest.programs.cip_4_digit.credential.level'] = opts.levels.join(',');
    if (opts.state) params['school.state'] = opts.state;

    const { data } = await axios.get(API_BASE, { params, timeout: 60000 });
    const results = Array.isArray(data.results) ? data.results : [];
    all.push(...results);
    const total = data.metadata && data.metadata.total;
    console.log(`Fetched page ${page}: ${results.length} schools (total ${total ?? '?'})`);
    if (!results.length || (total != null && all.length >= total)) break;
  }
  return all;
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
  if (!opts.api && !opts.file) {
    console.error('Specify --api or --file <path>');
    process.exit(1);
  }

  let results;
  if (opts.api) {
    results = await fetchFromApi(opts);
  } else {
    const raw = JSON.parse(fs.readFileSync(path.resolve(opts.file), 'utf8'));
    if (Array.isArray(raw)) results = raw;
    else if (Array.isArray(raw.results)) results = raw.results;
    else results = [raw];
  }

  const keepLevels = new Set(opts.levels);
  const { rows, skipped, truncated } = collectRows(results, keepLevels, opts.maxRows);

  console.log(`Parsed ${results.length} result(s) -> ${rows.length} program row(s), ${skipped} skipped${truncated ? ' (truncated)' : ''}`);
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
