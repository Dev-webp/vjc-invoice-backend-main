// NEW FILE (v8) — Lead Recycling controller incl. Sections 10/11 (role-scoped access, Dead form, Lead Control, Reports, notifications).
// Calls NO existing code and NO WhatsApp: all alerts are in-system notifications.
const recycleModel = require('../models/recycle.model');
const ext = require('../models/recycle.ext.model');
const relCtl = require('../models/recycle.release');

const parseId = (v) => { const n = Number(v); return Number.isSafeInteger(n) && n > 0 ? n : null; };
const deny = (res, code, message) => res.status(code).json({ success: false, message });
const fail = (res, tag, err, message) => { console.error(`[RECYCLE] ${tag}:`, err); return res.status(500).json({ success: false, message }); };
const getNote = (req, res) => {
  const note = String(req.body?.note || '').trim();
  if (note.length < 3) { deny(res, 400, 'A reason / note is mandatory for this action (min 3 characters)'); return null; }
  return note;
};
const logAudit = async (leadId, action, req, note, details) => {
  try { await recycleModel.audit(leadId, action, req.user, note, details); }
  catch (e) { console.error('[RECYCLE] audit log failed:', e.message); }
};
const clampDays = (v) => Math.max(1, Math.min(365, Number(v) || 30));

// ── Access (Section 11): consultant = own leads · manager = their teams · MIS = read-only · Admin = all ──
const accessOf = (req) => ext.getAccess(req.user);
const needView = async (req, res) => {
  const a = await accessOf(req);
  if (a.level === 'consultant') { deny(res, 403, 'Not allowed'); return null; }
  return a;
};
const needAdmin = async (req, res) => {
  const a = await accessOf(req);
  if (a.level !== 'admin') { deny(res, 403, 'Chairman only'); return null; }
  return a;
};
const needLead = async (req, res, leadId, { act = false } = {}) => {
  const a = await accessOf(req);
  if (a.level === 'consultant') { deny(res, 403, 'Not allowed'); return null; }
  if (act && a.level === 'mis') { deny(res, 403, 'Read-only access'); return null; }
  if (a.level === 'manager') {
    const d = await ext.getLeadDept(leadId);
    if (!d.exists) { deny(res, 404, 'Lead not found'); return null; }
    if (!ext.inScope(a, d.dept)) { deny(res, 403, 'This lead is not in your team'); return null; }
  }
  return a;
};

// Recycling = ONE controlled, transactional event. Recipient is ALWAYS chosen by the per-team round-robin cursor.
const recycleOne = async (row, ctx, routing, actor, bh = null) => {
  const deptId = row.resolved_department_id || null;
  if (!deptId) return { ok: false, reason: 'no department linked to this lead' };
  const maxCycles = recycleModel.ruleFor(ctx.rules, deptId, 'max_cycles').value;
  const cap = recycleModel.ruleFor(ctx.rules, deptId, 'consultant_capacity');
  const cooldown = recycleModel.ruleFor(ctx.rules, deptId, 'cooldown_hours');
  const firstAction = recycleModel.ruleFor(ctx.rules, deptId, 'first_action_minutes');
  const hours = bh || (await ext.getBusinessHours());
  const slaDeadlineAt = hours.enabled ? ext.addBusinessMinutes(new Date(), firstAction.value, hours).toISOString() : null;   // "30 business minutes"
  const res = await recycleModel.recycleLeadTx(row.id, {
    deptId, maxCycles, coolingHours: cooldown.value, firstActionMinutes: firstAction.value, slaDeadlineAt, fromCycle: Number(row.cycle_no),
    capacity: cap.enabled ? cap.value : null, routing, actorId: actor?.id || null,
  });
  if (res.ok && !res.duplicate) {
    await recycleModel.notify(res.staffId, row.id, 'recycled_to_you',
      `Assigned Lead: "${row.lead_name}" has been assigned to you. Open "Brief" in My Leads for the customer details. First contact is due within ${firstAction.value} minutes.`).catch(() => {});
  }
  return res;
};

const BLOCKED_TEXT = 'No other eligible consultant in this team/service - Admin notified, lead stays in the pending queue';

