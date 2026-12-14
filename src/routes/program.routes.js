const express = require('express');
const router = express.Router();
const pool = require('../config/db');
const { verifyToken, chairmanOnly } = require('../middlewares/auth.middleware');

// ─── Helpers ────────────────────────────────────────────────────────────────

const SORTS = {
  tuition_asc:  'tuition_fee ASC NULLS LAST, name ASC',
  tuition_desc: 'tuition_fee DESC NULLS LAST, name ASC',
  name:         'name ASC',
  country:      'country ASC, name ASC',
  university:   'university ASC, name ASC',
  newest:       'updated_at DESC',
};

const LEVELS = [
  'Bachelor', 'Master', 'PhD', 'PG Diploma', 'UG Diploma',
  'Foundation', 'ESL Program', 'Short Term Programs',
  'Twinning Programmes (PG)', 'UG+PG (Accelerated) Degree',
];
const MONTHS = ['January','February','March','April','May','June','July','August','September','October','November','December'];

const num = (v) => {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

// ─── GET /api/programs — search with filters ────────────────────────────────
// Query params:
//   q          text search on name/university/campus/entry_requirements
//   country    exact or partial (ILIKE)
//   university exact or partial
//   level      one of LEVELS
//   intake     month name -> intakes array contains
//   minFee/maxFee   tuition_fee range
//   ielts/toefl/pte/duolingo/gpa  minimum scores
//   durationMin/durationMax      duration_months range
//   sort       whitelist key (default tuition_asc)
//   page/limit pagination (limit capped at 100)
router.get('/', verifyToken, async (req, res) => {
  try {
    const where = ['is_active = TRUE'];
    const params = [];
    const add = (clause, value) => { params.push(value); where.push(clause.replace('?', `$${params.length}`)); };

    const q = String(req.query.q || '').trim();
    if (q) {
      params.push(`%${q}%`);
      where.push(`(name ILIKE $${params.length} OR university ILIKE $${params.length} OR campus ILIKE $${params.length})`);
    }
    if (req.query.country)   add('country ILIKE ?', `%${String(req.query.country).trim()}%`);
    if (req.query.university) add('university ILIKE ?', `%${String(req.query.university).trim()}%`);
    if (req.query.level && LEVELS.includes(req.query.level)) add('level = ?', req.query.level);

    const intake = String(req.query.intake || '').trim();
    if (MONTHS.includes(intake)) add('intakes @> ARRAY[?]::text[]', intake);

    const minFee = num(req.query.minFee), maxFee = num(req.query.maxFee);
    if (minFee !== null) add('tuition_fee >= ?', minFee);
    if (maxFee !== null) add('tuition_fee <= ?', maxFee);

    for (const [param, col] of [['ielts','ielts_score'],['toefl','toefl_score'],['pte','pte_score'],['duolingo','duolingo_score'],['gpa','gpa_score']]) {
      const v = num(req.query[param]);
      if (v !== null) add(`${col} >= ?`, v);
    }

    const dMin = num(req.query.durationMin), dMax = num(req.query.durationMax);
    if (dMin !== null) add('duration_months >= ?', dMin);
    if (dMax !== null) add('duration_months <= ?', dMax);

    const sort = SORTS[req.query.sort] || SORTS.tuition_asc;
    const page  = Math.max(1, parseInt(req.query.page || '1', 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit || '20', 10) || 20));

    const whereSql = where.join(' AND ');
    const countRes = await pool.query(`SELECT COUNT(*)::int AS total FROM programs WHERE ${whereSql}`, params);
    const rows = await pool.query(
      `SELECT id, country, university, name, campus, level, duration_months, intakes,
              tuition_fee, currency, application_fee, entry_requirements,
              ielts_score, ielts_band, toefl_score, pte_score, duolingo_score,
              gpa_score, website, updated_at
       FROM programs WHERE ${whereSql}
       ORDER BY ${sort}
       LIMIT ${limit} OFFSET ${(page - 1) * limit}`,
      params
    );

    res.json({ success: true, total: countRes.rows[0].total, page, limit, programs: rows.rows });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// ─── GET /api/programs/meta — filter dropdown values ────────────────────────
router.get('/meta', verifyToken, async (req, res) => {
  try {
    const [countries, levels, intakes, unis] = await Promise.all([
      pool.query(`SELECT DISTINCT country FROM programs WHERE is_active ORDER BY country`),
      pool.query(`SELECT DISTINCT level FROM programs WHERE is_active ORDER BY level`),
      pool.query(`SELECT DISTINCT unnest(intakes) AS intake FROM programs WHERE is_active AND intakes IS NOT NULL ORDER BY intake`),
      pool.query(`SELECT DISTINCT university FROM programs WHERE is_active ORDER BY university LIMIT 500`),
    ]);
    res.json({
      success: true,
      countries:  countries.rows.map(r => r.country),
      levels:     levels.rows.map(r => r.level),
      intakes:    intakes.rows.map(r => r.intake),
      universities: unis.rows.map(r => r.university),
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// ─── POST /api/programs/import — chairman-only bulk import ──────────────────
// Body: { programs: [ { country, university, name, level, campus?, duration_months?,
//   intakes?, tuition_fee?, currency?, application_fee?, entry_requirements?,
//   ielts_score?, ielts_band?, toefl_score?, pte_score?, duolingo_score?, gpa_score?, website? } ] }
// Upserts in chunks; rows missing required fields are skipped and reported.
const IMPORT_COLS = [
  'country', 'university', 'name', 'campus', 'level', 'duration_months', 'intakes',
  'tuition_fee', 'currency', 'application_fee', 'entry_requirements',
  'ielts_score', 'ielts_band', 'toefl_score', 'pte_score', 'duolingo_score',
  'gpa_score', 'website',
];
const IMPORT_MAX = 5000;

router.post('/import', verifyToken, chairmanOnly, async (req, res) => {
  try {
    const list = Array.isArray(req.body?.programs) ? req.body.programs : null;
    if (!list) return res.status(400).json({ success: false, message: 'programs array is required' });
    if (!list.length) return res.status(400).json({ success: false, message: 'programs array is empty' });
    if (list.length > IMPORT_MAX) return res.status(400).json({ success: false, message: `Max ${IMPORT_MAX} rows per request` });

    const rows = [];
    const errors = [];
    list.forEach((b, i) => {
      const bad = ['country', 'university', 'name', 'level'].filter((f) => !String(b?.[f] || '').trim());
      if (bad.length) { errors.push({ index: i, message: `Missing: ${bad.join(', ')}` }); return; }
      if (!LEVELS.includes(b.level)) { errors.push({ index: i, message: `Invalid level: ${b.level}` }); return; }
      rows.push({
        country: String(b.country).trim(),
        university: String(b.university).trim(),
        name: String(b.name).trim(),
        campus: b.campus ? String(b.campus).trim() : null,
        level: b.level,
        duration_months: num(b.duration_months),
        intakes: Array.isArray(b.intakes) ? b.intakes.filter((m) => MONTHS.includes(m)) : null,
        tuition_fee: num(b.tuition_fee),
        currency: b.currency || null,
        application_fee: num(b.application_fee),
        entry_requirements: b.entry_requirements || null,
        ielts_score: num(b.ielts_score),
        ielts_band: num(b.ielts_band),
        toefl_score: num(b.toefl_score),
        pte_score: num(b.pte_score),
        duolingo_score: num(b.duolingo_score),
        gpa_score: num(b.gpa_score),
        website: b.website || null,
      });
    });

    const updateCols = IMPORT_COLS.filter((c) => c !== 'is_active');
    const setClause = updateCols.map((c) => `${c} = EXCLUDED.${c}`).join(', ');
    let processed = 0;
    for (let i = 0; i < rows.length; i += 200) {
      const chunk = rows.slice(i, i + 200);
      const values = [];
      const params = [];
      chunk.forEach((row, idx) => {
        const base = idx * IMPORT_COLS.length;
        values.push(`(${IMPORT_COLS.map((_, j) => `$${base + j + 1}`).join(', ')})`);
        IMPORT_COLS.forEach((c) => params.push(row[c] === undefined ? null : row[c]));
      });
      await pool.query(
        `INSERT INTO programs (${IMPORT_COLS.join(', ')})
         VALUES ${values.join(', ')}
         ON CONFLICT (university, name, (COALESCE(campus, '')), level) DO UPDATE SET
           ${setClause}, is_active = TRUE, updated_at = NOW()`,
        params
      );
      processed += chunk.length;
    }

    res.json({ success: true, processed, failed: errors.length, errors: errors.slice(0, 50), total_received: list.length });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// ─── POST /api/programs — chairman-only manual add ──────────────────────────
router.post('/', verifyToken, chairmanOnly, async (req, res) => {
  try {
    const b = req.body || {};
    for (const f of ['country', 'university', 'name', 'level']) {
      if (!String(b[f] || '').trim()) return res.status(400).json({ success: false, message: `${f} is required` });
    }
    const intakes = Array.isArray(b.intakes) ? b.intakes.filter(m => MONTHS.includes(m)) : [];
    const { rows } = await pool.query(
      `INSERT INTO programs
        (country, university, name, campus, level, duration_months, intakes,
         tuition_fee, currency, application_fee, entry_requirements,
         ielts_score, ielts_band, toefl_score, pte_score, duolingo_score, gpa_score, website)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
       ON CONFLICT (university, name, (COALESCE(campus, '')), level) DO UPDATE SET
         country=EXCLUDED.country, duration_months=EXCLUDED.duration_months,
         intakes=EXCLUDED.intakes, tuition_fee=EXCLUDED.tuition_fee,
         currency=EXCLUDED.currency, application_fee=EXCLUDED.application_fee,
         entry_requirements=EXCLUDED.entry_requirements,
         ielts_score=EXCLUDED.ielts_score, ielts_band=EXCLUDED.ielts_band,
         toefl_score=EXCLUDED.toefl_score, pte_score=EXCLUDED.pte_score,
         duolingo_score=EXCLUDED.duolingo_score, gpa_score=EXCLUDED.gpa_score,
         website=EXCLUDED.website, updated_at=NOW()
       RETURNING *`,
      [b.country, b.university, b.name, b.campus || null, b.level,
       num(b.duration_months), intakes.length ? intakes : null,
       num(b.tuition_fee), b.currency || 'AUD', num(b.application_fee),
       b.entry_requirements || null, num(b.ielts_score), num(b.ielts_band),
       num(b.toefl_score), num(b.pte_score), num(b.duolingo_score),
       num(b.gpa_score), b.website || null]
    );
    res.status(201).json({ success: true, program: rows[0] });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

// ─── PUT /api/programs/:id — chairman-only edit ─────────────────────────────
router.put('/:id', verifyToken, chairmanOnly, async (req, res) => {
  try {
    const b = req.body || {};
    const fields = ['country','university','name','campus','level','duration_months','intakes',
      'tuition_fee','currency','application_fee','entry_requirements','ielts_score','ielts_band',
      'toefl_score','pte_score','duolingo_score','gpa_score','website','is_active'];
    const sets = [], params = [req.params.id];
    for (const f of fields) {
      if (b[f] === undefined) continue;
      params.push(f === 'intakes' ? (Array.isArray(b[f]) ? b[f].filter(m => MONTHS.includes(m)) : null)
                                  : (f === 'is_active' ? Boolean(b[f]) : b[f]));
      sets.push(`${f} = $${params.length}`);
    }
    if (!sets.length) return res.status(400).json({ success: false, message: 'Nothing to update' });
    sets.push('updated_at = NOW()');
    const { rows } = await pool.query(
      `UPDATE programs SET ${sets.join(', ')} WHERE id = $1 RETURNING *`, params);
    if (!rows.length) return res.status(404).json({ success: false, message: 'Program not found' });
    res.json({ success: true, program: rows[0] });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

// ─── DELETE /api/programs/:id — chairman-only soft delete ───────────────────
router.delete('/:id', verifyToken, chairmanOnly, async (req, res) => {
  try {
    const { rows } = await pool.query(
      'UPDATE programs SET is_active = FALSE, updated_at = NOW() WHERE id = $1 RETURNING id', [req.params.id]);
    if (!rows.length) return res.status(404).json({ success: false, message: 'Program not found' });
    res.json({ success: true, message: 'Program deactivated' });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

module.exports = router;
