const pool = require('../config/db');
const { getCheckedInHrmsEmails } = require('../utils/hrmsAttendance');
const latestActivityExpression = `GREATEST(
  l.updated_at,
  COALESCE((SELECT MAX(n.created_at) FROM lead_notes n WHERE n.lead_id = l.id), l.updated_at),
  COALESCE((SELECT MAX(f.created_at) FROM lead_followups f WHERE f.lead_id = l.id), l.updated_at)
)`;
const latestActivityColumn = `${latestActivityExpression} AS latest_activity_at`;

let leadFollowupsTableReady;
const ensureLeadFollowupsTable = () => {
  if (!leadFollowupsTableReady) {
    leadFollowupsTableReady = (async () => {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS lead_followups (
          id SERIAL PRIMARY KEY,
          lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
          created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          remark TEXT NOT NULL,
          followup_date DATE NOT NULL,
          followup_time TIME NOT NULL,
          done BOOLEAN NOT NULL DEFAULT false,
          completion_remark TEXT,
          completed_at TIMESTAMPTZ,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);
      await pool.query(`
        CREATE INDEX IF NOT EXISTS lead_followups_lead_date_idx
        ON lead_followups (lead_id, followup_date)
      `);
    })().catch((err) => {
      leadFollowupsTableReady = null;
      throw err;
    });
  }
  return leadFollowupsTableReady;
};

// ── Create a new lead / enquiry ─────────────────────────────────────────────
const createLead = async (data, createdBy) => {
  const {
    lead_name,
    contact_number,
    alternate_contact_number,
    email,
    gender,
    source,
    education_qualification,
    work_experience,
    work_description,
    interested_countries, // array e.g. ["Germany", "Canada"]
    service_type,
    branch,
  } = data;

  const result = await pool.query(
    `INSERT INTO leads
      (lead_name, contact_number, alternate_contact_number, email, gender,
       source, education_qualification, work_experience, work_description,
       interested_countries, service_type, branch, created_by, status)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'New')
     RETURNING *`,
    [
      lead_name,
      contact_number,
      alternate_contact_number || null,
      email || null,
      gender || null,
      source,
      education_qualification || null,
      work_experience || null,
      work_description || null,
      JSON.stringify(interested_countries || []),
      service_type || null,
      branch || null,
      createdBy,
    ]
  );
  return result.rows[0];
};

