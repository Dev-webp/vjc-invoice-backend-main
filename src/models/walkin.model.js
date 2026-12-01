const pool = require('../config/db');

let ready;
const ensureTables = () => {
  if (!ready) {
    ready = (async () => {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS walk_in_visits (
          id SERIAL PRIMARY KEY,
          lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
          purpose VARCHAR(40) NOT NULL,
          service_type VARCHAR(120) NOT NULL,
          gender VARCHAR(24),
          status VARCHAR(30) NOT NULL DEFAULT 'Waiting',
          assigned_to INTEGER REFERENCES users(id) ON DELETE SET NULL,
          checked_in_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          assigned_at TIMESTAMPTZ,
          assignment_notified_at TIMESTAMPTZ,
          accepted_at TIMESTAMPTZ,
          started_at TIMESTAMPTZ,
          ended_at TIMESTAMPTZ,
          feedback_at TIMESTAMPTZ,
          outcome VARCHAR(40),
          confirmed_service VARCHAR(120),
          country VARCHAR(100),
          summary TEXT,
          closure_reason TEXT,
          created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);
      await pool.query('ALTER TABLE walk_in_visits ADD COLUMN IF NOT EXISTS assignment_notified_at TIMESTAMPTZ');
      await pool.query('ALTER TABLE walk_in_visits ADD COLUMN IF NOT EXISTS gender VARCHAR(24)');
      await pool.query(`
        CREATE TABLE IF NOT EXISTS walk_in_events (
          id BIGSERIAL PRIMARY KEY,
          visit_id INTEGER NOT NULL REFERENCES walk_in_visits(id) ON DELETE CASCADE,
          event_type VARCHAR(30) NOT NULL,
          actor_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
          details JSONB NOT NULL DEFAULT '{}'::jsonb,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS staff_meeting_mode (
          staff_id INTEGER PRIMARY KEY,
          in_meeting BOOLEAN NOT NULL DEFAULT false,
          updated_at TIMESTAMP NOT NULL DEFAULT NOW()
        )
      `);
      await pool.query('CREATE INDEX IF NOT EXISTS walk_in_visits_status_created_idx ON walk_in_visits(status, created_at DESC)');
      await pool.query('CREATE INDEX IF NOT EXISTS walk_in_events_visit_created_idx ON walk_in_events(visit_id, created_at)');
    })().catch((error) => { ready = null; throw error; });
  }
  return ready;
};

const getVisit = async (id) => {
  await ensureTables();
  const result = await pool.query(`
    SELECT v.*, l.lead_name, l.contact_number, l.email, l.status AS lead_status,
           u.name AS consultant_name,
           COALESCE((SELECT json_agg(e ORDER BY e.created_at)
                     FROM walk_in_events e WHERE e.visit_id = v.id), '[]'::json) AS events
    FROM walk_in_visits v
    JOIN leads l ON l.id = v.lead_id
    LEFT JOIN users u ON u.id = v.assigned_to
    WHERE v.id = $1
  `, [id]);
  return result.rows[0] || null;
};

module.exports = { ensureTables, getVisit };
