// Transactional payment and adjustment operations (spec section 05).
// Every money change locks the invoice row first, so two requests cannot
// both act on the same balance at once. Repeats are safe via idempotency keys.

const pool = require('../config/db');
const { toPaise } = require('../utils/pricing');
const rules = require('../utils/paymentRules');

const ISSUED = ['Approved', 'Paid'];

const withTransaction = async (fn) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const out = await fn(client);
    await client.query('COMMIT');
    return out;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
};

// Sums in paise, computed in SQL on the locked rows.
const sumPaise = async (client, sql, params) => {
  const r = await client.query(sql, params);
  return Number(r.rows[0].p || 0);
};

const invoiceTotals = async (client, invoiceId) => {
  const verifiedPaise = await sumPaise(client,
    `SELECT COALESCE(SUM(ROUND(amount * 100)), 0)::bigint AS p
       FROM payment_entries WHERE invoice_id = $1 AND verification_status = 'Verified'`,
    [invoiceId]);
  const creditPaise = await sumPaise(client,
    `SELECT COALESCE(SUM(ROUND(amount * 100)), 0)::bigint AS p
       FROM invoice_adjustments WHERE invoice_id = $1 AND note_type = 'Credit'`,
    [invoiceId]);
  const debitPaise = await sumPaise(client,
    `SELECT COALESCE(SUM(ROUND(amount * 100)), 0)::bigint AS p
       FROM invoice_adjustments WHERE invoice_id = $1 AND note_type = 'Debit'`,
    [invoiceId]);
  return { verifiedPaise, creditPaise, debitPaise };
};

const grandTotalPaiseOf = (inv) => toPaise(Number(inv.grand_total || inv.total_amount || 0));

// Records money received. It is stored as 'Recorded' and does NOT change the balance
// until a chairman verifies it.
const recordReceipt = async ({ paymentId, data: raw, actorId, idempotencyKey }) => {
  // Accept the existing frontend field names as well as the new ones.
  const data = {
    ...raw,
    amount: raw.amount ?? raw.amountReceived,
    paid_date: raw.paid_date ?? raw.paymentDate,
    payment_mode: raw.payment_mode ?? raw.paymentMethod,
  };
  if (data.refund_policy_acknowledged !== true) {
    throw new Error('Confirm that the customer received and accepted the refund policy before recording payment');
  }
  const errors = rules.validateReceipt(data);
  if (errors.length) throw new Error(errors.join('; '));

  return withTransaction(async (client) => {
    const pr = await client.query('SELECT * FROM payments WHERE id = $1', [paymentId]);
    if (!pr.rows.length) throw new Error('Payment record not found');
    const payment = pr.rows[0];

    const ref = payment.invoice_id == null ? '' : String(payment.invoice_id);
    const ir = await client.query(
      `SELECT * FROM invoices WHERE id::text = $1 OR invoice_number = $1
       ORDER BY id LIMIT 1 FOR UPDATE`, [ref]);
    const inv = ir.rows[0];
    if (!inv) throw new Error('Linked invoice not found');
    if (inv.status === 'Rejected') throw new Error('Cannot record money against a rejected invoice');

    const key = idempotencyKey || data.idempotency_key || null;
    if (key) {
      const existing = await client.query(
        `SELECT * FROM payment_entries WHERE invoice_id = $1 AND idempotency_key = $2`,
        [inv.id, key]);
      if (existing.rows.length) return { entry: existing.rows[0], duplicate: true };
    }

    const ins = await client.query(
      `INSERT INTO payment_entries
         (invoice_id, payment_id, amount, payment_mode, reference, paid_date, note,
          verification_status, recorded_by, idempotency_key,
          refund_policy_acknowledged, refund_policy_acknowledged_at,
          refund_policy_acknowledged_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,'Recorded',$8,$9,TRUE,NOW(),$8)
       RETURNING *`,
      [inv.id, payment.id, Number(data.amount), data.paymentMethod || data.payment_mode || null,
       data.reference || null, data.paymentDate || data.paid_date || null,
       data.notes || null, actorId || null, key]);
    return { entry: ins.rows[0], duplicate: false };
  });
};

