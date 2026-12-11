const pool = require('../config/db');
const { getCheckedInHrmsEmails } = require('../utils/hrmsAttendance');

// One-time setup: creates the 2 new tables + adds department_id to leads.
// Safe to run multiple times — uses IF NOT EXISTS everywhere.
const ensureTables = async () => {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS departments (
      id SERIAL PRIMARY KEY,
      name VARCHAR(100) UNIQUE NOT NULL
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS department_staff (
      id SERIAL PRIMARY KEY,
      department_id INTEGER REFERENCES departments(id) ON DELETE CASCADE,
      staff_id INTEGER NOT NULL,
      last_assigned_at TIMESTAMP DEFAULT NULL,
      is_online BOOLEAN DEFAULT true,
      UNIQUE(department_id, staff_id)
    )
  `);

  await pool.query(`
    ALTER TABLE leads ADD COLUMN IF NOT EXISTS department_id INTEGER REFERENCES departments(id)
  `);

  await pool.query(`
    ALTER TABLE department_staff ADD COLUMN IF NOT EXISTS is_online BOOLEAN DEFAULT true
  `);

  // ▼▼▼ NEW — paste this block right here ▼▼▼
  await pool.query(`
    ALTER TABLE leads ADD COLUMN IF NOT EXISTS assigned_at TIMESTAMP DEFAULT NULL
  `);
  await pool.query(`
    ALTER TABLE leads ADD COLUMN IF NOT EXISTS sla_deadline TIMESTAMP DEFAULT NULL
  `);
  await pool.query(`
    ALTER TABLE leads ADD COLUMN IF NOT EXISTS red_flag_triggered BOOLEAN DEFAULT false
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS agent_red_flags (
      id SERIAL PRIMARY KEY,
      staff_id INTEGER NOT NULL,
      lead_id INTEGER REFERENCES leads(id) ON DELETE CASCADE,
      flag_date DATE DEFAULT CURRENT_DATE,
      created_at TIMESTAMP DEFAULT NOW()
    )
  `);
await pool.query(`
    ALTER TABLE lead_assignment_history ADD COLUMN IF NOT EXISTS reason VARCHAR(50) DEFAULT 'manual'
  `);

  await pool.query(`
    ALTER TABLE lead_assignment_history ADD COLUMN IF NOT EXISTS notified BOOLEAN DEFAULT false
  `);

  await pool.query(`
    ALTER TABLE lead_notes ADD COLUMN IF NOT EXISTS dismissed BOOLEAN DEFAULT false
  `);

  // ▼▼▼ NEW — office number for WhatsApp assignment notifications ▼▼▼
  await pool.query(`
    ALTER TABLE users ADD COLUMN IF NOT EXISTS office_number VARCHAR(20)
  `);
  // ▲▲▲ NEW block ends here ▲▲▲
  // ▲▲▲ NEW block ends here ▲▲▲

  // Seed the 5 BRD departments if they don't exist yet.
  const names = [
    'Study Visas',
    'Immigration / PR',
    'Visitor Visas / Tourism Packages',
    'Air Tickets Enquiries',
    'Forex Enquiries',
  ];
  for (const name of names) {
    await pool.query(
      `INSERT INTO departments (name) VALUES ($1) ON CONFLICT (name) DO NOTHING`,
      [name]
    );
  }
};

const getAllDepartments = async () => {
  const result = await pool.query(`
    SELECT d.*,
           COALESCE(
             json_agg(
               json_build_object('staff_id', ds.staff_id, 'name', u.name)
             ) FILTER (WHERE ds.staff_id IS NOT NULL),
             '[]'
           ) AS staff
    FROM departments d
    LEFT JOIN department_staff ds ON ds.department_id = d.id
    LEFT JOIN users u ON u.id = ds.staff_id
    GROUP BY d.id
    ORDER BY d.id
  `);
  return result.rows;
};

const addStaffToDepartment = async (departmentId, staffId) => {
  await pool.query(
    `INSERT INTO department_staff (department_id, staff_id) VALUES ($1, $2)
     ON CONFLICT (department_id, staff_id) DO NOTHING`,
    [departmentId, staffId]
  );
};

const removeStaffFromDepartment = async (departmentId, staffId) => {
  await pool.query(
    `DELETE FROM department_staff WHERE department_id = $1 AND staff_id = $2`,
    [departmentId, staffId]
  );
};

// ▼▼▼ NEW — Client Meeting Mode (ON = skipped in round-robin, OFF = back in) ▼▼▼
// Kept in its own small table so no existing table is touched.
// The table is created on first use. If that ever fails, round-robin keeps
// working exactly as before (it just won't skip anyone).
let meetingTablePromise = null;
const ensureMeetingTable = () => {
  if (!meetingTablePromise) {
    meetingTablePromise = pool
      .query(`
        CREATE TABLE IF NOT EXISTS staff_meeting_mode (
          staff_id INTEGER PRIMARY KEY,
          in_meeting BOOLEAN NOT NULL DEFAULT false,
          updated_at TIMESTAMP NOT NULL DEFAULT NOW()
        )
      `)
      .then(() => true)
      .catch((err) => {
        console.error('Meeting-mode table error (round-robin continues without it):', err);
        meetingTablePromise = null; // try again on the next call
        return false;
      });
  }
  return meetingTablePromise;
};

// Turn Client Meeting Mode ON / OFF for one staff member.
const setMeetingMode = async (staffId, inMeeting) => {
  await ensureMeetingTable();
  await pool.query(
    `INSERT INTO staff_meeting_mode (staff_id, in_meeting, updated_at)
     VALUES ($1, $2, NOW())
     ON CONFLICT (staff_id)
     DO UPDATE SET in_meeting = EXCLUDED.in_meeting, updated_at = NOW()`,
    [staffId, inMeeting]
  );

  // NEW — meeting history log. If this fails, meeting mode still works as before.
  try {
    await ensureMeetingLog();
    if (inMeeting) {
      // close forgotten meetings from earlier days (capped at midnight)
      await pool.query(
        `UPDATE staff_meeting_log
         SET ended_at = date_trunc('day', started_at) + interval '1 day',
             duration_sec = EXTRACT(EPOCH FROM (date_trunc('day', started_at) + interval '1 day' - started_at))::int
         WHERE staff_id = $1 AND ended_at IS NULL AND started_at < CURRENT_DATE`,
        [staffId]
      );
      const open = await pool.query(
        `SELECT id FROM staff_meeting_log WHERE staff_id = $1 AND ended_at IS NULL LIMIT 1`,
        [staffId]
      );
      if (open.rowCount === 0) {
        await pool.query(`INSERT INTO staff_meeting_log (staff_id) VALUES ($1)`, [staffId]);
      }
    } else {
      await pool.query(
        `UPDATE staff_meeting_log
         SET ended_at = NOW(),
             duration_sec = EXTRACT(EPOCH FROM (NOW() - started_at))::int
         WHERE staff_id = $1 AND ended_at IS NULL`,
        [staffId]
      );
    }
  } catch (err) {
    console.error('Meeting log error (meeting mode still works):', err.message);
  }
};

// Is this person part of any department round-robin, and are they in a meeting?
// A meeting flag only counts for the day it was set (auto-clears next day).
const getMeetingStatus = async (staffId) => {
  await ensureMeetingTable();
  const staffRow = await pool.query(
    `SELECT 1 FROM department_staff WHERE staff_id = $1 LIMIT 1`,
    [staffId]
  );
    const meetingRow = await pool.query(
    `SELECT EXTRACT(EPOCH FROM (NOW() - updated_at))::int AS elapsed FROM staff_meeting_mode
     WHERE staff_id = $1 AND in_meeting = true AND updated_at >= CURRENT_DATE`,
    [staffId]
  );
  return { is_staff: staffRow.rowCount > 0, in_meeting: meetingRow.rowCount > 0, elapsed_seconds: meetingRow.rows[0] ? meetingRow.rows[0].elapsed : 0 };
};
// ▲▲▲ NEW block ends here ▲▲▲

// ▼▼▼ NEW — meeting history log (one row per meeting) ▼▼▼
let meetingLogPromise = null;
const ensureMeetingLog = () => {
  if (!meetingLogPromise) {
    meetingLogPromise = pool
      .query(`
        CREATE TABLE IF NOT EXISTS staff_meeting_log (
          id SERIAL PRIMARY KEY,
          staff_id INTEGER NOT NULL,
          started_at TIMESTAMP NOT NULL DEFAULT NOW(),
          ended_at TIMESTAMP,
          duration_sec INTEGER
        )
      `)
      .then(() => true)
      .catch((err) => { meetingLogPromise = null; throw err; });
  }
  return meetingLogPromise;
};

// Per-agent meeting summary for Lead Monitor.
// range: today | yesterday | 7d, or dateStr 'YYYY-MM-DD'. staffIdOrNull = only that person.
const getMeetingSummary = async (range, dateStr, staffIdOrNull) => {
  await ensureMeetingLog();

  const params = [];
  let fromExpr = 'CURRENT_DATE';
  let toExpr = 'CURRENT_DATE + 1';
  if (dateStr && /^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    params.push(dateStr);
    fromExpr = '$1::date';
    toExpr = '($1::date + 1)';
  } else if (range === 'yesterday') {
    fromExpr = 'CURRENT_DATE - 1';
    toExpr = 'CURRENT_DATE';
   } else if (range === '7d') {
    fromExpr = 'CURRENT_DATE - 6';
    toExpr = 'CURRENT_DATE + 1';
  } else if (range === 'all') {
    fromExpr = "DATE '2000-01-01'";
    toExpr = 'CURRENT_DATE + 1';
  }

  let staffClause = '';
  if (staffIdOrNull) {
    params.push(staffIdOrNull);
    staffClause = `AND l.staff_id = $${params.length}`;
  }

  const base = `
    SELECT l.staff_id, l.started_at, l.ended_at,
           COALESCE(l.duration_sec,
             EXTRACT(EPOCH FROM (LEAST(NOW(), date_trunc('day', l.started_at) + interval '1 day') - l.started_at))::int) AS dur,
           (l.ended_at IS NULL AND l.started_at >= CURRENT_DATE) AS running
    FROM staff_meeting_log l
    WHERE l.started_at >= ${fromExpr} AND l.started_at < ${toExpr}
    ${staffClause}`;

  const result = await pool.query(
    `SELECT m.staff_id, u.name,
            COUNT(*)::int AS meetings,
            COALESCE(SUM(m.dur), 0)::int AS total_sec,
            COALESCE(MAX(m.dur), 0)::int AS longest_sec,
            (COUNT(*) FILTER (WHERE m.dur >= 1800))::int AS over_30,
            COALESCE(BOOL_OR(m.running), false) AS in_meeting_now
     FROM (${base}) m
     LEFT JOIN users u ON u.id = m.staff_id
     GROUP BY m.staff_id, u.name
     ORDER BY total_sec DESC`,
       params
  );

  // NEW — each individual meeting (start, end, duration) per agent
  const list = await pool.query(
    `SELECT m.staff_id, m.started_at, m.ended_at, m.dur, m.running
     FROM (${base}) m
     ORDER BY m.started_at`,
    params
  );
  const byStaff = {};
  list.rows.forEach((r) => {
    (byStaff[r.staff_id] = byStaff[r.staff_id] || []).push({
      started_at: r.started_at,
      ended_at: r.ended_at,
      duration_sec: r.dur,
      running: r.running,
    });
  });

  return { agents: result.rows.map((a) => ({ ...a, list: byStaff[a.staff_id] || [] })) };
};
// ▲▲▲ NEW block ends here ▲▲▲

// Round-robin: picks the staff member in this department who was
// assigned longest ago (or never), then stamps their last_assigned_at.
const pickNextStaffForDepartment = async (departmentId, excludeStaffId = null) => {
  const params = [departmentId];
  let excludeClause = '';
  if (excludeStaffId) {
    params.push(excludeStaffId);
    excludeClause = `AND ds.staff_id != $${params.length}`;
  }

  // NEW — skip staff who switched ON Client Meeting Mode (today).
  // If the meeting table isn't ready, this stays empty = old behaviour.
  const meetingReady = await ensureMeetingTable();
  const meetingClause = meetingReady
    ? `AND ds.staff_id NOT IN (
         SELECT staff_id FROM staff_meeting_mode
         WHERE in_meeting = true AND updated_at >= CURRENT_DATE
       )`
    : '';

  // Only staff currently checked in via HRMS attendance are eligible.
  // When HRMS is unreachable the filter is skipped (old behaviour).
  const checkedInEmails = await getCheckedInHrmsEmails();
  let attendanceJoin = '';
  let attendanceClause = '';
  if (checkedInEmails) {
    params.push([...checkedInEmails]);
    attendanceJoin = 'JOIN users u ON u.id = ds.staff_id';
    attendanceClause = `AND LOWER(u.email) = ANY($${params.length}::text[])`;
  }

  const result = await pool.query(
    `SELECT ds.staff_id FROM department_staff ds
     ${attendanceJoin}
     WHERE ds.department_id = $1
              AND ds.is_online = true
       ${excludeClause}
       ${meetingClause}
       ${attendanceClause}
       AND ds.staff_id NOT IN (
         SELECT staff_id FROM agent_red_flags
         WHERE flag_date = CURRENT_DATE
         GROUP BY staff_id
         HAVING COUNT(*) >= 3
       )
     ORDER BY ds.last_assigned_at ASC NULLS FIRST
     LIMIT 1`,
    params
  );
  if (!result.rows[0]) return null;

  const staffId = result.rows[0].staff_id;
  await pool.query(
    `UPDATE department_staff SET last_assigned_at = NOW()
     WHERE department_id = $1 AND staff_id = $2`,
    [departmentId, staffId]
  );
  return staffId;
};

const getDepartmentIdByServiceType = async (serviceType) => {
  const result = await pool.query(
    `SELECT id FROM departments WHERE name = $1`,
    [serviceType]
  );
  return result.rows[0]?.id || null;
};

// ▼▼▼ NEW — keyword-based department matching for Facebook/Instagram leads ▼▼▼
// Form names like "Germany Student Visa", "Canada Study", "UK Study",
// "Poland Study" all contain "study" → all map to "Study Visas".
const DEPARTMENT_KEYWORDS = {
  'Study Visas': ['study', 'stduy', 'student visa', 'student', 'university', 'course', 'intake', 'ielts'],
  'Immigration / PR': ['immigration', 'pr ', ' pr', 'permanent residency', 'opp card', 'opportunity card', 'job seeker', 'work visa', 'skilled worker'],
  'Visitor Visas / Tourism Packages': ['visitor', 'tourism', 'tourist', 'travel'],
  'Air Tickets Enquiries': ['air ticket', 'flight', 'airfare'],
  'Forex Enquiries': ['forex', 'currency', 'exchange'],
};

const getDepartmentIdByKeywordMatch = async (text) => {
  const lower = (text || '').toLowerCase();
  for (const [deptName, keywords] of Object.entries(DEPARTMENT_KEYWORDS)) {
    if (keywords.some((kw) => lower.includes(kw))) {
      const result = await pool.query(`SELECT id FROM departments WHERE name = $1`, [deptName]);
      if (result.rows[0]) return result.rows[0].id;
    }
  }
    // CHANGED: no keyword matched -> return null. The lead goes to the
  // Pending Assignment tab and is assigned manually (no Study Visas fallback).
  return null;
  // ▲▲▲ NEW block ends here ▲▲▲
};
// ▲▲▲ NEW block ends here ▲▲▲

// ▼▼▼ NEW — paste this block right here ▼▼▼
const addRedFlag = async (staffId, leadId) => {
  await pool.query(
    `INSERT INTO agent_red_flags (staff_id, lead_id) VALUES ($1, $2)`,
    [staffId, leadId]
  );
};

const getRedFlagCountToday = async (staffId) => {
  const result = await pool.query(
    `SELECT COUNT(*)::int AS count FROM agent_red_flags
     WHERE staff_id = $1 AND flag_date = CURRENT_DATE`,
    [staffId]
  );
  return result.rows[0].count;
};
// ▲▲▲ NEW block ends here ▲▲▲

// Sets is_online from the HRMS check-in list: checked in on HRMS = online here, anyone else = offline.
// Returns the staff who just came online, so pending leads can be drained to them.
const setOnlineFromCheckedIn = async (checkedInEmails) => {
  const before = await pool.query(`SELECT staff_id, department_id, is_online FROM department_staff`);
  const updated = await pool.query(
    `UPDATE department_staff ds
     SET is_online = (LOWER(u.email) = ANY($1::text[]))
     FROM users u
     WHERE u.id = ds.staff_id
     RETURNING ds.staff_id, ds.department_id, ds.is_online`,
    [checkedInEmails]
  );
  const wasOnline = new Set(before.rows.filter((r) => r.is_online).map((r) => `${r.staff_id}:${r.department_id}`));
  const newlyOnline = updated.rows.filter((r) => r.is_online && !wasOnline.has(`${r.staff_id}:${r.department_id}`));
  return {
    total: updated.rowCount,
    online: updated.rows.filter((r) => r.is_online).length,
    newlyOnline,
  };
};

// ▼▼▼ NEW — online/offline staff status (HRM login/logout sync) ▼▼▼
const setStaffOnlineByEmail = async (email, isOnline) => {
  const result = await pool.query(
    `UPDATE department_staff ds
     SET is_online = $1
     FROM users u
     WHERE ds.staff_id = u.id AND u.email = $2
     RETURNING ds.staff_id, ds.department_id`,
    [isOnline, email]
  );
  return result.rows;
};
// ▲▲▲ NEW block ends here ▲▲▲

module.exports = {
  ensureTables,
  getAllDepartments,
  addStaffToDepartment,
  removeStaffFromDepartment,
  pickNextStaffForDepartment,
  getDepartmentIdByServiceType,
  addRedFlag,
  getRedFlagCountToday,
    setStaffOnlineByEmail,
    setOnlineFromCheckedIn,
  getDepartmentIdByKeywordMatch,
  setMeetingMode,
  getMeetingStatus,
  getMeetingSummary,
};