const axios = require('axios');
const pool = require('../config/db');
const walkinModel = require('../models/walkin.model');
const leadModel = require('../models/lead.model');
const departmentModel = require('../models/department.model');

const normalizePhone = (value) => {
  const digits = String(value || '').replace(/\D/g, '');
  return digits.length > 10 ? digits.slice(-10) : digits;
};
const allowedPurposes = ['New Enquiry', 'Existing', 'Documents', 'Payment', 'Other'];
const allowedGenders = ['Male', 'Female', 'Other'];
const serviceDepartments = {
  'Study': 'Study Visas',
  'Visit': 'Visitor Visas / Tourism Packages',
  'Immigration-PR': 'Immigration / PR',
  'Investor Visa': 'Immigration / PR',
  'Job Seeker Visa': 'Immigration / PR',
  'Work Permit': 'Immigration / PR',
  'Air Tickets': 'Air Tickets Enquiries',
  'Forex': 'Forex Enquiries',
};
const toRoutingService = (service) => serviceDepartments[service] || service;
const isUnverifiedService = (service) => ['To Verify', 'To Be Verified'].includes(service);

async function checkedInHrmsEmployees() {
  const baseUrl = process.env.HRMS_API_URL;
  const secret = process.env.UNIFIED_INTEGRATION_SECRET;
  if (!baseUrl || !secret) {
    const error = new Error('HRMS_API_URL and UNIFIED_INTEGRATION_SECRET must be configured in the CRM backend');
    error.status = 503;
    throw error;
  }
  const response = await axios.get(`${baseUrl.replace(/\/$/, '')}/api/integration/walk-in/checked-in`, {
    headers: { 'x-unified-integration-key': secret }, timeout: 10000,
  });
  return response.data?.employees || [];
}

const getConsultants = async (req, res) => {
  try {
    await walkinModel.ensureTables();
    const serviceType = String(req.query.service || '').trim();
    const branch = String(req.query.branch || '').trim();
    const departmentId = serviceType && !isUnverifiedService(serviceType)
      ? await departmentModel.getDepartmentIdByServiceType(toRoutingService(serviceType)) : null;
    if (serviceType && !isUnverifiedService(serviceType) && !departmentId) {
      return res.status(400).json({ success: false, message: 'No CRM department is configured for this service' });
    }
    const checkedIn = await checkedInHrmsEmployees();
    // Filter by branch if specified
    const filteredCheckedIn = branch 
      ? checkedIn.filter(emp => emp.branch === branch)
      : checkedIn;
    const emails = filteredCheckedIn.map((employee) => String(employee.email || '').toLowerCase()).filter(Boolean);
    if (!emails.length) return res.json({ success: true, consultants: [] });
    const values = [emails];
    const departmentClause = departmentId ? 'AND ds.department_id = $2' : '';
    if (departmentId) values.push(departmentId);
    const available = await pool.query(`
      SELECT u.id, u.name, u.email, u.employee_id, u.department, u.branch,
             ds.staff_id AS service_staff_id, ds.is_online,
             (mm.staff_id IS NOT NULL AND mm.in_meeting = true AND mm.updated_at >= CURRENT_DATE) AS in_meeting,
             EXISTS (SELECT 1 FROM walk_in_visits w WHERE w.assigned_to=u.id AND w.status=ANY(ARRAY['Accepted','In Consultation'])) AS has_active_walkin
      FROM users u
      LEFT JOIN department_staff ds ON ds.staff_id = u.id ${departmentClause}
      LEFT JOIN staff_meeting_mode mm ON mm.staff_id = u.id
      WHERE LOWER(u.email) = ANY($1::text[])
        AND LOWER(COALESCE(u.status, 'active')) = 'active'
      ORDER BY ds.last_assigned_at ASC NULLS FIRST, u.name ASC
    `, values);
    const byEmail = new Map(available.rows.map((person) => [String(person.email).toLowerCase(), person]));
    const consultants = checkedIn.flatMap((person) => {
      const crmPerson = byEmail.get(String(person.email || '').toLowerCase());
      if (!crmPerson) {
        const onBreak = Boolean(person.is_on_break);
        return [{ id: `hrms-${person.id}`, hrms_id: person.id, email: person.email, name: person.full_name, department: person.department,
          attendance_status: 'Checked in', is_on_break: onBreak, active_break_type: person.active_break_type || null,
          is_available: false, availability_reason: onBreak ? `On break${person.active_break_type ? ` (${person.active_break_type})` : ''}` : 'No active CRM account' }];
      }
      const unavailable = person.is_on_break || !crmPerson.service_staff_id || crmPerson.in_meeting || crmPerson.has_active_walkin;
      const availability_reason = person.is_on_break ? `On break${person.active_break_type ? ` (${person.active_break_type})` : ''}`
        : !crmPerson.service_staff_id ? 'Not assigned to this service team' : crmPerson.in_meeting ? 'In meeting'
          : crmPerson.has_active_walkin ? 'Busy with a walk-in' : 'Available';
      return [{ ...crmPerson, hrms_id: person.id, attendance_status: 'Checked in', is_on_break: Boolean(person.is_on_break), active_break_type: person.active_break_type || null, is_available: !unavailable, availability_reason }];
    });
    return res.json({ success: true, consultants });
  } catch (error) {
    console.error('Walk-in consultant lookup error:', error.message);
    return res.status(error.status || 502).json({ success: false, message: error.status ? error.message : 'Could not retrieve live HRMS check-ins' });
  }
};