const notifyAdmins = async (row, ctx, dry) => {
  const t = recycleModel.ruleFor(ctx.rules, null, 'notify_admin_no_consultant');
  if (!t.enabled || dry) return 0;
  const first = await recycleModel.recordReminder(row.id, row.cycle_no, 'admin_no_consultant', null, 'in_system');
  if (!first) return 0;
  let sent = 0;
  const admins = await recycleModel.getAdminIds().catch(() => []);
  for (const adminId of admins) {
    await recycleModel.notify(adminId, row.id, 'admin_no_consultant',
      `Recycle blocked for "${row.lead_name}": no other eligible consultant is available in its team/service. Please review.`).catch(() => {});
    sent += 1;
  }
  return sent;
};

const alertFailure = async (kind, row, message) => {
  const admins = await recycleModel.getAdminIds().catch(() => []);
  for (const adminId of admins) await recycleModel.notifyOnce(adminId, row ? row.id : null, kind, message).catch(() => {});
};

// GET /api/recycle/run?secret=XXX[&dry=1]   <- external cron (same style as /api/cron/sla-check)
const run = async (req, res) => {
  if (process.env.CRON_SECRET && req.query.secret !== process.env.CRON_SECRET) return deny(res, 401, 'Unauthorized');
    // Section 13: release control. OFF = rollback switch (nothing runs). DRY-RUN = evaluates only, assigns nothing. LIVE = real recycling.
  const rel = await relCtl.getRelease().catch(() => ({ mode: 'dry_run', pilot_departments: [] }));
  if (rel.mode === 'off') return res.json({ success: true, paused: true, message: 'Recycling is switched OFF (rollback switch). Nothing was changed.' });
  const dry = req.query.dry === '1' || rel.mode !== 'live';
  const out = {
    dry, checked: 0, queued: 0, eligible: 0, hold: 0, cooling: 0, exception: 0,
    recycled: 0, no_consultant: 0, deferred_outside_hours: 0, skipped: 0, errors: 0, reminders_due: 0, reminders_sent: 0,
  };
  let runId = null;
  try {
    runId = await recycleModel.startRun(dry);
    const ctx = await recycleModel.getContext();
    const bh = await ext.getBusinessHours();
    const inHours = ext.isBusinessNow(bh);                              // recycling follows Admin business hours (OFF = 24x7)
    const rows = await recycleModel.getCandidates(null, ctx.rules);
    out.checked = rows.length;
    if (!dry) out.queued = await recycleModel.evaluateAll(ctx);
    let done = 0;
    const recycledIds = new Set();
    for (const row of rows) {
      const c = recycleModel.classify(row, ctx);
      if (c.state === 'hold') out.hold += 1;
      else if (c.state === 'cooling') out.cooling += 1;
      else if (c.state === 'exception') out.exception += 1;
      else if (c.state === 'eligible') {
        out.eligible += 1;
                if (dry || done >= ctx.cfg.batch) continue;
        if (!relCtl.inPilot(rel, row.resolved_department_id)) { out.outside_pilot = (out.outside_pilot || 0) + 1; continue; }
        if (!inHours) { out.deferred_outside_hours += 1; continue; }
        try {
          const r = await recycleOne(row, ctx, 'auto_cron', null, bh);
          if (r.ok) { out.recycled += 1; done += 1; recycledIds.add(row.id); }
          else if (r.noConsultant) {
            out.no_consultant += 1;
            await recycleModel.markBlocked(row.id, row.cycle_no, BLOCKED_TEXT);
            await notifyAdmins(row, ctx, dry);
          } else out.skipped += 1;
        } catch (e) {
          console.error(`[RECYCLE] lead ${row.id}:`, e);
          out.errors += 1;
          await recycleModel.recordError(row.id, row.cycle_no, 'recycle', e.message).catch(() => {});
          await alertFailure('recycle_failed', row, `Recycling failed for "${row.lead_name}" after retries: ${e.message}`);
        }
      }
    }
    for (const row of rows) {
      if (recycledIds.has(row.id)) continue;
      const kind = recycleModel.reminderDue(row, ctx);
      if (!kind) continue;
      out.reminders_due += 1;
      if (dry) continue;
      try {
        const rec = await recycleModel.recordReminder(row.id, row.cycle_no, kind, row.assigned_to, 'in_system');
        if (rec) {
          const days = Math.floor(Number(row.idle_days) || 0);
          await recycleModel.notify(row.assigned_to, row.id, kind,
            `Follow-up warning: no meaningful activity on "${row.lead_name}" for ${days} days. Please contact the customer and log the attempt.`);
          out.reminders_sent += 1;
        }
      } catch (e) { console.error(`[RECYCLE] reminder lead ${row.id}:`, e); out.errors += 1; }
    }
    if (!dry) {
      try { await ext.emitNotifications(ctx, rows.filter((r) => !recycledIds.has(r.id)), out); }
      catch (e) { console.error('[RECYCLE] notifications:', e); out.errors += 1; await recycleModel.recordError(null, null, 'notify', e.message).catch(() => {}); }
    }
    console.log('[RECYCLE] run:', out);
    if (runId) await recycleModel.finishRun(runId, out, null).catch(() => {});
    res.json({ success: true, ...out });
  } catch (err) {
    console.error('[RECYCLE] fatal:', err);
    await recycleModel.recordError(null, null, 'run', err.message).catch(() => {});
    if (runId) await recycleModel.finishRun(runId, out, err.message).catch(() => {});
    await alertFailure('run_failed', null, `Recycling run failed: ${err.message}`);
    res.status(500).json({ success: false, message: 'Recycle run failed' });
  }
};

