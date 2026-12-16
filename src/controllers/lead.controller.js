const { metaAssignmentOpen, canAutoAssign } = require('../utils/metaAssignWindow');
const leadModel = require('../models/lead.model');
const axios = require('axios');
const { sendAssignmentWhatsapp } = require('../services/whatsapp.service'); // NEW
const csvService = require('../services/csv.service');
const pool = require('../config/db');

const queryList = (value) => {
  const values = Array.isArray(value) ? value : value == null ? [] : [value];
  return values.flatMap((item) => String(item).split(','))
    .map((item) => item.trim())
    .filter(Boolean);
};

const LEAD_DEPARTMENTS = [
  'Study Visas',
  'Immigration / PR',
  'Visitor Visas / Tourism Packages',
  'Air Tickets Enquiries',
  'Forex Enquiries',
];

const isValidISODate = (value) =>
  typeof value === 'string' &&
  /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) &&
  new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;

const getLeadFilters = (query) => {
  const statuses = queryList(query.statuses ?? query.status);
  const employeeValues = queryList(query.employees ?? query.employeeIds ?? query.employee);
  const employeeIds = employeeValues.map(Number);
  if (employeeIds.some((id) => !Number.isSafeInteger(id) || id <= 0)) {
    return { error: 'Employee IDs must be positive integers' };
  }

  let dateFrom = query.dateFrom || query.startDate;
  let dateTo = query.dateTo || query.endDate;
  if (query.month) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(query.month)) {
      return { error: 'Month must be in YYYY-MM format' };
    }
    const [year, month] = query.month.split('-').map(Number);
    dateFrom = `${query.month}-01`;
    dateTo = `${query.month}-${String(new Date(Date.UTC(year, month, 0)).getUTCDate()).padStart(2, '0')}`;
  }
  if ((dateFrom && !dateTo) || (!dateFrom && dateTo)) {
    return { error: 'Both dateFrom and dateTo are required' };
  }
  if (dateFrom && (!isValidISODate(dateFrom) || !isValidISODate(dateTo) || dateFrom > dateTo)) {
    return { error: 'A valid date range is required' };
  }
  const dateField = query.dateField || 'created';
  if (!['created', 'assigned', 'updated'].includes(dateField)) {
    return { error: 'Date field must be created, assigned, or updated' };
  }

  const serviceCategory = query.serviceCategory || query.serviceType;
  if (serviceCategory && !['study', 'immigration'].includes(serviceCategory)) {
    return { error: 'Service category must be study or immigration' };
  }
  const department = query.department;
  if (department && !LEAD_DEPARTMENTS.includes(department)) {
    return { error: 'Invalid department' };
  }
  const followup = query.followup;
  if (followup && !['with', 'without', 'date', 'pending', 'completed'].includes(followup)) {
    return { error: 'Follow-up filter must be with, without, date, pending, or completed' };
  }
  const followupDate = query.followupDate;
  if (followupDate && !isValidISODate(followupDate)) {
    return { error: 'Follow-up date must be a valid YYYY-MM-DD date' };
  }
  if (['date', 'pending', 'completed'].includes(followup) && !followupDate) {
    return { error: 'A follow-up date is required for this filter' };
  }

  return {
    filters: {
      status: statuses.length === 1 ? statuses[0] : undefined,
      statuses: statuses.length ? statuses : undefined,
      employeeIds: employeeIds.length ? employeeIds : undefined,
      serviceCategory,
      department,
      followup,
      followupDate,
      dateField,
      dateFrom,
      dateTo,
      source: query.source,
      branch: query.branch,
      keyword: query.keyword,
    },
  };
};