// ── Get all leads — role aware ──────────────────────────────────────────────
// Chairman / Admin -> sees everything
// Employee         -> sees only leads created by them OR assigned to them
const getAllLeads = async ({ role, userId, filters = {}, includeHistory = false, pagination }) => {
  if (
    includeHistory ||
    filters.employeeIds?.length ||
    filters.followup ||
    filters.followupDate
  ) {
    await ensureLeadFollowupsTable();
  }

  await ensureLeadFollowupsTable(); // the next follow-up column below needs this table
  const values = [];
  const conditions = [];

  if (filters.excludeDead) conditions.push(`l.status <> 'Dead'`);

if (role !== 'chairman' && role !== 'mis-executive') {
    values.push(userId, userId);
    conditions.push(`(l.created_by = $${values.length - 1} OR l.assigned_to = $${values.length})`);
  }

  if (filters.statuses?.length) {
    values.push(filters.statuses);
    conditions.push(`l.status = ANY($${values.length}::text[])`);
  } else if (filters.status) {
    values.push(filters.status);
    conditions.push(`l.status = $${values.length}`);
  }
  if (filters.employeeIds?.length) {
    values.push(filters.employeeIds);
    conditions.push(`(
      l.assigned_to = ANY($${values.length}::int[])
      OR l.created_by = ANY($${values.length}::int[])
      OR EXISTS (
        SELECT 1 FROM lead_notes ef
        WHERE ef.lead_id = l.id AND ef.commented_by = ANY($${values.length}::int[])
      )
      OR EXISTS (
        SELECT 1 FROM lead_followups ef
        WHERE ef.lead_id = l.id AND ef.created_by = ANY($${values.length}::int[])
      )
    )`);
  }
  if (filters.serviceCategory === 'study' || filters.serviceCategory === 'immigration') {
    values.push(filters.serviceCategory === 'study' ? '%study%' : '%immigra%');
    conditions.push(`(l.service_type ILIKE $${values.length} OR d.name ILIKE $${values.length})`);
  }
  if (filters.department) {
    values.push(filters.department);
    conditions.push(`d.name = $${values.length}`);
  }
  if (filters.followup === 'with') {
    conditions.push(`(
      EXISTS (SELECT 1 FROM lead_notes fn WHERE fn.lead_id = l.id)
      OR EXISTS (SELECT 1 FROM lead_followups fn WHERE fn.lead_id = l.id)
    )`);
  } else if (filters.followup === 'without') {
    conditions.push(`(
      NOT EXISTS (SELECT 1 FROM lead_notes fn WHERE fn.lead_id = l.id)
      AND NOT EXISTS (SELECT 1 FROM lead_followups fn WHERE fn.lead_id = l.id)
    )`);
  } else if (filters.followup === 'pending') {
    let followupDateCondition = '';
    let reminderDateCondition = '';
    if (filters.followupDate) {
      values.push(filters.followupDate);
      followupDateCondition = ` AND fn.followup_date = $${values.length}::date`;
      reminderDateCondition = ` AND fn.reminder_date = $${values.length}::date`;
    }
    conditions.push(`(
      EXISTS (
        SELECT 1 FROM lead_followups fn
        WHERE fn.lead_id = l.id AND COALESCE(fn.done, false) = false${followupDateCondition}
      )
      OR EXISTS (
        SELECT 1 FROM lead_notes fn
        WHERE fn.lead_id = l.id AND fn.add_to_reminder = true
          AND fn.reminder_date IS NOT NULL AND COALESCE(fn.dismissed, false) = false${reminderDateCondition}
      )
    )`);
  } else if (filters.followup === 'completed') {
    let followupDateCondition = '';
    let reminderDateCondition = '';
    if (filters.followupDate) {
      values.push(filters.followupDate);
      followupDateCondition = ` AND fn.followup_date = $${values.length}::date`;
      reminderDateCondition = ` AND fn.reminder_date = $${values.length}::date`;
    }
    conditions.push(`(
      EXISTS (
        SELECT 1 FROM lead_followups fn
        WHERE fn.lead_id = l.id AND fn.done = true
          ${followupDateCondition}
      )
      OR EXISTS (
        SELECT 1 FROM lead_notes fn
        WHERE fn.lead_id = l.id AND fn.add_to_reminder = true
          AND fn.reminder_date IS NOT NULL AND fn.dismissed = true${reminderDateCondition}
      )
    )`);
  }
  if (filters.followupDate && !['pending', 'completed'].includes(filters.followup)) {
    values.push(filters.followupDate);
    conditions.push(`(
      EXISTS (
        SELECT 1 FROM lead_notes fn
        WHERE fn.lead_id = l.id
          AND (fn.created_at::date = $${values.length}::date OR fn.reminder_date = $${values.length}::date)
      )
      OR EXISTS (
        SELECT 1 FROM lead_followups fn
        WHERE fn.lead_id = l.id AND fn.followup_date = $${values.length}::date
      )
    )`);
  }
  if (filters.source) {
    values.push(filters.source);
    conditions.push(`l.source = $${values.length}`);
  }
  if (filters.branch) {
    values.push(filters.branch);
    conditions.push(`l.branch = $${values.length}`);
  }
  if (filters.keyword) {
    values.push(`%${filters.keyword}%`);
    conditions.push(
      `(l.lead_name ILIKE $${values.length} OR l.email ILIKE $${values.length} OR l.contact_number ILIKE $${values.length})`
    );
  }
  if (filters.dateFrom && filters.dateTo) {
    values.push(filters.dateFrom, filters.dateTo);
    const dateColumns = {
      created: 'l.created_at',
      assigned: 'l.assigned_at',
      updated: latestActivityExpression,
    };
    const dateColumn = dateColumns[filters.dateField] || dateColumns.created;
    conditions.push(`${dateColumn}::date BETWEEN $${values.length - 1} AND $${values.length}`);
  }

  const whereClause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

  // Urgency-first ordering: SLA breach → fresh lead with no response →
  // follow-up due today → normal → closed/dead bottom.
  const slaUrgentExpr = `l.sla_deadline IS NOT NULL
              AND l.sla_deadline < NOW() + INTERVAL '10 minutes'
              AND NOT EXISTS (SELECT 1 FROM lead_notes fn WHERE fn.lead_id = l.id AND fn.created_at::date = CURRENT_DATE)
              AND NOT EXISTS (SELECT 1 FROM lead_followups fn WHERE fn.lead_id = l.id AND fn.created_at::date = CURRENT_DATE)`;
  const priorityRankExpr = `CASE
         WHEN l.status IN ('Closed','Dead','CONVERTED','VISA APPROVED','Pending Agreement') THEN 4
         WHEN ${slaUrgentExpr} THEN 0
         WHEN l.assigned_at IS NOT NULL
              AND l.assigned_at > NOW() - INTERVAL '30 minutes'
              AND NOT EXISTS (SELECT 1 FROM lead_notes fn WHERE fn.lead_id = l.id AND fn.created_at > l.assigned_at)
              AND NOT EXISTS (SELECT 1 FROM lead_followups fn WHERE fn.lead_id = l.id AND fn.created_at > l.assigned_at)
           THEN 1
         WHEN (SELECT to_char(f.followup_date, 'YYYY-MM-DD') FROM lead_followups f
               WHERE f.lead_id = l.id AND COALESCE(f.done, false) = false
               ORDER BY f.followup_date, f.followup_time LIMIT 1)
              = to_char(CURRENT_DATE, 'YYYY-MM-DD') THEN 2
         ELSE 3
       END`;
  const priorityOrderBy = `
     ORDER BY
       ${priorityRankExpr},
       CASE WHEN ${slaUrgentExpr} THEN l.sla_deadline END ASC NULLS LAST,
       l.created_at DESC`;

  const latestFeedbackColumn = `(
            SELECT activity.remark
            FROM (
              SELECT n.remark, n.created_at, n.id, 0 AS source_priority
              FROM lead_notes n
              WHERE n.lead_id = l.id
              UNION ALL
              SELECT f.remark, f.created_at, f.id, 1
              FROM lead_followups f
              WHERE f.lead_id = l.id
            ) activity
            ORDER BY activity.created_at DESC, activity.id DESC, activity.source_priority DESC
            LIMIT 1
          ) AS latest_feedback`;

  const historyColumns = includeHistory
    ? `,
            (SELECT string_agg(
               to_char(n.created_at, 'YYYY-MM-DD HH24:MI') || ' — ' ||
               COALESCE(u.name, 'Unknown') || ': ' || n.remark,
               E'\\n' ORDER BY n.created_at DESC, n.id DESC
             )
             FROM lead_notes n
             LEFT JOIN users u ON u.id = n.commented_by
             WHERE n.lead_id = l.id) AS followup_history,
            (SELECT string_agg(
               to_char(f.followup_date, 'YYYY-MM-DD') || ' ' ||
               to_char(f.followup_time, 'HH24:MI') || ' — ' ||
               COALESCE(u.name, 'Unknown') || ': ' || f.remark ||
               CASE WHEN f.done AND f.completion_remark IS NOT NULL
                 THEN ' (Completed: ' || f.completion_remark || ')' ELSE '' END,
               E'\\n' ORDER BY f.followup_date DESC, f.followup_time DESC, f.created_at DESC
             )
             FROM lead_followups f
             LEFT JOIN users u ON u.id = f.created_by
             WHERE f.lead_id = l.id) AS scheduled_followup_history`
    : '';

  const joins = `
     FROM leads l
     LEFT JOIN users cb ON cb.id = l.created_by
     LEFT JOIN users ab ON ab.id = l.assigned_by
     LEFT JOIN users at ON at.id = l.assigned_to
     LEFT JOIN departments d ON d.id = l.department_id`;

  if (pagination) {
    const countResult = await pool.query(
      `SELECT COUNT(*) AS total ${joins} ${whereClause}`,
      values
    );
    const pageValues = [...values, pagination.limit, pagination.offset];
    const result = await pool.query(
      `SELECT l.*,
            (SELECT COUNT(*) FROM lead_notes n WHERE n.lead_id = l.id) AS notes_count,
            ${latestActivityColumn},
            (SELECT to_char(f.followup_date, 'YYYY-MM-DD') FROM lead_followups f
             WHERE f.lead_id = l.id AND COALESCE(f.done, false) = false
             ORDER BY f.followup_date, f.followup_time LIMIT 1) AS next_followup_date,
            ${latestFeedbackColumn}
            ${historyColumns},
            cb.name AS created_by_name,
            ab.name AS assigned_by_name,
            at.name AS assigned_to_name
           ${joins}
           ${whereClause}
           ${priorityOrderBy}
           LIMIT $${pageValues.length - 1} OFFSET $${pageValues.length}`,
      pageValues
    );
    return { leads: result.rows, total: Number(countResult.rows[0].total) };
  }

  const result = await pool.query(
    `SELECT l.*,
            (SELECT COUNT(*) FROM lead_notes n WHERE n.lead_id = l.id) AS notes_count,
            ${latestActivityColumn},
            (SELECT to_char(f.followup_date, 'YYYY-MM-DD') FROM lead_followups f
             WHERE f.lead_id = l.id AND COALESCE(f.done, false) = false
             ORDER BY f.followup_date, f.followup_time LIMIT 1) AS next_followup_date,
            ${latestFeedbackColumn}
            ${historyColumns},
            cb.name AS created_by_name,
            ab.name AS assigned_by_name,
            at.name AS assigned_to_name
     ${joins}
     ${whereClause}
     ${priorityOrderBy}`,
    values
  );
  return result.rows;
};