// A chairman verifies a recorded receipt. Only now does it count toward the balance.
const verifyReceipt = async ({ entryId, actorId }) => {
  const result = await withTransaction(async (client) => {
    const er = await client.query('SELECT * FROM payment_entries WHERE id = $1 FOR UPDATE', [entryId]);
    if (!er.rows.length) throw new Error('Payment entry not found');
    const entry = er.rows[0];
    if (entry.verification_status === 'Verified') {
      return { entry, alreadyVerified: true };
    }
    if (entry.refund_policy_acknowledged !== true) {
      throw new Error('Refund-policy acceptance must be confirmed before payment verification');
    }

    const ir = await client.query('SELECT * FROM invoices WHERE id = $1 FOR UPDATE', [entry.invoice_id]);
    const inv = ir.rows[0];
    if (!inv) throw new Error('Linked invoice not found');
    if (!ISSUED.includes(inv.status)) throw new Error('Invoice must be approved before payments are verified');

    const totals = await invoiceTotals(client, inv.id);
    const entryPaise = toPaise(Number(entry.amount));
    const before = rules.invoiceBalance({ grandTotalPaise: grandTotalPaiseOf(inv), ...totals });
    const errs = rules.canVerifyPayment({ entryPaise, outstandingPaise: before.balancePaise });
    if (errs.length) throw new Error(errs.join('; '));

    const upd = await client.query(
      `UPDATE payment_entries
          SET verification_status = 'Verified', verified_by = $1, verified_at = NOW()
        WHERE id = $2 RETURNING *`, [actorId || null, entryId]);

    const after = rules.invoiceBalance({
      grandTotalPaise: grandTotalPaiseOf(inv),
      verifiedPaise: totals.verifiedPaise + entryPaise,
      creditPaise: totals.creditPaise,
      debitPaise: totals.debitPaise,
    });
    const paidRupees = (totals.verifiedPaise + entryPaise) / 100;
    const balanceRupees = after.balancePaise / 100;
    const newStatus = (after.balancePaise <= 0 && inv.status === 'Approved') ? 'Paid' : inv.status;

    const invUpd = await client.query(
      `UPDATE invoices SET paid_amount = $1, balance_amount = $2, status = $3
        WHERE id = $4 RETURNING *`,
      [paidRupees, balanceRupees, newStatus, inv.id]);

    if (entry.payment_id) {
      const payStatus = after.balancePaise <= 0 ? 'Paid'
        : (totals.verifiedPaise + entryPaise) > 0 ? 'Partially Paid' : 'Initial Request';
      const pSum = await sumPaise(client,
        `SELECT COALESCE(SUM(ROUND(amount * 100)), 0)::bigint AS p
           FROM payment_entries WHERE payment_id = $1 AND verification_status = 'Verified'`,
        [entry.payment_id]);
      await client.query(
        `UPDATE payments SET amount_received = $1, status = $2, updated_at = CURRENT_TIMESTAMP
          WHERE id = $3`, [pSum / 100, payStatus, entry.payment_id]);
    }

    return { entry: upd.rows[0], alreadyVerified: false, invoice: invUpd.rows[0], balance: after };
  });

  if (!result.alreadyVerified && result.invoice) {
    await afterPaymentSettled(result.invoice, result.balance.balancePaise);
  }
  return result;
};

