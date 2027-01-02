// Database tests for Step 6. They run only when TEST_DB=1 and the DB_* variables
// point at a scratch database with sql/2026-12-08_payment_verification_and_controls.sql applied.
// Run: TEST_DB=1 node --test test/paymentControls.db.test.js
const { test, after } = require('node:test');
const assert = require('node:assert/strict');

const enabled = process.env.TEST_DB === '1';
const skip = enabled ? false : 'set TEST_DB=1 to run against a scratch database';

const pool = require('../src/config/db');
const controls = require('../src/repositories/paymentControls.repository');
const { generateInvoiceNumber } = require('../src/models/invoice');

const tag = `T${Date.now()}`;
const acknowledgedReceipt = (data) => ({
  payment_mode: 'UPI',
  reference: 'UTR-TEST-1',
  paid_date: '2026-12-31',
  ...data,
  refund_policy_acknowledged: true,
});

const makeInvoice = async (grandTotal, status = 'Approved') => {
  const r = await pool.query(
    `INSERT INTO invoices (invoice_number, items, grand_total, total_amount, subtotal, paid_amount, balance_amount, status)
     VALUES ($1, '[]', $2, $2, $2, 0, $2, $3) RETURNING id`,
    [`${tag}-${Math.random().toString(36).slice(2, 8)}`, grandTotal, status]);
  return r.rows[0].id;
};

const makePayment = async (invoiceId) => {
  const r = await pool.query(
    `INSERT INTO payments (payment_no, invoice_id, amount_due, amount_received, status)
     VALUES ($1, $2, 0, 0, 'Initial Request') RETURNING id`,
    [`P-${tag}-${Math.random().toString(36).slice(2, 8)}`, String(invoiceId)]);
  return r.rows[0].id;
};

const balanceOf = async (invoiceId) => {
  const r = await pool.query('SELECT paid_amount, balance_amount, status FROM invoices WHERE id = $1', [invoiceId]);
  return r.rows[0];
};

after(async () => { await pool.end(); });

test('recorded money does not count until verified; verification moves the balance', { skip }, async () => {
  const inv = await makeInvoice(1000);
  const pay = await makePayment(inv);

  const rec = await controls.recordReceipt({ paymentId: pay, data: acknowledgedReceipt({ amount: 300, paid_date: '2026-12-07' }) });
  assert.equal(rec.entry.verification_status, 'Recorded');
  assert.equal((await balanceOf(inv)).balance_amount, '1000.00', 'unverified money must not change the balance');

  const ver = await controls.verifyReceipt({ entryId: rec.entry.id, actorId: 1 });
  assert.equal(ver.alreadyVerified, false);
  const b = await balanceOf(inv);
  assert.equal(Number(b.paid_amount), 300);
  assert.equal(Number(b.balance_amount), 700);
  assert.equal(b.status, 'Approved', 'a partly paid invoice keeps its approval status');
  const p = await pool.query('SELECT amount_received, status FROM payments WHERE id = $1', [pay]);
  assert.equal(Number(p.rows[0].amount_received), 300);
  assert.equal(p.rows[0].status, 'Partially Paid');
});

test('verifying the same entry twice is harmless', { skip }, async () => {
  const inv = await makeInvoice(500);
  const pay = await makePayment(inv);
  const rec = await controls.recordReceipt({ paymentId: pay, data: acknowledgedReceipt({ amount: 100 }) });
  await controls.verifyReceipt({ entryId: rec.entry.id });
  const again = await controls.verifyReceipt({ entryId: rec.entry.id });
  assert.equal(again.alreadyVerified, true);
  assert.equal(Number((await balanceOf(inv)).paid_amount), 100);
});

test('a verified payment cannot take the invoice past its balance', { skip }, async () => {
  const inv = await makeInvoice(200);
  const pay = await makePayment(inv);
  const rec = await controls.recordReceipt({ paymentId: pay, data: acknowledgedReceipt({ amount: 250 }) });
  await assert.rejects(controls.verifyReceipt({ entryId: rec.entry.id }), /exceeds the outstanding/);
  assert.equal(Number((await balanceOf(inv)).paid_amount), 0);
});