// POST /api/leads  — Add Enquiry
// AFTER
const create = async (req, res) => {
  try {
    const { lead_name, contact_number, source } = req.body;
    if (!lead_name || !contact_number || !source) {
      return res.status(400).json({
        success: false,
        message: 'Lead Name, Contact Number and Source are required',
      });
    }

            let parentLeadId = null;   // NEW — set when this is a repeat enquiry of an existing customer
    // NEW — block duplicates. If this check itself fails, creation continues exactly as before.
    try {
           const duplicates = await leadModel.findEnquiriesByNumber([contact_number, req.body.alternate_contact_number]);
            // NEW — repeat enquiries: only an ACTIVE enquiry for the SAME service is blocked.
      // Closed / Dead enquiries need the user's choice (reopen, or create a new enquiry under the same customer).
      const norm = (v) => String(v || '').trim().toLowerCase();
      const isInactive = (d) => d.status === 'Closed' || d.status === 'Dead';
      const activeSame = duplicates.filter(
        (d) => !isInactive(d) && (!norm(d.service_type) || norm(d.service_type) === norm(req.body.service_type))
      );
      const inactive = duplicates.filter(isInactive);
      if (duplicates.length > 0) parentLeadId = duplicates[0].id;
      if (activeSame.length > 0 || (inactive.length > 0 && !req.body.confirm_new_enquiry)) {
        return res.status(409).json({
          success: false,
          duplicate: true,
          duplicates,
          message: 'This number already exists in the system',
        });
      }
    } catch (dupErr) {
      console.error('Duplicate check error (non-fatal):', dupErr);
    }

    const createdBy = req.user.id || req.user.userId || req.user._id;
    const lead = await leadModel.createLead(
      { ...req.body, branch: req.body.branch || req.user.location },
      createdBy
    );

        // NEW — link a repeat enquiry to the customer's earlier enquiry (old history stays on the old one)
    if (parentLeadId) {
      try { await leadModel.setParentLead(lead.id, parentLeadId); }
      catch (e) { console.error('Set parent lead error (non-fatal):', e.message); }
    }

    let finalLead = lead;
    try {
      const departmentModel = require('../models/department.model');

      // NEW — if a specific staff was chosen at creation time, assign ONLY
      // to them and SKIP round-robin entirely (walk-in / manual leads).
      if (req.body.direct_assign_staff_id) {
        let departmentId = null;
        if (lead.service_type) {
          departmentId = await departmentModel.getDepartmentIdByServiceType(lead.service_type);
        }
        finalLead = await leadModel.autoAssignLead(lead.id, req.body.direct_assign_staff_id, departmentId);
        await leadModel.logAssignmentHistory(lead.id, req.body.direct_assign_staff_id, 'manual_walkin');
       await sendAssignmentWhatsapp(lead.id, req.body.direct_assign_staff_id, 'manual_walkin'); // NEW
      } else if (lead.service_type) {
        const departmentId = await departmentModel.getDepartmentIdByServiceType(lead.service_type);
        if (departmentId) {
          const staffId = await departmentModel.pickNextStaffForDepartment(departmentId);
          if (staffId) {
            finalLead = await leadModel.autoAssignLead(lead.id, staffId, departmentId);
            await leadModel.logAssignmentHistory(lead.id, staffId, 'auto_round_robin');
await sendAssignmentWhatsapp(lead.id, staffId, 'auto_round_robin'); // NEW
          } else {
            console.warn(`No available staff (all absent?) for department ${departmentId}`);
          }
        }
      }
    } catch (assignErr) {
      console.error('Auto-assign error (non-fatal):', assignErr);
    }

    res.json({ success: true, lead: finalLead });
  } catch (err) {
    console.error('Create lead error:', err);
    res.status(500).json({ success: false, message: 'Failed to create lead' });
  }
};

// GET /api/leads — View Enquiry (role aware)
const getAll = async (req, res) => {
  try {
    const { role } = req.user;
    const userId = req.user.id || req.user.userId || req.user._id;
    const { filters, error } = getLeadFilters(req.query);
    if (error) return res.status(400).json({ success: false, message: error });
    const { export: exportCsv } = req.query;
    const includeHistory = exportCsv === 'true' || req.query.includeHistory === 'true';
    filters.excludeDead = req.query.excludeDead === 'true';
    const page = Number(req.query.page);
    const limit = Number(req.query.limit);
    let pagination;
    if (!includeHistory && (req.query.page !== undefined || req.query.limit !== undefined)) {
      if (!Number.isSafeInteger(page) || page < 0 ||
          !Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
        return res.status(400).json({ success: false, message: 'Invalid pagination parameters' });
      }
      pagination = { limit, offset: page * limit };
    }

    const result = await leadModel.getAllLeads({
      role,
      userId,
      filters,
      includeHistory,
      pagination,
    });

    // CSV Export
    if (exportCsv === 'true') {
      const csv = csvService.leadsToCSV(result);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="leads.csv"');
      return res.send(csv);
    }

    const leads = pagination ? result.leads : result;
    res.json({
      success: true,
      total: pagination ? result.total : leads.length,
      leads,
      ...(pagination ? { page, limit } : {}),
    });
  } catch (err) {
    console.error('Get leads error:', err);
    res.status(500).json({ success: false, message: 'Failed to fetch leads' });
  }
};