const lookupCustomer = async (req, res) => {
  try {
    await walkinModel.ensureTables();
    const phone = normalizePhone(req.query.mobile);
    if (phone.length < 10) return res.status(400).json({ success: false, message: 'Enter a valid mobile number' });
    const result = await pool.query(`
      SELECT l.id, l.lead_name, l.contact_number, l.service_type, l.gender,
             l.status, l.source, l.assigned_to, u.name AS consultant_name
      FROM leads l
      LEFT JOIN users u ON u.id = l.assigned_to
      WHERE RIGHT(regexp_replace(COALESCE(l.contact_number, ''), '\\D', '', 'g'), 10) = $1
      ORDER BY l.created_at DESC LIMIT 20
    `, [phone]);
    return res.json({ success: true, matches: result.rows });
  } catch (error) {
    console.error('Walk-in customer lookup error:', error);
    return res.status(500).json({ success: false, message: 'Customer lookup failed' });
  }
};

const listVisits = async (req, res) => {
  try {
    await walkinModel.ensureTables();
    const canManageWalkIns = ['mis-executive', 'chairman'].includes(String(req.user?.role || '').toLowerCase());
    const result = await pool.query(`
      SELECT v.*, l.lead_name, l.contact_number, l.email, l.status AS lead_status, u.name AS consultant_name
      FROM walk_in_visits v JOIN leads l ON l.id = v.lead_id
      LEFT JOIN users u ON u.id = v.assigned_to
      WHERE v.checked_in_at >= CURRENT_DATE
        AND ($1::boolean OR v.assigned_to = $2)
      ORDER BY v.checked_in_at DESC
    `, [canManageWalkIns, req.user.id]);
    return res.json({ success: true, visits: result.rows });
  } catch (error) {
    console.error('Walk-in queue error:', error);
    return res.status(500).json({ success: false, message: 'Could not load walk-in queue' });
  }
};

const getVisitDetails = async (req, res) => {
  try {
    const visit = await walkinModel.getVisit(req.params.id);
    if (!visit) return res.status(404).json({ success: false, message: 'Walk-in visit not found' });
    const canManageWalkIns = ['mis-executive', 'chairman'].includes(String(req.user?.role || '').toLowerCase());
    if (!canManageWalkIns && Number(visit.assigned_to) !== Number(req.user.id)) {
      return res.status(403).json({ success: false, message: 'You can only view walk-ins assigned to you' });
    }
    return res.json({ success: true, visit });
  } catch (error) {
    console.error('Walk-in details error:', error);
    return res.status(500).json({ success: false, message: 'Could not load walk-in details' });
  }
};