// GET /api/recycle/me — what the logged-in user may see (used by the screens)
const me = async (req, res) => {
  try {
    const a = await accessOf(req);
    res.json({ success: true, level: a.level, departments: a.departments, user_id: req.user.id });
  } catch (err) { fail(res, 'me', err, 'Failed to load access'); }
};

// GET /api/recycle/queue — scoped: Admin/MIS all, manager = own teams
const queue = async (req, res) => {
  const a = await needView(req, res); if (!a) return;
  try {
    const ctx = await recycleModel.getContext();
    const rows = (await recycleModel.getCandidates(null, ctx.rules)).filter((r) => ext.inScope(a, r.resolved_department_id));
    const items = rows.map((r) => recycleModel.decorate(r, ctx)).filter((r) => r.state !== 'not_due');
    const { departments } = await recycleModel.getRulesPayload();
    res.json({ success: true, config: ctx.cfg, departments: a.all ? departments : departments.filter((d) => a.departments.includes(Number(d.id))), items });
  } catch (err) { fail(res, 'queue', err, 'Failed to load queue'); }
};

const suppressed = async (req, res) => {
  const a = await needView(req, res); if (!a) return;
  try {
    const ctx = await recycleModel.getContext();
    let rows = await recycleModel.getSuppressed();
    if (!a.all) rows = (await recycleModel.resolveDepartments(rows)).filter((r) => ext.inScope(a, r.resolved_department_id));
    res.json({ success: true, reasons: recycleModel.SUPPRESS_REASONS, items: rows.map((r) => recycleModel.decorate(r, ctx)) });
  } catch (err) { fail(res, 'suppressed', err, 'Failed to load suppressed leads'); }
};

const lifecycle = async (req, res) => {
  try {
    const id = parseId(req.params.id);
    if (!id) return deny(res, 400, 'Invalid lead ID');
    if (!(await needLead(req, res, id))) return;
    const row = await recycleModel.getLeadLifecycleRow(id);
    if (!row) return deny(res, 404, 'Lead not found');
    const ctx = await recycleModel.getContext();
    res.json({ success: true, lifecycle: recycleModel.decorate(row, ctx) });
  } catch (err) { fail(res, 'lifecycle', err, 'Failed to load lifecycle'); }
};

// Admin: CRM Rules (Admin + MIS can view; only the chairman changes)
const getRules = async (req, res) => {
  const a = await needView(req, res); if (!a) return;
  if (a.level === 'manager') return deny(res, 403, 'Not allowed');
  try { res.json({ success: true, ...(await recycleModel.getRulesPayload()) }); }
  catch (err) { fail(res, 'getRules', err, 'Failed to load rules'); }
};

const depLabel = async (dep) => {
  if (!dep) return 'all teams';
  const { departments } = await recycleModel.getRulesPayload();
  return (departments.find((d) => Number(d.id) === Number(dep)) || {}).name || `team #${dep}`;
};
const actorName = (req) => req.user?.name || `user #${req.user?.id}`;

const saveRule = async (req, res) => {
  if (!(await needAdmin(req, res))) return;
  try {
    const { department_id, trigger_key, enabled, value } = req.body || {};
    const dep = department_id === null || department_id === undefined || department_id === '' ? null : parseId(department_id);
    if (department_id && !dep) return deny(res, 400, 'Invalid department');
    const r = await recycleModel.saveRule(dep, trigger_key, enabled, value, req.user.id);
    if (!r) return deny(res, 400, 'Invalid trigger');
    const msg = `Rule changed by ${actorName(req)}: ${trigger_key} for ${await depLabel(r.department_id)} → ${r.enabled ? 'ON' : 'OFF'}, value ${r.value} (version ${r.version}).`;
    await logAudit(0, 'rule_change', req, msg, r);
    await ext.notifyRuleChange(req.user, msg);
    res.json({ success: true, rule: r });
  } catch (err) { fail(res, 'saveRule', err, 'Failed to save rule'); }
};