const canAccessLead = (lead, user) =>
  user.role === 'chairman' ||
  user.role === 'mis-executive' ||
  String(lead.created_by) === String(user.id || user.userId || user._id) ||
  String(lead.assigned_to) === String(user.id || user.userId || user._id);

const getFollowups = async (req, res) => {
  try {
    const leadId = Number(req.params.id);
    if (!/^\d+$/.test(req.params.id) || !Number.isSafeInteger(leadId) || leadId <= 0) {
      return res.status(400).json({ success: false, message: 'Invalid lead ID' });
    }
    const lead = await leadModel.getLeadById(leadId);
    if (!lead) return res.status(404).json({ success: false, message: 'Lead not found' });
    if (!canAccessLead(lead, req.user)) {
      return res.status(403).json({ success: false, message: 'Not authorized to view this lead' });
    }
    const followups = await leadModel.getLeadFollowups(leadId);
    res.json({ success: true, lead, followups });
  } catch (err) {
    console.error('Get lead followups error:', err);
    res.status(500).json({ success: false, message: 'Failed to fetch follow-ups' });
  }
};

const createFollowup = async (req, res) => {
  try {
    const leadId = Number(req.params.id);
    if (!/^\d+$/.test(req.params.id) || !Number.isSafeInteger(leadId) || leadId <= 0) {
      return res.status(400).json({ success: false, message: 'Invalid lead ID' });
    }
    const lead = await leadModel.getLeadById(leadId);
    if (!lead) return res.status(404).json({ success: false, message: 'Lead not found' });
    if (!canAccessLead(lead, req.user)) {
      return res.status(403).json({ success: false, message: 'Not authorized to update this lead' });
    }
    const { followup_date: followupDate, followup_time: followupTime, remarks } = req.body;
    if (!isValidISODate(followupDate) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(followupTime || '') ||
        typeof remarks !== 'string' || !remarks.trim()) {
      return res.status(400).json({
        success: false,
        message: 'A valid follow-up date, time, and remark are required',
      });
    }
    const createdBy = req.user.id || req.user.userId || req.user._id;
    const followup = await leadModel.addLeadFollowup(
      leadId,
      { followup_date: followupDate, followup_time: followupTime, remarks },
      createdBy
    );
    res.json({ success: true, followup });
  } catch (err) {
    console.error('Create lead followup error:', err);
    res.status(500).json({ success: false, message: 'Failed to save follow-up' });
  }
};

const completeFollowup = async (req, res) => {
  try {
    const followupId = Number(req.params.id);
    if (!/^\d+$/.test(req.params.id) || !Number.isSafeInteger(followupId) || followupId <= 0) {
      return res.status(400).json({ success: false, message: 'Invalid follow-up ID' });
    }
    const followup = await leadModel.getLeadFollowupById(followupId);
    if (!followup) return res.status(404).json({ success: false, message: 'Follow-up not found' });
    const lead = await leadModel.getLeadById(followup.lead_id);
    if (!lead || !canAccessLead(lead, req.user)) {
      return res.status(403).json({ success: false, message: 'Not authorized to complete this follow-up' });
    }
    const { remark } = req.body;
    if (typeof remark !== 'string' || !remark.trim()) {
      return res.status(400).json({ success: false, message: 'Completion remark is required' });
    }
    const updated = await leadModel.markLeadFollowupDone(followupId, remark.trim());
    res.json({ success: true, followup: updated });
  } catch (err) {
    console.error('Complete lead followup error:', err);
    res.status(500).json({ success: false, message: 'Failed to complete follow-up' });
  }
};

