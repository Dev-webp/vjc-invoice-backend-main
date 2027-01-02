const test = require('node:test');
const assert = require('node:assert');
const { normalizeInvoiceAllocation, buildInvoiceAllocation } = require('../src/utils/applicantAllocations');
const agreementServiceMapping = require('../src/utils/agreementServiceMapping');

const applicants = [
  { name: 'Main Applicant', email: 'main@example.com', applicant_type: 'Main Applicant', service_line_keys: ['visa'] },
  { name: 'Spouse Applicant', email: 'spouse@example.com', applicant_type: 'Spouse', service_line_keys: ['spouse-service'] },
];
const items = [
  { line_key: 'visa', item_id: 1, description: 'Visa service', applicant_type: 'Main Applicant', quantity: 1, amount: 1000 },
  { line_key: 'spouse-service', item_id: 2, description: 'Spouse service', applicant_type: 'Spouse', quantity: 1, amount: 500 },
];

test('requires complete quantity and role-matched applicant assignments', () => {
  const missing = normalizeInvoiceAllocation({
    items,
    pax: [{ ...applicants[0], service_line_keys: [] }, applicants[1]],
  });
  assert.ok(missing.problems.some((problem) => /requires 1 applicant assignment/.test(problem)));

  const wrongRole = normalizeInvoiceAllocation({
    items,
    pax: [{ ...applicants[0], applicant_type: 'Spouse' }, applicants[1]],
  });
  assert.ok(wrongRole.problems.some((problem) => /must have the "Main Applicant" role/.test(problem)));
});

test('allocates invoice financial totals proportionally across assigned service amounts', () => {
  const result = buildInvoiceAllocation({
    items,
    pax: applicants,
    grand_total: 1770,
    discount: 100,
    tax_amount: 270,
    verified_paid_amount: 800,
    paid_amount: 0,
    balance_amount: 970,
    verified_paid_date: '2026-12-10',
    due_date: '2027-01-10',
  });

  assert.deepEqual(result.allocations.map((entry) => entry.service_charges), [1000, 500]);
  assert.deepEqual(result.allocations.map((entry) => entry.approved_discount), [67, 33]);
  assert.deepEqual(result.allocations.map((entry) => entry.gst_amount), [180, 90]);
  assert.deepEqual(result.allocations.map((entry) => entry.total_amount), [1180, 590]);
  assert.deepEqual(result.allocations.map((entry) => entry.payments_received), [533, 267]);
  assert.deepEqual(result.allocations.map((entry) => entry.outstanding_balance), [647, 323]);
  assert.equal(result.allocations.reduce((sum, entry) => sum + entry.total_amount, 0), 1770);
});

test('preserves approved-invoice paise and pass-through charges in agreement allocations', () => {
  const discounted = buildInvoiceAllocation({
    items: [{
      item_id: 3, description: 'Visa service', applicant_type: 'Main Applicant', quantity: 1, amount: 22685.36,
    }],
    price_snapshot: {
      fee_paise: 2288136,
      discount_paise: 19600,
      base_paise: 2268536,
      gst_paise: 408336,
      pass_through_paise: 0,
      rate_bp: 1800,
    },
    discount: 196,
    tax_amount: 4083.36,
    tax_percent: 18,
    grand_total: 26768.72,
    paid_amount: 26768.72,
    balance_amount: 0,
    pax: [{ name: 'Client', email: 'client@example.com' }],
  }).allocations[0];

  assert.equal(discounted.standard_service_fee_paise, 2288136);
  assert.equal(discounted.approved_discount_paise, 19600);
  assert.equal(discounted.net_service_fee_paise, 2268536);
  assert.equal(discounted.taxable_value_paise, 2268536);
  assert.equal(discounted.gst_amount_paise, 408336);
  assert.equal(discounted.total_amount_paise, 2676872);
  assert.equal(discounted.payments_received_paise, 2676872);
  assert.equal(discounted.outstanding_balance_paise, 0);

  const passThrough = buildInvoiceAllocation({
    items: [
      { item_id: 50, description: 'Singapore visit', applicant_type: 'Main Applicant', quantity: 1, amount: 4000 },
      { description: 'Dummy', amount: 1000, taxable: false },
      { description: 'Health', amount: 1000, taxable: false },
    ],
    price_snapshot: {
      fee_paise: 400000,
      discount_paise: 0,
      base_paise: 400000,
      gst_paise: 72000,
      pass_through_paise: 200000,
      rate_bp: 1800,
    },
    tax_amount: 720,
    grand_total: 6720,
    paid_amount: 4000,
    balance_amount: 2720,
    pax: [{ name: 'Client', email: 'client@example.com' }],
  }).allocations[0];

  assert.equal(passThrough.visa_third_party_charges_paise, 200000);
  assert.equal(passThrough.gst_amount_paise, 72000);
  assert.equal(passThrough.total_amount_paise, 672000);
  assert.equal(passThrough.payments_received_paise, 400000);
  assert.equal(passThrough.outstanding_balance_paise, 272000);
});

