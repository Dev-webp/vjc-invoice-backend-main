// NEW FILE — Sections 10 + 11: roles/access, consultant Dead form, Lead Control, Reports, business hours,
// staff eligibility, notifications. Uses the base model; it changes NO existing behaviour of Sections 1-9.
const crypto = require('crypto');
const pool = require('../config/db');
const base = require('./recycle.model');

const { ruleFor, classify, DEAD_REASONS, CHANNELS, OUTCOMES, todayIST, isDate, resolveDepartments, notesFlag, loadRules } = base;

// ───────────────────────── Access (Section 11: who sees what) ─────────────────────────
// admin = chairman (all, can act) · mis = read-only reports/queue · manager = configured by Admin per team · consultant = own leads only
const getAccess = async (user) => {
  await base.ensureColumns();
  if (user.role === 'chairman') return { level: 'admin', all: true, departments: [] };
  if (user.role === 'mis-executive') return { level: 'mis', all: true, departments: [] };
  const r = await pool.query(`SELECT department_id FROM recycle_managers WHERE user_id = $1`, [user.id]);
  if (r.rows.length) return { level: 'manager', all: false, departments: r.rows.map((x) => Number(x.department_id)) };
  return { level: 'consultant', all: false, departments: [] };
};
const inScope = (acc, deptId) => !!(acc.all || (acc.level === 'manager' && deptId && acc.departments.includes(Number(deptId))));

const getLeadDept = async (leadId) => {
  const r = await pool.query(
    `SELECT l.id, l.service_type,
            COALESCE(l.department_id, (SELECT d.id FROM departments d WHERE lower(trim(d.name)) = lower(trim(l.service_type)) LIMIT 1)) AS resolved_department_id
       FROM leads l WHERE l.id = $1`, [leadId]);
  if (!r.rows[0]) return { exists: false, dept: null };
  const rows = await resolveDepartments(r.rows);
  return { exists: true, dept: rows[0].resolved_department_id ? Number(rows[0].resolved_department_id) : null };
};

const getManagers = async (deptId) => {
  const r = await pool.query(`SELECT user_id FROM recycle_managers WHERE department_id = $1`, [deptId]);
  return r.rows.map((x) => x.user_id);
};
// managers of a team; if none are configured, fall back to the Admin(s)
const recipientsForDept = async (deptId) => {
  const m = deptId ? await getManagers(deptId) : [];
  return m.length ? m : base.getAdminIds().catch(() => []);
};