const getFollowupCalendar = async (req, res) => {
  try {
    const { from, to } = req.query;
    if (!isValidISODate(from) || !isValidISODate(to) || from > to) {
      return res.status(400).json({ success: false, message: 'A valid follow-up date range is required' });
    }
    const userId = req.user.id || req.user.userId || req.user._id;
    const events = await leadModel.getCalendarFollowups({ role: req.user.role, userId, from, to });
    res.json({ success: true, events });
  } catch (err) {
    console.error('Get follow-up calendar error:', err);
    res.status(500).json({ success: false, message: 'Failed to fetch follow-up calendar' });
  }
};

// GET /api/leads/followup-activity?dateFrom=&dateTo=&employees=
const getFollowupActivity = async (req, res) => {
  try {
    const from = req.query.dateFrom;
    const to = req.query.dateTo || from;
    if (!isValidISODate(from) || !isValidISODate(to) || from > to) {
      return res.status(400).json({ success: false, message: 'A valid dateFrom (and optional dateTo) is required' });
    }
    const employeeIds = [].concat(req.query.employees || []).map(String).filter(Boolean);
    const userId = req.user.id || req.user.userId || req.user._id;
    const rows = await leadModel.getFollowupActivity({ role: req.user.role, userId, from, to, employeeIds });
    res.json({ success: true, rows });
  } catch (err) {
    console.error('Get follow-up activity error:', err);
    res.status(500).json({ success: false, message: 'Failed to fetch follow-up activity' });
  }
};

// GET /api/leads/:id
const getById = async (req, res) => {
  try {
    // Validate that id is a strict positive safe integer
    const idParam = req.params.id;
    const leadId = Number(idParam);

    if (!/^\d+$/.test(idParam) || !Number.isSafeInteger(leadId) || leadId <= 0) {
      return res.status(400).json({ success: false, message: 'Invalid lead ID: must be a positive integer' });
    }

    const lead = await leadModel.getLeadById(leadId);
    if (!lead) return res.status(404).json({ success: false, message: 'Lead not found' });

    // Employee can only view their own / assigned lead
    const { role } = req.user;
    const userId = req.user.id || req.user.userId || req.user._id;
    if (
      role !== 'chairman' &&
      role !== 'mis-executive' &&
      lead.created_by !== userId &&
      lead.assigned_to !== userId
    ) {
      return res.status(403).json({ success: false, message: 'Not authorized to view this lead' });
    }

    res.json({ success: true, lead });
  } catch (err) {
    console.error('Get lead error:', err);
    res.status(500).json({ success: false, message: 'Failed to fetch lead' });
  }
};

// POST /api/leads/assign — single or bulk assign (screenshot 5 & 6 flow)
const assign = async (req, res) => {
  try {
    const { ids, branch, staff_id } = req.body; // ids = array of lead ids
    if (!ids || !ids.length || !branch || !staff_id) {
      return res.status(400).json({
        success: false,
        message: 'ids, branch and staff_id are required',
      });
    }

    // Only active staff can receive leads (inactive or removed users cannot)
    const staffRow = await pool.query(`SELECT name, status FROM users WHERE id = $1`, [staff_id]);
    if (!staffRow.rows[0]) {
      return res.status(404).json({ success: false, message: 'Staff member not found' });
    }
    if (String(staffRow.rows[0].status || 'active').toLowerCase() !== 'active') {
      return res.status(400).json({ success: false, message: `${staffRow.rows[0].name} is inactive and cannot receive leads` });
    }

    // ── NEW: block manual assignment to an agent marked "Absent" today ──
    const departmentModel = require('../models/department.model');
    const redFlagCount = await departmentModel.getRedFlagCountToday(staff_id);
    if (redFlagCount >= 3) {
      return res.status(400).json({
        success: false,
        message: 'This staff member has 3+ Red Flags today and is marked Absent. Cannot assign leads to them today.',
      });
    }

    const assignedBy = req.user.id || req.user.userId || req.user._id;
    const updated = await leadModel.assignLeadsBulk(ids, branch, staff_id, assignedBy);

    // NEW — WhatsApp notify for this manual bulk assign (non-blocking)
await Promise.all(updated.map((u) => sendAssignmentWhatsapp(u.id, staff_id, 'manual')));

    res.json({ success: true, updated });
  } catch (err) {
    console.error('Assign lead error:', err);
    res.status(500).json({ success: false, message: 'Failed to assign lead' });
  }
};
// PUT /api/leads/:id/status — change status (Warm/Cold/Prospect/HOLD/etc.)
const updateStatus = async (req, res) => {
  try {
    const { status } = req.body;
    if (!status) return res.status(400).json({ success: false, message: 'status is required' });

    const lead = await leadModel.updateLeadStatus(req.params.id, status);
    res.json({ success: true, lead });
  } catch (err) {
    console.error('Update status error:', err);
    res.status(500).json({ success: false, message: 'Failed to update status' });
  }
};