const resetRule = async (req, res) => {
  if (!(await needAdmin(req, res))) return;
  try {
    const { department_id, trigger_key } = req.body || {};
    const dep = department_id === null || department_id === undefined || department_id === '' ? null : parseId(department_id);
    await recycleModel.resetRule(dep, trigger_key);
    const msg = `Rule reset by ${actorName(req)}: ${trigger_key} for ${await depLabel(dep)} is back to the inherited / default value.`;
    await logAudit(0, 'rule_reset', req, msg, { department_id: dep, trigger_key });
    await ext.notifyRuleChange(req.user, msg);
    res.json({ success: true });
  } catch (err) { fail(res, 'resetRule', err, 'Failed to reset rule'); }
};

// PUT /api/recycle/settings/business-hours { enabled, days:[0-6], start:'HH:MM', end:'HH:MM' } (chairman)
const saveBusinessHours = async (req, res) => {
  if (!(await needAdmin(req, res))) return;
  try {
    const r = await ext.saveBusinessHours(req.body || {}, req.user.id);
    if (r.error) return deny(res, 400, r.error);
    const msg = `Business hours changed by ${actorName(req)}: ${r.value.enabled ? `ON ${r.value.start}-${r.value.end}, days ${r.value.days.join(',')}` : 'OFF (24x7)'}.`;
    await logAudit(0, 'rule_change', req, msg, r.value);
    await ext.notifyRuleChange(req.user, msg);
    res.json({ success: true, business_hours: r.value });
  } catch (err) { fail(res, 'saveBusinessHours', err, 'Failed to save business hours'); }
};

// PUT /api/recycle/eligibility { department_id, user_id, eligible } (chairman) — staff eligibility per team
const saveEligibility = async (req, res) => {
  if (!(await needAdmin(req, res))) return;
  try {
    const dep = parseId(req.body?.department_id); const uid = parseId(req.body?.user_id);
    if (!dep || !uid) return deny(res, 400, 'Invalid team / consultant');
    const r = await ext.setEligibility(dep, uid, !!req.body?.eligible, req.user.id);
    if (r.error) return deny(res, 400, r.error);
    const msg = `Staff eligibility changed by ${actorName(req)}: user #${uid} in ${await depLabel(dep)} ${req.body.eligible ? 'can' : 'can no longer'} receive recycled leads.`;
    await logAudit(0, 'rule_change', req, msg, { department_id: dep, user_id: uid, eligible: !!req.body.eligible });
    await ext.notifyRuleChange(req.user, msg);
    res.json({ success: true });
  } catch (err) { fail(res, 'saveEligibility', err, 'Failed to save eligibility'); }
};

// PUT /api/recycle/managers { user_id, department_id, on } (chairman) — who manages which team
const saveManager = async (req, res) => {
  if (!(await needAdmin(req, res))) return;
  try {
    const dep = parseId(req.body?.department_id); const uid = parseId(req.body?.user_id);
    if (!dep || !uid) return deny(res, 400, 'Invalid team / user');
    const r = await ext.setManager(uid, dep, !!req.body?.on, req.user.id);
    if (r.error) return deny(res, 400, r.error);
    const msg = `Team manager changed by ${actorName(req)}: user #${uid} ${req.body.on ? 'is now' : 'is no longer'} a manager of ${await depLabel(dep)}.`;
    await logAudit(0, 'rule_change', req, msg, { department_id: dep, user_id: uid, on: !!req.body.on });
    await ext.notifyRuleChange(req.user, msg);
    res.json({ success: true });
  } catch (err) { fail(res, 'saveManager', err, 'Failed to save manager'); }
};

// ── lead-level actions: Admin, or a manager for leads of their own teams (reason mandatory, actor logged) ──
const setHold = async (req, res) => {
  try {
    const id = parseId(req.params.id);
    if (!id) return deny(res, 400, 'Invalid lead ID');
    if (!(await needLead(req, res, id, { act: true }))) return;
    const note = getNote(req, res); if (!note) return;
    const { days, until, evidence_ref } = req.body || {};
    if (until && !/^\d{4}-\d{2}-\d{2}$/.test(until)) return deny(res, 400, 'Date must be YYYY-MM-DD');
    const r = await recycleModel.setHold(id, { days, until, note, actorId: req.user.id, evidenceRef: evidence_ref });
    if (!r) return deny(res, 404, 'Lead not found or not Warm/Cold/Dead');
    await logAudit(id, r.hold_until ? 'hold' : 'hold_release', req, note, { days: days || null, until: until || null });
    res.json({ success: true, ...r });
  } catch (err) { fail(res, 'hold', err, 'Failed to set hold'); }
};

