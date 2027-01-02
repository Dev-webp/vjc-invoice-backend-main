const test = require('node:test');
const assert = require('node:assert/strict');

const mockModule = (requestPath, exports) => {
  const filename = require.resolve(requestPath);
  const previous = require.cache[filename];
  require.cache[filename] = { id: filename, filename, loaded: true, exports };
  return { filename, previous };
};

test('creates separate applicant/service-line drafts with invoice-allocated totals', async (t) => {
  let invoice = {
    id: 41,
    status: 'Approved',
    customer_id: 9,
    customer_name: 'Primary Client',
    customer_email: 'main@example.com',
    invoice_number: 'INV-41',
    service_type: 'Visa Service, Spouse Service',
    approved_discount_code: 'VJC-DIS-202612-0003',
    items: [
      {
        line_key: 'main-service', item_id: 3, description: 'Visa Service',
        agreement_service_key: 'GOC',
        applicant_type: 'Main Applicant', quantity: 1, amount: 1000,
      },
      {
        line_key: 'spouse-service', item_id: 4, description: 'Spouse Service',
        agreement_service_key: 'VISA_GENERAL',
        applicant_type: 'Spouse', quantity: 1, amount: 500,
      },
    ],
    pax: [
      {
        name: 'Primary Client', email: 'main@example.com', applicant_type: 'Main Applicant',
        service_line_keys: ['main-service'],
      },
      {
        name: 'Spouse Client', email: 'spouse@example.com', applicant_type: 'Spouse',
        service_line_keys: ['spouse-service'],
      },
    ],
    subtotal: 1500,
    discount: 100,
    tax_amount: 270,
    tax_percent: 18,
    tax_type: 'CGST_SGST',
    total_amount: 1670,
    grand_total: 1670,
    paid_amount: 300,
    verified_paid_amount: 300,
    verified_paid_date: '2026-12-10',
    balance_amount: 1370,
    due_date: '2027-01-10',
    payment_mode: 'UPI',
  };
  const rows = new Map();
  const liveKeys = new Set();
  let nextId = 1;
  const repo = {
    getTemplate: async (serviceKey) => ({
      service_key: serviceKey,
      name: serviceKey === 'GOC' ? 'Germany Opportunity Card' : 'Visa Service Agreement',
      version: 1,
      active: true,
      defaults: { blocked_account_text: 'Rs 14 - 15 lac', refund_days_text: '45-60 Working days' },
    }),
    listTemplates: async () => [
      { service_key: 'GOC', name: 'Germany Opportunity Card', active: true },
      { service_key: 'VISA_GENERAL', name: 'Visa Service Agreement', active: true },
    ],
    getInvoice: async () => invoice,
    getCustomer: async () => ({
      id: 9, customer_id: 'CUS-9', name: 'Primary Client', email: 'main@example.com',
      phone: '+91 90000 00000', address: '1 Main Road', city: 'Hyderabad', state: 'Telangana',
      passport_number: 'MAIN123', father_name: 'Main Parent', date_of_birth: '1990-01-01',
    }),
    getLead: async () => null,
    getLive: async (invoiceId, serviceKey, applicantIndex, serviceLineKey) => {
      const key = `${invoiceId}:${serviceKey}:${applicantIndex}:${serviceLineKey}`;
      const row = [...rows.values()].find((entry) => entry.live_key === key);
      return row || null;
    },
    insertDraft: async (input) => {
      const id = nextId++;
      const liveKey = `${input.invoiceId}:${input.serviceKey}:${input.applicantIndex}:${input.serviceLineKey}`;
      const row = {
        id,
        invoice_id: input.invoiceId,
        service_key: input.serviceKey,
        applicant_index: input.applicantIndex,
        service_line_key: input.serviceLineKey,
        fields: input.fields,
        status: 'Draft',
        live_key: liveKey,
      };
      rows.set(id, row);
      liveKeys.add(liveKey);
      return { id };
    },
    get: async (id) => rows.get(id),
    addEvent: async () => {},
    updateDraftFields: async (id, fields) => {
      const row = rows.get(id);
      if (!row) return null;
      row.fields = fields;
      return { id };
    },
  };
  const mocked = [
    mockModule('../src/repositories/agreement.repository', repo),
    mockModule('../src/agreements', { TEMPLATES: { GOC: {}, VISA_GENERAL: {} }, render: async () => ({}) }),
  ];
  const servicePath = require.resolve('../src/services/agreementDoc.service');
  const previousService = require.cache[servicePath];
  delete require.cache[servicePath];
  const service = require('../src/services/agreementDoc.service');

  t.after(() => {
    delete require.cache[servicePath];
    if (previousService) require.cache[servicePath] = previousService;
    for (const { filename, previous } of mocked) {
      if (previous) require.cache[filename] = previous;
      else delete require.cache[filename];
    }
  });

  const serviceOptions = await service.servicesForInvoice(41);
  assert.deepEqual(serviceOptions.map((option) => option.service_key), ['GOC', 'VISA_GENERAL']);
  const invoiceOptions = await service.invoiceServiceOptions(41);
  assert.deepEqual(invoiceOptions.services.map((option) => option.service_key), ['GOC', 'VISA_GENERAL']);
  assert.deepEqual(invoiceOptions.unmapped_service_line_keys, []);
  const mainOptions = await service.prefill(41, 'GOC', null, null, true);
  assert.deepEqual(mainOptions.service_lines.map((line) => line.line_key), ['main-service']);
  assert.deepEqual(mainOptions.applicants.map((person) => person.index), [0]);
  const spouseOptions = await service.prefill(41, 'VISA_GENERAL', null, null, true);
  assert.deepEqual(spouseOptions.service_lines.map((line) => line.line_key), ['spouse-service']);
  await assert.rejects(
    service.prefill(41, 'VISA_GENERAL', 0, 'main-service'),
    /not mapped to this agreement template/,
  );
  await assert.rejects(
    service.createDraft({ invoiceId: 41, serviceKey: 'VISA_GENERAL', applicantIndex: 0, serviceLineKey: 'main-service' }),
    /not mapped to this agreement template/,
  );
  const overrideDraft = await service.createDraft({
    invoiceId: 41, serviceKey: 'VISA_GENERAL', applicantIndex: 0,
    serviceLineKey: 'main-service', allowUnmappedTemplate: true, userId: 7,
  });
  assert.equal(overrideDraft.agreement.fields.manual_template_override, true);

  const prefill = await service.prefill(41, 'VISA_GENERAL', 1, 'spouse-service');
  assert.equal(prefill.fields.client_name, 'Spouse Client');
  assert.equal(prefill.fields.email, 'spouse@example.com');
  assert.equal(prefill.fields.address, '');
  assert.equal(prefill.fields.service_charges, 500);
  assert.equal(prefill.fields.total_amount, 557);
  assert.equal(prefill.fields.approved_discount, 33);
  assert.equal(prefill.fields.approved_discount_code, 'VJC-DIS-202612-0003');
  assert.equal(prefill.fields.gst_amount, 90);

  invoice.tax_type = 'IGST';
  const interStatePrefill = await service.prefill(41, 'GOC', 0, 'main-service');
  assert.equal(interStatePrefill.fields.invoice_breakdown.gst_label, 'Applicable GST (18 %)');
  invoice.tax_type = 'CGST_SGST';

  const mainDraft = await service.createDraft({
    invoiceId: 41, serviceKey: 'GOC', applicantIndex: 0, serviceLineKey: 'main-service', userId: 7,
  });
  const spouseDraft = await service.createDraft({
    invoiceId: 41, serviceKey: 'VISA_GENERAL', applicantIndex: 1, serviceLineKey: 'spouse-service', userId: 7,
  });
  assert.equal(mainDraft.agreement.fields.total_amount, 1113);
  assert.equal(spouseDraft.agreement.fields.total_amount, 557);
  assert.equal(spouseDraft.agreement.fields.invoice_breakdown.standard_service_fee_paise, 55667);
  assert.equal(spouseDraft.agreement.fields.invoice_breakdown.approved_discount_paise, 3333);
  assert.equal(spouseDraft.agreement.fields.invoice_breakdown.gst_amount_paise, 9000);
  assert.equal(spouseDraft.agreement.fields.approved_discount_code, 'VJC-DIS-202612-0003');
  assert.equal(spouseDraft.agreement.fields.invoice_breakdown.gst_label, 'Applicable GST (18 %)');
  assert.equal(mainDraft.agreement.applicant_index, 0);
  assert.equal(spouseDraft.agreement.applicant_index, 1);
  const staleDraft = rows.get(mainDraft.agreement.id);
  staleDraft.fields = { ...staleDraft.fields, paid_date: '' };
  const reopened = await service.view(mainDraft.agreement.id);
  assert.equal(reopened.agreement.fields.paid_date, '2026-12-10');
  invoice.approved_discount_code = 'VJC-DIS-202701-0001';
  const refreshed = await service.view(mainDraft.agreement.id);
  assert.equal(refreshed.agreement.fields.approved_discount_code, 'VJC-DIS-202701-0001');
  invoice.approved_discount_code = 'VJC-DIS-202612-0003';
  const saved = await service.updateDraft({ id: mainDraft.agreement.id, edits: { paid_date: '' }, userId: 7 });
  assert.equal(saved.agreement.fields.paid_date, '2026-12-10');
  await assert.rejects(
    service.createDraft({ invoiceId: 41, serviceKey: 'VISA_GENERAL', applicantIndex: 1, serviceLineKey: 'spouse-service' }),
    /already exists/,
  );
  assert.equal(liveKeys.size, 3);

  invoice = {
    ...invoice,
    id: 42,
    items: [{
      line_key: 'unmapped-service',
      item_id: 5,
      description: 'Unmapped Service',
      agreement_service_key: null,
      applicant_type: 'Main Applicant',
      quantity: 1,
      amount: 1000,
    }],
    pax: [{
      name: 'Primary Client',
      email: 'main@example.com',
      applicant_type: 'Main Applicant',
      service_line_keys: ['unmapped-service'],
    }],
  };
  const unmappedOptions = await service.invoiceServiceOptions(42);
  assert.deepEqual(unmappedOptions.services, []);
  assert.deepEqual(unmappedOptions.unmapped_service_line_keys, ['unmapped-service']);
  assert.deepEqual(unmappedOptions.all_services.map((option) => option.service_key), ['GOC', 'VISA_GENERAL']);
  const manualPicker = await service.prefill(42, 'GOC', null, null, true, true);
  assert.deepEqual(manualPicker.service_lines.map((line) => line.line_key), ['unmapped-service']);
  const manualPrefill = await service.prefill(42, 'GOC', 0, 'unmapped-service', false, true);
  assert.equal(manualPrefill.fields.service_line_label, 'Unmapped Service');
  const manualDraft = await service.createDraft({
    invoiceId: 42,
    serviceKey: 'GOC',
    applicantIndex: 0,
    serviceLineKey: 'unmapped-service',
    allowUnmappedTemplate: true,
    userId: 7,
  });
  assert.equal(manualDraft.agreement.fields.manual_template_override, true);
});