// PUT /api/leads/:id/details — edit basic lead fields
const updateLeadDetails = async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ success: false, message: 'Invalid lead ID' });
    }
    const { lead_name, contact_number, alternate_contact_number, email, gender, source, interested_countries } = req.body || {};
    if (!String(lead_name || '').trim()) {
      return res.status(400).json({ success: false, message: 'Lead name is required' });
    }
    const countries = Array.isArray(interested_countries)
      ? interested_countries.map((c) => String(c || '').trim()).filter(Boolean)
      : (interested_countries ? [String(interested_countries).trim()].filter(Boolean) : []);
    const lead = await leadModel.updateLeadDetails(id, {
      lead_name: String(lead_name).trim(),
      contact_number: String(contact_number || '').trim(),
      alternate_contact_number: String(alternate_contact_number || '').trim(),
      email: String(email || '').trim(),
      gender: String(gender || '').trim(),
      source: String(source || '').trim(),
      interested_countries: countries,
    });
    if (!lead) return res.status(404).json({ success: false, message: 'Lead not found' });
    res.json({ success: true, lead });
  } catch (err) {
    console.error('Update lead details error:', err);
    res.status(500).json({ success: false, message: 'Failed to update lead' });
  }
};

// GET /api/leads/:id/notes
const getNotes = async (req, res) => {
  try {
    const notes = await leadModel.getNotesByLeadId(req.params.id);
    res.json({ success: true, notes });
  } catch (err) {
    console.error('Get notes error:', err);
    res.status(500).json({ success: false, message: 'Failed to fetch notes' });
  }
};

// POST /api/leads/:id/notes
const addNote = async (req, res) => {
  try {
    const { remark } = req.body;
    if (!remark || !remark.trim()) {
      return res.status(400).json({ success: false, message: 'Remark is required' });
    }
    const commentedBy = req.user.id || req.user.userId || req.user._id;
    const note = await leadModel.addNoteToLead(req.params.id, req.body, commentedBy);
    res.json({ success: true, note });
  } catch (err) {
    console.error('Add note error:', err);
    res.status(500).json({ success: false, message: 'Failed to save note' });
  }
};

// GET /api/leads/:id/profile-history
const getProfileHistory = async (req, res) => {
  try {
    const data = await leadModel.getLeadProfileHistory(req.params.id);
    if (!data.lead) return res.status(404).json({ success: false, message: 'Lead not found' });
        // NEW — other enquiries of the same customer; if this fails the history page still loads
    let related = [];
    try { related = await leadModel.getRelatedEnquiries(req.params.id); }
    catch (e) { console.error('Related enquiries error (non-fatal):', e.message); }
    res.json({ success: true, ...data, related });
  } catch (err) {
    console.error('Get profile history error:', err);
    res.status(500).json({ success: false, message: 'Failed to fetch profile history' });
  }
};

// ▼▼▼ NEW — paste this block right here ▼▼▼
// GET /api/leads/reminders/due — logged-in agent's own due reminders
const getDueReminders = async (req, res) => {
  try {
    const staffId = req.user.id || req.user.userId || req.user._id;
    const reminders = await leadModel.getDueReminders(staffId);
    res.json({ success: true, reminders });
  } catch (err) {
    console.error('Get due reminders error:', err);
    res.status(500).json({ success: false, message: 'Failed to fetch reminders' });
  }
};

// PUT /api/leads/reminders/:noteId/dismiss
const dismissReminder = async (req, res) => {
  try {
    const staffId = req.user.id || req.user.userId || req.user._id;
    const note = await leadModel.dismissReminder(req.params.noteId, staffId);
    if (!note) return res.status(404).json({ success: false, message: 'Reminder not found' });
    res.json({ success: true, note });
  } catch (err) {
    console.error('Dismiss reminder error:', err);
    res.status(500).json({ success: false, message: 'Failed to dismiss reminder' });
  }
};