const assignVisit = async (req, res) => {
  const client = await pool.connect();
  try {
    await walkinModel.ensureTables();
    const role = String(req.user.role || '').toLowerCase();
    if (!['mis-executive', 'chairman'].includes(role)) {
      return res.status(403).json({ success: false, message: 'Only MIS executives or the Chairman can assign walk-ins' });
    }
    const consultantId = Number(req.body.consultant_id);
    const reason = String(req.body.reason || 'Reception assignment').trim();
    const visitResult = await client.query('SELECT * FROM walk_in_visits WHERE id=$1', [req.params.id]);
    const visit = visitResult.rows[0];
    if (!visit) return res.status(404).json({ success: false, message: 'Walk-in visit not found' });
    if (!['Waiting', 'Assigned'].includes(visit.status)) return res.status(409).json({ success: false, message: 'This visit can no longer be reassigned' });
    const hrmsPeople = (await checkedInHrmsEmployees()).filter((person) => !person.is_on_break);
    const emails = hrmsPeople.map((person) => String(person.email || '').toLowerCase()).filter(Boolean);
    const departmentId = await departmentModel.getDepartmentIdByServiceType(toRoutingService(visit.service_type));
    if (!consultantId || !departmentId || !emails.length) return res.status(409).json({ success: false, message: 'No checked-in consultant is available for this service' });
    const available = await client.query(`
      SELECT u.id FROM users u JOIN department_staff ds ON ds.staff_id=u.id
      LEFT JOIN staff_meeting_mode mm ON mm.staff_id=u.id
      WHERE u.id=$1 AND LOWER(u.email)=ANY($2::text[]) AND LOWER(COALESCE(u.status,'active'))='active'
        AND ds.department_id=$3 AND ds.is_online=true
        AND (mm.staff_id IS NULL OR mm.in_meeting=false OR mm.updated_at<CURRENT_DATE)
        AND NOT EXISTS (SELECT 1 FROM walk_in_visits w WHERE w.assigned_to=u.id AND w.id<>$4 AND w.status=ANY(ARRAY['Accepted','In Consultation']))
    `, [consultantId, emails, departmentId, visit.id]);
    if (!available.rowCount) return res.status(409).json({ success: false, message: 'Selected consultant is no longer checked in or available (including break status). Refresh the list.' });
    await client.query('BEGIN');
    await client.query(`UPDATE walk_in_visits SET assigned_to=$1, assigned_at=NOW(), status='Assigned', assignment_notified_at=NULL, updated_at=NOW() WHERE id=$2`, [consultantId, visit.id]);
    await client.query(`UPDATE leads SET assigned_to=$1, assigned_by=$2, department_id=$3, assigned_at=NOW(), updated_at=NOW() WHERE id=$4`, [consultantId, req.user.id, departmentId, visit.lead_id]);
    await client.query(`INSERT INTO lead_assignment_history (lead_id,assigned_to,assigned_by,reason) VALUES ($1,$2,$3,$4)`, [visit.lead_id, consultantId, req.user.id, reason]);
    await client.query(`INSERT INTO walk_in_events (visit_id,event_type,actor_id,details) VALUES ($1,'assigned',$2,$3::jsonb)`, [visit.id, req.user.id, JSON.stringify({ consultant_id: consultantId, reason })]);
    await client.query('COMMIT');
    return res.json({ success: true, visit: await walkinModel.getVisit(visit.id) });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('Walk-in assignment error:', error);
    return res.status(error.status || 500).json({ success: false, message: error.status ? error.message : 'Could not assign walk-in' });
  } finally { client.release(); }
};

