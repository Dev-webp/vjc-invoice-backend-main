// NEW FILE — Legacy Import add-on: CSV upload (preview first, then import) + audit history.
// Put in: src/controllers/recycle.legacy.import.controller.js
// Touches NO existing code. Import only INSERTS new leads tagged legacy_batch_id / migration_state = 'imported_pending'.
// It never fires status listeners, SLA, notifications or assignment (plain SQL inserts only).
const crypto = require('crypto');
const pool = require('../config/db');
const ext = require('../models/recycle.ext.model');

const deny = (res, code, message) => res.status(code).json({ success: false, message });
const needRead = async (req, res) => { const a = await ext.getAccess(req.user); if (a.level !== 'admin' && a.level !== 'mis') { deny(res, 403, 'Not allowed'); return null; } return a; };
const needAdmin = async (req, res) => { const a = await ext.getAccess(req.user); if (a.level !== 'admin') { deny(res, 403, 'Chairman only'); return null; } return a; };

const MAX_ROWS = 5000;
const digits = (v) => String(v == null ? '' : v).replace(/\D/g, '');
const last10 = (v) => digits(v).slice(-10);
const clean = (v, n) => { const s = String(v == null ? '' : v).trim(); return s ? s.slice(0, n) : null; };
const KNOWN = ['New', 'Warm', 'Cold', 'Prospect', 'HOLD', 'Pending Agreement', 'Closed', 'Dead'];
const normStatus = (v) => { const s = clean(v, 30); if (!s) return null; return KNOWN.find((k) => k.toLowerCase() === s.toLowerCase()) || s; };
// dd/mm/yyyy (India) first, then ISO. Unknown / unparsable stays NULL (never invented).
const parseDate = (v) => {
  const s = clean(v, 40); if (!s) return null;
  const m = s.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})/);
  const d = m ? new Date(Date.UTC(+m[3], +m[2] - 1, +m[1])) : new Date(s);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

const normalizeRows = (raw) => {
  const rows = []; let skippedNoName = 0;
  raw.forEach((r) => {
    const name = clean(r.name, 150);
    if (!name) { skippedNoName += 1; return; }
    rows.push({
      name, phone: clean(r.phone, 30) || '', email: clean(r.email, 150), service: clean(r.service, 100),
      status: normStatus(r.status), owner: clean(r.owner, 150), remarks: clean(r.remarks, 2000),
      created_at: parseDate(r.created_at), source_id: clean(r.source_id, 60),
    });
  });
  return { rows, skippedNoName };
};

const analyse = async (rows) => {
  const keys = rows.map((r) => last10(r.phone));
  const seen = new Set(); let dupInFile = 0; let badPhone = 0;
  rows.forEach((r, i) => {
    const d = digits(r.phone).length;
    if (d < 7 || d > 15) badPhone += 1;
    else if (seen.has(keys[i])) dupInFile += 1; else seen.add(keys[i]);
  });
  const k = [...seen];
  let inCrm = 0;
  if (k.length) {
    const q = await pool.query(
      `SELECT COUNT(DISTINCT k)::int AS n FROM (
         SELECT right(regexp_replace(COALESCE(contact_number, ''), '\\D', '', 'g'), 10) AS k FROM leads
         UNION ALL
         SELECT right(regexp_replace(COALESCE(phone, ''), '\\D', '', 'g'), 10) FROM customers) x
       WHERE k = ANY($1::text[])`, [k]);
    inCrm = q.rows[0].n;
  }
  const owners = [...new Set(rows.map((r) => (r.owner || '').toLowerCase()).filter(Boolean))];
  let ownerMap = {};
  if (owners.length) {
    const u = await pool.query(`SELECT id, name, lower(email) AS e, lower(name) AS n FROM users WHERE lower(email) = ANY($1::text[]) OR lower(name) = ANY($1::text[])`, [owners]);
    u.rows.forEach((x) => { ownerMap[x.e] = x; ownerMap[x.n] = x; });
  }
  const ownerMissing = rows.filter((r) => !r.owner || !ownerMap[r.owner.toLowerCase()]).length;
  return { badPhone, dupInFile, inCrm, ownerMap, ownerMissing };
};