const getLeadById = async (id) => {
  const result = await pool.query(
    `SELECT l.*, ${latestActivityColumn}
     FROM leads l WHERE l.id = $1`,
    [id]
  );
  return result.rows[0];
};

const getLeadFollowups = async (leadId) => {
  await ensureLeadFollowupsTable();
  const result = await pool.query(
    `SELECT f.id, f.lead_id, 'followup'::text AS source, f.created_by,
            f.remark, f.followup_date AS reminder_date, f.followup_time AS reminder_time,
            f.done, f.completion_remark, f.created_at,
            u.name AS created_by_name, NULL::text AS commented_by_name
     FROM lead_followups f
     LEFT JOIN users u ON u.id = f.created_by
     WHERE f.lead_id = $1

     UNION ALL

     SELECT n.id, n.lead_id, 'reminder'::text AS source, n.commented_by AS created_by,
            n.remark, n.reminder_date, n.reminder_time, n.dismissed AS done,
            NULL::text AS completion_remark, n.created_at,
            u.name AS created_by_name, u.name AS commented_by_name
     FROM lead_notes n
     LEFT JOIN users u ON u.id = n.commented_by
     WHERE n.lead_id = $1 AND n.add_to_reminder = true AND n.reminder_date IS NOT NULL

     ORDER BY reminder_date DESC, reminder_time DESC, created_at DESC`,
    [leadId]
  );
  return result.rows;
};