// GET /api/leads/assignments/new — logged-in agent's un-notified assignments
const getNewAssignments = async (req, res) => {
  try {
    const staffId = req.user.id || req.user.userId || req.user._id;
    const assignments = await leadModel.getNewAssignments(staffId);
    res.json({ success: true, assignments });
  } catch (err) {
    console.error('Get new assignments error:', err);
    res.status(500).json({ success: false, message: 'Failed to fetch assignments' });
  }
};

// PUT /api/leads/assignments/:historyId/notified
const markAssignmentNotified = async (req, res) => {
  try {
    const staffId = req.user.id || req.user.userId || req.user._id;
    const row = await leadModel.markAssignmentNotified(req.params.historyId, staffId);
    if (!row) return res.status(404).json({ success: false, message: 'Assignment not found' });
    res.json({ success: true, row });
  } catch (err) {
    console.error('Mark assignment notified error:', err);
    res.status(500).json({ success: false, message: 'Failed to update' });
  }
};

// GET /api/leads/assignments/today — chairman/mis-executive only
const getAllAssignmentsToday = async (req, res) => {
  try {
    const { role } = req.user;
    if (role !== 'chairman' && role !== 'mis-executive') {
      return res.status(403).json({ success: false, message: 'Not authorized' });
    }
    const assignments = await leadModel.getAllAssignmentsToday();
    res.json({ success: true, assignments });
  } catch (err) {
    console.error('Get all assignments today error:', err);
    res.status(500).json({ success: false, message: 'Failed to fetch assignments' });
  }
};

// GET /api/leads/pending-assignment — chairman/mis-executive only
const getPendingAssignments = async (req, res) => {
  try {
    const { role } = req.user;
    if (role !== 'chairman' && role !== 'mis-executive') {
      return res.status(403).json({ success: false, message: 'Not authorized' });
    }
    const leads = await leadModel.getPendingAssignmentLeads();
    res.json({ success: true, leads });
  } catch (err) {
    console.error('Get pending assignments error:', err);
    res.status(500).json({ success: false, message: 'Failed to fetch pending leads' });
  }
};

// PUT /api/leads/:id/classify — chairman/mis-executive assigns a department
// to an "Unclassified" pending lead. Immediately tries round-robin.
const classifyPendingLead = async (req, res) => {
  try {
    const { role } = req.user;
    if (role !== 'chairman' && role !== 'mis-executive') {
      return res.status(403).json({ success: false, message: 'Not authorized' });
    }
    const { department_id } = req.body;
    if (!department_id) {
      return res.status(400).json({ success: false, message: 'department_id is required' });
    }

    const departmentModel = require('../models/department.model');
    await leadModel.setLeadDepartment(req.params.id, department_id);

    const classified = (await require('../config/db').query('SELECT source FROM leads WHERE id = $1', [req.params.id])).rows[0];
    const staffId = canAutoAssign(classified) ? await departmentModel.pickNextStaffForDepartment(department_id) : null;
    if (staffId) {
      await leadModel.autoAssignLead(req.params.id, staffId, department_id);
      await leadModel.logAssignmentHistory(req.params.id, staffId, 'auto_round_robin_manual_classify');
      await sendAssignmentWhatsapp(req.params.id, staffId, 'auto_round_robin_manual_classify'); // NEW
    }
    res.json({ success: true, assigned: !!staffId });
  } catch (err) {
    console.error('Classify pending lead error:', err);
    res.status(500).json({ success: false, message: 'Failed to classify lead' });
  }
};
// ▲▲▲ NEW block ends here ▲▲▲

