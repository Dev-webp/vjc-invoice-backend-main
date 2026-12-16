#!/usr/bin/env node
/**
 * Import Master's programs in Canada from MastersPortal (aggregator listing
 * programs from Canadian universities) into the `programs` table.
 *
 * Source: https://www.mastersportal.com/search/master/canada
 * Each results page embeds JSON-LD (schema.org Course) with name, university,
 * tuition price, start date and study mode.
 *
 * Requires: puppeteer-core + local Chrome/Edge (headless).
 *
 * Usage:
 *   node scripts/import-mastersportal.js --survey
 *   node scripts/import-mastersportal.js --dry-run
 *   node scripts/import-mastersportal.js
 *   node scripts/import-mastersportal.js --country "United Kingdom"
 *
 * Options:
 *   --country <name>   MastersPortal country slug/name (default: canada)
 *   --max-pages N      Cap pages (default: all)
 *   --survey           Show stats, no DB writes
 *   --dry-run          Print sample rows
 *   --refetch          Ignore cached page JSON
 */

require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');
const pool = require('../src/config/db');

const BASE = 'https://www.mastersportal.com';
const CACHE_DIR = path.join(__dirname, '..', 'data', 'mastersportal');
const CHROME_CANDIDATES = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
];
const MONTHS = ['January','February','March','April','May','June','July','August','September','October','November','December'];

const COLUMNS = [
  'country', 'university', 'name', 'campus', 'level', 'duration_months', 'intakes',
  'tuition_fee', 'currency', 'application_fee', 'entry_requirements',
  'ielts_score', 'ielts_band', 'toefl_score', 'pte_score', 'duolingo_score',
  'gpa_score', 'website', 'is_active',
];

function parseArgs(argv) {
  const opts = { country: 'canada', countryName: 'Canada', survey: false, dryRun: false, maxPages: Infinity, refetch: false };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--country') {
      opts.country = String(argv[++i] || 'canada').toLowerCase().replace(/\s+/g, '-');
      opts.countryName = String(argv[i]).replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
    }
    else if (a === '--survey') opts.survey = true;
    else if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--refetch') opts.refetch = true;
    else if (a === '--max-pages') opts.maxPages = Math.max(1, parseInt(argv[++i], 10) || Infinity);
    else if (a === '-h' || a === '--help') { console.log('Usage: node scripts/import-mastersportal.js [--country canada] [--survey|--dry-run|--max-pages N|--refetch]'); process.exit(0); }
    else { console.error(`Unknown option: ${a}`); process.exit(1); }
  }
  return opts;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function extractPage(page) {
  return page.evaluate(() => {
    const scripts = [...document.querySelectorAll('script[type="application/ld+json"]')];
    for (const s of scripts) {
      try {
        const d = JSON.parse(s.textContent);
        const items = d?.mainEntity?.[0]?.itemListElement;
        if (Array.isArray(items)) return items.map((li) => li.item).filter(Boolean);
      } catch (e) { /* ignore */ }
    }
    return null;
  });
}

async function fetchPage(browser, pageNum, cacheDir) {
  const cacheFile = path.join(cacheDir, `page-${pageNum}.json`);
  if (!optsGlobal.refetch && fs.existsSync(cacheFile)) {
    return JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
  }
  const url = `${BASE}/search/master/${optsGlobal.country}${pageNum > 1 ? `?page=${pageNum}` : ''}`;
  const page = await browser.newPage();
  try {
    await page.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36');
    await page.evaluateOnNewDocument(() => {
      Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
    });
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await sleep(4000);
    const items = await extractPage(page);
    if (!items || !items.length) {
      const title = await page.title();
      throw new Error(`No JSON-LD results on page ${pageNum} (title: ${title})`);
    }
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(cacheFile, JSON.stringify(items));
    return items;
  } finally {
    await page.close();
  }
}
let optsGlobal = {};