const getLeadFollowupById = async (id) => {
  await ensureLeadFollowupsTable();
  const result = await pool.query('SELECT * FROM lead_followups WHERE id = $1', [id]);
  return result.rows[0];
};

const supersedeOpenLeadFollowups = async (leadId, followupDate, followupTime, db = pool) => {
  await ensureLeadFollowupsTable();
  const result = await db.query(
    `UPDATE lead_followups
     SET done = true,
         completion_remark = $2,
         completed_at = NOW()
     WHERE lead_id = $1 AND done = false`,
    [leadId, `Superseded by follow-up scheduled for ${followupDate} ${followupTime}`]
  );
  await db.query(
    `UPDATE lead_notes
     SET dismissed = true
     WHERE lead_id = $1 AND add_to_reminder = true AND dismissed = false`,
    [leadId]
  );
  return result;
};

const addLeadFollowup = async (leadId, data, createdBy) => {
  await ensureLeadFollowupsTable();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await supersedeOpenLeadFollowups(leadId, data.followup_date, data.followup_time, client);
    const result = await client.query(
      `INSERT INTO lead_followups (lead_id, created_by, remark, followup_date, followup_time)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING *`,
      [leadId, createdBy, data.remarks.trim(), data.followup_date, data.followup_time]
    );
    await client.query(
      `UPDATE leads SET updated_at = NOW() WHERE id = $1`,
      [leadId]
    );
    await client.query('COMMIT');
    return result.rows[0];
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
};

const markLeadFollowupDone = async (id, completionRemark) => {
  await ensureLeadFollowupsTable();
  const result = await pool.query(
    `UPDATE lead_followups
     SET done = true, completion_remark = $2, completed_at = NOW()
     WHERE id = $1
     RETURNING *`,
    [id, completionRemark]
  );
  return result.rows[0];
};

// Follow-up activity: entries RECORDED within a date range (not entries scheduled for that day)
const getFollowupActivity = async ({ role, userId, from, to, employeeIds = [] }) => {
  await ensureLeadFollowupsTable();
  const scopeUserId = role === 'chairman' || role === 'mis-executive' ? null : String(userId);
  const result = await pool.query(
    `WITH activity AS (
       SELECT (f.created_at AT TIME ZONE 'Asia/Kolkata') AS recorded_at,
              f.created_by::text AS author_id, u.name AS recorded_by,
              f.lead_id, l.lead_name, l.contact_number, l.service_type,
              'Follow-up'::text AS entry_type, f.remark,
              to_char(f.followup_date, 'YYYY-MM-DD') AS scheduled_date,
              to_char(f.followup_time, 'HH24:MI') AS scheduled_time,
              CASE WHEN f.done THEN 'Done' ELSE 'Open' END AS status,
              f.completion_remark
       FROM lead_followups f
       JOIN leads l ON l.id = f.lead_id
       LEFT JOIN users u ON u.id = f.created_by
       WHERE (f.created_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN $1::date AND $2::date

       UNION ALL

       SELECT (n.created_at AT TIME ZONE 'Asia/Kolkata') AS recorded_at,
              n.commented_by::text AS author_id, u.name AS recorded_by,
              n.lead_id, l.lead_name, l.contact_number, l.service_type,
              'Reminder note'::text AS entry_type, n.remark,
              to_char(n.reminder_date, 'YYYY-MM-DD') AS scheduled_date,
              to_char(n.reminder_time, 'HH24:MI') AS scheduled_time,
              CASE WHEN n.dismissed THEN 'Dismissed' ELSE 'Open' END AS status,
              NULL::text AS completion_remark
       FROM lead_notes n
       JOIN leads l ON l.id = n.lead_id
       LEFT JOIN users u ON u.id = n.commented_by
       WHERE n.add_to_reminder = true
         AND (n.created_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN $1::date AND $2::date
     )
     SELECT * FROM activity
     WHERE ($3::text IS NULL OR author_id = $3::text)
       AND (cardinality($4::text[]) = 0 OR author_id = ANY($4::text[]))
     ORDER BY recorded_at DESC`,
    [from, to, scopeUserId, employeeIds]
  );
  return result.rows;
};