const deadReason = async (req, res) => {
  try {
    const id = parseId(req.params.id);
    if (!id) return deny(res, 400, 'Invalid lead ID');
    if (!(await needLead(req, res, id, { act: true }))) return;
    const { reason, outcome, date, duplicate_of } = req.body || {};
    if (!recycleModel.DEAD_REASONS[reason]) return deny(res, 400, 'Invalid reason');
    const note = getNote(req, res); if (!note) return;
    if (String(outcome || '').trim().length < 2) return deny(res, 400, 'Outcome is mandatory');
    if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) return deny(res, 400, 'Date must be YYYY-MM-DD');
    const ctx = await recycleModel.getContext();
    const r = await recycleModel.setDeadReason(id, {
      reason, outcome: String(outcome).trim(), notes: note, date, duplicateOf: duplicate_of, actorId: req.user.id, allowAuto: ext.allowAutoFrom(ctx.rules),
    });
    if (r.error) return deny(res, 400, r.error);
    await logAudit(id, 'dead_reason', req, note, { reason, outcome, date: date || null, duplicate_of: duplicate_of || null, suppressed: r.row.suppress_reason || null });
    try { await recycleModel.evaluateOne(id); } catch (e) { console.error('[RECYCLE] evaluate on Dead submission failed:', e.message); }
    res.json({ success: true, ...r.row });
  } catch (err) { fail(res, 'deadReason', err, 'Failed to set dead reason'); }
};

const setDepartment = async (req, res) => {
  try {
    const id = parseId(req.params.id);
    const dep = parseId(req.body?.department_id);
    if (!id || !dep) return deny(res, 400, 'Invalid lead / department');
    const a = await needLead(req, res, id, { act: true }); if (!a) return;
    if (a.level === 'manager' && !a.departments.includes(dep)) return deny(res, 403, 'You can only assign leads to your own teams');
    const note = getNote(req, res); if (!note) return;
    const r = await recycleModel.setDepartment(id, dep);
    if (!r) return deny(res, 409, 'Lead already has a department, or department not found');
    await logAudit(id, 'set_department', req, note, { department_id: dep });
    res.json({ success: true, ...r });
  } catch (err) { fail(res, 'setDepartment', err, 'Failed to set department'); }
};

const suppress = async (req, res) => {
  try {
    const id = parseId(req.params.id);
    if (!id) return deny(res, 400, 'Invalid lead ID');
    if (!(await needLead(req, res, id, { act: true }))) return;
    const { reason, duplicate_of, expiry_date } = req.body || {};
    if (!recycleModel.SUPPRESS_REASONS[reason]) return deny(res, 400, 'Invalid reason');
    if (expiry_date && !/^\d{4}-\d{2}-\d{2}$/.test(expiry_date)) return deny(res, 400, 'Expiry date must be YYYY-MM-DD');
    const note = getNote(req, res); if (!note) return;
    const r = await recycleModel.suppressLead(id, reason, note, req.user.id, duplicate_of, expiry_date);
    if (r.error) return deny(res, 400, r.error);
    await logAudit(id, 'suppress', req, note, { reason, duplicate_of: duplicate_of || null, expiry_date: expiry_date || null });
    res.json({ success: true, ...r.row });
  } catch (err) { fail(res, 'suppress', err, 'Failed to suppress lead'); }
};

// Releasing a contact restriction (documented re-consent / authorized correction) stays an Admin-only decision
const release = async (req, res) => {
  if (!(await needAdmin(req, res))) return;
  try {
    const id = parseId(req.params.id);
    if (!id) return deny(res, 400, 'Invalid lead ID');
    const note = getNote(req, res); if (!note) return;
    const r = await recycleModel.releaseSuppression(id);
    if (!r) return deny(res, 404, 'Lead not found or not suppressed');
    await logAudit(id, 'release_suppression', req, note, null);
    res.json({ success: true, id: r.id });
  } catch (err) { fail(res, 'release', err, 'Failed to release lead'); }
};

