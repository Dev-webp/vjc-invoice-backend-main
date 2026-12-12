const { getCheckedInHrmsEmails } = require('../utils/hrmsAttendance');
const departmentModel = require('../models/department.model');
const leadModel = require('../models/lead.model');
const { metaAssignmentOpen, canAutoAssign, isMetaLead } = require('../utils/metaAssignWindow');
const { sendAssignmentWhatsapp } = require('../services/whatsapp.service'); // NEW

// GET /api/departments
const getAll = async (req, res) => {
  try {
    await departmentModel.ensureTables();
    const departments = await departmentModel.getAllDepartments();
    res.json({ success: true, departments });
  } catch (err) {
    console.error('Get departments error:', err);
    res.status(500).json({ success: false, message: 'Failed to fetch departments' });
  }
};

// POST /api/departments/:id/staff  { staff_id }
const addStaff = async (req, res) => {
  try {
    const { staff_id } = req.body;
    if (!staff_id) {
      return res.status(400).json({ success: false, message: 'staff_id is required' });
    }
    await departmentModel.addStaffToDepartment(req.params.id, staff_id);
    res.json({ success: true });
  } catch (err) {
    console.error('Add staff to department error:', err);
    res.status(500).json({ success: false, message: 'Failed to add staff' });
  }
};

// DELETE /api/departments/:id/staff/:staffId
const removeStaff = async (req, res) => {
  try {
    await departmentModel.removeStaffFromDepartment(req.params.id, req.params.staffId);
    res.json({ success: true });
  } catch (err) {
    console.error('Remove staff from department error:', err);
    res.status(500).json({ success: false, message: 'Failed to remove staff' });
  }
};

// POST /api/departments/staff/online  { email }
// POST /api/departments/staff/offline { email }
const setOnlineStatus = (isOnline) => async (req, res) => {
  try {
    const email = req.user?.email || req.body.email;
    if (!email) return res.status(400).json({ success: false, message: 'email is required' });
    const updated = await departmentModel.setStaffOnlineByEmail(email, isOnline);

    // ▼▼▼ NEW — when an employee comes online, drain any pending leads
    // waiting for their department(s), oldest first, via round-robin ▼▼▼
    if (isOnline) {
      for (const row of updated) {
        if (!row.department_id) continue;
        let pendingLeads = await leadModel.getPendingLeadsForDepartment(row.department_id);
        for (const lead of pendingLeads) {
          if (!canAutoAssign(lead)) continue; // Meta leads wait for the start time
          const staffId = await departmentModel.pickNextStaffForDepartment(row.department_id);
          if (!staffId) break; // nobody online in this department anymore
                    await leadModel.autoAssignLead(lead.id, staffId, row.department_id);
          await leadModel.logAssignmentHistory(lead.id, staffId, 'auto_round_robin_on_login');
          sendAssignmentWhatsapp(lead.id, staffId, 'auto_round_robin_on_login').catch(() => {}); // NEW
        }
      }
    }
    // ▲▲▲ NEW block ends here ▲▲▲

    res.json({ success: true, updated: updated.length });
  } catch (err) {
    console.error('Set online status error:', err);
    res.status(500).json({ success: false, message: 'Failed to update status' });
  }
};

// Hands out Meta leads that were held before the start time. Safe to run often.
const drainWaitingMetaLeads = async () => {
  if (!metaAssignmentOpen()) return 0;
  const pool = require('../config/db');
  const { rows: depts } = await pool.query(
    `SELECT DISTINCT department_id FROM leads
     WHERE assigned_to IS NULL AND department_id IS NOT NULL
       AND LOWER(TRIM(source)) IN ('facebook','instagram')`);
  let assigned = 0;
  for (const { department_id } of depts) {
    const waiting = (await leadModel.getPendingLeadsForDepartment(department_id)).filter(isMetaLead);
    for (const lead of waiting) {
      const staffId = await departmentModel.pickNextStaffForDepartment(department_id);
      if (!staffId) break;
      await leadModel.autoAssignLead(lead.id, staffId, department_id);
      await leadModel.logAssignmentHistory(lead.id, staffId, 'auto_round_robin_meta_start');
      sendAssignmentWhatsapp(lead.id, staffId, 'auto_round_robin_meta_start').catch(() => {});
      assigned++;
    }
  }
  return assigned;
};