// PUT /api/leads/:id/reopen — reopen a Closed / Dead enquiry.
// The lead row is kept, so follow-ups, notes, consultant details and assignment history all stay.
const reopenLead = async (req, res) => {
  try {
    const leadId = Number(req.params.id);
    if (!Number.isSafeInteger(leadId) || leadId <= 0) {
      return res.status(400).json({ success: false, message: 'Invalid lead ID' });
    }

    const lead = await leadModel.getLeadById(leadId);
    if (!lead) return res.status(404).json({ success: false, message: 'Lead not found' });
    if (lead.status !== 'Closed' && lead.status !== 'Dead') {
      return res.status(400).json({ success: false, message: 'Only Closed or Dead enquiries can be reopened' });
    }

    const userId = req.user.id || req.user.userId || req.user._id;
    const departmentModel = require('../models/department.model');

    // history note first, so it never counts as the consultant's reply for the new SLA
    try {
      await leadModel.addNoteToLead(leadId, { remark: 'Enquiry reopened', add_to_reminder: false }, userId);
    } catch (noteErr) {
      console.error('Reopen note error (non-fatal):', noteErr.message);
    }

    await leadModel.updateLeadStatus(leadId, 'New');

    let departmentId = lead.department_id || null;
    if (!departmentId && lead.service_type) {
      departmentId = await departmentModel.getDepartmentIdByServiceType(lead.service_type);
    }

    // 1) same consultant if available  2) otherwise department round-robin  3) otherwise Pending Assignment
    let staffId = null;
    let reason = 'reopened';
    try {
      if (lead.assigned_to && (await leadModel.isStaffAvailable(lead.assigned_to))) {
        staffId = lead.assigned_to;
      }
    } catch (availErr) {
      console.error('Reopen availability check error (falling back to round-robin):', availErr.message);
    }
    if (!staffId && departmentId) {
      staffId = await departmentModel.pickNextStaffForDepartment(departmentId);
      reason = 'reopened_round_robin';
    }

    if (staffId) {
      await leadModel.autoAssignLead(leadId, staffId, departmentId);
      await leadModel.logAssignmentHistory(leadId, staffId, reason);
      sendAssignmentWhatsapp(leadId, staffId, reason).catch(() => {});
    } else {
      await leadModel.unassignLead(leadId);
    }

    const updated = await leadModel.getLeadById(leadId);
    res.json({ success: true, lead: updated, assigned: !!staffId });
  } catch (err) {
    console.error('Reopen lead error:', err);
    res.status(500).json({ success: false, message: 'Failed to reopen lead' });
  }
};

// GET /api/leads/check-duplicate?number=...&alt=...  — used by Add Enquiry while typing
const checkDuplicate = async (req, res) => {
  try {
        const duplicates = await leadModel.findEnquiriesByNumber([req.query.number, req.query.alt]);
    res.json({ success: true, exists: duplicates.length > 0, duplicates });
  } catch (err) {
    console.error('Check duplicate error:', err);
    res.status(500).json({ success: false, message: 'Failed to check duplicate' });
  }
};

// GET /api/leads/facebook/webhook — Meta verification handshake
  const verifyWebhook = (req, res) => {
  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];

  if (mode === 'subscribe' && token === process.env.FB_VERIFY_TOKEN) {
    return res.status(200).send(challenge);
  }
  return res.sendStatus(403);
};

