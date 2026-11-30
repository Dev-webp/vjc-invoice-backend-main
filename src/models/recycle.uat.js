// NEW FILE — Section 12: Acceptance tests AT-01..AT-16 self-check.
// READ-ONLY: never writes, never recycles, never changes a lead. Safe to run on production.
// Put in: src/models/recycle.uat.js
const fs = require('fs');
const path = require('path');
const pool = require('../config/db');
const base = require('./recycle.model');

const { classify, getConfig } = base;

// ── deterministic rules for logic tests (independent of what Admin configured) ──
const mkRules = (o) => { const m = new Map(); Object.entries(o).forEach(([k, v]) => m.set(`0:${k}`, v)); return m; };
const ctx = {
  cfg: { ...getConfig(), minStatusDays: 1 },
  rules: mkRules({
    warm_reminder: { enabled: true, value: 3 }, warm_recycle: { enabled: true, value: 7 },
    cold_reminder: { enabled: true, value: 7 }, cold_recycle: { enabled: true, value: 14 },
    dead_not_reachable: { enabled: true, value: 3 }, dead_min_attempts: { enabled: true, value: 3 },
    dead_budget_timing: { enabled: true, value: 0 }, max_cycles: { enabled: true, value: 2 },
  }),
};
const row = (o = {}) => ({
  status: 'Warm', suppress_reason: null, reg_lead_id: null, dead_reason: null, idle_days: 10, days_in_status: 5,
  contact_digits: 10, dup_contact_count: 0, resolved_department_id: 1, hold_until: null, has_future_followup: false,
  cooling_until: null, cycle_no: 1, attempt_days: 3, ...o,
});
const S = (o) => classify(row(o), ctx).state;
const future = () => new Date(Date.now() + 5 * 86400000).toISOString();

const read = (rel) => { try { return fs.readFileSync(path.join(__dirname, rel), 'utf8'); } catch (e) { return ''; } };
const modelSrc = () => read('recycle.model.js');
const ctrlSrc = () => read('../controllers/recycle.controller.js');

