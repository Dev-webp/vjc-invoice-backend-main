const test = require('node:test');
const assert = require('node:assert');
const F = require('../src/utils/agreementFields');
const R = require('../src/utils/agreementRules');

const template = { name: 'Germany Opportunity Card', defaults: { blocked_account_text: 'Rs 14 - 15 lac', refund_days_text: '45-60 Working days' } };
const customer = {
  customer_id: 'CUS-TEST-1', name: 'Alekhya Eeda', father_name: 'E Brahmananda Reddy',
  phone: '9393834366', email: 'a@example.com', passport_number: 'T123',
  address: 'H.no 6-94/9', city: 'Hyderabad', state: 'Telangana',
};
const invoice = {
  invoice_number: 'INV-TEST-1', subtotal: '41300.00', total_amount: '41300.00',
  paid_amount: '30000.00', due_date: '2027-01-10',
};

const ready = () => F.applyEdits(
  F.buildDraftFields({ customer, invoice, template, paidDate: '2026-12-10', now: new Date('2026-12-12T09:00:00Z') }),
  { date_of_birth: '1996-10-09', occupation: 'Consultant', show_passport: true },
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

test('all agreements prefill standard customer and invoice information', () => {
  const f = F.buildDraftFields({
    customer: { ...customer, customer_id: 'CUS123', branch: 'Bengaluru', passport_number: 'P1234567' },
    invoice: { ...invoice, invoice_number: 'INV-2026-0012' },
    template,
    lead: { branch: 'Bengaluru' },
  });
  assert.equal(f.customer_id, 'CUS123');
  assert.equal(f.invoice_reference, 'INV-2026-0012');
  assert.equal(f.branch_key, 'BLR');
  assert.equal(f.branch_name, 'Bengaluru');
  assert.equal(f.passport_number, 'P1234567');
  assert.equal(f.show_passport, true);
});

test('visa agreement country is not copied from a lead that may refer to another service', () => {
  const f = F.buildDraftFields({
    customer,
    invoice: { ...invoice, service_type: 'New Zealand Study Visa' },
    template: { name: 'Visa Service Agreement', service_key: 'VISA_GENERAL', defaults: {} },
    lead: { interested_countries: ['Australia'] },
  });

  assert.equal(f.country, '');
  assert.equal(f.visa_type, 'New Zealand Study Visa');
  assert.ok(F.validateFields(f, 'VISA_GENERAL').includes('Country and visa type are required'));
});

test('additional applicants do not inherit the primary customer identity', () => {
  const f = F.buildDraftFields({
    customer,
    invoice,
    template,
    applicant: {
      index: 1,
      name: 'Spouse Applicant',
      email: 'spouse@example.com',
      applicant_type: 'Spouse',
    },
  });

  assert.equal(f.client_name, 'Spouse Applicant');
  assert.equal(f.email, 'spouse@example.com');
  assert.equal(f.address, '');
  assert.equal(f.father_name, '');
  assert.equal(f.passport_number, '');
  assert.equal(f.date_of_birth, '');
});

test('passport number is required in every generated agreement', () => {
  const f = F.buildDraftFields({
    customer: { ...customer, passport_number: '' },
    invoice: { total_amount: 41300, paid_amount: 0, balance_amount: 0 },
    template: { ...template, service_key: 'VISA_GENERAL', defaults: { country: 'Canada', visa_type: 'Visitor Visa' } },
  });
  assert.equal(f.passport_number, '');
  assert.equal(f.show_passport, false);
  assert.ok(F.validateFields(f, 'VISA_GENERAL').includes('Passport number is required and must be included'));
  assert.equal(f.passport_number, '');
});

test('a complete draft has no problems', () => {
  assert.deepEqual(F.validateFields(ready()), []);
});

test('approved invoice financial fields are fetched and cannot be overridden by draft edits', () => {
  const f = F.applyEdits(
    F.buildDraftFields({
      customer,
      invoice: {
        ...invoice,
        subtotal: 40000,
        discount: 2500,
        approved_discount_code: 'VJC-DIS-202612-0003',
        visa_third_party_charges: 1500,
        tax_amount: 6750,
        tax_percent: 18,
        grand_total: 44250,
        balance_amount: 12000,
        due_date: '2027-01-10',
      },
      template,
      paidDate: '2026-12-10',
      now: new Date('2026-12-12T09:00:00Z'),
    }),
    { total_amount: '38000', paid_amount: '30000', due_date: '2030-01-01' },
  );
  assert.equal(f.service_charges, 40000);
  assert.equal(f.approved_discount, 2500);
  assert.equal(f.approved_discount_code, 'VJC-DIS-202612-0003');
  assert.equal(f.visa_third_party_charges, 1500);
  assert.equal(f.gst_amount, 6750);
  assert.equal(f.payments_received, 30000);
  assert.equal(f.outstanding_balance, 12000);
  assert.equal(f.due_amount, 12000);
  assert.equal(f.due_date, '2027-01-10');
  assert.equal(f.total_amount, 44250);
  assert.equal(f.paid_amount, 30000);
});

test('invoice paid amount is used when no verified payment rows were returned', () => {
  const f = F.buildDraftFields({
    customer,
    invoice: {
      ...invoice,
      paid_amount: 41300,
      verified_paid_amount: 0,
      verified_paid_date: '2026-12-10',
      balance_amount: 0,
    },
    template,
  });

  assert.equal(f.payments_received, 41300);
  assert.equal(f.outstanding_balance, 0);
  assert.equal(f.paid_date, '2026-12-10');
});

test('missing or wrong values are reported', () => {
  const f = F.applyEdits(ready(), { client_name: '', email: 'nope', due_date: '' });
  const errs = F.validateFields(f);
  assert.ok(errs.some((e) => /Client name/.test(e)));
  assert.ok(errs.some((e) => /valid email/.test(e)));
});

test('missing invoice data and payment dates block generation', () => {
  const missingSubtotal = F.buildDraftFields({
    customer,
    invoice: { ...invoice, subtotal: undefined, paid_amount: 30000, invoice_date: '2026-12-10' },
    template,
    now: new Date('2026-12-12T09:00:00Z'),
  });
  const missingPaymentDate = F.buildDraftFields({
    customer,
    invoice: { ...invoice, paid_amount: 30000 },
    template,
    now: new Date('2026-12-12T09:00:00Z'),
  });
  const legacyInvoiceDate = F.buildDraftFields({
    customer,
    invoice: { ...invoice, paid_amount: 30000, invoice_date: '2026-12-10' },
    template,
    now: new Date('2026-12-12T09:00:00Z'),
  });

  assert.ok(F.validateFields(missingSubtotal).includes('Service charges must be fetched from the approved invoice'));
  assert.equal(missingPaymentDate.paid_date, '');
  assert.ok(F.validateFields(missingPaymentDate).includes('Paid date is required when an amount is paid'));
  assert.equal(legacyInvoiceDate.paid_date, '2026-12-10');
  assert.ok(!F.validateFields(legacyInvoiceDate).includes('Paid date is required when an amount is paid'));
});

test('optional lines can be switched off, but passport remains mandatory', () => {
  const f = F.applyEdits(ready(), { passport_number: '', show_passport: false, email: '', show_email: false });
  assert.ok(F.validateFields(f).includes('Passport number is required and must be included'));
});

test('amounts with decimals are refused, due date needed only when something is due', () => {
  const fullyPaid = F.applyEdits(
    F.buildDraftFields({
      customer: { ...customer, father_name: 'Test Father', date_of_birth: '1996-10-09', occupation: 'Consultant', passport_number: 'T123' },
      invoice: { ...invoice, paid_amount: '41300', verified_paid_amount: '41300', balance_amount: 0, due_date: '' },
      template,
      paidDate: '2026-12-10',
    }),
    { show_passport: true },
  );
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

test('signed copy only after Generated; chairman can cancel generated or signed agreements', () => {
  assert.equal(R.canUploadSigned({ status: 'Generated' }), true);
  assert.equal(R.canUploadSigned({ status: 'Draft' }), false);
  assert.equal(R.canUploadSigned({ status: 'Signed' }), false);
  assert.equal(R.canUploadSignedFile({ status: 'Generated' }), true);
  assert.equal(R.canUploadSignedFile({ status: 'Signed' }), true);
  assert.equal(R.canUploadSignedFile({ status: 'Draft' }), false);
  assert.equal(R.canUploadSignedFile({ status: 'Cancelled' }), false);
  assert.equal(R.canCancel({ status: 'Generated' }, 'chairman'), true);
  assert.equal(R.canCancel({ status: 'Signed' }, 'chairman'), true);
  assert.equal(R.canCancel({ status: 'Generated' }, 'consultant'), false);
  assert.equal(R.canCancel({ status: 'Signed' }, 'consultant'), false);
  assert.equal(R.canCancel({ status: 'Draft' }, 'chairman'), false);
  assert.equal(R.canCancel({ status: 'Cancelled' }, 'chairman'), false);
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