const getCalendarFollowups = async ({ role, userId, from, to }) => {
  await ensureLeadFollowupsTable();
  const scopeUserId = role === 'chairman' || role === 'mis-executive' ? null : String(userId);
  const result = await pool.query(
    `WITH calendar_events AS (
       SELECT 'followup-' || f.id::text AS id, f.lead_id, l.lead_name,
              to_char(f.followup_date, 'YYYY-MM-DD') AS date,
              to_char(f.followup_time, 'HH24:MI') AS time,
              f.remark, u.name AS agent_name, f.done, f.completion_remark,
              l.created_by, l.assigned_to, 0 AS source_priority
       FROM lead_followups f
       JOIN leads l ON l.id = f.lead_id
       LEFT JOIN users u ON u.id = f.created_by
       WHERE f.followup_date BETWEEN $1::date AND $2::date
         AND COALESCE(f.completion_remark, '') NOT LIKE 'Superseded by follow-up scheduled for %'

       UNION ALL

       SELECT 'reminder-' || n.id::text AS id, n.lead_id, l.lead_name,
              to_char(n.reminder_date, 'YYYY-MM-DD') AS date,
              to_char(n.reminder_time, 'HH24:MI') AS time,
              n.remark, u.name AS agent_name, false AS done, NULL::text AS completion_remark,
              l.created_by, l.assigned_to, 1 AS source_priority
       FROM lead_notes n
       JOIN leads l ON l.id = n.lead_id
       LEFT JOIN users u ON u.id = n.commented_by
       WHERE n.add_to_reminder = true AND n.dismissed = false
         AND n.reminder_date BETWEEN $1::date AND $2::date
     ), visible_events AS (
       SELECT * FROM calendar_events
       WHERE $3::text IS NULL
          OR created_by::text = $3::text
          OR assigned_to::text = $3::text
     )
     SELECT DISTINCT ON (lead_id)
            id, lead_id, lead_name, date, time, remark, agent_name, done, completion_remark
     FROM visible_events
     ORDER BY lead_id, done ASC, date DESC, time DESC, source_priority, id`,
    [from, to, scopeUserId]
  );
  return result.rows.sort((a, b) => a.date.localeCompare(b.date) || a.time.localeCompare(b.time));
};

// ── Assign a lead to a branch + staff member ────────────────────────────────
const assignLead = async (id, branch, staffId, assignedBy) => {
  const result = await pool.query(
    `UPDATE leads
     SET branch = $1, assigned_to = $2, assigned_by = $3, updated_at = NOW()
     WHERE id = $4
     RETURNING *`,
    [branch, staffId, assignedBy, id]
  );
  return result.rows[0];
};

// ── Bulk assign (checkbox multi-select like screenshot 5/6) ─────────────────
const assignLeadsBulk = async (ids, branch, staffId, assignedBy) => {
  const deptResult = await pool.query(
    `SELECT department_id FROM department_staff WHERE staff_id = $1 LIMIT 1`,
    [staffId]
  );
  const departmentId = deptResult.rows[0]?.department_id || null;

  const result = await pool.query(
    `UPDATE leads
     SET branch = $1, assigned_to = $2, assigned_by = $3, updated_at = NOW(),
         assigned_at = NOW(),
         sla_deadline = NOW() + INTERVAL '30 minutes',
         red_flag_triggered = false,
         department_id = $5
     WHERE id = ANY($4::int[])
     RETURNING *`,
    [branch, staffId, assignedBy, ids, departmentId]
  );

  // Logs this assignment so screenshot 4's "ASSIGNED HISTORY" table has data.
  await pool.query(
    `INSERT INTO lead_assignment_history (lead_id, branch, assigned_to, assigned_by)
     SELECT unnest($1::int[]), $2, $3, $4`,
    [ids, branch, staffId, assignedBy]
  );

  return result.rows;
};

// ── Update enquiry status (Warm/Cold/Prospect/HOLD/Pending Agreement/Dead) ──
const updateLeadStatus = async (id, status) => {
  const result = await pool.query(
    `UPDATE leads SET status = $1, updated_at = NOW() WHERE id = $2 RETURNING *`,
    [status, id]
  );
  return result.rows[0];
};

// ── Edit basic lead details (name, contacts, email, gender, source, country) ──
const updateLeadDetails = async (id, data) => {
  const result = await pool.query(
    `UPDATE leads SET
       lead_name = $1,
       contact_number = $2,
       alternate_contact_number = $3,
       email = $4,
       gender = $5,
       source = $6,
       interested_countries = $7::jsonb,
       updated_at = NOW()
     WHERE id = $8
     RETURNING *`,
    [
      data.lead_name,
      data.contact_number,
      data.alternate_contact_number || null,
      data.email || null,
      data.gender || null,
      data.source || null,
      JSON.stringify(data.interested_countries || []),
      id,
    ]
  );
  return result.rows[0];
};

// ── Notes (Add Notes dialog — screenshot 3) ─────────────────────────────────
const getNotesByLeadId = async (leadId) => {
  const result = await pool.query(
    `SELECT n.*, u.name AS commented_by_name
     FROM lead_notes n
     LEFT JOIN users u ON u.id = n.commented_by
     WHERE n.lead_id = $1
     ORDER BY n.created_at DESC`,
    [leadId]
  );
  return result.rows;
};