const recycleNow = async (req, res) => {
  try {
    const id = parseId(req.params.id);
    if (!id) return deny(res, 400, 'Invalid lead ID');
    if (!(await needLead(req, res, id, { act: true }))) return;
    const note = getNote(req, res); if (!note) return;
    const ctx = await recycleModel.getContext();
    const [row] = await recycleModel.getCandidates(id, ctx.rules);
    if (!row) return deny(res, 404, 'Lead not found, suppressed, or not Warm/Cold/Dead');
    const c = recycleModel.classify(row, ctx);
    if (c.state !== 'eligible') return deny(res, 400, `Not eligible: ${c.reason}`);
    const r = await recycleOne(row, ctx, 'admin_override', req.user);
    if (!r.ok) {
      if (r.noConsultant) await recycleModel.markBlocked(row.id, row.cycle_no, BLOCKED_TEXT);
      return deny(res, 409, r.reason);
    }
    await logAudit(id, 'recycle_now', req, note, { cycle_no: r.cycle_no, to_staff: r.staffId, from_staff: r.oldOwner });
    res.json({ success: true, cycle_no: r.cycle_no });
  } catch (err) { fail(res, 'recycleNow', err, 'Failed to recycle lead'); }
};

// ── Section 05: contact attempt log (consultants log on their OWN leads) ──
const logAttempt = async (req, res) => {
  try {
    const id = parseId(req.params.id);
    if (!id) return deny(res, 400, 'Invalid lead ID');
    const r = await recycleModel.createAttempt(id, req.user, req.body || {});
    if (r.error) return deny(res, 400, r.error);
    res.json({ success: true, attempt: r.row });
  } catch (err) { fail(res, 'logAttempt', err, 'Failed to log attempt'); }
};

// consultant: own lead · otherwise manager (own team) / Admin / MIS
const ownOrView = async (req, res, id) => {
  const lead = await recycleModel.getLeadOwner(id);
  if (!lead) { deny(res, 404, 'Lead not found'); return null; }
  if (Number(lead.assigned_to) === Number(req.user.id)) return lead;
  if (!(await needLead(req, res, id))) return null;
  return lead;
};
const attempts = async (req, res) => {
  try {
    const id = parseId(req.params.id);
    if (!id) return deny(res, 400, 'Invalid lead ID');
    const lead = await ownOrView(req, res, id); if (!lead) return;
        const acc = await accessOf(req);
    const viewer = { id: req.user.id, privileged: acc.level !== 'consultant' };
    res.json({ success: true, lead: { id: lead.id, lead_name: lead.lead_name }, ...(await recycleModel.listAttempts(id, viewer)) });
  } catch (err) { fail(res, 'attempts', err, 'Failed to load attempts'); }
};
const brief = async (req, res) => {
  try {
    const id = parseId(req.params.id);
    if (!id) return deny(res, 400, 'Invalid lead ID');
    if (!(await ownOrView(req, res, id))) return;
    const a = await accessOf(req);
    res.json({ success: true, brief: await recycleModel.getBrief(id, { id: req.user.id, privileged: a.level !== 'consultant' }) });
  } catch (err) { fail(res, 'brief', err, 'Failed to load lead brief'); }
};

const myLeads = async (req, res) => {
  try {
    res.json({ success: true, channels: recycleModel.CHANNELS, outcomes: recycleModel.OUTCOMES, items: await recycleModel.myLeads(req.user.id) });
  } catch (err) { fail(res, 'myLeads', err, 'Failed to load your leads'); }
};

// ── Section 10: consultant Dead form ──
const deadPreview = async (req, res) => {
  try {
    const id = parseId(req.params.id);
    if (!id) return deny(res, 400, 'Invalid lead ID');
    const r = await ext.getDeadPreview(id, req.user);
    if (r.error) return deny(res, 403, r.error);
    res.json({ success: true, ...r, reasons: recycleModel.DEAD_REASONS });
  } catch (err) { fail(res, 'deadPreview', err, 'Failed to load Dead form'); }
};
const markDead = async (req, res) => {
  try {
    const id = parseId(req.params.id);
    if (!id) return deny(res, 400, 'Invalid lead ID');
    const r = await ext.submitDead(id, req.user, { ...(req.body || {}), notes: req.body?.notes ?? req.body?.note });
    if (r.error) {
      // Section 11: consultant is told about a Dead-submission validation error (also kept as a notification)
      await recycleModel.notify(req.user.id, id, 'dead_validation_error', `Dead submission not accepted: ${r.error}`).catch(() => {});
      return deny(res, 400, r.error);
    }
    res.json({ success: true, ...r });
  } catch (err) { fail(res, 'markDead', err, 'Failed to submit Dead form'); }
};
const deadSubmissions = async (req, res) => {
  try { res.json({ success: true, items: await ext.deadSubmissions(req.user) }); }
  catch (err) { fail(res, 'deadSubmissions', err, 'Failed to load Dead submissions'); }
};