// POST /api/recycle/legacy/import   { file_name, rows:[{name,phone,email,service,status,owner,remarks,created_at,source_id}], dry }
const importH = async (req, res) => {
  const a = await needAdmin(req, res); if (!a) return;
  const raw = Array.isArray(req.body?.rows) ? req.body.rows : null;
  if (!raw || !raw.length) return deny(res, 400, 'No rows found in the file');
  if (raw.length > MAX_ROWS) return deny(res, 400, `Maximum ${MAX_ROWS} rows per file — split the file`);
  const dry = req.body.dry !== false;
  try {
    const { rows, skippedNoName } = normalizeRows(raw);
    if (!rows.length) return deny(res, 400, 'No usable rows (every row needs at least a name)');
    const an = await analyse(rows);
    // same file twice => same batch id => refused (AT-04: no duplicate lead / assignment)
    const hash = crypto.createHash('sha1').update(JSON.stringify(rows)).digest('hex').slice(0, 6);
    const day = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10).replace(/-/g, '');
    const batchId = `LEGACY-${day}-${hash}`;
    const exists = (await pool.query(`SELECT 1 FROM lead_import_batches WHERE batch_id = $1`, [batchId])).rowCount > 0;
    const summary = {
      total_rows: raw.length, usable_rows: rows.length, skipped_no_name: skippedNoName, invalid_or_missing_phone: an.badPhone,
      duplicate_in_file: an.dupInFile, already_in_crm: an.inCrm, owner_not_matched: an.ownerMissing, batch_id: batchId, already_imported: exists,
    };
    if (dry) return res.json({ success: true, dry: true, summary, sample: rows.slice(0, 8) });
    if (exists) return deny(res, 409, `This exact file was already imported as batch ${batchId}. Nothing was added.`);

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`INSERT INTO lead_import_batches (batch_id, source_file, imported_by, state) VALUES ($1, $2, $3, 'imported')`,
        [batchId, clean(req.body.file_name, 160) || 'csv upload', a.userId || req.user.id || null]);
      for (const r of rows) {
        const own = r.owner ? an.ownerMap[r.owner.toLowerCase()] : null;
        const ins = await client.query(
          `INSERT INTO leads (lead_name, contact_number, email, source, service_type, status, legacy_original_status,
                              migration_state, legacy_batch_id, assigned_to, created_by, created_at)
           VALUES ($1, $2, $3, 'Legacy Import', $4, COALESCE($5, 'Cold'), $5, 'imported_pending', $6, $7, $8, COALESCE($9::timestamptz, NOW()))
           RETURNING id`,
          [r.name, r.phone, r.email, r.service, r.status, batchId, own ? own.id : null, req.user.id || null, r.created_at]);
        // original facts are saved NOW (unknown dates stay NULL; import time is never used as last-contact)
        await client.query(
          `INSERT INTO legacy_provenance (lead_id, legacy_source_id, original_owner_id, original_owner_name, original_status,
                                          original_created_at, original_last_contact_at, raw_remarks, confidence_flags)
           VALUES ($1, $2, $3, $4, $5, $6, NULL, $7, 'csv import; last contact unknown')
           ON CONFLICT (lead_id) DO NOTHING`,
          [ins.rows[0].id, r.source_id, own ? own.id : null, own ? own.name : r.owner, r.status, r.created_at, r.remarks]);
      }
      await client.query(
        `INSERT INTO lead_events (lead_id, actor_id, event_type, to_status, reason, source, correlation_id)
         SELECT id, $2::int, 'legacy_imported', 'imported_pending', 'CSV import ' || $1::text, 'legacy_import', $1::text
           FROM leads WHERE legacy_batch_id = $1`, [batchId, req.user.id || null]);
      await client.query(`UPDATE lead_import_batches SET counts = $2 WHERE batch_id = $1`, [batchId, JSON.stringify({ imported_pending: rows.length })]);
      await client.query('COMMIT');
    } catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
    return res.json({ success: true, dry: false, summary, imported: rows.length });
  } catch (err) {
    console.error('[LEGACY-IMPORT]', err);
    return deny(res, 500, 'Import failed — nothing was added');
  }
};

// GET /api/recycle/legacy/audit?limit=100   (read-only)
const auditH = async (req, res) => {
  const a = await needRead(req, res); if (!a) return;
  const limit = Math.max(1, Math.min(500, Number(req.query.limit) || 100));
  try {
    const r = await pool.query(
      `SELECT e.event_id, e.occurred_at_utc, e.event_type, e.from_status, e.to_status, e.reason,
              l.id AS lead_id, l.lead_name, l.legacy_batch_id, u.name AS actor_name
         FROM lead_events e JOIN leads l ON l.id = e.lead_id LEFT JOIN users u ON u.id = e.actor_id
        WHERE e.event_type LIKE 'legacy%' ORDER BY e.event_id DESC LIMIT $1`, [limit]);
    res.json({ success: true, items: r.rows });
  } catch (err) { console.error('[LEGACY-AUDIT]', err); deny(res, 500, 'Failed to load audit history'); }
};

module.exports = { importH, auditH };