const addNoteToLead = async (leadId, data, commentedBy) => {
  const { remark, add_to_reminder, reminder_date, reminder_time } = data;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    if (add_to_reminder && reminder_date) {
      await supersedeOpenLeadFollowups(leadId, reminder_date, reminder_time || '', client);
    }
    const result = await client.query(
      `INSERT INTO lead_notes
        (lead_id, remark, add_to_reminder, reminder_date, reminder_time, commented_by)
       VALUES ($1,$2,$3,$4,$5,$6)
       RETURNING *`,
      [leadId, remark, !!add_to_reminder, reminder_date || null, reminder_time || null, commentedBy]
    );
    await client.query(
      `UPDATE leads SET updated_at = NOW() WHERE id = $1`,
      [leadId]
    );
    await client.query('COMMIT');
    return result.rows[0];
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
};

// ── Full profile-history page (screenshot 4) ────────────────────────────────
const getLeadProfileHistory = async (leadId) => {
  const leadResult = await pool.query(
    `SELECT l.*, ${latestActivityColumn},
            cb.name AS created_by_name,
            ab.name AS assigned_by_name,
            at.name AS assigned_to_name
     FROM leads l
     LEFT JOIN users cb ON cb.id = l.created_by
     LEFT JOIN users ab ON ab.id = l.assigned_by
     LEFT JOIN users at ON at.id = l.assigned_to
     WHERE l.id = $1`,
    [leadId]
  );

  const historyResult = await pool.query(
    `SELECT h.*, ab.name AS assigned_by_name, at.name AS user_name
     FROM lead_assignment_history h
     LEFT JOIN users ab ON ab.id = h.assigned_by
     LEFT JOIN users at ON at.id = h.assigned_to
     WHERE h.lead_id = $1
     ORDER BY h.assigned_date DESC`,
    [leadId]
  );

  const notesResult = await pool.query(
    `SELECT n.*, u.name AS commented_by
     FROM lead_notes n
     LEFT JOIN users u ON u.id = n.commented_by
     WHERE n.lead_id = $1
     ORDER BY n.created_at DESC`,
    [leadId]
  );

  return {
    lead: leadResult.rows[0],
    assigned_history: historyResult.rows,
    notes: notesResult.rows,
  };
};

// ── Create a lead coming from Facebook/Instagram webhook ────────────────────
const createLeadFromWebhook = async ({ lead_name, contact_number, email, source, last_remark }) => {
  const result = await pool.query(
    `INSERT INTO leads
      (lead_name, contact_number, email, source, last_remark, created_by, status)
     VALUES ($1,$2,$3,$4,$5,$6,'New')
     RETURNING *`,
    [lead_name, contact_number, email || null, source, last_remark || null, null]
  );
  return result.rows[0];
};

// ▼▼▼ NEW — pending lead department tracking + fetch ▼▼▼
const setLeadDepartment = async (leadId, departmentId) => {
  await pool.query(`UPDATE leads SET department_id = $1 WHERE id = $2`, [departmentId, leadId]);
};

const getPendingLeadsForDepartment = async (departmentId) => {
  const result = await pool.query(
    `SELECT * FROM leads
     WHERE assigned_to IS NULL AND department_id = $1
     ORDER BY created_at ASC`,
    [departmentId]
  );
  return result.rows;
};
// ▲▲▲ NEW block ends here ▲▲▲

// ▼▼▼ NEW — paste this block right here ▼▼▼
const autoAssignLead = async (leadId, staffId, departmentId) => {
  const result = await pool.query(
    `UPDATE leads
     SET assigned_to = $1,
         department_id = $2,
         assigned_at = NOW(),
         sla_deadline = NOW() + INTERVAL '30 minutes',
         red_flag_triggered = false,
         updated_at = NOW()
     WHERE id = $3
     RETURNING *`,
    [staffId, departmentId, leadId]
  );
  return result.rows[0];
};
const logAssignmentHistory = async (leadId, staffId, reason) => {
  await pool.query(
    `INSERT INTO lead_assignment_history (lead_id, assigned_to, assigned_by, reason)
     VALUES ($1, $2, NULL, $3)`,
    [leadId, staffId, reason]
  );
};

// ▼▼▼ NEW — paste this block right here ▼▼▼
const getDueReminders = async (staffId) => {
  const result = await pool.query(
    `SELECT n.id AS note_id, n.remark, n.reminder_date, n.reminder_time,
            l.id AS lead_id, l.lead_name
     FROM lead_notes n
     JOIN leads l ON l.id = n.lead_id
     WHERE n.commented_by = $1
       AND n.add_to_reminder = true
       AND n.dismissed = false
       AND n.reminder_date IS NOT NULL
       AND (n.reminder_date + COALESCE(n.reminder_time, '00:00'::time)) <= NOW()
     ORDER BY n.reminder_date, n.reminder_time`,
    [staffId]
  );
  return result.rows;
};

const dismissReminder = async (noteId, staffId) => {
  const result = await pool.query(
    `UPDATE lead_notes SET dismissed = true
     WHERE id = $1 AND commented_by = $2
     RETURNING *`,
    [noteId, staffId]
  );
  return result.rows[0];
};

