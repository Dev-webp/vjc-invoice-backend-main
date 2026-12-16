const express = require('express');
const router = express.Router();
const pool = require('../config/db');
const { verifyToken } = require('../middlewares/auth.middleware');

// ─── Helpers ────────────────────────────────────────────────────────────────
// course_programs columns are TEXT (source values like "Waiver", "ASAP", "NULL").
// Numeric filters use a safe cast that only converts clean numeric strings.

const SORTS = {
  name:        'course_name ASC',
  country:     'country_name ASC, course_name ASC',
  university:  'university_name ASC, course_name ASC',
  newest:      'imported_at DESC',
  fee_asc:     `NULLIF(regexp_replace(tuition_fee, '[^0-9.\\-]', '', 'g'), '')::numeric ASC NULLS LAST, course_name ASC`,
  fee_desc:    `NULLIF(regexp_replace(tuition_fee, '[^0-9.\\-]', '', 'g'), '')::numeric DESC NULLS LAST, course_name ASC`,
  appfee_asc:  `NULLIF(regexp_replace(application_fee, '[^0-9.\\-]', '', 'g'), '')::numeric ASC NULLS LAST, course_name ASC`,
  appfee_desc: `NULLIF(regexp_replace(application_fee, '[^0-9.\\-]', '', 'g'), '')::numeric DESC NULLS LAST, course_name ASC`,
};

const MONTHS = ['January','February','March','April','May','June','July','August','September','October','November','December'];

// duration is stored in months (TEXT). Range buckets from the UI.
const DURATION_RANGES = {
  '0-12':   [0, 12],
  '12-24':  [12, 24],
  '24-36':  [24, 36],
  '36-48':  [36, 48],
  '48+':    [48, 100000],
};

// tuition fee buckets (currency-agnostic numeric compare)
const FEE_RANGES = {
  '0-1000':      [0, 1000],
  '1001-5000':   [1001, 5000],
  '5001-10000':  [5001, 10000],
  '10001-20000': [10001, 20000],
  '20001-35000': [20001, 35000],
  '35001+':      [35001, 100000000],
};