test('uses invoice date as a legacy payment date only when there is a paid amount', () => {
  const paidInvoice = buildInvoiceAllocation({
    items: [{ item_id: 3, description: 'Visa service', quantity: 1, amount: 1000 }],
    grand_total: 1000,
    paid_amount: 500,
    invoice_date: '2026-12-30',
  }, { customerName: 'Legacy applicant', customerEmail: 'legacy@example.com' });
  const unpaidInvoice = buildInvoiceAllocation({
    items: [{ item_id: 3, description: 'Visa service', quantity: 1, amount: 1000 }],
    grand_total: 1000,
    paid_amount: 0,
    invoice_date: '2026-12-30',
  }, { customerName: 'Legacy applicant', customerEmail: 'legacy@example.com' });

  assert.equal(paidInvoice.allocations[0].paid_date, '2026-12-30');
  assert.equal(unpaidInvoice.allocations[0].paid_date, '');
});

test('splits a quantity-based service line across each assigned applicant', () => {
  const result = buildInvoiceAllocation({
    items: [{
      item_id: 1, description: 'Dependent service', applicant_type: 'Dependent', quantity: 2, amount: 1001,
    }],
    pax: [
      { name: 'First dependent', email: 'one@example.com', applicant_type: 'Dependent', service_line_keys: ['primary'] },
      { name: 'Second dependent', email: 'two@example.com', applicant_type: 'Dependent', service_line_keys: ['primary'] },
    ],
    total_amount: 1001,
    paid_amount: 0,
  });

  assert.deepEqual(result.allocations.map((entry) => entry.service_charges), [501, 500]);
  assert.deepEqual(result.allocations.map((entry) => entry.total_amount), [501, 500]);
});

test('keeps a legacy single-applicant, single-service invoice compatible', () => {
  const result = normalizeInvoiceAllocation({
    items: [{ item_id: 3, description: 'Visa service', quantity: 1, amount: 1000 }],
    pax: [{ name: 'Legacy applicant' }],
    customerEmail: 'legacy@example.com',
  });

  assert.deepEqual(result.problems, []);
  assert.equal(result.items[0].line_key, 'primary');
  assert.deepEqual(result.applicants[0].service_line_keys, ['primary']);
  assert.equal(result.applicants[0].applicant_type, 'Main Applicant');
  assert.equal(result.applicants[0].email, 'legacy@example.com');
});

test('snapshots agreement template mappings from service master and hydrates older invoice lines', () => {
  const mappings = [
    { id: 11, agreement_service_key: 'GOC' },
    { id: 12, agreement_service_key: 'VISA_GENERAL' },
  ];
  const submitted = [
    { item_id: 11, agreement_service_key: 'CLIENT_SUPPLIED' },
    { item_id: 12 },
    { description: 'Additional fee', amount: 50 },
  ];

  assert.deepEqual(agreementServiceMapping.itemIds(submitted), [11, 12]);
  assert.deepEqual(agreementServiceMapping.snapshot(submitted, mappings), [
    { item_id: 11, agreement_service_key: 'GOC' },
    { item_id: 12, agreement_service_key: 'VISA_GENERAL' },
    { description: 'Additional fee', amount: 50 },
  ]);
  assert.deepEqual(agreementServiceMapping.hydrateLegacy([
    { item_id: 11 },
    { item_id: 12, agreement_service_key: null },
  ], mappings), [
    { item_id: 11, agreement_service_key: 'GOC' },
    { item_id: 12, agreement_service_key: 'VISA_GENERAL' },
  ]);
});