const getNewAssignments = async (req, res) => {
  try {
    await walkinModel.ensureTables();
    const result = await pool.query(`
      SELECT v.id, v.lead_id, v.purpose, v.service_type, v.assigned_at,
             l.lead_name, l.contact_number, u.name AS consultant_name
      FROM walk_in_visits v
      JOIN leads l ON l.id = v.lead_id
      LEFT JOIN users u ON u.id = v.assigned_to
      WHERE v.assigned_to = $1
        AND v.status = 'Assigned'
        AND v.assigned_at >= CURRENT_DATE
        AND v.assignment_notified_at IS NULL
      ORDER BY v.assigned_at ASC
    `, [req.user.id]);
    return res.json({ success: true, assignments: result.rows });
  } catch (error) {
    console.error('Walk-in assignment notification lookup error:', error);
    return res.status(500).json({ success: false, message: 'Could not load new walk-in assignments' });
  }
};

const markAssignmentNotified = async (req, res) => {
  try {
    await walkinModel.ensureTables();
    await pool.query(`
      UPDATE walk_in_visits
      SET assignment_notified_at = NOW()
      WHERE id = $1 AND assigned_to = $2
        AND status = 'Assigned' AND assignment_notified_at IS NULL
    `, [req.params.id, req.user.id]);
    return res.json({ success: true });
  } catch (error) {
    console.error('Walk-in assignment notification update error:', error);
    return res.status(500).json({ success: false, message: 'Could not mark walk-in assignment as notified' });
  }
};