const setManager = async (userId, deptId, on, actorId) => {
  await base.ensureColumns();
  const u = await pool.query(`SELECT id FROM users WHERE id = $1`, [userId]);
  const d = await pool.query(`SELECT id FROM departments WHERE id = $1`, [deptId]);
  if (!u.rows[0] || !d.rows[0]) return { error: 'User or department not found' };
  if (on) {
    await pool.query(`INSERT INTO recycle_managers (user_id, department_id, created_by) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [userId, deptId, actorId || null]);
  } else {
    await pool.query(`DELETE FROM recycle_managers WHERE user_id = $1 AND department_id = $2`, [userId, deptId]);
  }
  return { ok: true };
};

const setEligibility = async (deptId, userId, eligible, actorId) => {
  await base.ensureColumns();
  const r = await pool.query(`SELECT 1 FROM department_staff WHERE department_id = $1 AND staff_id = $2`, [deptId, userId]);
  if (!r.rows[0]) return { error: 'That consultant is not in this team' };
  await pool.query(
    `INSERT INTO recycle_staff_eligibility (department_id, user_id, eligible, updated_by) VALUES ($1, $2, $3, $4)
     ON CONFLICT (department_id, user_id) DO UPDATE SET eligible = EXCLUDED.eligible, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
    [deptId, userId, !!eligible, actorId || null]);
  return { ok: true };
};

// ───────────────────────── Business hours (Admin: CRM Rules) ─────────────────────────
const IST_OFFSET_MS = 5.5 * 3600 * 1000;
const hm = (t) => { const [h, m] = String(t).split(':').map(Number); return h * 60 + m; };
const validHM = (t) => /^([01]\d|2[0-3]):[0-5]\d$/.test(String(t));

const getBusinessHours = async () => {
  await base.ensureColumns();
  const r = await pool.query(`SELECT value FROM recycle_settings WHERE key = 'business_hours'`);
  return { ...base.DEFAULT_BUSINESS_HOURS, ...(r.rows[0]?.value || {}) };
};
const saveBusinessHours = async (cfg, userId) => {
  await base.ensureColumns();
  const days = [...new Set((cfg.days || []).map(Number))].filter((d) => Number.isInteger(d) && d >= 0 && d <= 6).sort();
  if (!days.length) return { error: 'Select at least one working day' };
  if (!validHM(cfg.start) || !validHM(cfg.end) || hm(cfg.start) >= hm(cfg.end)) return { error: 'Start and end must be HH:MM with start before end' };
  const value = { enabled: !!cfg.enabled, days, start: cfg.start, end: cfg.end };
  await pool.query(
    `INSERT INTO recycle_settings (key, value, updated_by) VALUES ('business_hours', $1, $2)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
    [JSON.stringify(value), userId || null]);
  return { value };
};
const istParts = (d) => { const t = new Date(d.getTime() + IST_OFFSET_MS); return { day: t.getUTCDay(), mins: t.getUTCHours() * 60 + t.getUTCMinutes() }; };
const isBusinessNow = (cfg, now = new Date()) => {
  if (!cfg.enabled) return true;
  const { day, mins } = istParts(now);
  return cfg.days.includes(day) && mins >= hm(cfg.start) && mins < hm(cfg.end);
};
// "30 business minutes": counts only working time (Asia/Kolkata), skipping nights / non-working days
const addBusinessMinutes = (from, minutes, cfg) => {
  if (!cfg.enabled) return new Date(from.getTime() + minutes * 60000);
  const S = hm(cfg.start); const E = hm(cfg.end);
  let t = from.getTime() + IST_OFFSET_MS;          // "IST wall clock" kept in UTC fields
  let remaining = minutes;
  for (let guard = 0; guard < 800 && remaining > 0; guard += 1) {
    const d = new Date(t);
    const dayStart = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
    const mins = d.getUTCHours() * 60 + d.getUTCMinutes() + d.getUTCSeconds() / 60;
    if (!cfg.days.includes(d.getUTCDay()) || mins >= E) { t = dayStart + 86400000 + S * 60000; continue; }
    if (mins < S) { t = dayStart + S * 60000; continue; }
    const avail = E - mins;
    if (remaining <= avail) { t += remaining * 60000; remaining = 0; } else { remaining -= avail; t = dayStart + 86400000 + S * 60000; }
  }
  return new Date(t - IST_OFFSET_MS);
};

// ───────────────────────── Consultant Dead form (Section 10) ─────────────────────────
const DEAD_FROM = ['New', 'Warm', 'Cold', 'Prospect', 'HOLD', 'Dead'];   // never Pending Agreement / Closed
const MAP_OUTCOME = (c, lead) => {
  if (lead && (lead.suppress_reason || lead.reg_lead_id)) return { outcome: 'On Hold', detail: 'A contact restriction is recorded. No automatic reassignment.' };
  if (c.state === 'hold') return { outcome: 'On Hold', detail: c.reason };
  if (c.state === 'exception') return { outcome: 'On Hold', detail: 'Sent to a manager for review. No automatic reassignment.' };
  return { outcome: 'Pending Automatic Validation', detail: 'The system will validate attempts, cooldown and rules, then reassign automatically when eligible.' };
};
const attemptSummary = (lead) => ({
  attempts: Number(lead.contact_attempts) || 0, distinct_days: Number(lead.attempt_days) || 0, last_attempt_at: lead.last_attempt_at || null,
});

const getDeadPreview = async (leadId, user) => {
  const lead = await base.getLeadLifecycleRow(leadId);
  if (!lead) return { error: 'Lead not found' };
  if (Number(lead.assigned_to) !== Number(user.id)) return { error: 'You can use the Dead form only on leads assigned to you' };
  const ctx = await base.getContext();
  const m = ruleFor(ctx.rules, lead.resolved_department_id, 'dead_min_attempts');
  return {
    lead: { id: lead.id, name: lead.lead_name, status: lead.status },
    summary: { ...attemptSummary(lead), min_attempts: m.enabled ? m.value : 0 },
  };
};

const allowAutoFrom = (rules) => ({
  wrong_number: ruleFor(rules, null, 'auto_suppress_wrong_number').enabled,
  duplicate: ruleFor(rules, null, 'auto_suppress_duplicate').enabled,
  do_not_contact: ruleFor(rules, null, 'auto_suppress_dnc').enabled,
  not_interested: ruleFor(rules, null, 'auto_suppress_not_interested').enabled,
});

const validateDeadInput = async (leadId, b) => {
  if (!DEAD_REASONS[b.reason]) return 'Select a reason';
  if (String(b.outcome || '').trim().length < 2) return 'Outcome is mandatory';
  if (String(b.notes || '').trim().length < 3) return 'Notes are mandatory (min 3 characters)';
  const needsDate = b.reason === 'budget' || b.reason === 'timing';
  if (b.date && !isDate(b.date)) return 'Date must be YYYY-MM-DD';
  if (needsDate && !b.date) return 'Customer-confirmed next contact date is required for this reason';
  if (b.date && b.date < todayIST()) return 'The date cannot be in the past';
  if (b.reason === 'duplicate') {
    const id = Number(b.duplicate_of);
    if (!Number.isSafeInteger(id) || id <= 0 || id === Number(leadId)) return 'Enter the original (canonical) lead ID — it must be a different lead';
    const ex = await pool.query(`SELECT id FROM leads WHERE id = $1`, [id]);
    if (!ex.rows[0]) return `Lead #${id} not found`;
  }
  return null;
};

// returns { error } (validation) or { system_outcome, detail, attempt_summary }
const submitDead = async (leadId, user, b) => {
  await base.ensureColumns();
  const ctx = await base.getContext();
  const lead = await base.getLeadLifecycleRow(leadId);
  if (!lead) return { error: 'Lead not found' };
  if (Number(lead.assigned_to) !== Number(user.id)) return { error: 'You can mark Dead only on leads assigned to you' };
  if (!DEAD_FROM.includes(lead.status)) return { error: `A lead in status "${lead.status}" cannot be marked Dead here` };
  if (lead.suppress_reason) return { error: 'This contact has a restriction recorded — ask your manager' };
  const bad = await validateDeadInput(leadId, b);
  if (bad) return { error: bad };

  const prevStatus = lead.status;
  if (prevStatus !== 'Dead') {
    // identical to the existing status update (UPDATE leads SET status, updated_at), plus an ownership check
    const u = await pool.query(`UPDATE leads SET status = 'Dead', updated_at = NOW() WHERE id = $1 AND assigned_to = $2 RETURNING id`, [leadId, user.id]);
    if (!u.rows[0]) return { error: 'Could not update the lead' };
  }
  const r = await base.setDeadReason(leadId, {
    reason: b.reason, outcome: String(b.outcome).trim(), notes: String(b.notes).trim(), date: b.date, duplicateOf: b.duplicate_of,
    actorId: user.id, allowAuto: allowAutoFrom(ctx.rules), source: 'consultant',
  });
  if (r.error) {
    if (prevStatus !== 'Dead') await pool.query(`UPDATE leads SET status = $2, updated_at = NOW() WHERE id = $1`, [leadId, prevStatus]).catch(() => {});
    return { error: r.error };
  }
  const sum = attemptSummary(lead);
  await pool.query(
    `INSERT INTO lead_events (lead_id, actor_id, event_type, from_status, to_status, reason, source)
     VALUES ($1, $2, 'dead_submission', $3, 'Dead', $4, 'consultant')`,
    [leadId, user.id, prevStatus,
     `[${DEAD_REASONS[b.reason]}] outcome: ${String(b.outcome).trim()}; notes: ${String(b.notes).trim()}; attempts: ${sum.attempts} on ${sum.distinct_days} day(s)${b.date ? `; next contact ${b.date}` : ''}`.slice(0, 900)]);
  try { await base.evaluateOne(leadId, 'dead_submission'); } catch (e) { console.error('[RECYCLE] evaluate on Dead submission failed:', e.message); }
  const after = await base.getLeadLifecycleRow(leadId);
  const c = classify(after, ctx);
  const o = MAP_OUTCOME(c, after);
  return { system_outcome: o.outcome, detail: o.detail, attempt_summary: sum };
};

const deadSubmissions = async (user) => {
  await base.ensureColumns();
  const ctx = await base.getContext();
  const ev = await pool.query(
    `SELECT DISTINCT ON (lead_id) lead_id, occurred_at_utc AS at, reason, to_status
       FROM lead_events WHERE event_type = 'dead_submission' AND actor_id = $1 ORDER BY lead_id, event_id DESC`, [user.id]);
  const items = [];
  for (const e of ev.rows.sort((a, b) => new Date(b.at) - new Date(a.at)).slice(0, 30)) {
    const row = await base.getLeadLifecycleRow(e.lead_id);
    if (!row) continue;
    const recycled = row.recycled_at && new Date(row.recycled_at).getTime() > new Date(e.at).getTime() - 1000;
    let o;
    if (Number(row.assigned_to) !== Number(user.id) || recycled) o = { outcome: 'Recycled', detail: 'Reassigned automatically.' };
    else o = MAP_OUTCOME(classify(row, ctx), row);
    items.push({ lead_id: e.lead_id, lead_name: row.lead_name, submitted_at: e.at, summary: e.reason, system_outcome: o.outcome, detail: o.detail });
  }
  return items;
};

// ───────────────────────── Director: Lead Control (six cards) ─────────────────────────
const activeLeads = async (ctx) => {
  const flag = notesFlag(ctx.rules);
  const r = await pool.query(
    `SELECT l.id, l.lead_name, l.contact_number, l.status, l.department_id, l.service_type, u.name AS consultant_name,
            EXTRACT(EPOCH FROM (NOW() - l.created_at)) / 86400 AS age_days,
            COALESCE(pf.next_followup_date,
              CASE WHEN $1::boolean THEN (SELECT MIN(n.reminder_date)::text FROM lead_notes n
                    WHERE n.lead_id = l.id AND n.add_to_reminder = true AND COALESCE(n.dismissed, false) = false) END) AS followup_date,
            COALESCE(l.department_id, (SELECT d.id FROM departments d WHERE lower(trim(d.name)) = lower(trim(l.service_type)) LIMIT 1)) AS resolved_department_id
       FROM leads l
       LEFT JOIN users u ON u.id = l.assigned_to
       LEFT JOIN LATERAL (SELECT next_followup_date::text AS next_followup_date FROM recycle_attempts
                           WHERE lead_id = l.id AND cycle_no = COALESCE(l.cycle_no, 1) ORDER BY id DESC LIMIT 1) pf ON true
      WHERE l.assigned_to IS NOT NULL AND l.status NOT IN ('Closed', 'Dead') AND l.suppress_reason IS NULL`, [flag]);
  return resolveDepartments(r.rows);
};
const recycledInPeriod = async (days) => {
  const r = await pool.query(
    `SELECT e.lead_id AS id, re.cycle_no, e.occurred_at_utc AS at, l.lead_name, l.contact_number, l.status, l.department_id, l.service_type,
            n.name AS consultant_name, o.name AS from_owner,
            COALESCE(l.department_id, (SELECT d.id FROM departments d WHERE lower(trim(d.name)) = lower(trim(l.service_type)) LIMIT 1)) AS resolved_department_id
       FROM lead_events e
       JOIN leads l ON l.id = e.lead_id
       LEFT JOIN recycle_events re ON re.idempotency_key = e.correlation_id
       LEFT JOIN users n ON n.id = e.to_owner LEFT JOIN users o ON o.id = e.from_owner
      WHERE e.event_type = 'recycled' AND e.occurred_at_utc >= NOW() - ($1::int * INTERVAL '1 day')
      ORDER BY e.event_id DESC`, [days]);
  return resolveDepartments(r.rows);
};
const stagnantRows = (dec, ctx) => dec.filter((r) => ['Warm', 'Cold'].includes(r.status)
  && (Number(r.idle_days) || 0) >= ruleFor(ctx.rules, r.resolved_department_id, r.status === 'Warm' ? 'warm_reminder' : 'cold_reminder').value);

const controlData = async (acc, days) => {
  const ctx = await base.getContext();
  const cand = await base.getCandidates(null, ctx.rules);
  const dec = cand.map((r) => ({ ...r, ...classify(r, ctx) })).filter((r) => inScope(acc, r.resolved_department_id));
  const act = (await activeLeads(ctx)).filter((r) => inScope(acc, r.resolved_department_id));
  const rec = (await recycledInPeriod(days)).filter((r) => inScope(acc, r.resolved_department_id));
  const today = todayIST();
  return { ctx, dec, act, rec, today };
};
const getControl = async (acc, days) => {
  const { ctx, dec, act, rec, today } = await controlData(acc, days);
  return {
    period_days: days,
    cards: {
      active: act.length,
      overdue: act.filter((r) => r.followup_date && r.followup_date < today).length,
      stagnant: stagnantRows(dec, ctx).length,
      auto_recycle_pending: dec.filter((r) => r.state === 'eligible').length,
      recycled_period: rec.length,
      exceptions: dec.filter((r) => r.state === 'exception').length,
    },
  };
};
const getControlList = async (card, acc, days) => {
  const { ctx, dec, act, rec, today } = await controlData(acc, days);
  const m = (r, detail) => ({ id: r.id, lead_name: r.lead_name, contact_number: r.contact_number, status: r.status,
    consultant_name: r.consultant_name || '-', age_days: Math.floor(Number(r.age_days ?? r.total_age_days) || 0), detail });
  let rows;
  if (card === 'active') rows = act.map((r) => m(r, r.followup_date ? `Follow-up ${r.followup_date}` : ''));
  else if (card === 'overdue') rows = act.filter((r) => r.followup_date && r.followup_date < today).map((r) => m(r, `Follow-up was due ${r.followup_date}`));
  else if (card === 'stagnant') rows = stagnantRows(dec, ctx).map((r) => m(r, `No meaningful activity for ${Math.floor(Number(r.idle_days) || 0)} days`));
  else if (card === 'auto_recycle_pending') rows = dec.filter((r) => r.state === 'eligible').map((r) => m(r, r.reason));
  else if (card === 'exceptions') rows = dec.filter((r) => r.state === 'exception').map((r) => m(r, r.reason));
  else if (card === 'recycled_period') rows = rec.map((r) => ({ id: r.id, lead_name: r.lead_name, contact_number: r.contact_number, status: r.status,
    consultant_name: r.consultant_name || '-', age_days: 0, detail: `Cycle ${r.cycle_no}, from ${r.from_owner || '-'} on ${new Date(r.at).toLocaleDateString('en-GB', { timeZone: 'Asia/Kolkata' })}` }));
  else return null;
  return rows.slice(0, 500);
};

// ───────────────────────── Reports (by consultant / team / service / source) ─────────────────────────
const CONVERTED_STATUSES = () => (process.env.RECYCLE_CONVERTED_STATUSES || 'Pending Agreement').split(',').map((x) => x.trim()).filter(Boolean);
const GROUPS = ['consultant', 'team', 'service', 'source'];

const getReport = async (acc, group, days) => {
  if (!GROUPS.includes(group)) return null;
  const ctx = await base.getContext();
  const flag = notesFlag(ctx.rules);
  const converted = CONVERTED_STATUSES();
  const dn = await pool.query(`SELECT id, name FROM departments`);
  const deptName = Object.fromEntries(dn.rows.map((d) => [d.id, d.name]));

  const lr = await pool.query(
    `SELECT l.id, l.status, l.assigned_to, u.name AS consultant_name, l.department_id, l.service_type, l.source,
            COALESCE(l.cycle_no, 1) AS cycle_no, l.suppress_reason,
            EXTRACT(EPOCH FROM (NOW() - l.created_at)) / 86400 AS age_days,
            (l.assigned_at IS NOT NULL AND l.assigned_at >= NOW() - ($1::int * INTERVAL '1 day')) AS in_period,
            EXTRACT(EPOCH FROM (fa.first_action_at - l.assigned_at)) / 60 AS first_action_minutes,
            COALESCE(att.total, 0) AS att_total, COALESCE(att.connected, 0) AS att_connected,
            EXTRACT(EPOCH FROM (NOW() - GREATEST(COALESCE(l.assigned_at, l.created_at), COALESCE(la.mx_attempt, l.created_at),
                    CASE WHEN $2::boolean THEN COALESCE(la.mx_note, l.created_at) ELSE l.created_at END, COALESCE(l.recycled_at, l.created_at)))) / 86400 AS idle_days,
            COALESCE(l.status_changed_at, l.updated_at, l.created_at) >= NOW() - ($1::int * INTERVAL '1 day') AS status_recent,
            COALESCE(l.department_id, (SELECT d.id FROM departments d WHERE lower(trim(d.name)) = lower(trim(l.service_type)) LIMIT 1)) AS resolved_department_id
       FROM leads l
       LEFT JOIN users u ON u.id = l.assigned_to
       LEFT JOIN LATERAL (
         SELECT MIN(t) AS first_action_at FROM (
           SELECT MIN(n.created_at) AS t FROM lead_notes n WHERE n.lead_id = l.id AND n.commented_by = l.assigned_to AND n.created_at > l.assigned_at
           UNION ALL
           SELECT MIN(a.attempt_time) FROM recycle_attempts a WHERE a.lead_id = l.id AND a.actor_id = l.assigned_to AND a.attempt_time > l.assigned_at
         ) z) fa ON true
       LEFT JOIN LATERAL (
         SELECT COUNT(*) AS total, COUNT(*) FILTER (WHERE a.outcome = 'connected') AS connected
           FROM recycle_attempts a WHERE a.lead_id = l.id AND a.attempt_time >= NOW() - ($1::int * INTERVAL '1 day')) att ON true
       LEFT JOIN LATERAL (
         SELECT (SELECT MAX(a.attempt_time) FROM recycle_attempts a WHERE a.lead_id = l.id) AS mx_attempt,
                (SELECT MAX(n.created_at) FROM lead_notes n WHERE n.lead_id = l.id) AS mx_note) la ON true
      WHERE l.assigned_to IS NOT NULL`, [days, flag]);
  const leads = (await resolveDepartments(lr.rows)).filter((r) => inScope(acc, r.resolved_department_id));
  const byId = new Map(leads.map((r) => [r.id, r]));

  const keyOf = (r) => (group === 'consultant' ? r.consultant_name || '(unassigned)'
    : group === 'team' ? deptName[r.resolved_department_id] || '(no team)'
      : group === 'service' ? r.service_type || '(none)' : r.source || '(unknown)');
  const rows = new Map();
  const get = (k) => {
    if (!rows.has(k)) {
      rows.set(k, { key: k, leads_in_period: 0, _age: 0, _fa: 0, _fa_n: 0, _fa_ok: 0, attempts: 0, connected: 0, warm_cold: 0, _idle: 0,
        stagnant: 0, dead_total: 0, dead_by_reason: {}, recycled: 0, cycle2_leads: 0, cycle2_converted: 0, sales: 0, unresolved_exceptions: 0 });
    }
    return rows.get(k);
  };
  for (const r of leads) {
    const g = get(keyOf(r));
    const isConv = r.suppress_reason === 'converted' || converted.includes(r.status);
    if (r.in_period) {
      g.leads_in_period += 1; g._age += Number(r.age_days) || 0;
      if (r.first_action_minutes !== null && r.first_action_minutes !== undefined) {
        const fam = Number(r.first_action_minutes); g._fa += fam; g._fa_n += 1;
        if (fam <= ruleFor(ctx.rules, r.resolved_department_id, 'first_action_minutes').value) g._fa_ok += 1;
      }
    }
    g.attempts += Number(r.att_total) || 0; g.connected += Number(r.att_connected) || 0;
    if (['Warm', 'Cold'].includes(r.status)) {
      const idle = Number(r.idle_days) || 0; g.warm_cold += 1; g._idle += idle;
      if (idle >= ruleFor(ctx.rules, r.resolved_department_id, r.status === 'Warm' ? 'warm_reminder' : 'cold_reminder').value) g.stagnant += 1;
    }
    if (Number(r.cycle_no) >= 2) { g.cycle2_leads += 1; if (isConv) g.cycle2_converted += 1; }
    if (isConv && r.status_recent) g.sales += 1;
  }
  // Dead reason distribution (from the append-only Dead log) + recycled leads in the period
  const dl = await pool.query(
    `SELECT d.lead_id, d.dead_reason, u.name AS actor_name FROM recycle_dead_log d LEFT JOIN users u ON u.id = d.actor_id
      WHERE d.created_at >= NOW() - ($1::int * INTERVAL '1 day')`, [days]);
  for (const d of dl.rows) {
    const r = byId.get(d.lead_id); if (!r) continue;
    const g = get(group === 'consultant' && d.actor_name ? d.actor_name : keyOf(r));
    g.dead_total += 1; g.dead_by_reason[d.dead_reason] = (g.dead_by_reason[d.dead_reason] || 0) + 1;
  }
  const ev = await pool.query(
    `SELECT e.lead_id, n.name AS to_name FROM lead_events e LEFT JOIN users n ON n.id = e.to_owner
      WHERE e.event_type = 'recycled' AND e.occurred_at_utc >= NOW() - ($1::int * INTERVAL '1 day')`, [days]);
  for (const e of ev.rows) {
    const r = byId.get(e.lead_id); if (!r) continue;
    get(group === 'consultant' && e.to_name ? e.to_name : keyOf(r)).recycled += 1;
  }
  // unresolved exceptions (live rules)
  const cand = await base.getCandidates(null, ctx.rules);
  for (const r of cand) {
    if (!inScope(acc, r.resolved_department_id)) continue;
    if (classify(r, ctx).state === 'exception') get(keyOf({ ...r, consultant_name: r.consultant_name })).unresolved_exceptions += 1;
  }
  const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : null);
  const out = [...rows.values()].map((g) => ({
    key: g.key, leads_in_period: g.leads_in_period,
    avg_lead_age_days: g.leads_in_period ? Math.round((g._age / g.leads_in_period) * 10) / 10 : null,
    first_action_avg_min: g._fa_n ? Math.round((g._fa / g._fa_n) * 10) / 10 : null,
    first_action_within_sla_pct: pct(g._fa_ok, g._fa_n),
    attempts: g.attempts, connected: g.connected, connected_rate_pct: pct(g.connected, g.attempts),
    warm_cold: g.warm_cold, warm_cold_avg_idle_days: g.warm_cold ? Math.round((g._idle / g.warm_cold) * 10) / 10 : null, stagnant: g.stagnant,
    dead_total: g.dead_total, dead_by_reason: g.dead_by_reason, recycled: g.recycled,
    cycle2_leads: g.cycle2_leads, cycle2_converted: g.cycle2_converted, cycle2_conversion_pct: pct(g.cycle2_converted, g.cycle2_leads),
    sales: g.sales, unresolved_exceptions: g.unresolved_exceptions,
  })).sort((a, b) => String(a.key).localeCompare(String(b.key)));
  return { group, period_days: days, converted_statuses: converted, rows: out };
};

