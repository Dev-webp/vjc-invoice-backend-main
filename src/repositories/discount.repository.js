const pool = require('../config/db');

const discountRepository = {

  create: async (r) => {
    const result = await pool.query(
      `INSERT INTO discount_requests
        (lead_id, item_id, item_version, price_mode, gst_rate_bp, fee_paise,
         requested_paise, requested_by, requested_reason, validity_hours, customer_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       RETURNING *`,
      [r.lead_id, r.item_id, r.item_version, r.price_mode, r.gst_rate_bp, r.fee_paise,
       r.requested_paise, r.requested_by || null, r.requested_reason, r.validity_hours, r.customer_id || null]
    );
    return result.rows[0];
  },

  getCustomer: async (id) => {
    const r = await pool.query('SELECT id, lead_id FROM customers WHERE id = $1', [id]);
    return r.rows[0];
  },

  getById: async (id) => {
    const result = await pool.query('SELECT * FROM discount_requests WHERE id = $1', [id]);
    return result.rows[0];
  },

  // Chairmen see everything; consultants see only the requests they made.
  list: async ({ role, userId }) => {
    if (role === 'chairman') {
      const r = await pool.query('SELECT * FROM discount_requests ORDER BY created_at DESC LIMIT 200');
      return r.rows;
    }
    const r = await pool.query(
      'SELECT * FROM discount_requests WHERE requested_by = $1 ORDER BY created_at DESC LIMIT 200',
      [userId]
    );
    return r.rows;
  },

  // Atomic first decision: only a Pending request can be approved, so a second
  // director's click finds no row and gets null back.
  approveAtomic: async (id, { approvedPaise, reason, decidedBy, validityHours }) => {
    const result = await pool.query(
      `UPDATE discount_requests SET
         status = 'Approved',
         approved_paise = $2,
         decision_reason = $3,
         decided_by = $4,
         decided_at = NOW(),
         expires_at = NOW() + ($5 * INTERVAL '1 hour')
       WHERE id = $1 AND status = 'Pending'
       RETURNING *`,
      [id, approvedPaise, reason, decidedBy || null, validityHours]
    );
    return result.rows[0] || null;
  },

  rejectAtomic: async (id, { reason, decidedBy }) => {
    const result = await pool.query(
      `UPDATE discount_requests SET
         status = 'Rejected',
         decision_reason = $2,
         decided_by = $3,
         decided_at = NOW()
       WHERE id = $1 AND status = 'Pending'
       RETURNING *`,
      [id, reason, decidedBy || null]
    );
    return result.rows[0] || null;
  },

  // Approvals whose validity has run out. Invoices check this again when used.
  expireDue: async () => {
    const result = await pool.query(
      `UPDATE discount_requests SET status = 'Expired'
       WHERE status = 'Approved' AND expires_at <= NOW()
       RETURNING id`
    );
    return result.rows.map((x) => x.id);
  },

  setCustomerEmailMissing: async (id) => {
    await pool.query('UPDATE discount_requests SET customer_email_missing = TRUE WHERE id = $1', [id]);
  },

  logNotification: async ({ requestId, recipient, kind, status, attempts = 0, lastError = null }) => {
    const result = await pool.query(
      `INSERT INTO notification_log (request_id, recipient, kind, status, attempts, last_error)
       VALUES ($1,$2,$3,$4,$5,$6)
       RETURNING *`,
      [requestId || null, recipient || null, kind, status, attempts, lastError]
    );
    return result.rows[0];
  },

  updateNotification: async (id, { status, attempts, lastError }) => {
    await pool.query(
      `UPDATE notification_log SET status = $2, attempts = $3, last_error = $4, updated_at = NOW()
       WHERE id = $1`,
      [id, status, attempts, lastError || null]
    );
  },

  // Failed emails that still have retries left (max 5 attempts).
  failedNotifications: async () => {
    const result = await pool.query(
      `SELECT * FROM notification_log WHERE status = 'Failed' AND attempts < 5 ORDER BY id LIMIT 50`
    );
    return result.rows;
  },

  // Lookups used when building the emails.
  getLeadContact: async (leadId) => {
    const r = await pool.query(
      'SELECT id, lead_name, email, created_by FROM leads WHERE id = $1', [leadId]
    );
    return r.rows[0];
  },

  getItem: async (itemId) => {
    const r = await pool.query(
      'SELECT id, item_id, service_name, country, price, price_mode, gst_rate_bp, version, active FROM items WHERE id = $1',
      [itemId]
    );
    return r.rows[0];
  },

  getUserEmail: async (userId) => {
    if (!userId) return null;
    const r = await pool.query('SELECT email FROM users WHERE id = $1', [userId]);
    return r.rows[0]?.email || null;
  },

  getChairmanEmails: async () => {
    const r = await pool.query(
      `SELECT email FROM users WHERE role = 'chairman' AND email IS NOT NULL AND email <> ''`
    );
    return r.rows.map((x) => x.email);
  },
};

module.exports = discountRepository;