const registerVisit = async (req, res) => {
  const client = await pool.connect();
  let transactionStarted = false;
  try {
    if (!['mis-executive', 'chairman'].includes(String(req.user?.role || '').toLowerCase())) {
      return res.status(403).json({ success: false, message: 'Only MIS executives or the Chairman can register walk-ins' });
    }
    await walkinModel.ensureTables();
    const { name, mobile, purpose, service, gender: rawGender, lead_id: suppliedLeadId, previous_lead_id: previousLeadId, consultant_id: consultantId, create_new_service: createNewService, destination_country: destinationCountry, interested_countries: interestedCountries } = req.body;
    const phone = normalizePhone(mobile);
    const gender = String(rawGender || '').trim() || null;
    const destCountries = (Array.isArray(interestedCountries) ? interestedCountries : (destinationCountry ? [destinationCountry] : []))
      .map((c) => String(c || '').trim()).filter(Boolean);
    if (!String(name || '').trim() || phone.length < 10 || !allowedPurposes.includes(purpose) || !String(service || '').trim()) {
      return res.status(400).json({ success: false, message: 'Name, valid mobile, purpose, and service are required' });
    }
    if (gender && !allowedGenders.includes(gender)) return res.status(400).json({ success: false, message: 'Choose a valid gender option' });
    let assignedId = Number(consultantId) || null;
    let departmentId = null;
    if (!isUnverifiedService(service)) {
      const employees = (await checkedInHrmsEmployees()).filter((employee) => !employee.is_on_break);
      departmentId = await departmentModel.getDepartmentIdByServiceType(toRoutingService(service));
      if (!departmentId) return res.status(400).json({ success: false, message: 'No CRM routing department is configured for this service' });
      const validEmails = employees.map((employee) => String(employee.email || '').toLowerCase()).filter(Boolean);
      const eligible = await client.query(`
        SELECT u.id FROM users u JOIN department_staff ds ON ds.staff_id = u.id
        LEFT JOIN staff_meeting_mode mm ON mm.staff_id = u.id
        WHERE LOWER(u.email) = ANY($1::text[])
          AND LOWER(COALESCE(u.status,'active'))='active' AND ds.department_id=$2 AND ds.is_online=true
          AND (mm.staff_id IS NULL OR mm.in_meeting=false OR mm.updated_at<CURRENT_DATE)
          AND NOT EXISTS (SELECT 1 FROM walk_in_visits w WHERE w.assigned_to=u.id AND w.status=ANY(ARRAY['Accepted','In Consultation']))
        ORDER BY ds.last_assigned_at ASC NULLS FIRST, u.id ASC
      `, [validEmails, departmentId]);
      const availableIds = eligible.rows.map((row) => row.id);
      if (assignedId && !availableIds.includes(assignedId)) return res.status(409).json({ success: false, message: 'Selected consultant is no longer checked in or available. Refresh the list.' });
      if (!assignedId) assignedId = availableIds[0] || null;
    }

    await client.query('BEGIN');
    transactionStarted = true;
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [phone]);
    let leadId = Number(suppliedLeadId) || null;
    let leadWasCreated = false;
    if (leadId) {
      const linked = await client.query(`SELECT id FROM leads WHERE id = $1 AND RIGHT(regexp_replace(COALESCE(contact_number, ''), '\\D', '', 'g'), 10) = $2`, [leadId, phone]);
      if (!linked.rowCount) throw Object.assign(new Error('Selected CRM record does not match this mobile number'), { status: 400 });
      if (gender) await client.query('UPDATE leads SET gender=COALESCE(gender,$1) WHERE id=$2', [gender, leadId]);
      if (destCountries.length) {
        await client.query(`UPDATE leads SET interested_countries=$1::jsonb, updated_at=NOW() WHERE id=$2 AND (interested_countries IS NULL OR interested_countries IN ('[]'::jsonb,'null'::jsonb))`, [JSON.stringify(destCountries), leadId]);
      }
    } else {
      const existing = await client.query(`SELECT id, service_type FROM leads WHERE RIGHT(regexp_replace(COALESCE(contact_number, ''), '\\D', '', 'g'), 10) = $1 ORDER BY created_at DESC`, [phone]);
      if (existing.rowCount) {
        if (!createNewService) {
          await client.query('ROLLBACK'); transactionStarted = false;
          return res.status(409).json({ success: false, message: 'This customer already exists. Continue with an existing enquiry or choose a new service.', lead_id: existing.rows[0].id });
        }
        const requestedService = toRoutingService(service).trim().toLowerCase();
        const sameService = existing.rows.some((row) => String(row.service_type || '').trim().toLowerCase() === requestedService);
        if (sameService) {
          await client.query('ROLLBACK'); transactionStarted = false;
          return res.status(409).json({ success: false, message: 'This customer already has an enquiry for this service. Continue with the existing enquiry.' });
        }
      }
      let previousLead = null;
      if (createNewService && existing.rowCount) {
        if (!previousLeadId) throw Object.assign(new Error('Select the existing customer record before starting a new service enquiry'), { status: 400 });
        const previousResult = await client.query(`
          SELECT lead_name, alternate_contact_number, email, gender,
                 education_qualification, work_experience, work_description,
                 interested_countries::text AS interested_countries
          FROM leads
          WHERE id=$1 AND RIGHT(regexp_replace(COALESCE(contact_number, ''), '\\D', '', 'g'), 10)=$2
        `, [previousLeadId, phone]);
        if (!previousResult.rowCount) throw Object.assign(new Error('Selected previous enquiry does not match this mobile number'), { status: 400 });
        previousLead = previousResult.rows[0];
      }
      const lead = await client.query(`
        INSERT INTO leads (
          lead_name,contact_number,alternate_contact_number,email,gender,source,
          education_qualification,work_experience,work_description,interested_countries,
          service_type,branch,created_by,status
        )
        VALUES ($1,$2,$3,$4,$5,'Walk-in',$6,$7,$8,$9::jsonb,$10,$11,$12,'New') RETURNING id
      `, [
        String(previousLead?.lead_name || name).trim(), String(mobile).trim(),
        previousLead?.alternate_contact_number || null, previousLead?.email || null,
        gender || previousLead?.gender || null, previousLead?.education_qualification || null,
        previousLead?.work_experience || null, previousLead?.work_description || null,
        previousLead?.interested_countries || (destCountries.length ? JSON.stringify(destCountries) : '[]'), isUnverifiedService(service) ? null : toRoutingService(service),
        req.user.location || null, req.user.id,
      ]);
      leadId = lead.rows[0].id;
      leadWasCreated = true;
    }
    if (leadWasCreated && assignedId && departmentId) {
      await client.query(`
        UPDATE leads SET assigned_to=$1, assigned_by=$2, department_id=$3,
          assigned_at=NOW(), sla_deadline=NOW()+INTERVAL '30 minutes', updated_at=NOW()
        WHERE id=$4
      `, [assignedId, req.user.id, departmentId, leadId]);
      await client.query(`
        INSERT INTO lead_assignment_history (lead_id,assigned_to,assigned_by,reason)
        VALUES ($1,$2,$3,'walk_in')
      `, [leadId, assignedId, req.user.id]);
    }
    const inserted = await client.query(`
      INSERT INTO walk_in_visits (lead_id, purpose, service_type, gender, status, assigned_to, assigned_at, created_by, country)
      VALUES ($1,$2,$3,$4,$5,$6,CASE WHEN $6::int IS NULL THEN NULL ELSE NOW() END,$7,$8)
      RETURNING id
    `, [leadId, purpose, service, gender, assignedId ? 'Assigned' : 'Waiting', assignedId, req.user.id, destCountries[0] || null]);
    await client.query(`INSERT INTO walk_in_events (visit_id,event_type,actor_id,details) VALUES ($1,'checked_in',$2,'{}'::jsonb)`, [inserted.rows[0].id, req.user.id]);
    if (assignedId) await client.query(`INSERT INTO walk_in_events (visit_id,event_type,actor_id,details) VALUES ($1,'assigned',$2,$3::jsonb)`, [inserted.rows[0].id, req.user.id, JSON.stringify({ consultant_id: assignedId })]);
    if (assignedId && departmentId) await client.query('UPDATE department_staff SET last_assigned_at=NOW() WHERE department_id=$1 AND staff_id=$2', [departmentId, assignedId]);
    await client.query('COMMIT');
    transactionStarted = false;
    const visit = await walkinModel.getVisit(inserted.rows[0].id);
    return res.status(201).json({ success: true, visit });
  } catch (error) {
    if (transactionStarted) await client.query('ROLLBACK').catch(() => {});
    console.error('Walk-in registration error:', error);
    return res.status(error.status || 500).json({ success: false, message: error.status ? error.message : 'Could not register walk-in' });
  } finally { client.release(); }
};