// Credit or debit note on an issued invoice. Notes are the only way to correct one.
const addAdjustment = async ({ invoiceId, data, actorId, idempotencyKey }) => {
  const errors = rules.validateAdjustment(data);
  if (errors.length) throw new Error(errors.join('; '));

  return withTransaction(async (client) => {
    const ir = await client.query('SELECT * FROM invoices WHERE id = $1 FOR UPDATE', [invoiceId]);
    const inv = ir.rows[0];
    if (!inv) throw new Error('Invoice not found');
    if (!ISSUED.includes(inv.status)) throw new Error('Credit and debit notes apply to issued invoices only');

    const key = idempotencyKey || data.idempotency_key || null;
    if (key) {
      const existing = await client.query(
        'SELECT * FROM invoice_adjustments WHERE invoice_id = $1 AND idempotency_key = $2', [inv.id, key]);
      if (existing.rows.length) return { note: existing.rows[0], duplicate: true };
    }

    const amountPaise = toPaise(Number(data.amount));
    const totals = await invoiceTotals(client, inv.id);
    const bal = rules.invoiceBalance({ grandTotalPaise: grandTotalPaiseOf(inv), ...totals });
    if (data.note_type === 'Credit') {
      const errs = rules.canIssueCredit({ amountPaise, balancePaise: bal.balancePaise });
      if (errs.length) throw new Error(errs.join('; '));
    }

    const seq = await client.query("SELECT nextval('invoice_adjustment_seq') AS n");
    const noteNumber = rules.formatNoteNumber(data.note_type, Number(seq.rows[0].n));
    const ins = await client.query(
      `INSERT INTO invoice_adjustments
         (note_number, invoice_id, note_type, amount, reason, issued_by, idempotency_key)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [noteNumber, inv.id, data.note_type, Number(data.amount), String(data.reason).trim(),
       actorId || null, key]);
    return { note: ins.rows[0], duplicate: false };
  });
};

// Full ledger for one invoice: entries, notes and the balance they produce.
const getLedger = async (invoiceId) => {
  const ir = await pool.query('SELECT * FROM invoices WHERE id = $1', [invoiceId]);
  const inv = ir.rows[0];
  if (!inv) return null;
  const entries = await pool.query(
    'SELECT * FROM payment_entries WHERE invoice_id = $1 ORDER BY id', [invoiceId]);
  const notes = await pool.query(
    'SELECT * FROM invoice_adjustments WHERE invoice_id = $1 ORDER BY id', [invoiceId]);
  const client = await pool.connect();
  try {
    const totals = await invoiceTotals(client, invoiceId);
    const bal = rules.invoiceBalance({ grandTotalPaise: grandTotalPaiseOf(inv), ...totals });
    return {
      invoice_id: inv.id,
      invoice_number: inv.invoice_number,
      status: inv.status,
      grand_total: grandTotalPaiseOf(inv) / 100,
      verified_paid: totals.verifiedPaise / 100,
      credits: totals.creditPaise / 100,
      debits: totals.debitPaise / 100,
      balance: bal.balancePaise / 100,
      payment_status: bal.status,
      payments: entries.rows,
      notes: notes.rows,
    };
  } finally {
    client.release();
  }
};

// Non-fatal follow-ups after a payment is verified. A failure here must not undo the payment.
const afterPaymentSettled = async (inv, balancePaise) => {
  if (inv.lead_id && !inv.is_discount_only && balancePaise <= 0) {
    try {
      await pool.query(`UPDATE leads SET status = 'Closed' WHERE id = $1`, [inv.lead_id]);
    } catch (err) {
      console.error('Could not close lead after payment (non-fatal):', err.message);
    }
  }
  if (inv.sent_to_ops && inv.invoice_number) {
    try {
      const axios = require('axios');
      const paidRupees = Number(inv.grand_total || 0) - balancePaise / 100;
      await axios.patch(
        `${process.env.OPS_PORTAL_API_URL}/api/leads/from-invoice/payment-sync`,
        {
          invoice_number: inv.invoice_number,
          total_amount: Number(inv.total_amount || inv.grand_total || 0),
          paid_amount: paidRupees,
          outstanding_amount: balancePaise / 100,
          payment_status: balancePaise <= 0 ? 'Paid' : paidRupees > 0 ? 'Partial' : 'Pending',
        },
        { headers: { 'x-internal-key': process.env.OPS_INTERNAL_API_KEY } }
      );
    } catch (err) {
      console.error(`OPS payment sync failed for ${inv.invoice_number} (non-fatal):`, err.message);
    }
  }
};

module.exports = { recordReceipt, verifyReceipt, addAdjustment, getLedger, withTransaction };