// ───────────────────────── CSV (downloads are logged by the controller) ─────────────────────────
const csvCell = (v) => { const s = v === null || v === undefined ? '' : String(v); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
const toCsv = (header, rows) => [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n');
const reportCsv = (rep) => {
  const reasons = Object.keys(DEAD_REASONS);
  const header = [rep.group, 'leads_in_period', 'avg_lead_age_days', 'first_action_avg_min', 'first_action_within_sla_%', 'attempts', 'connected', 'connected_rate_%',
    'warm_cold_leads', 'warm_cold_avg_idle_days', 'stagnant', 'dead_total', ...reasons.map((r) => `dead_${r}`), 'recycled', 'cycle2_leads', 'cycle2_converted', 'cycle2_conversion_%', 'sales', 'unresolved_exceptions'];
  return toCsv(header, rep.rows.map((g) => [g.key, g.leads_in_period, g.avg_lead_age_days, g.first_action_avg_min, g.first_action_within_sla_pct, g.attempts, g.connected,
    g.connected_rate_pct, g.warm_cold, g.warm_cold_avg_idle_days, g.stagnant, g.dead_total, ...reasons.map((r) => g.dead_by_reason[r] || 0), g.recycled,
    g.cycle2_leads, g.cycle2_converted, g.cycle2_conversion_pct, g.sales, g.unresolved_exceptions]));
};
const timelineCsv = (t) => toCsv(['when_IST', 'cycle', 'type', 'event', 'detail', 'by'], t.events.map((e) => [
  new Date(e.at).toLocaleString('en-GB', { timeZone: 'Asia/Kolkata' }), e.cycle, e.type, e.title, e.detail, e.actor]));

// manager-scoped analytics (consultants of the manager's teams only)
const getAnalyticsScoped = async (acc) => {
  const a = await base.getAnalytics();
  if (acc.all) return a;
  const st = await pool.query(`SELECT DISTINCT staff_id FROM department_staff WHERE department_id = ANY($1::int[])`, [acc.departments]);
  const ids = new Set(st.rows.map((x) => Number(x.staff_id)));
  return { ...a, consultants: a.consultants.filter((c) => ids.has(Number(c.id))) };
};

// ───────────────────────── Section 11 notifications (scheduled run) ─────────────────────────
const HIGH_RISK = /max cycles|no other eligible|contact not permitted|invalid contact|same number|restriction/i;
const ymd = (d = new Date()) => Number(new Date(d).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }).replace(/-/g, ''));

