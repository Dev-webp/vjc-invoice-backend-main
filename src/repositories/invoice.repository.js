const pool = require('../config/db');

const invoiceRepository = {

  getAll: async ({ role, userId } = {}) => {
  let query = `
    SELECT
      i.*,
      p.invoice_number AS original_invoice_number
    FROM invoices i
    LEFT JOIN invoices p
      ON i.original_invoice_id = p.id
  `;

  const vals = [];
  const conditions = [`i.status IN ('Approved', 'Paid')`];

  if (role !== 'chairman' && role !== 'mis-executive' && userId) {
    vals.push(userId);
    conditions.push(`i.created_by = $${vals.length}`);
  }

  query += ' WHERE ' + conditions.join(' AND ');

  query += ' ORDER BY i.created_at DESC';

  const result = await pool.query(query, vals);
  return result.rows;
},
  getByToken: async (token) => {
    const result = await pool.query(
      'SELECT * FROM invoices WHERE chairman_token = $1',
      [token]
    );
    return result.rows[0];
  },
getById: async (id) => {
    const result = await pool.query(
      'SELECT * FROM invoices WHERE id = $1',
      [id]
    );
    return result.rows[0];
  },
  create: async (data) => {
const {
      invoice_number,
      customer_id,
      customer_name,
      customer_email,
      items,
      pax,              // ✅ NEW
      invoice_type,
      currency,
      invoice_date,
      payment_mode,
      reference_no,
      paid_date,
      subtotal,
      tax_percent,
        tax_type,      
      tax_amount,
      total_amount,
      discount,
      grand_total,
      paid_amount,
      balance_amount,
      due_date,
      service_type,
      state_by,
      notes,
            chairman_token,
      screenshot_base64,
       original_invoice_id,
      is_discount_only,
      lead_id,
      price_snapshot,
      discount_request_id,
      refund_policy_acknowledged,
      refund_policy_acknowledged_at,
      refund_policy_acknowledged_by,
    } = data;
    console.log("INSERT DEBUG:", {
  invoice_number,
  customer_id,
  customer_name,
  created_by: data.created_by
});

    const values = [
      invoice_number, customer_id, customer_name, customer_email,
      JSON.stringify(items), invoice_type, currency, invoice_date, payment_mode, reference_no, paid_date || null,
      subtotal, tax_percent, tax_type, tax_amount, total_amount, discount,
      grand_total, paid_amount, balance_amount,
      due_date, service_type, state_by, notes, chairman_token,
      data.created_by || null,
      screenshot_base64 || null,
      original_invoice_id || null,
      JSON.stringify(pax || []),
      is_discount_only || false,
      lead_id || null,
      price_snapshot ? JSON.stringify(price_snapshot) : null,
      discount_request_id || null,
      refund_policy_acknowledged || false,
      refund_policy_acknowledged_at || null,
      refund_policy_acknowledged_by || null,
    ];
    const insertSql = `INSERT INTO invoices
  (invoice_number, customer_id, customer_name, customer_email,
   items, invoice_type, currency, invoice_date, payment_mode, reference_no, paid_date,
subtotal, tax_percent, tax_type, tax_amount, total_amount, discount,
   grand_total, paid_amount, balance_amount,
     due_date, service_type, state_by, notes, chairman_token, status, created_by, screenshot_base64, original_invoice_id, pax, is_discount_only, lead_id, price_snapshot, discount_request_id, refund_policy_acknowledged, refund_policy_acknowledged_at, refund_policy_acknowledged_by)
      VALUES (
$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,
$12,$13,$14,$15,$16,$17,$18,$19,$20,
$21,$22,$23,$24,$25,'Pending',$26,$27,$28,$29,$30,$31,$32,$33,$34,$35,$36
)
       RETURNING *`;

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      if (discount_request_id) {
        const claimed = await client.query(
          `UPDATE discount_requests
           SET used_at = NOW()
           WHERE id = $1 AND status = 'Approved'
             AND expires_at > NOW() AND used_at IS NULL
           RETURNING id`,
          [discount_request_id]
        );
        if (!claimed.rows[0]) {
          throw new Error('Discount approval is expired or has already been used');
        }
      }
      const result = await client.query(insertSql, values);
      if (Number(paid_amount || 0) > 0) {
        await client.query(
          `INSERT INTO payment_entries
             (invoice_id, amount, payment_mode, reference, paid_date, note,
              verification_status, recorded_by, verified_by, verified_at,
              refund_policy_acknowledged, refund_policy_acknowledged_at,
              refund_policy_acknowledged_by)
           VALUES ($1,$2,$3,$4,$5,'Initial payment recorded with invoice creation',
                   'Verified',$6,$6,NOW(),TRUE,$7,$6)`,
          [
            result.rows[0].id,
            paid_amount,
            payment_mode || null,
            reference_no || null,
            paid_date,
            data.created_by || null,
            refund_policy_acknowledged_at || new Date(),
          ]
        );
      }
      if (discount_request_id) {
        await client.query(
          'UPDATE discount_requests SET used_invoice_id = $2 WHERE id = $1',
          [discount_request_id, result.rows[0].id]
        );
      }
      await client.query('COMMIT');
      return result.rows[0];
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  },

  approve: async (token) => {
    const result = await pool.query(
      `UPDATE invoices
       SET status='Approved', approved_at=NOW()
       WHERE chairman_token=$1 AND status='Pending'
       RETURNING *`,
      [token]
    );

    return result.rows[0];
  },

  reject: async (token) => {
    const result = await pool.query(
      `UPDATE invoices
       SET status='Rejected', rejected_at=NOW()
       WHERE chairman_token=$1 AND status='Pending'
       RETURNING *`,
      [token]
    );

    return result.rows[0];
  },

  // ✅ NEW: Dashboard-based approval (chairman logged in, no token needed)
  getPending: async () => {
    const result = await pool.query(
      `SELECT * FROM invoices WHERE status = 'Pending' ORDER BY created_at DESC`
    );
    return result.rows;
  },

  approveById: async (id) => {
    const result = await pool.query(
      `UPDATE invoices
       SET status='Approved', approved_at=NOW()
       WHERE id=$1 AND status='Pending'
       RETURNING *`,
      [id]
    );
    return result.rows[0];
  },

  rejectById: async (id) => {
    const result = await pool.query(
      `UPDATE invoices
       SET status='Rejected', rejected_at=NOW()
       WHERE id=$1 AND status='Pending'
       RETURNING *`,
      [id]
    );
    return result.rows[0];
  },

  markPaidByInvoiceNumber: async (invoiceNumber) => {
    const result = await pool.query(
      `UPDATE invoices
       SET status='Paid', updated_at=NOW()
       WHERE invoice_number=$1
       RETURNING *`,
      [invoiceNumber]
    );
    return result.rows[0];
  },

  getStats: async () => {
    const result = await pool.query(`
      SELECT
        COUNT(*) as total_invoices,
        COUNT(CASE WHEN status='Pending' THEN 1 END) as pending,
        COUNT(CASE WHEN status='Approved' THEN 1 END) as approved,
        COUNT(CASE WHEN status='Rejected' THEN 1 END) as rejected,
        SUM(total_amount) as total_amount
      FROM invoices
    `);

    return result.rows[0];
  },
};

module.exports = invoiceRepository;