// POST /api/leads/facebook/webhook — receive lead events
const receiveWebhookLead = async (req, res) => {
  console.log("🔥🔥 FACEBOOK WEBHOOK RECEIVED 🔥🔥");
  console.log(JSON.stringify(req.body, null, 2));

  try {
    const change = req.body.entry?.[0]?.changes?.[0];

if (!change || change.field !== 'leadgen') {
  return res.sendStatus(200);
}

const leadgenId = change.value.leadgen_id;

// Ignore Meta sample webhook payload
if (leadgenId === "444444444444") {
  console.log("Facebook sample webhook received.");
  return res.sendStatus(200);
}

const url =
  `https://graph.facebook.com/v24.0/${leadgenId}?fields=field_data,created_time,form_id,platform&access_token=${process.env.FB_PAGE_ACCESS_TOKEN}`;
console.log("Lead ID:", leadgenId);
console.log("Access Token Exists:", !!process.env.FB_PAGE_ACCESS_TOKEN);
console.log("Graph URL:", url);
const response = await axios.get(url);

// Debug: Print complete Graph API response
console.log("========== GRAPH API RESPONSE ==========");
console.log(JSON.stringify(response.data, null, 2));
console.log("========================================");

const fieldData = response.data.field_data || [];

// Meta's leadgen object returns "platform" as "ig" for Instagram-sourced
// leads. Anything else (or missing) defaults to "Facebook" — same as before.
const sourcePlatform = response.data.platform === "ig" ? "Instagram" : "Facebook";

const getField = (...names) => {
  const field = fieldData.find(f =>
    names.some(name =>
      f.name?.toLowerCase().includes(name.toLowerCase())
    )
  );
  return field?.values?.[0] || '';
};

// Any extra fields the client filled (education, work experience, etc.)
// beyond name/phone/email — joined into a readable summary for Last Remark.
const capturedNames = ["full_name", "name", "phone_number", "phone", "mobile", "email"];
const extraFieldsSummary = fieldData
  .filter(f => !capturedNames.some(n => f.name?.toLowerCase().includes(n)))
  .map(f => `${f.name} - ${f.values?.[0] || ''}`)
  .join(", ");

const newLead = await leadModel.createLeadFromWebhook({
  lead_name:
  (getField("full_name", "name", "full name") || "Facebook Lead").substring(0, 150),

contact_number:
  (getField("phone_number", "phone", "mobile") || "").substring(0, 20),

  email:
    getField("email", "email address"),

source: sourcePlatform,
last_remark: extraFieldsSummary || null,
});

// ▼▼▼ NEW — auto department + round-robin assign for FB/Insta leads ▼▼▼
try {
  const departmentModel = require('../models/department.model');
  let formName = '';
  try {
    const formRes = await axios.get(
      `https://graph.facebook.com/v24.0/${change.value.form_id}?fields=name&access_token=${process.env.FB_PAGE_ACCESS_TOKEN}`
    );
    formName = formRes.data.name || '';
  } catch (formErr) {
    console.error('Fetch form name error (non-fatal):', formErr.message);
  }

  const matchText = formName || ''; // CHANGED: department decided from form name only
  const departmentId = await departmentModel.getDepartmentIdByKeywordMatch(matchText);

    if (departmentId) {
    // Meta leads wait (unassigned) until the start time, then the login/sync drain hands them out.
    const staffId = metaAssignmentOpen() ? await departmentModel.pickNextStaffForDepartment(departmentId) : null;
       if (staffId) {
      await leadModel.autoAssignLead(newLead.id, staffId, departmentId);
      await leadModel.logAssignmentHistory(newLead.id, staffId, 'auto_round_robin_fb');
await sendAssignmentWhatsapp(newLead.id, staffId, 'auto_round_robin_fb'); // NEW
    } else {
      await leadModel.setLeadDepartment(newLead.id, departmentId);
      console.warn(`Lead ${newLead.id} waits for assignment (before start time or no online staff) in department ${departmentId}`);
    }
  }
} catch (assignErr) {
  console.error('FB lead auto-assign error (non-fatal):', assignErr);
}
// ▲▲▲ NEW block ends here ▲▲▲

    return res.sendStatus(200);
  } catch (err) {
    console.error("FACEBOOK ERROR:");
console.log(JSON.stringify(err.response?.data || err, null, 2));
    return res.sendStatus(200);
  }
};

// CSV Export
const exportCSV = async (req, res) => {
  try {
    const { filterType } = req.query;
    const { role } = req.user;
    const userId = req.user.id || req.user.userId || req.user._id;
    const { filters, error } = getLeadFilters(req.query);
    if (error) return res.status(400).json({ success: false, message: error });
    const data = await leadModel.getAllLeads({ role, userId, filters, includeHistory: true });
    const csv = csvService.leadsToCSV(data);
    const filename = filters.dateFrom && filters.dateTo
      ? `leads_${filters.dateFrom}_to_${filters.dateTo}.csv`
      : filterType === 'employee' && req.query.employee
        ? `leads_employee_${req.query.employee}.csv`
        : 'leads.csv';

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    return res.send(csv);

  } catch (err) {
    console.error('CSV Export Error:', err);
    res.status(500).json({ success: false, message: err.message });
  }
};

module.exports = {
  create, getAll, getById, assign, updateStatus, updateLeadDetails, getNotes, addNote, getProfileHistory,
  getFollowups, createFollowup, completeFollowup, getFollowupCalendar, getFollowupActivity,
  verifyWebhook,
  receiveWebhookLead,
  getDueReminders,
  dismissReminder,
  getNewAssignments,
  markAssignmentNotified,
  getAllAssignmentsToday,
  getPendingAssignments,
  classifyPendingLead,
  checkDuplicate,
  reopenLead,
  exportCSV,
};