// ── Section 10: Director Lead Control (six cards) ──
const CARDS = ['active', 'overdue', 'stagnant', 'auto_recycle_pending', 'recycled_period', 'exceptions'];
const control = async (req, res) => {
  const a = await needView(req, res); if (!a) return;
  try { res.json({ success: true, ...(await ext.getControl(a, clampDays(req.query.days))) }); }
  catch (err) { fail(res, 'control', err, 'Failed to load Lead Control'); }
};
const controlList = async (req, res) => {
  const a = await needView(req, res); if (!a) return;
  try {
    if (!CARDS.includes(req.params.card)) return deny(res, 400, 'Unknown card');
    res.json({ success: true, items: await ext.getControlList(req.params.card, a, clampDays(req.query.days)) });
  } catch (err) { fail(res, 'controlList', err, 'Failed to load list'); }
};

// ── Section 11: reports (downloads are logged) ──
const report = async (req, res) => {
  const a = await needView(req, res); if (!a) return;
  try {
    const r = await ext.getReport(a, String(req.query.group || 'consultant'), clampDays(req.query.days));
    if (!r) return deny(res, 400, 'group must be consultant, team, service or source');
    res.json({ success: true, ...r });
  } catch (err) { fail(res, 'report', err, 'Failed to build report'); }
};
const reportExport = async (req, res) => {
  const a = await needView(req, res); if (!a) return;
  try {
    const group = String(req.query.group || 'consultant'); const days = clampDays(req.query.days);
    const r = await ext.getReport(a, group, days);
    if (!r) return deny(res, 400, 'group must be consultant, team, service or source');
    await logAudit(0, 'download_report', req, `Report CSV downloaded: by ${group}, last ${days} days`, { group, days, level: a.level });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="crm-report-${group}-${days}d.csv"`);
    res.send(`\uFEFF${ext.reportCsv(r)}`);
  } catch (err) { fail(res, 'reportExport', err, 'Failed to export report'); }
};

const timeline = async (req, res) => {
  try {
    const id = parseId(req.params.id);
    if (!id) return deny(res, 400, 'Invalid lead ID');
    if (!(await needLead(req, res, id))) return;
    const t = await recycleModel.getTimeline(id);
    if (!t) return deny(res, 404, 'Lead not found');
    res.json({ success: true, ...t });
  } catch (err) { fail(res, 'timeline', err, 'Failed to load timeline'); }
};
const timelineExport = async (req, res) => {
  try {
    const id = parseId(req.params.id);
    if (!id) return deny(res, 400, 'Invalid lead ID');
    if (!(await needLead(req, res, id))) return;
    const t = await recycleModel.getTimeline(id);
    if (!t) return deny(res, 404, 'Lead not found');
    await logAudit(id, 'download_timeline', req, 'Timeline CSV downloaded', null);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="lead-${id}-timeline.csv"`);
    res.send(`\uFEFF${ext.timelineCsv(t)}`);
  } catch (err) { fail(res, 'timelineExport', err, 'Failed to export timeline'); }
};

const leadEvents = async (req, res) => {
  try {
    const id = parseId(req.params.id);
    if (!id) return deny(res, 400, 'Invalid lead ID');
    if (!(await needLead(req, res, id))) return;
    res.json({ success: true, events: await recycleModel.getLeadEvents(id) });
  } catch (err) { fail(res, 'leadEvents', err, 'Failed to load events'); }
};
const correctEvent = async (req, res) => {
  if (!(await needAdmin(req, res))) return;
  try {
    const id = parseId(req.params.id);
    const target = parseId(req.body?.corrects_event_id);
    if (!id || !target) return deny(res, 400, 'Invalid lead / event');
    const note = getNote(req, res); if (!note) return;
    const r = await recycleModel.addCompensatingEvent(id, target, note, req.user);
    if (r.error) return deny(res, 400, r.error);
    res.json({ success: true, event_id: r.row.event_id });
  } catch (err) { fail(res, 'correctEvent', err, 'Failed to add correction'); }
};

