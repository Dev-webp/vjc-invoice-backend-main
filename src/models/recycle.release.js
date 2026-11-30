// NEW FILE — Section 13: release control (feature flag / rollback switch / pilot team / dry-run preview / rollout checks).
// Put in: src/models/recycle.release.js
// Stores ONE row in the existing recycle_settings table (key = 'release'). Touches no lead data.
// preview() and checks() are READ-ONLY.
const pool = require('../config/db');
const base = require('./recycle.model');
const ext = require('./recycle.ext.model');

const MODES = ['off', 'dry_run', 'live'];
// SAFE DEFAULT until an Admin switches it: dry-run (shows what WOULD happen, assigns nothing).
const DEFAULT = { mode: 'dry_run', pilot_departments: [] };

const getRelease = async () => {
  await base.ensureColumns();
  const r = await pool.query(
    `SELECT s.value, s.updated_at, u.name AS updated_by_name
       FROM recycle_settings s LEFT JOIN users u ON u.id = s.updated_by WHERE s.key = 'release'`);
  const v = r.rows[0]?.value || {};
  return {
    mode: MODES.includes(v.mode) ? v.mode : DEFAULT.mode,
    pilot_departments: Array.isArray(v.pilot_departments) ? v.pilot_departments.map(Number).filter(Number.isSafeInteger) : [],
    configured: !!r.rows[0],
    updated_at: r.rows[0]?.updated_at || null,
    updated_by_name: r.rows[0]?.updated_by_name || null,
  };
};

// empty pilot list = all teams
const inPilot = (rel, deptId) => !rel.pilot_departments.length || rel.pilot_departments.includes(Number(deptId));

const saveRelease = async (b, userId) => {
  await base.ensureColumns();
  if (!MODES.includes(b.mode)) return { error: 'Mode must be off, dry_run or live' };
  const ids = [...new Set((Array.isArray(b.pilot_departments) ? b.pilot_departments : []).map(Number))].filter((x) => Number.isSafeInteger(x) && x > 0);
  if (ids.length) {
    const ex = await pool.query(`SELECT id FROM departments WHERE id = ANY($1::int[])`, [ids]);
    if (ex.rows.length !== ids.length) return { error: 'One of the selected teams does not exist' };
  }
  if (b.mode === 'live' && !ids.length && !b.confirm_all) {
    return { error: 'Live mode with no pilot team means ALL teams. Select a pilot team, or confirm "all teams".' };
  }
  const value = { mode: b.mode, pilot_departments: ids };
  await pool.query(
    `INSERT INTO recycle_settings (key, value, updated_by) VALUES ('release', $1, $2)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
    [JSON.stringify(value), userId || null]);
  return { value };
};

// ── Phase 4: "which leads would recycle, to whom, and why" (nothing is changed) ──
const preview = async () => {
  const rel = await getRelease();
  const ctx = await base.getContext();
  const rows = await base.getCandidates(null, ctx.rules);
  const elig = rows.filter((r) => base.classify(r, ctx).state === 'eligible');
  const o = (await pool.query(`SELECT to_regclass('staff_meeting_mode') IS NOT NULL AS meeting, to_regclass('agent_red_flags') IS NOT NULL AS flags`)).rows[0];
  const cur = new Map((await pool.query(`SELECT department_id, last_user_id FROM recycle_cursor`)).rows.map((x) => [Number(x.department_id), Number(x.last_user_id) || 0]));
  const names = new Map((await pool.query(`SELECT id, name FROM users`)).rows.map((x) => [Number(x.id), x.name]));
  const depts = new Map((await pool.query(`SELECT id, name FROM departments`)).rows.map((x) => [Number(x.id), x.name]));
  const bh = await ext.getBusinessHours();
  const items = [];
  for (const r of elig.slice(0, 200)) {
    const dept = Number(r.resolved_department_id);
    const pilot = inPilot(rel, dept);
    const cap = base.ruleFor(ctx.rules, dept, 'consultant_capacity');
    const capacity = cap.enabled ? cap.value : null;
    const params = [dept, r.assigned_to];
    if (capacity) params.push(capacity);
    const ids = (await pool.query(base.poolSql(o, !!capacity), params)).rows.map((x) => Number(x.staff_id));
    let next = null;
    if (ids.length) {
      const last = cur.get(dept) || 0;
      next = ids.find((x) => x > last) ?? ids[0];
      if (pilot) cur.set(dept, next);          // simulate the round-robin cursor moving, exactly like a real run
    }
    const c = base.classify(r, ctx);
    items.push({
      lead_id: r.id, lead_name: r.lead_name, team: depts.get(dept) || '-', service: r.service_type || '-',
      cycle_no: Number(r.cycle_no), from_consultant: r.consultant_name || '-',
      to_consultant: next ? names.get(next) || `#${next}` : null,
      in_pilot: pilot, why: c.reason,
      result: !pilot ? 'Outside pilot team (not touched)' : !next ? 'No other eligible consultant (stays queued, Admin alerted)' : 'Would be recycled',
    });
  }
  return {
    mode: rel.mode, pilot_departments: rel.pilot_departments, total_eligible: elig.length, shown: items.length,
    business_hours_now: ext.isBusinessNow(bh), business_hours_enabled: !!bh.enabled, items,
  };
};