const getNewAssignments = async (staffId) => {
  const result = await pool.query(
    `SELECT h.id AS history_id, h.lead_id, h.reason, h.assigned_date,
            l.lead_name
     FROM lead_assignment_history h
     JOIN leads l ON l.id = h.lead_id
     WHERE h.assigned_to = $1
       AND h.notified = false
     ORDER BY h.assigned_date ASC`,
    [staffId]
  );
  return result.rows;
};

const markAssignmentNotified = async (historyId, staffId) => {
  const result = await pool.query(
    `UPDATE lead_assignment_history SET notified = true
     WHERE id = $1 AND assigned_to = $2
     RETURNING *`,
    [historyId, staffId]
  );
  return result.rows[0];
};

// ▼▼▼ NEW — paste this block right here ▼▼▼
// Chairman/mis-executive only — every assignment made today, across all agents
const getAllAssignmentsToday = async () => {
  const result = await pool.query(
    `SELECT h.id AS history_id, h.lead_id, h.reason, h.assigned_date,
            l.lead_name, u.name AS assigned_to_name
     FROM lead_assignment_history h
     JOIN leads l ON l.id = h.lead_id
     LEFT JOIN users u ON u.id = h.assigned_to
     WHERE h.assigned_date::date = CURRENT_DATE
     ORDER BY h.assigned_date DESC`
  );
  return result.rows;
};
// ▲▲▲ NEW block ends here ▲▲▲
// ▲▲▲ NEW block ends here ▲▲▲
const getExpiredSlaLeads = async () => {
  const result = await pool.query(
    `SELECT l.* FROM leads l
     WHERE l.sla_deadline IS NOT NULL
       AND l.sla_deadline < NOW()
       AND l.red_flag_triggered = false
       AND l.assigned_to IS NOT NULL
       AND l.status = 'New'
       AND NOT EXISTS (
         SELECT 1 FROM lead_notes n
         WHERE n.lead_id = l.id
           AND n.commented_by = l.assigned_to
           AND n.created_at > l.assigned_at
       )`
  );
  return result.rows;
};

const markRedFlagTriggered = async (leadId) => {
  await pool.query(`UPDATE leads SET red_flag_triggered = true WHERE id = $1`, [leadId]);
};

// NEW — nobody available to reassign to: send lead to Pending Assignment
const unassignLead = async (leadId) => {
  await pool.query(
    `UPDATE leads SET assigned_to = NULL, updated_at = NOW() WHERE id = $1`,
    [leadId]
  );
};
// ▲▲▲ NEW block ends here ▲▲▲

// ▼▼▼ NEW — Pending Assignment (chairman-only): leads nobody was online to receive ▼▼▼
const getPendingAssignmentLeads = async () => {
  const result = await pool.query(
    `SELECT l.*, d.name AS department_name
     FROM leads l
     LEFT JOIN departments d ON d.id = l.department_id
     WHERE l.assigned_to IS NULL
     ORDER BY l.created_at DESC`
  );
  return result.rows;
};
// ▲▲▲ NEW block ends here ▲▲▲

// ▼▼▼ NEW — find existing leads with the same phone number (matches last 10 digits) ▼▼▼
const findDuplicateLeads = async (numbers) => {
  const keys = [...new Set(
    (numbers || [])
      .map((n) => String(n || '').replace(/\D/g, '').slice(-10))
      .filter((n) => n.length === 10)
  )];
  if (!keys.length) return [];

  const result = await pool.query(
    `SELECT l.id, l.lead_name, l.contact_number, l.status, l.assigned_to, l.created_at,
            at.name AS assigned_to_name
     FROM leads l
     LEFT JOIN users at ON at.id = l.assigned_to
     WHERE RIGHT(regexp_replace(COALESCE(l.contact_number, ''), '\\D', '', 'g'), 10) = ANY($1::text[])
        OR RIGHT(regexp_replace(COALESCE(l.alternate_contact_number, ''), '\\D', '', 'g'), 10) = ANY($1::text[])
     ORDER BY l.created_at DESC
     LIMIT 5`,
    [keys]
  );
  return result.rows;
};
// ▲▲▲ NEW block ends here ▲▲▲

// ▼▼▼ NEW — repeat enquiries: one customer (phone number) can have more than one enquiry ▼▼▼
// Like findDuplicateLeads, but also returns the service (service_type, or the department
// name for Facebook/Instagram leads) so we can tell "same service" from "different service".
const findEnquiriesByNumber = async (numbers) => {
  const keys = [...new Set(
    (numbers || [])
      .map((n) => String(n || '').replace(/\D/g, '').slice(-10))
      .filter((n) => n.length === 10)
  )];
  if (!keys.length) return [];

  const result = await pool.query(
    `SELECT l.id, l.lead_name, l.contact_number, l.status, l.assigned_to, l.created_at,
            COALESCE(NULLIF(l.service_type, ''), d.name) AS service_type,
            at.name AS assigned_to_name
     FROM leads l
     LEFT JOIN users at ON at.id = l.assigned_to
     LEFT JOIN departments d ON d.id = l.department_id
     WHERE RIGHT(regexp_replace(COALESCE(l.contact_number, ''), '\\D', '', 'g'), 10) = ANY($1::text[])
        OR RIGHT(regexp_replace(COALESCE(l.alternate_contact_number, ''), '\\D', '', 'g'), 10) = ANY($1::text[])
     ORDER BY l.created_at DESC
     LIMIT 20`,
    [keys]
  );
  return result.rows;
};

