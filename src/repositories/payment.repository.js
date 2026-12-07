// ============================================================
// FILE: VJC-Invoice-backend/src/repositories/payment.repository.js
// ============================================================

const pool = require('../config/db');  // ← salesInvoice same ga — no destructuring
const paymentControls = require('./paymentControls.repository');

// ── Generate next PAY-XXXXXX ─────────────────────────────────
const generatePaymentNo = async () => {
  const r = await pool.query("SELECT nextval('payment_no_seq') AS n");
  return `PAY-${String(Number(r.rows[0].n)).padStart(6, '0')}`;
};

// ── Get All ──────────────────────────────────────────────────
const getAllPayments = async ({ role, userId } = {}) => {
  let query = "SELECT * FROM payments";
  const vals = [];
  if (role !== 'chairman' && role !== 'mis-executive' && userId) {
    query += " WHERE created_by = $1";
    vals.push(userId);
  }
  query += " ORDER BY id DESC";
  const result = await pool.query(query, vals);
  return result.rows;
};

// ── Get by DB id ─────────────────────────────────────────────
const getPaymentById = async (id) => {
  const result = await pool.query(
    "SELECT * FROM payments WHERE id = $1", [id]
  );
  return result.rows[0];
};

// ── Create ───────────────────────────────────────────────────
const createPayment = async (data) => {
  const paymentNo = await generatePaymentNo();
  const {
  invoice_id,
  customer_id,
  customer_name,
  email,
  due_date,
  amount_due,
  amount_received,
  payment_method,
  payment_date,
  reference,
  paymentType,
  notes,
} = data;

const result = await pool.query(
    `INSERT INTO payments
      (payment_no, invoice_id, customer_id, customer_name, email,
       request_date, due_date, amount_due, amount_received,
       payment_method, txn_ref, paid_date, status, notes, reminder_log, created_by)
     VALUES (
$1,$2,$3,$4,$5,
CURRENT_DATE,
$6,
$7,
$8,
$9,
$10,
$11,
$12,
$13,
'[]',
$14
)
     RETURNING *`,
    [
  paymentNo,
  invoice_id || null,
  customer_id,
  customer_name,
  email || "",
  due_date || null,

  paymentType === "Full Paid"
    ? Number(amount_due || amount_received || 0)
    : Number(amount_due),

  paymentType === "Full Paid"
    ? Number(amount_received || 0)
    : 0,

  paymentType === "Full Paid"
    ? payment_method || ""
    : "",

  paymentType === "Full Paid"
    ? reference || ""
    : "",

  paymentType === "Full Paid"
    ? payment_date || new Date()
    : null,

  paymentType === "Full Paid"
    ? "Paid"
    : "Initial Request",

  notes || "",

  data.created_by || null
]
  );
  return result.rows[0];
};

// ── Send Reminder ─────────────────────────────────────────────
const sendReminder = async (id, newStage, method, note) => {
  const cur = await pool.query(
    "SELECT reminder_log FROM payments WHERE id=$1", [id]
  );
  const log = cur.rows[0]?.reminder_log || [];
  const newLog = [...log, {
    stage: newStage,
    date:  new Date().toISOString().split("T")[0],
    method,
    note: note || "",
  }];

  const result = await pool.query(
    `UPDATE payments
     SET status=$1, reminder_log=$2, updated_at=CURRENT_TIMESTAMP
     WHERE id=$3 RETURNING *`,
    [newStage, JSON.stringify(newLog), id]
  );
  return result.rows[0];
};

// ── Record Payment ────────────────────────────────────────────
// Records money received. It is stored as a receipt awaiting verification and
// does NOT change the invoice balance until a chairman verifies it (spec section 05).
const recordPayment = async (id, data, idempotencyKey) => {
  const { entry, duplicate } = await paymentControls.recordReceipt({
    paymentId: id,
    data,
    actorId: data.recorded_by || null,
    idempotencyKey,
  });
  const pr = await pool.query('SELECT * FROM payments WHERE id = $1', [id]);
  return { ...pr.rows[0], receipt: entry, duplicate_receipt: duplicate };
};

// ── Void ──────────────────────────────────────────────────────
const voidPayment = async (id) => {
  const verified = await pool.query(
    "SELECT 1 FROM payment_entries WHERE payment_id = $1 AND verification_status = 'Verified' LIMIT 1", [id]);
  if (verified.rows.length) throw new Error('Payment has verified money; issue a credit note instead of voiding it');
  const result = await pool.query(
    `UPDATE payments SET status='Void', updated_at=CURRENT_TIMESTAMP
     WHERE id=$1 RETURNING *`, [id]
  );
  return result.rows[0];
};

// ── Delete ────────────────────────────────────────────────────
const deletePayment = async (id) => {
  await pool.query("DELETE FROM payments WHERE id=$1", [id]);
  return { message: "Payment deleted" };
};

module.exports = {
  getAllPayments, getPaymentById, createPayment,
  sendReminder, recordPayment, voidPayment, deletePayment,
};