// ── Phase 5: pilot monitoring (duplicate assignments, anomalies, queue age, failures) ──
const checks = async () => {
  await base.ensureColumns();
  const q = async (sql, p = []) => Number((await pool.query(sql, p)).rows[0].c) || 0;
  const stallH = Number(process.env.RECYCLE_STALL_HOURS) || 48;
  const staleH = Number(process.env.RECYCLE_STALE_HOURS) || 26;
  const rel = await getRelease();
  const dupEvents = await q(`SELECT COUNT(*)::int AS c FROM (SELECT lead_id, cycle_no FROM recycle_events GROUP BY 1, 2 HAVING COUNT(*) > 1) x`);
  const multiOpen = await q(`SELECT COUNT(*)::int AS c FROM (SELECT lead_id FROM lead_assignments WHERE ended_at IS NULL GROUP BY lead_id HAVING COUNT(*) > 1) x`);
  const sameOwner = await q(`SELECT COUNT(*)::int AS c FROM recycle_events WHERE old_owner IS NOT NULL AND old_owner = new_owner`);
  const stalled = await q(`SELECT COUNT(*)::int AS c FROM recycle_queue WHERE state = 'eligible' AND eligible_at IS NOT NULL AND eligible_at < NOW() - ($1::int * INTERVAL '1 hour')`, [stallH]);
  const errs = await q(`SELECT COUNT(*)::int AS c FROM recycle_errors WHERE created_at > NOW() - INTERVAL '24 hours'`);
  const noNotify = await q(`SELECT COUNT(*)::int AS c FROM recycle_events e
                             WHERE e.created_at > NOW() - INTERVAL '7 days'
                               AND NOT EXISTS (SELECT 1 FROM recycle_notifications n WHERE n.lead_id = e.lead_id AND n.user_id = e.new_owner AND n.kind = 'recycled_to_you' AND n.created_at >= e.created_at - INTERVAL '5 minutes')`);
  const rec24 = await q(`SELECT COUNT(*)::int AS c FROM recycle_events WHERE created_at > NOW() - INTERVAL '24 hours'`);
  const rec7 = await q(`SELECT COUNT(*)::int AS c FROM recycle_events WHERE created_at > NOW() - INTERVAL '7 days'`);
  const cycle2 = await q(`SELECT COUNT(*)::int AS c FROM leads WHERE COALESCE(cycle_no, 1) >= 2`);
  const last = (await pool.query(`SELECT started_at FROM recycle_runs WHERE dry = false ORDER BY id DESC LIMIT 1`)).rows[0];
  const ageH = last ? (Date.now() - new Date(last.started_at).getTime()) / 36e5 : null;
  const row = (label, value, ok, hint) => ({ label, value, ok, hint: hint || '' });
  return {
    mode: rel.mode,
    checks: [
      row('Duplicate assignments (same lead + cycle recycled twice)', dupEvents, dupEvents === 0, 'Must be 0'),
      row('Leads with more than one open assignment', multiOpen, multiOpen === 0, 'Must be 0'),
      row('Recycled back to the same consultant', sameOwner, sameOwner === 0, 'Must be 0'),
      row(`Eligible leads waiting more than ${stallH}h`, stalled, stalled === 0, 'Queue age — check Health / team availability'),
      row('Recycle errors in the last 24h', errs, errs === 0, 'See Health tab for the messages'),
      row('Recycled leads without an in-system notification (7d)', noNotify, noNotify === 0, 'New consultant must be notified'),
      row(`Last live run within ${staleH}h`, ageH === null ? 'never' : `${Math.round(ageH * 10) / 10}h ago`, rel.mode !== 'live' ? null : ageH !== null && ageH <= staleH,
        rel.mode !== 'live' ? 'Not required while Off / Dry-run' : 'Cron must keep calling /api/recycle/run'),
      row('Recycled in the last 24h', rec24, null, 'Information'),
      row('Recycled in the last 7 days', rec7, null, 'Information'),
      row('Leads currently in cycle 2 or higher', cycle2, null, 'Cycle-2 conversion is in the Reports tab'),
    ],
  };
};

module.exports = { MODES, getRelease, inPilot, saveRelease, preview, checks };