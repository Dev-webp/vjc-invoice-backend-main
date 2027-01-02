// Runs the whole agreement life cycle against a scratch database. Needs TEST_DB=1 and the DB_* settings.
const test = require('node:test');
const assert = require('node:assert');
if (!process.env.TEST_DB) { test('agreement db tests skipped (set TEST_DB=1)', () => {}); return; }
if (!process.env.PUPPETEER_EXECUTABLE_PATH && process.platform !== 'win32') process.env.PUPPETEER_EXECUTABLE_PATH = '/usr/bin/google-chrome';

const svc = require('../src/services/agreementDoc.service');
const pool = require('../src/config/db');
const agreementRepo = require('../src/repositories/agreement.repository');
const PDF = Buffer.from('%PDF-1.4 signed scan');
const full = (over = {}) => ({
  father_name: 'Test Father', date_of_birth: '1996-10-09', occupation: 'Engineer', passport_number: 'X0000000',
  phone: '+91 90000 00000', email: 't@example.com', due_date: '2027-01-10', ...over,
});
const rejects = async (p, re) => { await assert.rejects(p, (e) => (re ? re.test(e.message) : true)); };

test('agreement life cycle', async (t) => {
  // Start clean, but never on anything that is not clearly a test database.
  const dbName = (await pool.query('SELECT current_database() AS d')).rows[0].d;
  assert.match(dbName, /test/i, `refusing to reset agreement tables in database "${dbName}"`);
  const invoiceRow = (await pool.query('SELECT items, item_id FROM invoices WHERE id=1')).rows[0];
  const invoiceItems = Array.isArray(invoiceRow?.items)
    ? invoiceRow.items
    : JSON.parse(invoiceRow?.items || '[]');
  const itemIds = [...new Set([
    ...invoiceItems.map((item) => Number(item?.item_id)).filter((id) => Number.isSafeInteger(id) && id > 0),
    Number(invoiceRow?.item_id),
  ].filter((id) => Number.isSafeInteger(id) && id > 0))];
  if (itemIds.length) {
    await pool.query('UPDATE items SET agreement_service_key=$1 WHERE id=ANY($2::int[])', ['GOC', itemIds]);
  }
  await pool.query('TRUNCATE agreement_signing_otps, agreement_signed_file_revisions, agreement_events, agreements RESTART IDENTITY');
  await pool.query(`UPDATE agreement_templates SET defaults='{"blocked_account_text":"Rs 14 - 15 lac","refund_days_text":"45-60 Working days","print_offset_x_mm":0,"print_offset_y_mm":0}'`);
  await pool.query('ALTER SEQUENCE agreement_no_seq RESTART');
  await pool.query(`UPDATE customers SET father_name=NULL, passport_number=NULL`);
  await t.test('invoice paid_date and payment_date columns are used when present', async () => {
    for (const [column, invoiceNumber, date] of [
      ['paid_date', `TEST-INVOICE-PAID-${Date.now()}`, '2026-12-19'],
      ['payment_date', `TEST-INVOICE-PAYMENT-${Date.now()}`, '2026-12-20'],
    ]) {
      const invoiceResult = await pool.query(
        `INSERT INTO invoices (invoice_number, status, paid_amount, ${column})
         VALUES ($1, 'Pending', 100, $2) RETURNING id`,
        [invoiceNumber, date],
      );
      const invoiceId = invoiceResult.rows[0].id;
      try {
        const invoice = await agreementRepo.getInvoice(invoiceId);
        assert.equal(new Date(invoice.verified_paid_date).toISOString().slice(0, 10), date);
      } finally {
        await pool.query('DELETE FROM invoices WHERE id = $1', [invoiceId]);
      }
    }
  });
  await t.test('legacy paid invoice records provide their payment date', async () => {
    const invoiceNumber = `TEST-PAID-DATE-${Date.now()}`;
    const paymentNo = `TEST-PAY-${Date.now()}`;
    const invoiceResult = await pool.query(
      `INSERT INTO invoices (invoice_number, status, paid_amount)
       VALUES ($1, 'Pending', 100) RETURNING id`,
      [invoiceNumber],
    );
    const invoiceId = invoiceResult.rows[0].id;
    try {
      await pool.query(
        `INSERT INTO payments
           (payment_no, invoice_id, customer_id, customer_name, amount_due, amount_received, status, paid_date)
         VALUES ($1, $2, 'TEST', 'Agreement payment test', 100, 100, 'Paid', '2026-12-20')`,
        [paymentNo, String(invoiceId)],
      );
      const invoice = await agreementRepo.getInvoice(invoiceId);
      assert.equal(new Date(invoice.verified_paid_date).toISOString().slice(0, 10), '2026-12-20');
    } finally {
      await pool.query('DELETE FROM payments WHERE payment_no = $1', [paymentNo]);
      await pool.query('DELETE FROM invoices WHERE id = $1', [invoiceId]);
    }
  });
  let id;
  await t.test('only an approved invoice can start an agreement', async () => {
    await rejects(svc.createDraft({ invoiceId: 2, serviceKey: 'GOC', userId: 1 }), /approved/);
    await rejects(svc.prefill(999, 'GOC'), /not found/);
    await rejects(svc.prefill(1, 'NOPE'), /Unknown/);
  });
  await t.test('prefill: branch follows the lead, amount follows the invoice', async () => {
    const p = await svc.prefill(1, 'GOC');
    assert.equal(p.fields.branch_key, 'BLR');
    assert.equal(p.fields.total_amount, 41300);
    assert.equal(p.fields.paid_amount, 20000);
    assert.equal(p.fields.due_amount, 21300);
    assert.equal(p.fields.blocked_account_text, 'Rs 14 - 15 lac');
  });
  await t.test('lead drawer list: approved invoices only', async () => {
    const e = await svc.eligible(1);
    assert.deepEqual(e.invoices.map((i) => i.id), [1]);
    assert.deepEqual(e.agreements, []);
  });
  await t.test('create draft, edit it, and one live agreement per invoice and service', async () => {
    const v = await svc.createDraft({ invoiceId: 1, serviceKey: 'GOC', edits: full(), userId: 7 });
    id = v.agreement.id;
    assert.equal(v.agreement.status, 'Draft');
    assert.deepEqual(v.problems, []);
    await rejects(svc.createDraft({ invoiceId: 1, serviceKey: 'GOC', userId: 7 }), /already exists/);
    const e = await svc.updateDraft({ id, edits: { total_amount: 40000, branch_key: 'HYD', blocked_account_text: 'Rs 15 lac' }, userId: 7 });
    assert.equal(e.agreement.fields.total_amount, 40000);
    assert.equal(e.agreement.fields.due_amount, 20000);
    assert.equal(e.agreement.fields.branch_key, 'HYD');
    assert.equal(e.words.total, 'Forty Thousand');
    assert.equal(e.warnings.length, 1); // differs from the invoice: warning only
  });
  await t.test('an incomplete draft cannot be generated', async () => {
    await svc.updateDraft({ id, edits: { due_date: '' }, userId: 7 });
    await rejects(svc.generate({ id, userId: 7 }), /complete/);
    await svc.updateDraft({ id, edits: { due_date: '2027-01-10' }, userId: 7 });
  });
  await t.test('generate locks the agreement', async () => {
    const g = await svc.generate({ id, userId: 7 });
    assert.equal(g.agreement.status, 'Generated');
    assert.match(g.agreement.agreement_no, /^VJC-AGR-\d{4}-\d{5}$/);
    assert.equal(g.agreement.pdf_sha256.length, 64);
    await rejects(svc.updateDraft({ id, edits: { total_amount: 1 }, userId: 7 }), /locked/);
    await rejects(svc.generate({ id, userId: 7 }), /already/);
    // even straight SQL cannot change it
    await assert.rejects(pool.query(`UPDATE agreements SET fields = jsonb_set(fields,'{total_amount}','1') WHERE id=$1`, [id]), /locked/);
    await assert.rejects(pool.query(`UPDATE agreements SET pdf_data = '\\x00' WHERE id=$1`, [id]), /locked/);
    await assert.rejects(pool.query(`DELETE FROM agreements WHERE id=$1`, [id]), /cannot be deleted/);
    const f = await svc.downloadPdf({ id, userId: 7 });
    assert.equal(f.buffer.slice(0, 4).toString(), '%PDF');
    const cu = (await pool.query('SELECT father_name, passport_number FROM customers WHERE id=1')).rows[0];
    assert.equal(cu.father_name, 'Test Father');
  });
  await t.test('case officer gate stays closed until signed', async () => {
    assert.equal((await svc.signedCheck({ customerId: 1, serviceKey: 'GOC' })).signed, false);
  });
  await t.test('signed upload: validate PDFs and archive a replaced signed copy', async () => {
    await rejects(svc.uploadSigned({ id, method: 'Physical', file: null, userId: 7 }), /Attach/);
    await rejects(svc.uploadSigned({ id, method: 'Maybe', file: { buffer: PDF, size: PDF.length, originalname: 'a.pdf' }, userId: 7 }), /Physical or Uploaded/);
    const fake = Buffer.from('not a pdf at all');
    await rejects(svc.uploadSigned({ id, method: 'Physical', file: { buffer: fake, size: fake.length, originalname: 'a.pdf' }, userId: 7 }), /PDF, JPG or PNG/);
    const s = await svc.uploadSigned({ id, method: 'Physical', file: { buffer: PDF, size: PDF.length, originalname: 'scan 1.pdf' }, userId: 7 });
    assert.equal(s.agreement.status, 'Signed');
    assert.equal(s.agreement.sign_method, 'Physical');
    const replacementPdf = Buffer.from('%PDF-1.7 replacement signed copy');
    const replacement = await svc.uploadSigned({
      id, method: 'Uploaded',
      file: { buffer: replacementPdf, size: replacementPdf.length, originalname: 'replacement.pdf' },
      userId: 8,
    });
    assert.equal(replacement.agreement.status, 'Signed');
    assert.equal(replacement.agreement.sign_method, 'Uploaded');
    const revisions = await pool.query(
      'SELECT signed_file_data, sign_method, archived_by FROM agreement_signed_file_revisions WHERE agreement_id=$1',
      [id],
    );
    assert.equal(revisions.rows.length, 1);
    assert.equal(revisions.rows[0].signed_file_data.toString(), PDF.toString());
    assert.equal(revisions.rows[0].sign_method, 'Physical');
    assert.equal(revisions.rows[0].archived_by, 8);
    assert.equal((await svc.downloadSigned({ id, userId: 7 })).buffer.toString(), replacementPdf.toString());
    const invoiceOpsState = (await pool.query(
      'SELECT sent_to_ops FROM invoices WHERE id=(SELECT invoice_id FROM agreements WHERE id=$1)',
      [id],
    )).rows[0];
    await pool.query(
      'UPDATE invoices SET sent_to_ops=TRUE WHERE id=(SELECT invoice_id FROM agreements WHERE id=$1)',
      [id],
    );
    try {
      await rejects(svc.uploadSigned({
        id, method: 'Uploaded',
        file: { buffer: PDF, size: PDF.length, originalname: 'after-ops.pdf' },
        userId: 8,
      }), /sent to Ops/);
    } finally {
      await pool.query(
        'UPDATE invoices SET sent_to_ops=$2 WHERE id=(SELECT invoice_id FROM agreements WHERE id=$1)',
        [id, invoiceOpsState.sent_to_ops],
      );
    }
    await assert.rejects(pool.query(`UPDATE agreements SET signed_file_data='\\x00' WHERE id=$1`, [id]), /cannot be changed/);
    assert.equal((await svc.signedCheck({ customerId: 1, serviceKey: 'GOC' })).signed, true);
    assert.equal((await svc.downloadSigned({ id, userId: 7 })).mime, 'application/pdf');
  });
  await t.test('only the chairman can cancel a signed agreement, with a reason; then a fresh draft can be made', async () => {
    await rejects(svc.cancel({ id, reason: 'wrong amount', role: 'staff', userId: 8 }), /chairman/);
    await rejects(svc.cancel({ id, reason: 'no', role: 'chairman', userId: 1 }), /reason/);
    const c = await svc.cancel({ id, reason: 'Wrong amount typed', role: 'chairman', userId: 1 });
    assert.equal(c.agreement.status, 'Cancelled');
    assert.equal((await svc.signedCheck({ customerId: 1, serviceKey: 'GOC' })).signed, false);
    await assert.rejects(pool.query(`UPDATE agreements SET status='Generated' WHERE id=$1`, [id]), /cancelled/);
    const n = await svc.recreateFromCancelled({ id, userId: 7 });
    assert.equal(n.agreement.status, 'Draft');
    assert.equal(n.agreement.replaces_id, id);
  });
  await t.test('history is kept and cannot be rewritten', async () => {
    const h = await svc.history(id);
    assert.ok(h.map((e) => e.event).includes('Generated'));
    assert.ok(h.map((e) => e.event).includes('Cancelled'));
    await assert.rejects(pool.query('DELETE FROM agreement_events WHERE agreement_id=$1', [id]));
    await assert.rejects(pool.query(`UPDATE agreement_events SET event='x' WHERE agreement_id=$1`, [id]));
  });
  await t.test('chairman can change defaults and print offsets, with limits', async () => {
    const d = await svc.updateDefaults({ serviceKey: 'GOC', defaults: { blocked_account_text: 'Rs 15 lac', print_offset_y_mm: 1.5 }, userId: 1 });
    assert.equal(d.blocked_account_text, 'Rs 15 lac');
    assert.equal(d.print_offset_y_mm, 1.5);
    await rejects(svc.updateDefaults({ serviceKey: 'GOC', defaults: { print_offset_x_mm: 99 }, userId: 1 }), /between/);
    await rejects(svc.updateDefaults({ serviceKey: 'GOC', defaults: { refund_days_text: '' }, userId: 1 }), /empty/);
  });
});
test.after(async () => { await pool.end(); });