// Link a repeat enquiry to the customer's earlier enquiry (column is created automatically).
let parentColumnPromise = null;
const ensureParentColumn = () => {
  if (!parentColumnPromise) {
    parentColumnPromise = pool
      .query(`ALTER TABLE leads ADD COLUMN IF NOT EXISTS parent_lead_id INTEGER`)
      .then(() => true)
      .catch((err) => { parentColumnPromise = null; throw err; });
  }
  return parentColumnPromise;
};

const setParentLead = async (leadId, parentLeadId) => {
  await ensureParentColumn();
  await pool.query(`UPDATE leads SET parent_lead_id = $1 WHERE id = $2`, [parentLeadId, leadId]);
};

// Other enquiries of the same customer (same phone number) — shown on the history page.
const getRelatedEnquiries = async (leadId) => {
  const base = await pool.query(
    `SELECT contact_number, alternate_contact_number FROM leads WHERE id = $1`,
    [leadId]
  );
  if (!base.rows[0]) return [];
  const keys = [...new Set(
    [base.rows[0].contact_number, base.rows[0].alternate_contact_number]
      .map((n) => String(n || '').replace(/\D/g, '').slice(-10))
      .filter((n) => n.length === 10)
  )];
  if (!keys.length) return [];

  const result = await pool.query(
    `SELECT l.id, l.lead_name, l.status, l.created_at, l.updated_at, l.assigned_to,
            COALESCE(NULLIF(l.service_type, ''), d.name) AS service_type,
            at.name AS assigned_to_name
     FROM leads l
     LEFT JOIN users at ON at.id = l.assigned_to
     LEFT JOIN departments d ON d.id = l.department_id
     WHERE l.id <> $2
       AND (RIGHT(regexp_replace(COALESCE(l.contact_number, ''), '\\D', '', 'g'), 10) = ANY($1::text[])
         OR RIGHT(regexp_replace(COALESCE(l.alternate_contact_number, ''), '\\D', '', 'g'), 10) = ANY($1::text[]))
     ORDER BY l.created_at DESC
     LIMIT 20`,
    [keys, leadId]
  );
  return result.rows;
};

// Is this consultant online, not in a client meeting and not marked Absent today?
const isStaffAvailable = async (staffId) => {
  const checkedInEmails = await getCheckedInHrmsEmails();
  const params = [staffId];
  let attendanceClause = '';
  if (checkedInEmails) {
    params.push([...checkedInEmails]);
    attendanceClause = `AND LOWER(u.email) = ANY($${params.length}::text[])`;
  }
  const result = await pool.query(
    `SELECT 1 FROM department_staff ds
     JOIN users u ON u.id = ds.staff_id
     WHERE ds.staff_id = $1
       AND ds.is_online = true
       ${attendanceClause}
       AND ds.staff_id NOT IN (
         SELECT staff_id FROM staff_meeting_mode
         WHERE in_meeting = true AND updated_at >= CURRENT_DATE
       )
       AND ds.staff_id NOT IN (
         SELECT staff_id FROM agent_red_flags
         WHERE flag_date = CURRENT_DATE
         GROUP BY staff_id
         HAVING COUNT(*) >= 3
       )
     LIMIT 1`,
    params
  );
  return result.rowCount > 0;
};
// ▲▲▲ NEW block ends here ▲▲▲

module.exports = {
  ensureLeadFollowupsTable,
  createLead,
   findDuplicateLeads,
  findEnquiriesByNumber,
  setParentLead,
  getRelatedEnquiries,
  isStaffAvailable,
  getAllLeads,
  getLeadById,
  getLeadFollowups,
  getLeadFollowupById,
  addLeadFollowup,
  supersedeOpenLeadFollowups,
  markLeadFollowupDone,
  getCalendarFollowups,
  getFollowupActivity,
  assignLead,
  assignLeadsBulk,
  updateLeadStatus,
  updateLeadDetails,
  getNotesByLeadId,
  addNoteToLead,
  getLeadProfileHistory,
  createLeadFromWebhook,
  autoAssignLead,
  getExpiredSlaLeads,
  markRedFlagTriggered,
  logAssignmentHistory,
  getDueReminders,
  dismissReminder,
  getNewAssignments,
  markAssignmentNotified,
  getAllAssignmentsToday,
  getPendingAssignmentLeads,
  setLeadDepartment,
  getPendingLeadsForDepartment,
  unassignLead,
};
