const test = require('node:test');
const assert = require('node:assert');
const F = require('../src/utils/agreementFields');
const R = require('../src/utils/agreementRules');

const template = { name: 'Germany Opportunity Card', defaults: { blocked_account_text: 'Rs 14 - 15 lac', refund_days_text: '45-60 Working days' } };
const customer = { name: 'Alekhya Eeda', phone: '9393834366', email: 'a@example.com', address: 'H.no 6-94/9', city: 'Hyderabad', state: 'Telangana' };
const invoice = { total_amount: '41300.00', paid_amount: '30000.00' };

const ready = () => F.applyEdits(
  F.buildDraftFields({ customer, invoice, template, paidDate: '2026-12-10', now: new Date('2026-12-12T09:00:00Z') }),
  { father_name: 'E Brahmananda Reddy', date_of_birth: '1996-10-09', occupation: 'Consultant', passport_number: 'T123', due_date: '2027-01-10' },
);

test('prefills from customer and invoice, with the defaults', () => {
  const f = F.buildDraftFields({ customer, invoice, template, paidDate: '2026-12-10', now: new Date('2026-12-12T09:00:00Z') });
  assert.equal(f.client_name, 'Alekhya Eeda');
  assert.equal(f.address, 'H.no 6-94/9, Hyderabad, Telangana');
  assert.equal(f.total_amount, 41300);
  assert.equal(f.paid_amount, 30000);
  assert.equal(f.due_amount, 11300);
  assert.equal(f.agreement_date, '2026-12-12');
  assert.equal(f.blocked_account_text, 'Rs 14 - 15 lac');
  assert.equal(f.refund_days_text, '45-60 Working days');
});

test('a complete draft has no problems', () => {
  assert.deepEqual(F.validateFields(ready()), []);
});

test('the due amount follows total minus paid whenever amounts are edited', () => {
  const f = F.applyEdits(ready(), { total_amount: '38000', paid_amount: '30000' });
  assert.equal(f.due_amount, 8000);
  const g = F.applyEdits(f, { paid_amount: '38000' });
  assert.equal(g.due_amount, 0);
});

test('a discounted total is a warning against the invoice, not an error', () => {
  const f = F.applyEdits(ready(), { total_amount: '38000' });
  assert.deepEqual(F.validateFields(f), []);
  assert.deepEqual(F.compareWithInvoice(f, invoice), [{ field: 'total_amount', agreement: 38000, invoice: 41300 }]);
  assert.deepEqual(F.compareWithInvoice(ready(), invoice), []);
});

test('missing or wrong values are reported', () => {
  const f = F.applyEdits(ready(), { client_name: '', paid_amount: '50000', email: 'nope', due_date: '' });
  const errs = F.validateFields(f);
  assert.ok(errs.some((e) => /Client name/.test(e)));
  assert.ok(errs.some((e) => /Paid amount cannot be more/.test(e)));
  assert.ok(errs.some((e) => /valid email/.test(e)));
});

test('optional lines can be switched off instead of filled', () => {
  const f = F.applyEdits(ready(), { passport_number: '', show_passport: false, email: '', show_email: false });
  assert.deepEqual(F.validateFields(f), []);
});

test('amounts with decimals are refused, due date needed only when something is due', () => {
  assert.ok(F.validateFields(F.applyEdits(ready(), { total_amount: '41300.5' })).some((e) => /whole number/.test(e)));
  const fullyPaid = F.applyEdits(ready(), { paid_amount: '41300', due_date: '' });
  assert.deepEqual(F.validateFields(fullyPaid), []);
});

test('words are written from the numbers', () => {
  const w = F.withWords(ready());
  assert.equal(w.total_words, 'Forty-One Thousand and Three Hundred');
  assert.equal(w.paid_words, 'Thirty Thousand');
  assert.equal(w.due_words, 'Eleven Thousand and Three Hundred');
});

test('only drafts can be edited or generated', () => {
  assert.equal(R.canEdit({ status: 'Draft' }), true);
  for (const s of ['Generated', 'Signed', 'Cancelled']) {
    assert.equal(R.canEdit({ status: s }), false);
    assert.equal(R.canGenerate({ status: s }), false);
  }
});

test('signed copy only after Generated; cancel is chairman only', () => {
  assert.equal(R.canUploadSigned({ status: 'Generated' }), true);
  assert.equal(R.canUploadSigned({ status: 'Draft' }), false);
  assert.equal(R.canUploadSigned({ status: 'Signed' }), false);
  assert.equal(R.canCancel({ status: 'Generated' }, 'chairman'), true);
  assert.equal(R.canCancel({ status: 'Generated' }, 'consultant'), false);
  assert.equal(R.canCancel({ status: 'Draft' }, 'chairman'), false);
});

test('case officer needs a Signed agreement for that service', () => {
  const list = [{ service_key: 'GOC', status: 'Generated' }, { service_key: 'GOC', status: 'Cancelled' }];
  assert.equal(R.agreementAllowsCaseOfficer(list, 'GOC'), false);
  assert.equal(R.agreementAllowsCaseOfficer([...list, { service_key: 'GOC', status: 'Signed' }], 'GOC'), true);
  assert.equal(R.agreementAllowsCaseOfficer([{ service_key: 'OTHER', status: 'Signed' }], 'GOC'), false);
});

test('signed upload checks', () => {
  assert.equal(R.validateSignedUpload({ method: 'Physical', mime: 'application/pdf', size: 1000 }), null);
  assert.match(R.validateSignedUpload({ method: 'x', mime: 'application/pdf', size: 1 }), /Physical or Uploaded/);
  assert.match(R.validateSignedUpload({ method: 'Uploaded', mime: 'text/html', size: 1 }), /PDF, JPG or PNG/);
  assert.match(R.validateSignedUpload({ method: 'Uploaded', mime: 'image/png', size: 16 * 1024 * 1024 }), /15 MB/);
});

test('branch: defaults to Hyderabad, follows the lead, can be changed, rejects unknown', () => {
  const F = require('../src/utils/agreementFields');
  const mk = (lead) => F.buildDraftFields({ customer: { name: 'A', address: 'x' }, invoice: { total_amount: 100 }, template: { name: 'GOC', defaults: {} }, lead });
  assert.equal(mk({}).branch_key, 'HYD');
  assert.equal(mk({ branch: 'Bangalore' }).branch_key, 'BLR');
  assert.equal(mk({ branch: 'Bengaluru - Koramangala' }).branch_key, 'BLR');
  assert.equal(mk({ branch: 'Hyderabad' }).branch_key, 'HYD');
  assert.equal(F.applyEdits(mk({}), { branch_key: 'blr' }).branch_key, 'BLR');
  const bad = F.applyEdits(mk({}), { branch_key: 'XXX' });
  assert.ok(F.validateFields(bad).includes('Branch is required'));
});
