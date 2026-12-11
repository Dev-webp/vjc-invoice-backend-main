const pool = require('../config/db');

const discountRepository = {

  create: async (r) => {
    const result = await pool.query(
      `INSERT INTO discount_requests
        (lead_id, item_id, item_version, price_mode, gst_rate_bp, fee_paise,
         requested_paise, requested_by, requested_reason, validity_hours, customer_id,
         pax, service_lines, additional_services, pass_through_expenses)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13::jsonb,$14::jsonb,$15::jsonb)
       RETURNING *`,
      [r.lead_id, r.item_id, r.item_version, r.price_mode, r.gst_rate_bp, r.fee_paise,
       r.requested_paise, r.requested_by || null, r.requested_reason, r.validity_hours, r.customer_id || null,
       JSON.stringify(r.pax || []), JSON.stringify(r.service_lines || []),
       JSON.stringify(r.additional_services || []), JSON.stringify(r.pass_through_expenses || [])]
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
      const r = await pool.query(`
      SELECT dr.*,
        CASE
          WHEN dr.status = 'Approved' AND dr.expires_at <= NOW() THEN 'Expired'
          WHEN dr.used_at IS NOT NULL THEN 'Used'
          ELSE dr.status
        END AS display_status,
        i.invoice_number,
        i.id AS invoice_id
      FROM discount_requests dr
      LEFT JOIN invoices i ON i.discount_request_id = dr.id
      ORDER BY dr.created_at DESC LIMIT 200
      `);
      return r.rows;
    }

    const r = await pool.query(`
      SELECT dr.*,
        CASE
          WHEN dr.status = 'Approved' AND dr.expires_at <= NOW() THEN 'Expired'
          WHEN dr.used_at IS NOT NULL THEN 'Used'
          ELSE dr.status
        END AS display_status,
        i.invoice_number,
        i.id AS invoice_id
      FROM discount_requests dr
      LEFT JOIN invoices i ON i.discount_request_id = dr.id
      WHERE dr.requested_by = $1
      ORDER BY dr.created_at DESC LIMIT 200
    `, [userId]);
    return r.rows;
  },

  getDetailsById: async (id) => {
    const result = await pool.query(`
      SELECT dr.*,
        CASE
          WHEN dr.status = 'Approved' AND dr.expires_at <= NOW() THEN 'Expired'
          WHEN dr.used_at IS NOT NULL THEN 'Used'
          ELSE dr.status
        END AS display_status,
        l.lead_name,
        l.email AS lead_email,
        l.contact_number AS lead_phone,
        l.alternate_contact_number AS lead_alternate_phone,
        l.service_type AS lead_service_type,
        l.interested_countries AS lead_interested_countries,
        COALESCE(c.name, l.lead_name) AS customer_name,
        COALESCE(c.email, l.email) AS customer_email,
        COALESCE(c.phone, l.contact_number) AS customer_phone,
        l.alternate_contact_number AS customer_alternate_phone,
        c.company AS customer_company,
        c.address AS customer_address,
        c.city AS customer_city,
        c.state AS customer_state,
        c.pincode AS customer_pincode,
        c.gstin AS customer_gstin,
        i.id AS invoice_id,
        i.invoice_number,
        i.status AS invoice_status,
        i.invoice_date,
        i.invoice_type,
        i.items AS invoice_items,
        i.subtotal AS invoice_subtotal,
        i.discount AS invoice_discount,
        i.tax_percent AS invoice_tax_percent,
        i.tax_amount AS invoice_tax_amount,
        i.tax_type AS invoice_tax_type,
        i.total_amount AS invoice_total_amount,
        i.grand_total AS invoice_grand_total,
        i.paid_amount AS invoice_paid_amount,
        i.balance_amount AS invoice_balance_amount,
        i.due_date AS invoice_due_date,
        i.payment_mode AS invoice_payment_mode,
        i.reference_no AS invoice_reference_no,
        i.notes AS invoice_notes,
        it.service_name,
        it.category AS service_category,
        it.country AS service_country,
        it.description AS service_description
      FROM discount_requests dr
      LEFT JOIN leads l ON l.id = dr.lead_id
      LEFT JOIN customers c ON c.id = COALESCE(
        dr.customer_id,
        (SELECT linked_customer.id FROM customers linked_customer
         WHERE linked_customer.lead_id = dr.lead_id ORDER BY linked_customer.id LIMIT 1)
      )
      LEFT JOIN items it ON it.id = dr.item_id
      LEFT JOIN invoices i ON i.discount_request_id = dr.id
      WHERE dr.id = $1
      LIMIT 1
    `, [id]);
    return result.rows[0];
  },

  // Atomic first decision: only a Pending request can be approved, so a second
  // director's click finds no row and gets null back.
  approveAtomic: async (id, { approvedPaise, reason, decidedBy, validityHours }) => {
    const result = await pool.query(
      `UPDATE discount_requests SET
         status = 'Approved',
         discount_code = 'VJC-DIS-' || TO_CHAR(NOW(), 'YYYYMM') || '-' || LPAD($1::TEXT, 4, '0'),
         approved_paise = $2,
         decision_reason = $3,
         decided_by = $4,
         decision_channel = 'portal',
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
         decision_channel = 'portal',
         decided_at = NOW()
       WHERE id = $1 AND status = 'Pending'
       RETURNING *`,
      [id, reason, decidedBy || null]
    );
    return result.rows[0] || null;
  },

  createEmailActionToken: async ({ requestId, tokenHash, recipient, expiresAt }) => {
    await pool.query(
      `INSERT INTO discount_email_action_tokens (request_id, token_hash, recipient, expires_at)
       VALUES ($1, $2, $3, $4)`,
      [requestId, tokenHash, recipient, expiresAt]
    );
  },

  getEmailActionRequest: async (tokenHash) => {
    const result = await pool.query(
      `SELECT dr.*
       FROM discount_email_action_tokens t
       JOIN discount_requests dr ON dr.id = t.request_id
       WHERE t.token_hash = $1 AND t.used_at IS NULL AND t.revoked_at IS NULL
         AND t.expires_at > NOW()`,
      [tokenHash]
    );
    return result.rows[0] || null;
  },

  decideByEmailToken: async (tokenHash, { action, approvedPaise, reason, validityHours }) => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const tokenResult = await client.query(
        `SELECT id, request_id
         FROM discount_email_action_tokens
         WHERE token_hash = $1 AND used_at IS NULL AND revoked_at IS NULL
           AND expires_at > NOW()
         FOR UPDATE`,
        [tokenHash]
      );
      const token = tokenResult.rows[0];
      if (!token) {
        await client.query('ROLLBACK');
        return null;
      }

      const decision = action === 'approve'
        ? await client.query(
          `UPDATE discount_requests SET
             status = 'Approved',
             discount_code = 'VJC-DIS-' || TO_CHAR(NOW(), 'YYYYMM') || '-' || LPAD(id::TEXT, 4, '0'),
             approved_paise = $2,
             decision_reason = $3,
             decided_by = NULL,
             decision_channel = 'email',
             decided_at = NOW(),
             expires_at = NOW() + ($4 * INTERVAL '1 hour')
           WHERE id = $1 AND status = 'Pending'
           RETURNING *`,
          [token.request_id, approvedPaise, reason, validityHours]
        )
        : await client.query(
          `UPDATE discount_requests SET
             status = 'Rejected',
             decision_reason = $2,
             decided_by = NULL,
             decision_channel = 'email',
             decided_at = NOW()
           WHERE id = $1 AND status = 'Pending'
           RETURNING *`,
          [token.request_id, reason]
        );
      const row = decision.rows[0];
      if (!row) {
        await client.query('ROLLBACK');
        return null;
      }

      await client.query(
        `UPDATE discount_email_action_tokens
         SET used_at = NOW(), used_action = $2
         WHERE id = $1`,
        [token.id, action]
      );
      await client.query(
        `UPDATE discount_email_action_tokens
         SET revoked_at = NOW()
         WHERE request_id = $1 AND id <> $2 AND used_at IS NULL AND revoked_at IS NULL`,
        [token.request_id, token.id]
      );
      await client.query('COMMIT');
      return row;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  },

  deleteExpiredEmailActionTokens: async () => {
    const result = await pool.query(
      `DELETE FROM discount_email_action_tokens
       WHERE expires_at < NOW() - INTERVAL '30 days'`
    );
    return result.rowCount;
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
      `INSERT INTO discount_notification_log (request_id, recipient, kind, status, attempts, last_error)
       VALUES ($1,$2,$3,$4,$5,$6)
       RETURNING *`,
      [requestId || null, recipient || null, kind, status, attempts, lastError]
    );
    return result.rows[0];
  },

  updateNotification: async (id, { status, attempts, lastError }) => {
    await pool.query(
      `UPDATE discount_notification_log SET status = $2, attempts = $3, last_error = $4, updated_at = NOW()
       WHERE id = $1`,
      [id, status, attempts, lastError || null]
    );
  },

  // Retry failed emails and customer approval emails previously held only because
  // optional payment instructions were not configured.
  retryableNotifications: async (requestId) => {
    const values = [];
    const requestFilter = requestId === undefined ? '' : `AND request_id = $1`;
    if (requestId !== undefined) values.push(requestId);
    const result = await pool.query(
      `SELECT * FROM discount_notification_log
       WHERE ((status = 'Failed' AND attempts < 5)
          OR (status = 'Held' AND kind = 'discount_approved_customer'
              AND last_error = 'DISCOUNT_PAYMENT_INSTRUCTIONS not set'))
         ${requestFilter}
       ORDER BY id LIMIT 50`,
      values
    );
    return result.rows;
  },

  pendingDirectorEmailsMissingActionToken: async () => {
    const result = await pool.query(
      `SELECT DISTINCT ON (dr.id, log.recipient) dr.*, log.recipient
       FROM discount_notification_log log
       JOIN discount_requests dr ON dr.id = log.request_id
       WHERE log.kind = 'discount_requested_directors'
         AND log.status = 'Sent'
         AND log.recipient IS NOT NULL
         AND dr.status = 'Pending'
         AND NOT EXISTS (
           SELECT 1
           FROM discount_email_action_tokens token
           WHERE token.request_id = dr.id AND token.recipient = log.recipient
         )
       ORDER BY dr.id, log.recipient, log.id DESC
       LIMIT 50`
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

  getCustomerName: async (customerId, leadId) => {
    const r = await pool.query(
      `SELECT COALESCE(
         (SELECT name FROM customers WHERE id = $1),
         (SELECT name FROM customers WHERE lead_id = $2 ORDER BY id LIMIT 1),
         l.lead_name
       ) AS customer_name
       FROM leads l
       WHERE l.id = $2`,
      [customerId || null, leadId]
    );
    return r.rows[0]?.customer_name || null;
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

  getUserSummary: async (userId) => {
    if (!userId) return null;
    const r = await pool.query('SELECT name, role FROM users WHERE id = $1', [userId]);
    return r.rows[0] || null;
  },

  getChairmanEmails: async () => {
    const r = await pool.query(
      `SELECT email FROM users WHERE role = 'chairman' AND email IS NOT NULL AND email <> ''`
    );
    return r.rows.map((x) => x.email);
  },
};

module.exports = discountRepository;
