// NEW FILE — Legacy Lead Import addendum: validate -> approve -> activate (separate cursor + daily quota) -> cycle L1.
// Put in: src/controllers/recycle.legacy.controller.js
// Touches NO existing table data except leads.migration_state (and, on activation, the same lead columns the normal recycle uses).
const pool = require('../config/db');
const base = require('../models/recycle.model');
const ext = require('../models/recycle.ext.model');
const relCtl = require('../models/recycle.release');

const OPEN_STATES = ['imported_pending', 'exception', 'reactivation_eligible', 'active_retained'];
const N = (c) => `right(regexp_replace(COALESCE(${c}, ''), '\\D', '', 'g'), 10)`;
const BAD_DEAD = ['do_not_contact', 'wrong_number', 'duplicate', 'not_interested', 'not_eligible'];

let ready = null;
const ensure = () => {
  if (!ready) {
    ready = (async () => {
      await base.ensureColumns();
      await pool.query(`CREATE TABLE IF NOT EXISTS lead_import_batches (
        batch_id VARCHAR(40) PRIMARY KEY, source_system VARCHAR(40) NOT NULL DEFAULT 'old_crm', source_file VARCHAR(160),
        imported_by INTEGER, imported_at TIMESTAMPTZ DEFAULT NOW(), counts JSONB, state VARCHAR(20) NOT NULL DEFAULT 'imported',
        approved_by INTEGER, approved_at TIMESTAMPTZ, activated_at TIMESTAMPTZ)`);
      await pool.query(`CREATE TABLE IF NOT EXISTS legacy_provenance (
        lead_id INTEGER PRIMARY KEY, legacy_source_id VARCHAR(60), original_owner_id INTEGER, original_owner_name VARCHAR(120),
        original_status VARCHAR(30), original_created_at TIMESTAMP, original_last_contact_at TIMESTAMP, raw_remarks TEXT, confidence_flags VARCHAR(160))`);
      await pool.query(`CREATE TABLE IF NOT EXISTS legacy_validation (
        lead_id INTEGER PRIMARY KEY, batch_id VARCHAR(40), migration_state VARCHAR(30) NOT NULL, validation_reason TEXT,
        validated_by INTEGER, validated_at TIMESTAMPTZ DEFAULT NOW(), activation_at TIMESTAMPTZ)`);
      // activation can never happen twice for one lead (idempotency at DB level)
      await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS lead_events_legacy_once ON lead_events (lead_id) WHERE event_type = 'legacy_activated'`);
      await pool.query(`INSERT INTO lead_import_batches (batch_id, source_file)
                        SELECT DISTINCT legacy_batch_id, 'old CRM import (tagged by migration)' FROM leads WHERE legacy_batch_id IS NOT NULL
                        ON CONFLICT (batch_id) DO NOTHING`);
    })().catch((e) => { ready = null; throw e; });
  }
  return ready;
};

const DEFAULT_SETTINGS = { per_consultant_per_day: 5, per_run_limit: 50 };
const getSettings = async () => {
  const r = await pool.query(`SELECT value FROM recycle_settings WHERE key = 'legacy'`);
  const v = r.rows[0]?.value || {};
  return {
    per_consultant_per_day: Math.max(1, Math.min(50, Number(v.per_consultant_per_day) || DEFAULT_SETTINGS.per_consultant_per_day)),
    per_run_limit: Math.max(1, Math.min(200, Number(v.per_run_limit) || DEFAULT_SETTINGS.per_run_limit)),
  };
};

// ── pure classification (Section 3 decision matrix). Order = safest first. ──
const classifyRow = (r) => {
  if (r.suppress_reason) return ['suppressed', `Suppressed: ${r.suppress_reason} — never contacted or recycled`];
  if (r.reg_type) return ['suppressed', `Contact is suppressed (${r.reg_type}) on another record — never contacted`];
  if (r.digits < 7 || r.digits > 15) return ['exception', 'Missing / invalid phone — manual data correction (nothing invented)'];
  if (!['Warm', 'Cold', 'Dead'].includes(r.status)) return ['active_retained', `Old status “${r.status || 'blank'}” is not Warm/Cold/Dead — owner retained, never auto-assigned`];
  if (r.cust_id) return ['active_retained', `Existing customer ${r.cust_id} — relationship protected, owner retained`];
  if (r.dup_id) return ['exception', `Same number also on lead #${r.dup_id} — verify duplicate / link canonical lead`];
  if (!r.assigned_to) return ['exception', 'No owner on record'];
  if (BAD_DEAD.includes(r.dead_reason)) return ['exception', `Dead reason “${r.dead_reason}” — manager decision, no blind recycling`];
  if (r.future_followup) return ['active_retained', 'Future follow-up already scheduled — owner retained, follow-up kept'];
  if (!r.resolved_department_id) return ['exception', 'Service to be verified (no team) — set the department, then validate again'];
  return ['reactivation_eligible', 'Passed validation'];
};

const ROWS_SQL = `
  SELECT l.id, l.status, l.assigned_to, l.service_type, l.department_id, l.suppress_reason, l.dead_reason, l.migration_state AS prev_state,
         COALESCE(l.department_id, (SELECT d.id FROM departments d WHERE lower(trim(d.name)) = lower(trim(l.service_type)) LIMIT 1)) AS resolved_department_id,
         length(regexp_replace(COALESCE(l.contact_number, ''), '\\D', '', 'g')) AS digits,
         (SELECT x.id FROM leads x WHERE x.id <> l.id AND x.suppress_reason IS DISTINCT FROM 'duplicate'
             AND length(regexp_replace(COALESCE(x.contact_number, ''), '\\D', '', 'g')) >= 7
             AND ${N('x.contact_number')} = ${N('l.contact_number')} ORDER BY x.id LIMIT 1) AS dup_id,
         (SELECT r.suppression_type FROM suppression_registry r WHERE r.normalized_contact_key = md5(${N('l.contact_number')})
             AND r.authorized_override = false AND (r.expiry_if_valid IS NULL OR r.expiry_if_valid > NOW()) AND r.lead_id <> l.id LIMIT 1) AS reg_type,
         (SELECT c.customer_id FROM customers c WHERE length(regexp_replace(COALESCE(c.phone, ''), '\\D', '', 'g')) >= 7
             AND ${N('c.phone')} = ${N('l.contact_number')} LIMIT 1) AS cust_id,
         EXISTS (SELECT 1 FROM lead_notes n WHERE n.lead_id = l.id AND n.add_to_reminder = true
                   AND COALESCE(n.dismissed, false) = false AND n.reminder_date >= CURRENT_DATE) AS future_followup
    FROM leads l
   WHERE l.migration_state = ANY($2::text[])
     AND ($1::text IS NULL OR l.legacy_batch_id = $1::text)`;

const refreshBatchCounts = async (batchId = null, newState = null) => {
  const bs = await pool.query(`SELECT batch_id, state FROM lead_import_batches WHERE ($1::text IS NULL OR batch_id = $1::text)`, [batchId]);
  for (const b of bs.rows) {
    const c = await pool.query(`SELECT COALESCE(migration_state, 'none') AS s, COUNT(*)::int AS n FROM leads WHERE legacy_batch_id = $1 GROUP BY 1`, [b.batch_id]);
    const counts = {}; c.rows.forEach((x) => { counts[x.s] = x.n; });
    await pool.query(`UPDATE lead_import_batches SET counts = $2, state = COALESCE($3, state) WHERE batch_id = $1`, [b.batch_id, JSON.stringify(counts), newState]);
  }
};

// ── VALIDATE: reads, classifies, writes ONLY migration_state + log tables. No assignment, no notification. ──
const validate = async (batchId, actor) => {
  await ensure();
  const rows = (await pool.query(ROWS_SQL, [batchId || null, OPEN_STATES])).rows;
  await base.resolveDepartments(rows);
  const ids = []; const states = []; const reasons = []; const prevs = [];
  const tally = {};
  rows.forEach((r) => {
    const [s, why] = classifyRow(r);
    ids.push(r.id); states.push(s); reasons.push(why); prevs.push(r.prev_state || '');
    tally[s] = (tally[s] || 0) + 1;
  });
  if (ids.length) {
    await pool.query(
      `UPDATE leads l SET migration_state = t.s FROM unnest($1::int[], $2::text[]) AS t(id, s)
        WHERE l.id = t.id AND l.migration_state = ANY($3::text[])`, [ids, states, OPEN_STATES]);
    await pool.query(
      `INSERT INTO legacy_validation (lead_id, batch_id, migration_state, validation_reason, validated_by, validated_at)
       SELECT t.id, (SELECT legacy_batch_id FROM leads WHERE id = t.id), t.s, t.r, $4::int, NOW()
         FROM unnest($1::int[], $2::text[], $3::text[]) AS t(id, s, r)
       ON CONFLICT (lead_id) DO UPDATE SET migration_state = EXCLUDED.migration_state, validation_reason = EXCLUDED.validation_reason,
              validated_by = EXCLUDED.validated_by, validated_at = NOW(), batch_id = EXCLUDED.batch_id`,
      [ids, states, reasons, actor?.id || null]);
    await pool.query(
      `INSERT INTO legacy_provenance (lead_id, legacy_source_id, original_owner_id, original_owner_name, original_status,
                                      original_created_at, original_last_contact_at, raw_remarks, confidence_flags)
       SELECT l.id, l.id::text, l.assigned_to, u.name, COALESCE(l.legacy_original_status, l.status), l.created_at,
              (SELECT MAX(n.created_at) FROM lead_notes n WHERE n.lead_id = l.id),
              (SELECT string_agg(x.remark, ' | ' ORDER BY x.id DESC) FROM (SELECT id, remark FROM lead_notes WHERE lead_id = l.id ORDER BY id DESC LIMIT 5) x),
              'last_contact = last note date (unverified)'
         FROM leads l LEFT JOIN users u ON u.id = l.assigned_to
        WHERE l.id = ANY($1::int[]) ON CONFLICT (lead_id) DO NOTHING`, [ids]);
    await pool.query(
      `INSERT INTO lead_events (lead_id, actor_id, event_type, from_status, to_status, reason, source, correlation_id)
       SELECT t.id, $4::int, 'legacy_validated', NULLIF(t.p, ''), t.s, t.r, 'legacy_validation', 'legacy-validate'
         FROM unnest($1::int[], $2::text[], $3::text[], $5::text[]) AS t(id, s, r, p)
        WHERE t.p IS DISTINCT FROM t.s`, [ids, states, reasons, actor?.id || null, prevs]);
  }
  // a re-validation always needs a fresh approval (unless already activated)
  await pool.query(`UPDATE lead_import_batches SET state = 'validated' WHERE state IN ('imported', 'validated', 'approved') AND ($1::text IS NULL OR batch_id = $1::text)`, [batchId || null]);
  await refreshBatchCounts(batchId || null);
  return { validated: ids.length, tally };
};

const approve = async (batchId, actor, note) => {
  await ensure();
  const b = (await pool.query(`SELECT * FROM lead_import_batches WHERE batch_id = $1`, [batchId])).rows[0];
  if (!b) return { error: 'Batch not found' };
  if (b.state !== 'validated') return { error: b.state === 'approved' ? 'Batch is already approved' : 'Validate the batch first (state must be “validated”)' };
  await pool.query(`UPDATE lead_import_batches SET state = 'approved', approved_by = $2, approved_at = NOW() WHERE batch_id = $1`, [batchId, actor.id]);
  await base.audit(0, 'legacy_batch_approved', actor, note, { batch_id: batchId, counts: b.counts });
  return { ok: true };
};

const pickStaff = async (q, o, dept, ownerId, last, quotaMax, extra) => {
  const ids = (await q.query(base.poolSql(o, false), [dept, ownerId])).rows.map((x) => Number(x.staff_id));
  if (!ids.length) return { staff: null, why: 'no other eligible consultant online / available' };
  const used = new Map((await q.query(
    `SELECT to_owner AS id, COUNT(*)::int AS c FROM lead_events
      WHERE event_type = 'legacy_activated' AND to_owner = ANY($1::int[])
        AND (occurred_at_utc AT TIME ZONE 'Asia/Kolkata')::date = (NOW() AT TIME ZONE 'Asia/Kolkata')::date GROUP BY 1`, [ids])).rows.map((x) => [Number(x.id), x.c]));
  const ok = ids.filter((x) => (used.get(x) || 0) + ((extra && extra.get(x)) || 0) < quotaMax);
  if (!ok.length) return { staff: null, why: 'daily legacy quota reached for every eligible consultant' };
  return { staff: ok.find((x) => x > last) ?? ok[0] };
};

const optTables = async () => (await pool.query(`SELECT to_regclass('staff_meeting_mode') IS NOT NULL AS meeting, to_regclass('agent_red_flags') IS NOT NULL AS flags`)).rows[0];

// One lead, one transaction, row lock + state check + DB unique index = assigned exactly once.
const activateOne = async (leadId, o, quotaMax, firstActionMinutes, actor) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const lr = await client.query(
      `SELECT id, lead_name, status, assigned_to, department_id, service_type, migration_state, suppress_reason, legacy_batch_id
         FROM leads WHERE id = $1 FOR UPDATE`, [leadId]);
    const l = lr.rows[0];
    if (!l || l.migration_state !== 'reactivation_eligible' || l.suppress_reason) { await client.query('ROLLBACK'); return { ok: false, skipped: true }; }
    const dept = l.department_id || (await client.query(`SELECT d.id FROM departments d WHERE lower(trim(d.name)) = lower(trim($1)) LIMIT 1`, [l.service_type])).rows[0]?.id;
    if (!dept) { await client.query('ROLLBACK'); return { ok: false, noTeam: true }; }
    const key = -Number(dept);                                  // SEPARATE legacy cursor (negative team id) — fresh cursor untouched
    await client.query(`INSERT INTO recycle_cursor (department_id) VALUES ($1) ON CONFLICT (department_id) DO NOTHING`, [key]);
    const cur = await client.query(`SELECT last_user_id FROM recycle_cursor WHERE department_id = $1 FOR UPDATE`, [key]);
    const pick = await pickStaff(client, o, dept, l.assigned_to, cur.rows[0]?.last_user_id || 0, quotaMax, null);
    if (!pick.staff) { await client.query('ROLLBACK'); return { ok: false, noConsultant: true, why: pick.why }; }
    const staff = pick.staff;
    await client.query(`SELECT set_config('recycle.ctx', $1, true), set_config('recycle.source', 'legacy_activation', true), set_config('recycle.method', 'legacy_round_robin', true)`, [`legacy:${leadId}`]);
    await client.query(
      `UPDATE leads
          SET migration_state = 'activated', status = 'New', status_changed_at = NOW(),
              assigned_to = $2, department_id = $3, assigned_at = NOW(), recycled_at = NOW(),
              hold_until = NULL, dead_reason = NULL,
              sla_deadline = NOW() + ($4::int * INTERVAL '1 minute'), red_flag_triggered = false, updated_at = NOW()
        WHERE id = $1`, [leadId, staff, dept, Math.round(firstActionMinutes || 30)]);
    await client.query(`INSERT INTO lead_assignment_history (lead_id, assigned_to, assigned_by, reason) VALUES ($1, $2, NULL, 'legacy_reactivation_L1')`, [leadId, staff]);
    await client.query(
      `INSERT INTO lead_events (lead_id, actor_id, event_type, from_status, to_status, from_owner, to_owner, reason, source, correlation_id)
       VALUES ($1, $2, 'legacy_activated', $3, 'New', $4, $5, $6, 'legacy_activation', $7)`,
      [leadId, actor?.id || null, l.status, l.assigned_to, staff, `Legacy reactivation, cycle L1 (batch ${l.legacy_batch_id}); old status ${l.status} kept as history only`, `legacy:${leadId}`]);
    await client.query(`UPDATE recycle_cursor SET last_user_id = $2, updated_at = NOW() WHERE department_id = $1`, [key, staff]);
    await client.query(`UPDATE legacy_validation SET migration_state = 'activated', activation_at = NOW() WHERE lead_id = $1`, [leadId]);
    await client.query('COMMIT');
    return { ok: true, staff, name: l.lead_name };
  } catch (e) {
    try { await client.query('ROLLBACK'); } catch (_) { /* ignore */ }
    if (e.code === '23505') return { ok: false, skipped: true };   // already activated by another worker
    throw e;
  } finally { client.release(); }
};

const runActivate = async (batchId, { limit, dry }, actor) => {
  await ensure();
  const b = (await pool.query(`SELECT * FROM lead_import_batches WHERE batch_id = $1`, [batchId])).rows[0];
  if (!b) return { error: 'Batch not found' };
  if (!['approved', 'activated'].includes(b.state)) return { error: 'Approve the batch first (Director sign-off)' };
  const rel = await relCtl.getRelease();
  if (rel.mode === 'off') return { error: 'Recycling is switched OFF (rollback switch). Switch it on in the Release tab first.' };
  const st = await getSettings();
  const lim = Math.max(1, Math.min(Number(limit) || st.per_run_limit, st.per_run_limit));
  const rules = await base.loadRules();
  const o = await optTables();
  const leads = (await pool.query(
    `SELECT l.id, l.lead_name, l.assigned_to, l.service_type,
            COALESCE(l.department_id, (SELECT d.id FROM departments d WHERE lower(trim(d.name)) = lower(trim(l.service_type)) LIMIT 1)) AS dept
       FROM leads l WHERE l.migration_state = 'reactivation_eligible' AND l.legacy_batch_id = $1 ORDER BY l.id LIMIT $2`, [batchId, lim])).rows;
  const names = new Map((await pool.query(`SELECT id, name FROM users`)).rows.map((x) => [Number(x.id), x.name]));
  const depts = new Map((await pool.query(`SELECT id, name FROM departments`)).rows.map((x) => [Number(x.id), x.name]));
  const items = [];
  const out = { dry: !!dry, considered: leads.length, activated: 0, no_consultant: 0, skipped: 0, errors: 0 };
  if (dry) {
    const cur = new Map((await pool.query(`SELECT department_id, last_user_id FROM recycle_cursor WHERE department_id < 0`)).rows.map((x) => [Number(x.department_id), Number(x.last_user_id) || 0]));
    const extra = new Map();
    for (const l of leads) {
      if (!l.dept) { items.push({ lead_id: l.id, lead_name: l.lead_name, team: '-', to: null, result: 'No team (stays in exceptions)' }); continue; }
      const key = -Number(l.dept);
      const p = await pickStaff(pool, o, Number(l.dept), l.assigned_to, cur.get(key) || 0, st.per_consultant_per_day, extra);
      if (p.staff) { cur.set(key, p.staff); extra.set(p.staff, (extra.get(p.staff) || 0) + 1); }
      items.push({ lead_id: l.id, lead_name: l.lead_name, team: depts.get(Number(l.dept)) || '-', to: p.staff ? names.get(p.staff) : null, result: p.staff ? 'Would be activated (cycle L1)' : p.why });
    }
    return { ...out, items };
  }
  for (const l of leads) {
    try {
      const fam = base.ruleFor(rules, l.dept, 'first_action_minutes').value;
      const r = await activateOne(l.id, o, st.per_consultant_per_day, fam, actor);
      if (r.ok) {
        out.activated += 1;
        items.push({ lead_id: l.id, lead_name: l.lead_name, team: depts.get(Number(l.dept)) || '-', to: names.get(r.staff) || `#${r.staff}`, result: 'Activated (cycle L1)' });
        await base.notify(r.staff, l.id, 'legacy_assigned', `Lead "${l.lead_name}" has been assigned to you. First contact is due within ${fam || 30} minutes.`).catch(() => {});
      } else if (r.noConsultant) {
        out.no_consultant += 1;
        items.push({ lead_id: l.id, lead_name: l.lead_name, team: depts.get(Number(l.dept)) || '-', to: null, result: r.why });
      } else { out.skipped += 1; }
    } catch (e) {
      out.errors += 1;
      await base.recordError(l.id, 1, 'legacy', e.message).catch(() => {});
    }
  }
  const left = (await pool.query(`SELECT COUNT(*)::int AS c FROM leads WHERE legacy_batch_id = $1 AND migration_state = 'reactivation_eligible'`, [batchId])).rows[0].c;
  await pool.query(`UPDATE lead_import_batches SET state = $2, activated_at = CASE WHEN $2 = 'activated' THEN NOW() ELSE activated_at END WHERE batch_id = $1`, [batchId, left === 0 ? 'activated' : 'approved']);
  await refreshBatchCounts(batchId);
  await base.audit(0, 'legacy_batch_activated', actor, `Activated ${out.activated} lead(s) from ${batchId}`, { batch_id: batchId, ...out });
  return { ...out, items };
};

// ───────────────────────── HTTP handlers ─────────────────────────
const deny = (res, code, message) => res.status(code).json({ success: false, message });
const fail = (res, tag, err, msg) => { console.error(`[RECYCLE-LEGACY] ${tag}:`, err); res.status(500).json({ success: false, message: msg }); };
const needRead = async (req, res) => { const a = await ext.getAccess(req.user); if (a.level !== 'admin' && a.level !== 'mis') { deny(res, 403, 'Not allowed'); return null; } return a; };
const needAdmin = async (req, res) => { const a = await ext.getAccess(req.user); if (a.level !== 'admin') { deny(res, 403, 'Chairman only'); return null; } return a; };
const note3 = (req, res) => { const n = String(req.body?.note || '').trim(); if (n.length < 3) { deny(res, 400, 'A reason is mandatory (min 3 characters)'); return null; } return n; };

const summary = async (req, res) => {
  const a = await needRead(req, res); if (!a) return;
  try {
    await ensure();
    const [batches, states, reasons, today, depts, rel, settings] = await Promise.all([
      pool.query(`SELECT b.*, u.name AS approved_by_name FROM lead_import_batches b LEFT JOIN users u ON u.id = b.approved_by ORDER BY b.imported_at DESC`),
      pool.query(`SELECT COALESCE(migration_state, 'fresh') AS state, COUNT(*)::int AS n FROM leads GROUP BY 1 ORDER BY 2 DESC`),
      pool.query(`SELECT migration_state AS state, validation_reason AS reason, COUNT(*)::int AS n FROM legacy_validation WHERE migration_state <> 'activated' GROUP BY 1, 2 ORDER BY 3 DESC`),
      pool.query(`SELECT u.name, COUNT(*)::int AS n FROM lead_events e JOIN users u ON u.id = e.to_owner
                   WHERE e.event_type = 'legacy_activated' AND (e.occurred_at_utc AT TIME ZONE 'Asia/Kolkata')::date = (NOW() AT TIME ZONE 'Asia/Kolkata')::date GROUP BY u.name ORDER BY u.name`),
      pool.query(`SELECT id, name FROM departments ORDER BY id`),
      relCtl.getRelease(), getSettings(),
    ]);
    res.json({ success: true, can_edit: a.level === 'admin', batches: batches.rows, states: states.rows, reasons: reasons.rows, today: today.rows, departments: depts.rows, release_mode: rel.mode, settings });
  } catch (err) { fail(res, 'summary', err, 'Failed to load legacy summary'); }
};

const leads = async (req, res) => {
  const a = await needRead(req, res); if (!a) return;
  try {
    await ensure();
    const st = String(req.query.state || '').trim() || null;
    const q = String(req.query.q || '').trim().toLowerCase() || null;
    const r = await pool.query(
      `SELECT l.id, l.lead_name, l.contact_number, l.status, l.legacy_original_status, l.migration_state, l.legacy_batch_id, l.service_type,
              l.created_at, COALESCE(l.cycle_no, 1) AS cycle_no, u.name AS owner, d.name AS team, v.validation_reason, p.original_owner_name
         FROM leads l LEFT JOIN users u ON u.id = l.assigned_to LEFT JOIN departments d ON d.id = l.department_id
         LEFT JOIN legacy_validation v ON v.lead_id = l.id LEFT JOIN legacy_provenance p ON p.lead_id = l.id
        WHERE l.migration_state IS NOT NULL AND ($1::text IS NULL OR l.migration_state = $1::text)
          AND ($2::text IS NULL OR lower(l.lead_name || ' ' || COALESCE(l.contact_number, '')) LIKE '%' || $2::text || '%')
        ORDER BY l.id LIMIT 500`, [st, q]);
    res.json({ success: true, items: r.rows });
  } catch (err) { fail(res, 'leads', err, 'Failed to load legacy leads'); }
};

const validateH = async (req, res) => {
  if (!(await needAdmin(req, res))) return;
  try { res.json({ success: true, ...(await validate(req.body?.batch_id || null, req.user)) }); }
  catch (err) { fail(res, 'validate', err, 'Validation failed'); }
};
const approveH = async (req, res) => {
  if (!(await needAdmin(req, res))) return;
  const note = note3(req, res); if (!note) return;
  try {
    const r = await approve(String(req.body?.batch_id || ''), req.user, note);
    if (r.error) return deny(res, 400, r.error);
    res.json({ success: true });
  } catch (err) { fail(res, 'approve', err, 'Approval failed'); }
};
const activateH = async (req, res) => {
  if (!(await needAdmin(req, res))) return;
  try {
    const r = await runActivate(String(req.body?.batch_id || ''), { limit: req.body?.limit, dry: !!req.body?.dry }, req.user);
    if (r.error) return deny(res, 400, r.error);
    res.json({ success: true, ...r });
  } catch (err) { fail(res, 'activate', err, 'Activation failed'); }
};
const settingsH = async (req, res) => {
  if (!(await needAdmin(req, res))) return;
  const note = note3(req, res); if (!note) return;
  try {
    const v = {
      per_consultant_per_day: Math.max(1, Math.min(50, Number(req.body?.per_consultant_per_day) || DEFAULT_SETTINGS.per_consultant_per_day)),
      per_run_limit: Math.max(1, Math.min(200, Number(req.body?.per_run_limit) || DEFAULT_SETTINGS.per_run_limit)),
    };
    await pool.query(`INSERT INTO recycle_settings (key, value, updated_by) VALUES ('legacy', $1, $2)
                      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = NOW()`, [JSON.stringify(v), req.user.id]);
    await base.audit(0, 'legacy_settings', req.user, note, v);
    res.json({ success: true, ...v });
  } catch (err) { fail(res, 'settings', err, 'Failed to save settings'); }
};
// archive / retain / make_eligible / set_department  (manager decision on one legacy lead, reason mandatory, logged)
const actionH = async (req, res) => {
  if (!(await needAdmin(req, res))) return;
  const note = note3(req, res); if (!note) return;
  try {
    await ensure();
    const id = Number(req.params.id);
    const action = String(req.body?.action || '');
    if (!Number.isSafeInteger(id) || id <= 0) return deny(res, 400, 'Invalid lead ID');
    const cur = (await pool.query(`SELECT id, migration_state, suppress_reason FROM leads WHERE id = $1`, [id])).rows[0];
    if (!cur || !OPEN_STATES.includes(cur.migration_state)) return deny(res, 400, 'Lead is not an open legacy lead');
    let next = null;
    if (action === 'set_department') {
      const dep = Number(req.body?.department_id);
      const r = await base.setDepartment(id, dep);
      if (!r) return deny(res, 409, 'Lead already has a department, or department not found');
    } else if (action === 'archive') next = 'archived';
    else if (action === 'retain') next = 'active_retained';
    else if (action === 'make_eligible') {
      if (cur.suppress_reason) return deny(res, 400, 'Suppressed lead can never be made eligible');
      next = 'reactivation_eligible';
    } else return deny(res, 400, 'Unknown action');
    if (next) {
      await pool.query(`UPDATE leads SET migration_state = $2 WHERE id = $1`, [id, next]);
      await pool.query(`INSERT INTO legacy_validation (lead_id, batch_id, migration_state, validation_reason, validated_by)
                        SELECT id, legacy_batch_id, $2, $3, $4 FROM leads WHERE id = $1
                        ON CONFLICT (lead_id) DO UPDATE SET migration_state = EXCLUDED.migration_state, validation_reason = EXCLUDED.validation_reason, validated_by = EXCLUDED.validated_by, validated_at = NOW()`,
        [id, next, `Manager decision: ${note}`.slice(0, 400), req.user.id]);
    }
    await base.audit(id, `legacy_${action}`.slice(0, 30), req.user, note, { action, from: cur.migration_state, to: next });
    res.json({ success: true });
  } catch (err) { fail(res, 'action', err, 'Action failed'); }
};

module.exports = { summary, leads, validateH, approveH, activateH, settingsH, actionH, _classifyRow: classifyRow };