const health = async (req, res) => {
  const a = await needView(req, res); if (!a) return;
  if (a.level === 'manager') return deny(res, 403, 'Not allowed');
  try { res.json({ success: true, ...(await recycleModel.getHealth()) }); }
  catch (err) { fail(res, 'health', err, 'Failed to load health'); }
};

const notifications = async (req, res) => {
  try { res.json({ success: true, ...(await recycleModel.listNotifications(req.user.id)) }); }
  catch (err) { fail(res, 'notifications', err, 'Failed to load notifications'); }
};
const readNotifications = async (req, res) => {
  try { await recycleModel.markNotificationsRead(req.user.id, req.body?.ids); res.json({ success: true }); }
  catch (err) { fail(res, 'readNotifications', err, 'Failed to update notifications'); }
};

const analytics = async (req, res) => {
  const a = await needView(req, res); if (!a) return;
  try { res.json({ success: true, ...(await ext.getAnalyticsScoped(a)) }); }
  catch (err) { fail(res, 'analytics', err, 'Failed to load analytics'); }
};

// GET /api/recycle/contact-allowed?contact=... — any module sending customer messages can check consent / opt-out first
// GET /api/recycle/uat — Section 12 acceptance self-check (READ-ONLY; Admin + MIS only)
const uat = async (req, res) => {
  try {
    const a = await accessOf(req);
    if (a.level !== 'admin' && a.level !== 'mis') return deny(res, 403, 'Not allowed');
    res.json({ success: true, ...(await require('../models/recycle.uat').runAll()) });
  } catch (err) { fail(res, 'uat', err, 'Failed to run acceptance tests'); }
};
// ── Section 13: release control (Admin edits; Admin / MIS view) ──
const releaseGet = async (req, res) => {
  const a = await needView(req, res); if (!a) return;
  if (a.level === 'manager') return deny(res, 403, 'Not allowed');
  try {
    const { departments } = await recycleModel.getRulesPayload();
    res.json({ success: true, ...(await relCtl.getRelease()), departments, can_edit: a.level === 'admin' });
  } catch (err) { fail(res, 'releaseGet', err, 'Failed to load release settings'); }
};
const releaseSave = async (req, res) => {
  if (!(await needAdmin(req, res))) return;
  try {
    const b = req.body || {};
    const note = String(b.note || '').trim();
    if (note.length < 3) return deny(res, 400, 'A reason is mandatory (min 3 characters)');
    const r = await relCtl.saveRelease(b, req.user.id);
    if (r.error) return deny(res, 400, r.error);
    const msg = `Recycling release mode changed by ${req.user?.name || `user #${req.user?.id}`}: ${r.value.mode.toUpperCase()}, ${r.value.pilot_departments.length ? `pilot teams: ${r.value.pilot_departments.join(', ')}` : 'all teams'}. Reason: ${note}`;
    await logAudit(0, 'release_change', req, msg, r.value);
    await ext.notifyRuleChange(req.user, msg);
    res.json({ success: true, ...r.value });
  } catch (err) { fail(res, 'releaseSave', err, 'Failed to save release settings'); }
};
const releasePreview = async (req, res) => {
  const a = await needView(req, res); if (!a) return;
  if (a.level === 'manager') return deny(res, 403, 'Not allowed');
  try { res.json({ success: true, ...(await relCtl.preview()) }); }
  catch (err) { fail(res, 'releasePreview', err, 'Failed to build the dry-run preview'); }
};
const releaseChecks = async (req, res) => {
  const a = await needView(req, res); if (!a) return;
  if (a.level === 'manager') return deny(res, 403, 'Not allowed');
  try { res.json({ success: true, ...(await relCtl.checks()) }); }
  catch (err) { fail(res, 'releaseChecks', err, 'Failed to run rollout checks'); }
};
const contactAllowed = async (req, res) => {
  try { res.json({ success: true, ...(await ext.checkContact(req.query.contact)) }); }
  catch (err) { fail(res, 'contactAllowed', err, 'Failed to check contact'); }
};

module.exports = {
  run, me, queue, suppressed, lifecycle, getRules, saveRule, resetRule, saveBusinessHours, saveEligibility, saveManager,
  setHold, deadReason, setDepartment, suppress, release, recycleNow,
  logAttempt, attempts, myLeads, brief, deadPreview, markDead, deadSubmissions,
  control, controlList, report, reportExport, timeline, timelineExport, leadEvents, correctEvent,
   health, analytics, notifications, readNotifications, contactAllowed, uat,
  releaseGet, releaseSave, releasePreview, releaseChecks,
};