const num = (v) => {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

// Accepts repeated params (?level=A&level=B) and/or comma lists (?level=A,B)
const list = (v) => ([]).concat(v || []).flatMap((x) => String(x).split(',')).map((s) => s.trim()).filter(Boolean);

// Safe numeric extraction from TEXT columns: "12,500" -> 12500, "Waiver" -> NULL
const NUMERIC = (col) =>
  `NULLIF(regexp_replace(${col}, '[^0-9.\\-]', '', 'g'), '')::numeric`;

const SELECT_COLS = `id, source_program_id, country_name, university_name, course_name,
  course_level, duration, intake, campus,
  application_fee, tuition_fee, expected_commission, currency_name,
  ielts_score, ielts_band, toefl_score, toefl_band,
  pte_score, pte_band, duolingo_score, gpa_score,
  application_deadline, entry_requirements, scholarship,
  course_website, is_active, imported_at`;

// ─── GET /api/courses — search with filters ─────────────────────────────────
// Query params:
//   q / course / entry / university / country  text ILIKE searches
//   level, intake          comma-separated or repeated (multi-select)
//   durations              comma-separated range keys (0-12,12-24,24-36,36-48,48+)
//   feeRanges              comma-separated bucket keys
//   ielts,toefl,pte,duolingo,gpa (+ Band variants)  minimum scores
//   minFee/maxFee          raw numeric tuition range
//   sort                   whitelist key (default name)
//   page/limit             pagination (limit capped at 100)
router.get('/', verifyToken, async (req, res) => {
  try {
    const where = [`is_active = '1'`];
    const params = [];
    const add = (clause, value) => { params.push(value); where.push(clause.replace('?', `$${params.length}`)); };

    const q = String(req.query.q || '').trim();
    if (q) {
      params.push(`%${q}%`);
      where.push(`(course_name ILIKE $${params.length} OR university_name ILIKE $${params.length} OR campus ILIKE $${params.length})`);
    }
    if (req.query.course) add('course_name ILIKE ?', `%${String(req.query.course).trim()}%`);
    if (req.query.entry)  add('entry_requirements ILIKE ?', `%${String(req.query.entry).trim()}%`);
    if (req.query.country)    add('country_name ILIKE ?', `%${String(req.query.country).trim()}%`);
    if (req.query.university) add('university_name ILIKE ?', `%${String(req.query.university).trim()}%`);

    const levels = list(req.query.level);
    if (levels.length) {
      params.push(levels);
      where.push(`course_level = ANY($${params.length})`);
    }

    const intakes = list(req.query.intake).filter((m) => MONTHS.includes(m));
    if (intakes.length) {
      params.push(intakes.map((m) => `%${m}%`));
      where.push(`intake ILIKE ANY($${params.length})`);
    }

    const durs = list(req.query.durations).map((k) => DURATION_RANGES[k]).filter(Boolean);
    if (durs.length) {
      where.push(`(${durs.map(([a, b]) => `${NUMERIC('duration')} BETWEEN ${a} AND ${b}`).join(' OR ')})`);
    }

    const fees = list(req.query.feeRanges).map((k) => FEE_RANGES[k]).filter(Boolean);
    if (fees.length) {
      where.push(`(${fees.map(([a, b]) => `${NUMERIC('tuition_fee')} BETWEEN ${a} AND ${b}`).join(' OR ')})`);
    }

    const minFee = num(req.query.minFee), maxFee = num(req.query.maxFee);
    if (minFee !== null) where.push(`${NUMERIC('tuition_fee')} >= ${minFee}`);
    if (maxFee !== null) where.push(`${NUMERIC('tuition_fee')} <= ${maxFee}`);

    for (const [param, col] of [
      ['ielts', 'ielts_score'], ['ieltsBand', 'ielts_band'],
      ['toefl', 'toefl_score'], ['toeflBand', 'toefl_band'],
      ['pte', 'pte_score'], ['pteBand', 'pte_band'],
      ['duolingo', 'duolingo_score'], ['gpa', 'gpa_score'],
    ]) {
      const v = num(req.query[param]);
      if (v !== null) where.push(`${NUMERIC(col)} >= ${v}`);
    }

    const sort = SORTS[req.query.sort] || SORTS.name;
    const page  = Math.max(1, parseInt(req.query.page || '1', 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit || '24', 10) || 24));

    const whereSql = where.join(' AND ');
    const countRes = await pool.query(`SELECT COUNT(*)::int AS total FROM course_programs WHERE ${whereSql}`, params);
    const rows = await pool.query(
      `SELECT ${SELECT_COLS}
       FROM course_programs WHERE ${whereSql}
       ORDER BY ${sort}
       LIMIT ${limit} OFFSET ${(page - 1) * limit}`,
      params
    );

    res.json({ success: true, total: countRes.rows[0].total, page, limit, courses: rows.rows });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// ─── GET /api/courses/meta — filter dropdown values ─────────────────────────
router.get('/meta', verifyToken, async (req, res) => {
  try {
    const [countries, levels, unis, currencies] = await Promise.all([
      pool.query(`SELECT DISTINCT country_name FROM course_programs WHERE is_active='1' AND country_name IS NOT NULL AND country_name<>'' ORDER BY 1`),
      pool.query(`SELECT DISTINCT course_level FROM course_programs WHERE is_active='1' AND course_level IS NOT NULL AND course_level<>'' ORDER BY 1`),
      pool.query(`SELECT DISTINCT university_name FROM course_programs WHERE is_active='1' AND university_name IS NOT NULL AND university_name<>'' ORDER BY 1 LIMIT 1000`),
      pool.query(`SELECT DISTINCT currency_name FROM course_programs WHERE is_active='1' AND currency_name IS NOT NULL AND currency_name<>'' ORDER BY 1`),
    ]);
    res.json({
      success: true,
      countries:   countries.rows.map(r => r.country_name),
      levels:      levels.rows.map(r => r.course_level),
      universities: unis.rows.map(r => r.university_name),
      currencies:  currencies.rows.map(r => r.currency_name),
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// ─── GET /api/courses/:id — single course detail ────────────────────────────
router.get('/:id', verifyToken, async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT * FROM course_programs WHERE id = $1`, [req.params.id]);
    if (!rows.length) return res.status(404).json({ success: false, message: 'Course not found' });
    res.json({ success: true, course: rows[0] });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// ─── PUT /api/courses/:id — update editable fields ─────────────────────────
const EDITABLE_COLS = [
  'country_name', 'university_name', 'course_name', 'course_level',
  'duration', 'intake', 'campus', 'application_fee', 'tuition_fee',
  'expected_commission', 'currency_name', 'ielts_score', 'ielts_band',
  'toefl_score', 'toefl_band', 'pte_score', 'pte_band', 'duolingo_score',
  'gpa_score', 'application_deadline', 'entry_requirements', 'scholarship',
  'course_website', 'is_active',
];

router.put('/:id', verifyToken, async (req, res) => {
  try {
    const sets = [];
    const params = [req.params.id];
    for (const col of EDITABLE_COLS) {
      if (req.body[col] !== undefined) {
        params.push(req.body[col] === null ? null : String(req.body[col]));
        sets.push(`${col} = $${params.length}`);
      }
    }
    if (!sets.length) return res.status(400).json({ success: false, message: 'No editable fields provided' });
    sets.push(`last_synced_at = NOW()`);
    const { rows } = await pool.query(
      `UPDATE course_programs SET ${sets.join(', ')} WHERE id = $1 RETURNING ${SELECT_COLS}`,
      params
    );
    if (!rows.length) return res.status(404).json({ success: false, message: 'Course not found' });
    res.json({ success: true, course: rows[0] });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

module.exports = router;