// GET /api/departments/hrms-sync?secret=YOUR_SECRET   (run every 5 minutes)
// Makes is_online follow the HRMS check-in list, so staff who check in on HRMS receive leads.
const syncOnlineFromHrms = async (req, res) => {
  if (process.env.CRON_SECRET && req.query.secret !== process.env.CRON_SECRET) {
    return res.status(401).json({ success: false, message: 'Unauthorized' });
  }
  try {
    const emails = await getCheckedInHrmsEmails();
    if (!emails) {
      // HRMS unreachable: leave statuses unchanged rather than marking everyone offline
      return res.status(503).json({ success: false, message: 'HRMS check-in list unavailable; statuses unchanged' });
    }
    const { total, online, newlyOnline } = await departmentModel.setOnlineFromCheckedIn([...emails]);

    // Same drain as login: give waiting leads to staff who just came online
    for (const row of newlyOnline) {
      if (!row.department_id) continue;
      const pendingLeads = await leadModel.getPendingLeadsForDepartment(row.department_id);
      for (const lead of pendingLeads) {
        if (!canAutoAssign(lead)) continue;
        const staffId = await departmentModel.pickNextStaffForDepartment(row.department_id);
        if (!staffId) break;
        await leadModel.autoAssignLead(lead.id, staffId, row.department_id);
        await leadModel.logAssignmentHistory(lead.id, staffId, 'auto_round_robin_on_hrms_checkin');
        sendAssignmentWhatsapp(lead.id, staffId, 'auto_round_robin_on_hrms_checkin').catch(() => {});
      }
    }
    // At/after the start time, hand out Meta leads that waited (everyone is already online by then).
    const metaAssigned = await drainWaitingMetaLeads();
    res.json({ success: true, checkedIn: emails.size, rowsChecked: total, online, newlyOnline: newlyOnline.length, metaAssigned });
  } catch (err) {
    console.error('HRMS online sync error:', err);
    res.status(500).json({ success: false, message: 'HRMS online sync failed' });
  }
};

// GET /api/departments/daily-reset?secret=YOUR_SECRET
// Called once a day (e.g. 12:05 AM) by an external cron service (cron-job.org),
// same pattern as /api/cron/sla-check. Resets everyone offline so a stuck
// is_online flag from a missed/failed checkout never carries into the next day.
const dailyReset = async (req, res) => {
  if (process.env.CRON_SECRET && req.query.secret !== process.env.CRON_SECRET) {
    return res.status(401).json({ success: false, message: 'Unauthorized' });
  }
  try {
    const pool = require('../config/db');
    const result = await pool.query(`UPDATE department_staff SET is_online = false`);
    console.log('[DAILY-RESET] Reset is_online for', result.rowCount, 'staff rows');
    res.json({ success: true, reset_count: result.rowCount });
  } catch (err) {
    console.error('[DAILY-RESET] Fatal error:', err);
    res.status(500).json({ success: false, message: 'Daily reset failed' });
  }
};

// ▼▼▼ NEW — Client Meeting Mode ▼▼▼
// GET /api/departments/meeting-mode — the logged-in staff member's own status
const getMyMeetingMode = async (req, res) => {
  try {
    const staffId = req.user.id || req.user.userId || req.user._id;
    const status = await departmentModel.getMeetingStatus(staffId);
    res.json({ success: true, ...status });
  } catch (err) {
    console.error('Get meeting mode error:', err);
    res.status(500).json({ success: false, message: 'Failed to fetch meeting mode' });
  }
};

// PUT /api/departments/meeting-mode  { in_meeting: true | false }
// ON  -> round-robin skips this person.   OFF -> they are back in the rotation.
const setMyMeetingMode = async (req, res) => {
  try {
    const staffId = req.user.id || req.user.userId || req.user._id;
    const { in_meeting } = req.body;
    if (typeof in_meeting !== 'boolean') {
      return res.status(400).json({ success: false, message: 'in_meeting (true/false) is required' });
    }
    await departmentModel.setMeetingMode(staffId, in_meeting);
    res.json({ success: true, in_meeting });
  } catch (err) {
    console.error('Set meeting mode error:', err);
    res.status(500).json({ success: false, message: 'Failed to update meeting mode' });
  }
};
// ▲▲▲ NEW block ends here ▲▲▲

module.exports = {
  getAll,
  addStaff,
  removeStaff,
  setOnline: setOnlineStatus(true),
  setOffline: setOnlineStatus(false),
  dailyReset,
  syncOnlineFromHrms,
  getMyMeetingMode,
  setMyMeetingMode,
};