test('same idempotency key records once', { skip }, async () => {
  const inv = await makeInvoice(900);
  const pay = await makePayment(inv);
  const a = await controls.recordReceipt({ paymentId: pay, data: acknowledgedReceipt({ amount: 50 }), idempotencyKey: 'K-1' });
  const b = await controls.recordReceipt({ paymentId: pay, data: acknowledgedReceipt({ amount: 50 }), idempotencyKey: 'K-1' });
  assert.equal(a.entry.id, b.entry.id);
  assert.equal(b.duplicate, true);
});

test('two concurrent verifications cannot both use the same outstanding balance', { skip }, async () => {
  const inv = await makeInvoice(700);
  const pay = await makePayment(inv);
  const e1 = await controls.recordReceipt({ paymentId: pay, data: acknowledgedReceipt({ amount: 400 }) });
  const e2 = await controls.recordReceipt({ paymentId: pay, data: acknowledgedReceipt({ amount: 400 }) });
  const results = await Promise.allSettled([
    controls.verifyReceipt({ entryId: e1.entry.id }),
    controls.verifyReceipt({ entryId: e2.entry.id }),
  ]);
  const ok = results.filter((r) => r.status === 'fulfilled').length;
  assert.equal(ok, 1, 'exactly one of the two should succeed');
  const b = await balanceOf(inv);
  assert.equal(Number(b.paid_amount), 400);
  assert.equal(Number(b.balance_amount), 300);
});

test('credit note reduces balance, cannot exceed it; debit note increases it', { skip }, async () => {
  const inv = await makeInvoice(1000);
  const c = await controls.addAdjustment({ invoiceId: inv, data: { note_type: 'Credit', amount: 100, reason: 'Service changed' } });
  assert.match(c.note.note_number, /^CN-\d{6}$/);
  const d = await controls.addAdjustment({ invoiceId: inv, data: { note_type: 'Debit', amount: 50, reason: 'Late fee' } });
  assert.match(d.note.note_number, /^DN-\d{6}$/);
  await assert.rejects(
    controls.addAdjustment({ invoiceId: inv, data: { note_type: 'Credit', amount: 5000, reason: 'Too big' } }),
    /exceeds the balance/);
  const ledger = await controls.getLedger(inv);
  assert.equal(ledger.balance, 950);
});

test('notes are refused on invoices that are not issued', { skip }, async () => {
  const inv = await makeInvoice(300, 'Pending');
  await assert.rejects(
    controls.addAdjustment({ invoiceId: inv, data: { note_type: 'Debit', amount: 10, reason: 'x' } }),
    /issued invoices only/);
});

test('issued invoice cannot be edited in its financial fields or deleted', { skip }, async () => {
  const inv = await makeInvoice(400);
  await assert.rejects(pool.query('UPDATE invoices SET grand_total = 1 WHERE id = $1', [inv]), /immutable/);
  await assert.rejects(pool.query('DELETE FROM invoices WHERE id = $1', [inv]), /cannot be deleted/);
  // Allowed: the OPS flag still works.
  await pool.query('UPDATE invoices SET sent_to_ops = true WHERE id = $1', [inv]);
});

test('verified payment entries cannot be changed or removed directly', { skip }, async () => {
  const inv = await makeInvoice(100);
  const pay = await makePayment(inv);
  const rec = await controls.recordReceipt({ paymentId: pay, data: acknowledgedReceipt({ amount: 10 }) });
  await controls.verifyReceipt({ entryId: rec.entry.id });
  await assert.rejects(pool.query('UPDATE payment_entries SET amount = 1 WHERE id = $1', [rec.entry.id]), /cannot be changed/);
  await assert.rejects(pool.query('DELETE FROM payment_entries WHERE id = $1', [rec.entry.id]), /cannot be changed/);
});

test('recording a receipt requires recorded refund-policy acceptance', async () => {
  await assert.rejects(
    controls.recordReceipt({ paymentId: 0, data: { amount: 10 } }),
    /received and accepted the refund policy/
  );
});

test('invoice numbers stay unique under parallel requests', { skip }, async () => {
  const nums = await Promise.all(Array.from({ length: 25 }, () => generateInvoiceNumber()));
  assert.equal(new Set(nums).size, 25);
  nums.forEach((n) => assert.match(n, /^INV\d{3,}$/));
});