const emitNotifications = async (ctx, candidates, out) => {
  const counts = { followup_overdue: 0, high_risk_exceptions: 0, stalled_queue: 0, premature_dead: 0, daily_summary: 0 };
  const today = todayIST();
  const dayKey = ymd();
  const once = async (leadId, cycle, kind, uid) => !!(await base.recordReminder(leadId, cycle, kind, uid || null, 'in_system'));

  // Consultant: overdue follow-up (once per lead per due date)
  const act = await activeLeads(ctx);
  for (const r of act.filter((x) => x.followup_date && x.followup_date < today).slice(0, 500)) {
    const owner = (await pool.query(`SELECT assigned_to, COALESCE(cycle_no,1) AS c FROM leads WHERE id = $1`, [r.id])).rows[0];
    if (!owner) continue;
    if (await once(r.id, Number(String(r.followup_date).replace(/-/g, '')), 'followup_overdue', owner.assigned_to)) {
      await base.notify(owner.assigned_to, r.id, 'followup_overdue', `Overdue follow-up: "${r.lead_name}" was due on ${r.followup_date}. Please contact the customer and log the attempt.`);
      counts.followup_overdue += 1;
    }
  }
  // Manager: high-risk exceptions (once per lead per cycle)
  for (const r of candidates) {
    const c = classify(r, ctx);
    if (!((c.state === 'exception' && HIGH_RISK.test(c.reason)) || r.blocked_reason)) continue;
    if (!(await once(r.id, Number(r.cycle_no), 'hr_exception', null))) continue;
    for (const uid of await recipientsForDept(r.resolved_department_id)) {
      await base.notify(uid, r.id, 'hr_exception', `High-risk exception: "${r.lead_name}" — ${r.blocked_reason || c.reason}`);
    }
    counts.high_risk_exceptions += 1;
  }
  // Manager: stalled queue (eligible for a long time and still not assigned) — once a day per team
  const stallH = Number(process.env.RECYCLE_STALL_HOURS) || 48;
  const st = await pool.query(
    `SELECT department_id, COUNT(*)::int AS c FROM recycle_queue
      WHERE state = 'eligible' AND eligible_at IS NOT NULL AND eligible_at < NOW() - ($1::int * INTERVAL '1 hour') GROUP BY department_id`, [stallH]);
  for (const s of st.rows) {
    if (!(await once(0, dayKey, `stalled_${s.department_id || 0}`, null))) continue;
    const msg = `Stalled queue: ${s.c} lead(s) have been eligible for more than ${stallH} hours and are still unassigned.`;
    for (const uid of new Set([...(await recipientsForDept(s.department_id)), ...(await base.getAdminIds().catch(() => []))])) await base.notify(uid, null, 'stalled_queue', msg);
    counts.stalled_queue += 1;
  }
  // Manager: repeated premature Dead flags (pattern only, once a day per consultant)
  const an = await base.getAnalytics();
  for (const c of an.consultants.filter((x) => x.early_dead >= an.thresholds.flagEarlyDeadMin)) {
    if (!(await once(0, dayKey, `pd_${c.id}`, c.id))) continue;
    const depts = (await pool.query(`SELECT department_id FROM department_staff WHERE staff_id = $1`, [c.id])).rows.map((x) => x.department_id);
    const to = new Set();
    for (const d of depts) for (const uid of await recipientsForDept(d)) to.add(uid);
    if (!to.size) for (const uid of await base.getAdminIds().catch(() => [])) to.add(uid);
    for (const uid of to) await base.notify(uid, null, 'premature_dead', `Pattern for review: ${c.name} has ${c.early_dead} leads marked Dead within ${an.thresholds.flagEarlyDeadDays} day(s) of assignment. This is a pattern only, not a conclusion.`);
    counts.premature_dead += 1;
  }
  // Director/Admin: daily recycle summary (once per IST day)
  if (await once(0, dayKey, 'daily_summary', null)) {
    const rc = (await pool.query(`SELECT COUNT(*)::int AS c FROM lead_events WHERE event_type = 'recycled' AND occurred_at_utc >= (date_trunc('day', NOW() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata')`)).rows[0].c;
    const er = (await pool.query(`SELECT COUNT(*)::int AS c FROM recycle_errors WHERE created_at > NOW() - INTERVAL '24 hours'`)).rows[0].c;
    const dec = candidates.map((r) => classify(r, ctx).state);
    const msg = `Daily recycle summary: ${rc} recycled today, ${dec.filter((s) => s === 'eligible').length} waiting for automatic reassignment, ${dec.filter((s) => s === 'exception').length} exceptions, ${er} error(s) in the last 24h.`;
    for (const uid of await base.getAdminIds().catch(() => [])) await base.notify(uid, null, 'daily_summary', msg);
    counts.daily_summary += 1;
  }
  Object.assign(out, { notif_followup_overdue: counts.followup_overdue, notif_high_risk: counts.high_risk_exceptions, notif_stalled: counts.stalled_queue, notif_premature_dead: counts.premature_dead, notif_daily_summary: counts.daily_summary });
  return counts;
};