const updateVisit = async (req, res) => {
  const client = await pool.connect();
  try {
    await walkinModel.ensureTables();
    const id = Number(req.params.id);
    const { action, outcome, summary, confirmed_service, country, followup_date, followup_time, closure_reason, lead_status } = req.body;
    const result = await client.query('SELECT * FROM walk_in_visits WHERE id=$1', [id]);
    const visit = result.rows[0];
    if (!visit) return res.status(404).json({ success: false, message: 'Walk-in visit not found' });
    const userId = Number(req.user.id);
    if (['accept', 'start', 'end', 'feedback'].includes(action) && Number(visit.assigned_to) !== userId) {
      return res.status(403).json({ success: false, message: 'Only the assigned consultant can update this visit' });
    }
    const transitions = {
      accept: { from: ['Assigned'], to: 'Accepted', column: 'accepted_at' },
      start: { from: ['Accepted'], to: 'In Consultation', column: 'started_at' },
      end: { from: ['In Consultation'], to: 'Awaiting Feedback', column: 'ended_at' },
      feedback: { from: ['Awaiting Feedback'], to: 'Completed', column: 'feedback_at' },
    };
    const transition = transitions[action];
    if (!transition) return res.status(400).json({ success: false, message: 'Unsupported visit action' });
    if (!transition.from.includes(visit.status)) return res.status(409).json({ success: false, message: `Cannot ${action} a visit in ${visit.status} status` });
    if (action === 'feedback') {
      if (!['Interested', 'Follow-up Required', 'Converted', 'Not Interested', 'Ineligible', 'Other'].includes(outcome) || String(summary || '').trim().length < 8) {
        return res.status(400).json({ success: false, message: 'Choose an outcome and enter a meaningful summary (at least 8 characters)' });
      }
      if (!['New', 'Warm', 'Cold', 'Prospect', 'HOLD', 'Pending Agreement', 'Closed', 'Dead'].includes(lead_status)) {
        return res.status(400).json({ success: false, message: 'Choose a valid CRM lead status' });
      }
      const activeEnquiry = ['Interested', 'Follow-up Required'].includes(outcome);
      if (activeEnquiry && (!followup_date || !followup_time)) return res.status(400).json({ success: false, message: 'Set the next follow-up date and time for an active enquiry' });
      if (!activeEnquiry && !String(closure_reason || '').trim()) return res.status(400).json({ success: false, message: 'A closure reason is required when no follow-up is planned' });
    }
    if (action === 'feedback' && followup_date && followup_time) {
      await leadModel.ensureLeadFollowupsTable();
    }
    await client.query('BEGIN');
    const updateFields = [`status=$1`, `${transition.column}=NOW()`, 'updated_at=NOW()'];
    const params = [transition.to];
    if (action === 'feedback') {
      for (const [column, value] of Object.entries({ outcome, summary: String(summary).trim(), confirmed_service: confirmed_service || visit.service_type, country: country || null, closure_reason: closure_reason || null })) {
        params.push(value); updateFields.push(`${column}=$${params.length}`);
      }
    }
    params.push(id);
    await client.query(`UPDATE walk_in_visits SET ${updateFields.join(', ')} WHERE id=$${params.length}`, params);
    await client.query('INSERT INTO walk_in_events (visit_id,event_type,actor_id,details) VALUES ($1,$2,$3,$4::jsonb)', [id, action, userId, JSON.stringify(action === 'feedback' ? { outcome, lead_status, summary, confirmed_service, country, followup_date, followup_time, closure_reason } : {})]);
    if (action === 'feedback' && followup_date && followup_time) {
      await leadModel.supersedeOpenLeadFollowups(visit.lead_id, followup_date, followup_time, client);
      await client.query(`INSERT INTO lead_followups (lead_id,created_by,remark,followup_date,followup_time) VALUES ($1,$2,$3,$4,$5)`, [visit.lead_id, userId, `Walk-in follow-up: ${String(summary).trim()}`, followup_date, followup_time]);
    }
    if (action === 'feedback') {
      const followupText = followup_date && followup_time ? ` Follow-up: ${followup_date} ${followup_time}.` : '';
      const serviceText = confirmed_service ? ` Confirmed service: ${confirmed_service}.` : '';
      const countryText = country ? ` Country: ${country}.` : '';
      const closureText = closure_reason ? ` Closure reason: ${String(closure_reason).trim()}.` : '';
      const historyRemark = `Walk-in feedback — Outcome: ${outcome}. ${String(summary).trim()}.${serviceText}${countryText}${followupText}${closureText}`;
      await client.query(`UPDATE leads SET status=$1, last_remark=$2, updated_at=NOW() WHERE id=$3`, [lead_status, historyRemark, visit.lead_id]);
      await client.query(`
        INSERT INTO lead_notes (lead_id, remark, stage, add_to_reminder, reminder_date, reminder_time, commented_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7)
      `, [visit.lead_id, historyRemark, lead_status, Boolean(followup_date && followup_time), followup_date || null, followup_time || null, userId]);
    }
    await client.query('COMMIT');
    return res.json({ success: true, visit: await walkinModel.getVisit(id) });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('Walk-in update error:', error);
    return res.status(500).json({ success: false, message: 'Could not update walk-in visit' });
  } finally { client.release(); }
};

module.exports = { getConsultants, lookupCustomer, listVisits, getVisitDetails, assignVisit, getNewAssignments, markAssignmentNotified, registerVisit, updateVisit };