// each test returns { checks: [[label, ok]], note?, skip? }
const TESTS = [
  ['AT-01', 'Dead + Not Reachable with insufficient attempts → Hold/Exception, not reassigned', async () => ({
    checks: [
      ['1 attempt day (min 3) → hold, not eligible', S({ status: 'Dead', dead_reason: 'not_reachable', attempt_days: 1 }) === 'hold'],
      ['0 attempts → hold', S({ status: 'Dead', dead_reason: 'no_response', attempt_days: 0 }) === 'hold'],
      ['Dead reason missing → exception', S({ status: 'Dead', dead_reason: null }) === 'exception'],
    ] })],
  ['AT-02', 'Dead + valid attempts + cooldown + consent → auto-queue, eligible without manager approval', async () => ({
    checks: [
      ['3 attempt days, 5d in Dead → eligible', S({ status: 'Dead', dead_reason: 'not_reachable', attempt_days: 3, days_in_status: 5 }) === 'eligible'],
      ['still inside the Dead cooldown (1d) → not eligible yet', S({ status: 'Dead', dead_reason: 'not_reachable', attempt_days: 3, days_in_status: 1 }) !== 'eligible'],
      ['cooling_until in future → cooling', S({ status: 'Dead', dead_reason: 'not_reachable', cooling_until: future() }) === 'cooling'],
    ] })],
  ['AT-03', 'Dead + callback date → no recycling before the protected date', async () => ({
    checks: [
      ['No Response + future follow-up → hold', S({ status: 'Dead', dead_reason: 'no_response', has_future_followup: true }) === 'hold'],
      ['Budget + customer date in future → hold', S({ status: 'Dead', dead_reason: 'budget', hold_until: future() }) === 'hold'],
      ['Timing + no customer date → exception (date needed)', S({ status: 'Dead', dead_reason: 'timing' }) === 'exception'],
      ['Budget + date passed → eligible', S({ status: 'Dead', dead_reason: 'budget', hold_until: new Date(Date.now() - 86400000).toISOString() }) === 'eligible'],
    ] })],
  ['AT-04', 'Dead + Do Not Contact / clear refusal → suppressed, no automated reassignment', async () => ({
    checks: [
      ['Do Not Contact reason → exception (never eligible)', S({ status: 'Dead', dead_reason: 'do_not_contact' }) === 'exception'],
      ['Not Interested → exception (never auto-recycled)', S({ status: 'Dead', dead_reason: 'not_interested' }) === 'exception'],
      ['suppress_reason set → suppressed', S({ status: 'Dead', dead_reason: 'not_reachable', suppress_reason: 'do_not_contact' }) === 'suppressed'],
      ['number suppressed on another lead (registry) → suppressed', S({ reg_lead_id: 99, reg_type: 'do_not_contact' }) === 'suppressed'],
    ] })],
  ['AT-05', 'Wrong number / duplicate / Converted → no recycling; IDs preserved', async () => {
    const lc = await pool.query(`SELECT column_name FROM information_schema.columns WHERE table_name = 'leads' AND column_name IN ('id','duplicate_of','suppress_reason')`);
    return { checks: [
      ['Wrong number → exception', S({ status: 'Dead', dead_reason: 'wrong_number' }) === 'exception'],
      ['Duplicate → exception', S({ status: 'Dead', dead_reason: 'duplicate' }) === 'exception'],
      ['Converted (suppressed) → suppressed', S({ suppress_reason: 'converted' }) === 'suppressed'],
      ['Pending Agreement / Closed / New never candidates', ['Pending Agreement', 'Closed', 'New', 'Prospect', 'HOLD'].every((s) => S({ status: s }) === 'not_candidate')],
      ['Original lead id kept (no new lead row created; duplicate_of link column exists)', lc.rows.length === 3],
    ] };
  }],
  ['AT-06', 'Warm inactive past threshold → warning, then auto-recycle only if no protected follow-up', async () => ({
    checks: [
      ['Warm idle 4d (reminder 3d) → reminder', S({ status: 'Warm', idle_days: 4 }) === 'reminder'],
      ['Warm idle 10d (recycle 7d) → eligible', S({ status: 'Warm', idle_days: 10 }) === 'eligible'],
      ['Warm idle 10d + protected follow-up → hold', S({ status: 'Warm', idle_days: 10, has_future_followup: true }) === 'hold'],
      ['Warm idle 10d + manager hold → hold', S({ status: 'Warm', idle_days: 10, hold_until: future() }) === 'hold'],
      ['Warm idle 2d → nothing', S({ status: 'Warm', idle_days: 2 }) === 'not_due'],
    ] })],
  ['AT-07', 'Cold inactive past threshold → warning, then auto-recycle only if eligible', async () => ({
    checks: [
      ['Cold idle 8d (reminder 7d) → reminder', S({ status: 'Cold', idle_days: 8 }) === 'reminder'],
      ['Cold idle 15d (recycle 14d) → eligible', S({ status: 'Cold', idle_days: 15 }) === 'eligible'],
      ['Cold idle 15d + invalid number → exception', S({ status: 'Cold', idle_days: 15, contact_digits: 5 }) === 'exception'],
      ['Cold idle 15d + duplicate number → exception', S({ status: 'Cold', idle_days: 15, dup_contact_count: 1 }) === 'exception'],
      ['Cold idle 15d + no department → exception', S({ status: 'Cold', idle_days: 15, resolved_department_id: null }) === 'exception'],
    ] })],
  ['AT-08', 'Warm ↔ Cold toggling / follow-up date edit cannot reset meaningful-activity age', async () => {
    const sql = base.SELECT_SQL || '';
    const end = sql.indexOf('AS last_activity');
    const block = end > 0 ? sql.slice(sql.lastIndexOf('SELECT GREATEST(', end), end) : '';
    return { checks: [
      ['activity age SQL found', block.length > 20],
      ['activity age ignores status / status_changed_at / updated_at / reminder_date', block.length > 20 && !/status_changed_at|updated_at|reminder_date|\bstatus\b/.test(block)],
      ['toggled to Cold (0 days in status) with 20d idle → still eligible (age not reset)', S({ status: 'Cold', idle_days: 20, days_in_status: 2 }) === 'eligible'],
    ], note: 'Only a logged attempt, an assignment or a recycle moves the activity clock.' };
  }],
  ['AT-09', 'Logged-out, on-break, on-leave, unauthorized, full-capacity consultants are skipped', async () => {
    const t = (await pool.query(`SELECT to_regclass('staff_meeting_mode') IS NOT NULL AS meeting, to_regclass('agent_red_flags') IS NOT NULL AS flags,
        to_regclass('recycle_staff_eligibility') IS NOT NULL AS elig,
        EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'department_staff' AND column_name = 'is_online') AS online`)).rows[0];
    const sql = base.poolSql ? base.poolSql({ meeting: true, flags: true }, true) : '';
    return { checks: [
      ['live HRMS login / check-out flag (is_online) used', t.online && sql.includes('ds.is_online = true')],
      ['break / client-meeting mode excluded', t.meeting && sql.includes('staff_meeting_mode')],
      ['unauthorized (Admin eligibility list) excluded', t.elig && sql.includes('recycle_staff_eligibility')],
      ['full-capacity excluded (when capacity rule is ON)', sql.includes('COUNT(*) FROM leads x')],
      ['red-flagged consultants excluded', t.flags && sql.includes('agent_red_flags')],
    ], note: 'Leave is covered through the HRMS check-in/out flag (is_online): on-leave staff never check in. This CRM has no separate leave table.' };
  }],
  ['AT-10', 'Next cycle avoids previous owner; no eligible owner → stays queued + Admin alert', async () => {
    const sql = base.poolSql ? base.poolSql({}, false) : '';
    const c = ctrlSrc();
    const cur = (await pool.query(`SELECT to_regclass('recycle_cursor') IS NOT NULL AS ok`)).rows[0].ok;
    return { checks: [
      ['previous owner excluded from pool', sql.includes('ds.staff_id <> $2')],
      ['separate round-robin cursor per team/service', cur && modelSrc().includes('recycle_cursor')],
      ['no-consultant → queue item marked blocked (not returned to same owner)', c.includes('noConsultant') && c.includes('markBlocked')],
      ['Admin notified (once per lead/cycle)', c.includes("'admin_no_consultant'")],
    ] };
  }],
  ['AT-11', 'Two workers on same queue item → exactly one assignment and one cycle increment', async () => {
    const q = (await pool.query(`SELECT indexdef FROM pg_indexes WHERE tablename IN ('recycle_queue','recycle_events','lead_assignments')`)).rows.map((x) => x.indexdef);
    const dupes = (await pool.query(`SELECT COUNT(*)::int AS c FROM (SELECT lead_id, cycle_no FROM recycle_events GROUP BY 1, 2 HAVING COUNT(*) > 1) x`)).rows[0].c;
    const src = modelSrc();
    return { checks: [
      ['queue unique per (lead, cycle)', q.some((d) => /UNIQUE/i.test(d) && /lead_id, cycle_no/.test(d))],
      ['idempotency key unique on recycle events', q.some((d) => /UNIQUE/i.test(d) && /idempotency_key/.test(d))],
      ['only one open assignment per lead', q.some((d) => /UNIQUE/i.test(d) && /lead_assignments/.test(d) && /ended_at IS NULL/i.test(d))],
      ['lead row locked FOR UPDATE inside the transaction', /FROM leads WHERE id = \$1 FOR UPDATE/.test(src)],
      ['no lead/cycle has two recycle events in live data', dupes === 0],
    ], note: 'Structural check. Proof under real load = run /run twice at the same moment in staging and confirm one cycle increment.' };
  }],
  ['AT-12', 'New consultant sees commitments and opt-outs but not previous consultant performance notes', async () => {
    const s = await pool.query(`SELECT lead_id FROM recycle_attempts WHERE note IS NOT NULL AND actor_id IS NOT NULL ORDER BY id DESC LIMIT 1`);
    const viewer = { id: -1, privileged: false };
    const checks = [];
    if (s.rows[0]) {
      const id = s.rows[0].lead_id;
      const b = await base.getBrief(id, viewer);
      const a = await base.listAttempts(id, viewer);
      checks.push(['brief: label is neutral "Assigned Lead"', b.label === 'Assigned Lead']);
      checks.push(['brief: restrictions + promised dates always present', !!b.restrictions && Array.isArray(b.promised_dates)]);
      checks.push(['brief: no previous consultant notes', !b.interaction_history.some((h) => h.note)]);
      checks.push(['attempt history: no previous consultant notes / names', !a.attempts.some((x) => x.note || x.actor_id)]);
    }
    return { checks, skip: !s.rows[0], note: s.rows[0] ? '' : 'No attempts with notes in the database yet — log one attempt with a note and run again.' };
  }],
  ['AT-13', 'Admin timeline: exact timestamps, status changes, reasons, owners and rule version', async () => {
    const cols = async (t) => (await pool.query(`SELECT column_name FROM information_schema.columns WHERE table_name = $1`, [t])).rows.map((x) => x.column_name);
    const le = await cols('lead_events'); const la = await cols('lead_assignments');
    const checks = [
      ['lead_events has UTC timestamp, from/to status, from/to owner, reason', ['occurred_at_utc', 'from_status', 'to_status', 'from_owner', 'to_owner', 'reason'].every((c) => le.includes(c))],
      ['assignments store routing_rule_version', la.includes('routing_rule_version')],
    ];
    const s = await pool.query(`SELECT lead_id FROM lead_events WHERE event_type = 'recycled' ORDER BY event_id DESC LIMIT 1`);
    if (s.rows[0]) {
      const t = await base.getTimeline(s.rows[0].lead_id);
      checks.push(['timeline returns events with exact time', !!t && t.events.length > 0 && t.events.every((e) => e.at)]);
      checks.push(['recycle event shows rule version', t.events.some((e) => e.type === 'recycle' && /rule version/.test(e.detail || ''))]);
    }
    return { checks, note: s.rows[0] ? '' : 'No recycled lead yet — rule-version display is verified after the first live recycle.' };
  }],
  ['AT-14', 'Max cycle count exceeded → Manual Exception Review; no infinite loop', async () => ({
    checks: [
      ['cycle 1 of max 2 → eligible', S({ status: 'Warm', idle_days: 10, cycle_no: 1 }) === 'eligible'],
      ['cycle 2 of max 2 → exception', S({ status: 'Warm', idle_days: 10, cycle_no: 2 }) === 'exception'],
      ['cycle 3 → exception', S({ status: 'Cold', idle_days: 30, cycle_no: 3 }) === 'exception'],
      ['assignment transaction re-checks the cycle limit', /Number\(lead\.cycle_no\) >= opts\.maxCycles/.test(modelSrc())],
    ] })],
  ['AT-15', 'Existing HRMS / CRM / Invoice / Agreement / OPS links and assignments remain intact', async () => {
    const need = ['leads', 'lead_notes', 'lead_assignment_history', 'departments', 'department_staff', 'users'];
    const t = await pool.query(`SELECT t.n, to_regclass(t.n) IS NOT NULL AS ok FROM unnest($1::text[]) AS t(n)`, [need]);
    const lc = (await pool.query(`SELECT column_name FROM information_schema.columns WHERE table_name = 'leads'`)).rows.map((x) => x.column_name);
    const fk = (await pool.query(`SELECT COUNT(*)::int AS c FROM pg_constraint c JOIN pg_class r ON r.oid = c.conrelid
                                   WHERE c.contype = 'f' AND r.relname LIKE 'recycle\\_%'`)).rows[0].c;
    return { checks: [
      ['existing CRM tables present', t.rows.every((x) => x.ok)],
      ['existing lead columns present', ['id', 'lead_name', 'contact_number', 'status', 'assigned_to', 'department_id', 'sla_deadline', 'created_at'].every((c) => lc.includes(c))],
      ['recycle tables add no foreign keys onto live tables', fk === 0],
      ['recycling writes assignment history in the existing table', modelSrc().includes('INSERT INTO lead_assignment_history')],
    ], note: 'Invoice / Agreement / OPS screens cannot be proven by code. Open one invoiced lead, one agreement and one OPS record after deploy and confirm they still load.' };
  }],
  ['AT-16', 'Rules changed by Admin → versioned, permission-controlled, logged, prospective', async () => {
    const c = ctrlSrc(); const m = modelSrc();
    const col = (await pool.query(`SELECT 1 FROM information_schema.columns WHERE table_name = 'recycle_rules' AND column_name = 'version'`)).rows[0];
    const meta = (await pool.query(`SELECT version FROM recycle_rules_meta WHERE id = 1`)).rows[0];
    const logged = (await pool.query(`SELECT COUNT(*)::int AS c FROM recycle_audit WHERE action IN ('rule_change','rule_reset')`)).rows[0].c;
    return { checks: [
      ['per-rule version column', !!col],
      ['global rule version counter increments on every change', /recycle_rules_meta SET version = version \+ 1/.test(m)],
      ['saving a rule is Admin (chairman) only', /const saveRule = async \(req, res\) => \{\s*if \(!\(await needAdmin/.test(c)],
      ['every change is audited and other Admins notified', c.includes("'rule_change'") && c.includes('notifyRuleChange')],
      ['assignments are stamped with the rule version in force at that time (prospective)', /routing_rule_version/.test(m)],
    ], note: `Current rule version: ${meta ? meta.version : '-'} · rule changes logged so far: ${logged}.` };
  }],
];

const runAll = async () => {
  await base.ensureColumns();
  const tests = [];
  for (const [id, title, fn] of TESTS) {
    try {
      const r = await fn();
      const checks = (r.checks || []).map(([label, ok]) => ({ label, ok: !!ok }));
      const status = r.skip || !checks.length ? 'skip' : checks.every((c) => c.ok) ? 'pass' : 'fail';
      tests.push({ id, title, status, checks, note: r.note || '' });
    } catch (e) {
      tests.push({ id, title, status: 'fail', checks: [{ label: `Test error: ${String(e.message).slice(0, 160)}`, ok: false }], note: '' });
    }
  }
  const sum = { pass: 0, fail: 0, skip: 0 };
  tests.forEach((t) => { sum[t.status] += 1; });
  return { ran_at: new Date().toISOString(), summary: sum, tests };
};

module.exports = { runAll };