function toRow(item) {
  const name = String(item.name || '').trim();
  const university = item.provider && item.provider.name ? String(item.provider.name).trim() : '';
  if (!name || !university) return null;

  const offer = item.offers || {};
  const inst = item.hasCourseInstance || {};
  const start = inst.startDate ? String(inst.startDate) : '';
  // startDate is ISO (2027-09-08) -> month name; fall back to month-name match
  let intake = null;
  const iso = start.match(/\d{4}-(\d{2})/);
  if (iso) intake = MONTHS[parseInt(iso[1], 10) - 1];
  else {
    const idx = MONTHS.findIndex((m) => start.toLowerCase().includes(m.toLowerCase()));
    if (idx >= 0) intake = MONTHS[idx];
  }

  return {
    country: optsGlobal.countryName,
    university,
    name,
    campus: null,
    level: 'Master',
    duration_months: null,
    intakes: intake ? [intake] : null,
    tuition_fee: Number.isFinite(offer.price) ? offer.price : null,
    currency: offer.priceCurrency || null,
    application_fee: null,
    entry_requirements: item.description ? String(item.description).replace(/\s+/g, ' ').trim().slice(0, 500) : null,
    ielts_score: null, ielts_band: null, toefl_score: null,
    pte_score: null, duolingo_score: null, gpa_score: null,
    website: item.url ? `${BASE}${item.url}` : `${BASE}/search/master/${optsGlobal.country}`,
    is_active: true,
  };
}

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

(async () => {
  optsGlobal = parseArgs(process.argv);
  const exe = CHROME_CANDIDATES.find((p) => fs.existsSync(p));
  if (!exe) throw new Error('Chrome/Edge executable not found');
  const cacheDir = path.join(CACHE_DIR, optsGlobal.country);

  const browser = await puppeteer.launch({
    executablePath: exe,
    headless: 'new',
    args: ['--no-sandbox', '--disable-blink-features=AutomationControlled', '--window-size=1366,900'],
  });

  const seen = new Set();
  const rows = [];      // all parsed rows (for survey/dry-run/logging)
  const pending = [];   // rows awaiting DB flush
  let flushed = 0;
  let pageNum = 1, total = 0, stalePages = 0;
  try {
    while (pageNum <= optsGlobal.maxPages) {
      let items;
      for (let attempt = 0; attempt < 4; attempt++) {
        try {
          items = await fetchPage(browser, pageNum, cacheDir);
          break;
        } catch (e) {
          console.log(`\n  ! page ${pageNum} attempt ${attempt + 1}: ${e.message}`);
          if (attempt === 3) { items = null; break; }
          await sleep(20000 * (attempt + 1)); // back off for Cloudflare cooldown
        }
      }
      if (!items) break;
      let added = 0;
      for (const item of items) {
        const row = toRow(item);
        if (!row) continue;
        const dkey = [row.university, row.name, row.level].join('|');
        if (seen.has(dkey)) continue;
        seen.add(dkey);
        rows.push(row);
        pending.push(row);
        added++;
      }
      total += items.length;
      console.log(`page ${pageNum}: +${added} rows (${rows.length} total, ${total} listed)`);
      // incremental DB write so a crash doesn't lose progress
      if (pending.length >= 200 && !optsGlobal.survey && !optsGlobal.dryRun) {
        const chunk = pending.splice(0, pending.length);
        await insertRows(chunk);
        flushed += chunk.length;
      }
      if (!items.length) break;
      stalePages = added === 0 ? stalePages + 1 : 0;
      if (stalePages >= 3) { console.log('3 consecutive pages with no new rows — stopping'); break; }
      pageNum++;
      await sleep(5000);
    }
  } finally {
    await browser.close().catch(() => {});
  }

  console.log(`Parsed -> ${rows.length} program row(s)`);
  if (optsGlobal.survey) {
    const unis = new Set(rows.map((r) => r.university));
    console.log(`Universities: ${unis.size}`);
    await pool.end();
    return;
  }
  if (optsGlobal.dryRun) {
    console.table(rows.slice(0, 10));
    if (rows.length > 10) console.log(`... and ${rows.length - 10} more`);
  } else {
    if (pending.length) { await insertRows(pending); flushed += pending.length; pending.length = 0; }
    console.log(`Done. ${flushed} rows written.`);
  }
  await pool.end();
})().catch((e) => { console.error(e); process.exit(1); });