// Rule changes → every Admin except the person who made the change
const notifyRuleChange = async (actor, text) => {
  for (const uid of await base.getAdminIds().catch(() => [])) {
    if (Number(uid) !== Number(actor?.id)) await base.notify(uid, null, 'rule_change', text);
  }
};

// Customer communications must follow consent / opt-out: other modules can check a number here
const checkContact = async (contact) => {
  await base.ensureColumns();
  const digits = String(contact || '').replace(/\D/g, '');
  if (digits.length < 7) return { allowed: false, reason: 'Invalid contact number' };
  const key = crypto.createHash('md5').update(digits.slice(-10)).digest('hex');
  const r = await pool.query(
    `SELECT suppression_type, lead_id FROM suppression_registry
      WHERE normalized_contact_key = $1 AND authorized_override = false AND (expiry_if_valid IS NULL OR expiry_if_valid > NOW())
      ORDER BY registry_id DESC LIMIT 1`, [key]);
  if (r.rows[0]) return { allowed: false, reason: `Contact restriction: ${base.SUPPRESS_REASONS[r.rows[0].suppression_type] || r.rows[0].suppression_type}` };
  return { allowed: true, reason: null };
};

module.exports = {
  getAccess, inScope, getLeadDept, getManagers, recipientsForDept, setManager, setEligibility,
  getBusinessHours, saveBusinessHours, isBusinessNow, addBusinessMinutes,
  getDeadPreview, submitDead, deadSubmissions, allowAutoFrom,
  getControl, getControlList, getReport, reportCsv, timelineCsv, getAnalyticsScoped,
  emitNotifications, notifyRuleChange, checkContact, GROUPS, CHANNELS, OUTCOMES,
};