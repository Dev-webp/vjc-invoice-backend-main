const test = require('node:test');
const assert = require('node:assert/strict');

const mockModule = (requestPath, exports) => {
  const filename = require.resolve(requestPath);
  const previous = require.cache[filename];
  require.cache[filename] = { id: filename, filename, loaded: true, exports };
  return { filename, previous };
};

const loadWithMocks = (t, servicePath, mocks) => {
  const mockedModules = mocks.map(([requestPath, exports]) => mockModule(requestPath, exports));
  const serviceFilename = require.resolve(servicePath);
  const previousService = require.cache[serviceFilename];
  delete require.cache[serviceFilename];
  const service = require(servicePath);

  t.after(() => {
    delete require.cache[serviceFilename];
    if (previousService) require.cache[serviceFilename] = previousService;
    for (const { filename, previous } of mockedModules) {
      if (previous) require.cache[filename] = previous;
      else delete require.cache[filename];
    }
  });
  return service;
};

test('discount request stores travelers, priced add-ons, and uses the configured approval recipient', async (t) => {
  const previousApprovalEmail = process.env.DISCOUNT_APPROVAL_EMAIL;
  const previousTestEmail = process.env.DISCOUNT_APPROVAL_TEST_EMAIL;
  process.env.DISCOUNT_APPROVAL_EMAIL = 'approvals@example.com';
  delete process.env.DISCOUNT_APPROVAL_TEST_EMAIL;
  t.after(() => {
    if (previousApprovalEmail === undefined) delete process.env.DISCOUNT_APPROVAL_EMAIL;
    else process.env.DISCOUNT_APPROVAL_EMAIL = previousApprovalEmail;
    if (previousTestEmail === undefined) delete process.env.DISCOUNT_APPROVAL_TEST_EMAIL;
    else process.env.DISCOUNT_APPROVAL_TEST_EMAIL = previousTestEmail;
  });

  let createdRequest;
  const sentMessages = [];
  const repository = {
    getCustomer: async (id) => ({ id, lead_id: 12 }),
    getLeadContact: async () => ({ lead_name: 'Test Customer', email: 'customer@example.com' }),
    getCustomerName: async () => 'Test Customer',
    getItem: async () => ({
      id: 3, service_name: 'Visa Service', price: 1000, price_mode: 'exclusive',
      gst_rate_bp: 1800, version: 1, active: true,
    }),
    getUserSummary: async () => ({ name: 'Test Consultant', role: 'consultant' }),
    create: async (request) => {
      createdRequest = request;
      return { ...request, id: 21, status: 'Pending' };
    },
    getChairmanEmails: async () => ['director@example.com'],
    createEmailActionToken: async () => {},
    logNotification: async () => {},
  };
  const service = loadWithMocks(t, '../src/services/discount.service', [
    ['../src/repositories/discount.repository', repository],
    ['../src/config/email', { sendMail: async (message) => sentMessages.push(message) }],
    ['../src/services/invoice.service', {}],
    ['../src/config/db', { query: async () => ({ rows: [] }) }],
  ]);

  const result = await service.createRequest({
    lead_id: 12,
    item_id: 3,
    customer_id: 9,
    requested_discount: 100,
    reason: 'Approved offer',
    validity_hours: 24,
    pax: [{ name: 'Test 2' }, { name: '   ' }],
    additional_services: [{ description: 'Translation', amount: 100 }],
    pass_through_expenses: [{ description: 'VFS', amount: 50 }],
  }, { id: 7, role: 'consultant' });

  assert.deepEqual(createdRequest.pax, [{ name: 'Test 2' }]);
  assert.deepEqual(createdRequest.additional_services, [
    { description: 'Translation', amount_paise: 10000 },
  ]);
  assert.deepEqual(createdRequest.pass_through_expenses, [
    { description: 'VFS', amount_paise: 5000 },
  ]);
  assert.deepEqual(result.preview, { base: '1000.00', gst: '180.00', payable: '1230.00' });
  assert.equal(sentMessages[0].to, 'approvals@example.com');
  assert.match(sentMessages[0].html, /Test 2/);
  assert.match(sentMessages[0].html, /Translation/);
  assert.match(sentMessages[0].html, /VFS/);
});

test('discount request prices multiple services and limits discount to the primary service', async (t) => {
  let createdRequest;
  const repository = {
    getCustomer: async (id) => ({ id, lead_id: 12 }),
    getLeadContact: async () => ({ lead_name: 'Test Customer', email: 'customer@example.com' }),
    getCustomerName: async () => 'Test Customer',
    getItem: async (id) => ({
      id: Number(id),
      service_name: Number(id) === 3 ? 'Visa Service' : 'Spouse Service',
      price: Number(id) === 3 ? 1000 : 250,
      price_mode: 'exclusive',
      gst_rate_bp: 1800,
      version: 1,
      active: true,
    }),
    getUserSummary: async () => ({ name: 'Test Consultant', role: 'consultant' }),
    create: async (request) => {
      createdRequest = request;
      return { ...request, id: 22, status: 'Pending' };
    },
    getChairmanEmails: async () => [],
    createEmailActionToken: async () => {},
    logNotification: async () => {},
  };
  const service = loadWithMocks(t, '../src/services/discount.service', [
    ['../src/repositories/discount.repository', repository],
    ['../src/config/email', { sendMail: async () => {} }],
    ['../src/services/invoice.service', {}],
    ['../src/config/db', { query: async () => ({ rows: [] }) }],
  ]);

  const result = await service.createRequest({
    lead_id: 12,
    item_id: 3,
    customer_id: 9,
    service_lines: [
      { item_id: 3, applicant_type: 'Main Applicant', quantity: 1 },
      { item_id: 4, applicant_type: 'Spouse', quantity: 2 },
    ],
    requested_discount: 100,
    reason: 'Primary service discount',
    validity_hours: 24,
  }, { id: 7, role: 'consultant' });

  assert.deepEqual(createdRequest.service_lines.map((line) => line.amount_paise), [100000, 50000]);
  assert.equal(createdRequest.fee_paise, 100000);
  assert.deepEqual(result.preview, { base: '1400.00', gst: '252.00', payable: '1652.00' });
});

test('approved discount invoice calculates taxable add-ons and no-GST expenses', async (t) => {
  let createdInvoice;
  const request = {
    id: 21,
    lead_id: 12,
    requested_by: 7,
    status: 'Approved',
    expires_at: new Date(Date.now() + 60 * 60 * 1000),
    fee_paise: 100000,
    approved_paise: 10000,
    price_mode: 'exclusive',
    gst_rate_bp: 1800,
    service_lines: [
      {
        item_id: 3, service_name: 'Visa Service', applicant_type: 'Main Applicant',
        quantity: 1, unit_price_paise: 100000, amount_paise: 100000,
      },
      {
        item_id: 4, service_name: 'Spouse Service', applicant_type: 'Spouse',
        quantity: 2, unit_price_paise: 25000, amount_paise: 50000,
      },
    ],
    pax: [
      { name: 'Test 2' },
      { name: 'Spouse 1' },
      { name: 'Spouse 2' },
    ],
    additional_services: [{ description: 'Translation', amount_paise: 10000 }],
    pass_through_expenses: [{ description: 'VFS', amount_paise: 5000 }],
  };
  const pool = {
    query: async (sql) => {
      if (sql.includes('SELECT id, lead_id, type, gstin FROM customers')) return { rows: [{ id: 9, lead_id: 12 }] };
      if (sql.includes('FROM discount_requests')) return { rows: [request] };
      if (sql.includes('SELECT id, gst_rate_bp, sac FROM items')) {
        return { rows: [{ id: 3, gst_rate_bp: 1800, sac: '998599' }, { id: 4, gst_rate_bp: 1800, sac: '998599' }] };
      }
      if (sql.includes('SELECT id, agreement_service_key FROM items')) {
        return { rows: [{ id: 3, agreement_service_key: 'GOC' }, { id: 4, agreement_service_key: 'VISA_GENERAL' }] };
      }
      if (sql.includes('SELECT name FROM users')) return { rows: [{ name: 'Consultant' }] };
      throw new Error(`Unexpected query: ${sql}`);
    },
  };
  const repository = {
    create: async (invoice) => {
      createdInvoice = { ...invoice, id: 31 };
      return createdInvoice;
    },
  };
  const service = loadWithMocks(t, '../src/services/invoice.service', [
    ['../src/repositories/invoice.repository', repository],
    ['../src/models/invoice', {
      generateInvoiceNumber: async () => 'INV999',
      generateToken: () => 'chairman-token',
    }],
    ['../src/services/email.service', { sendChairmanApprovalMail: async () => {} }],
    ['../src/config/db', pool],
  ]);
  service.getInvoicePdfBuffer = async () => ({ pdfBuffer: Buffer.from('pdf') });

  await service.createInvoice({
    customer_id: 9,
    customer_name: 'Test Customer',
    customer_email: 'customer@example.com',
    lead_id: 12,
    created_by: 7,
    invoice_type: 'Excluding Tax',
    currency: 'INR',
    invoice_date: '2026-12-10',
    payment_mode: null,
    total_amount: 1000,
    discount: 100,
    tax_percent: 18,
    paid_amount: 0,
    items: [
      {
        line_key: 'primary', item_id: 3, description: 'Visa Service', applicant_type: 'Main Applicant',
        quantity: 1, unit_price: 1000, amount: 1000, taxable: true,
      },
      {
        line_key: 'spouse-service', item_id: 4, description: 'Spouse Service', applicant_type: 'Spouse',
        quantity: 2, unit_price: 250, amount: 500, taxable: true,
      },
      { description: 'Translation', amount: 100, taxable: true },
      { description: 'VFS', amount: 50, taxable: false },
    ],
    pax: [
      { name: 'Test 2', email: 'main@example.com', applicant_type: 'Main Applicant', service_line_keys: ['primary'] },
      { name: 'Spouse 1', email: 'spouse1@example.com', applicant_type: 'Spouse', service_line_keys: ['spouse-service'] },
      { name: 'Spouse 2', email: 'spouse2@example.com', applicant_type: 'Spouse', service_line_keys: ['spouse-service'] },
    ],
    discount_request_id: 21,
  }, { id: 7, role: 'consultant' });

  assert.equal(createdInvoice.total_amount, 1600);
  assert.equal(createdInvoice.subtotal, 1500);
  assert.equal(createdInvoice.tax_amount, 270);
  assert.equal(createdInvoice.grand_total, 1820);
  assert.equal(createdInvoice.balance_amount, 1820);
  assert.equal(createdInvoice.price_snapshot.additional_taxable_paise, 60000);
  assert.equal(createdInvoice.price_snapshot.pass_through_paise, 5000);
  assert.deepEqual(createdInvoice.items.slice(0, 2).map((item) => item.agreement_service_key), ['GOC', 'VISA_GENERAL']);
});

test('inclusive discount invoice keeps pass-through expenses outside GST', async (t) => {
  let createdInvoice;
  const request = {
    id: 21,
    lead_id: 12,
    requested_by: 7,
    status: 'Approved',
    expires_at: new Date(Date.now() + 60 * 60 * 1000),
    fee_paise: 100000,
    approved_paise: 10000,
    price_mode: 'inclusive',
    gst_rate_bp: 1800,
    service_lines: [
      {
        item_id: 3, service_name: 'Visa Service', applicant_type: 'Main Applicant',
        quantity: 1, unit_price_paise: 100000, amount_paise: 100000,
      },
      {
        item_id: 4, service_name: 'Spouse Service', applicant_type: 'Spouse',
        quantity: 2, unit_price_paise: 25000, amount_paise: 50000,
      },
    ],
    pax: [
      { name: 'Test 2' },
      { name: 'Spouse 1' },
      { name: 'Spouse 2' },
    ],
    additional_services: [{ description: 'Translation', amount_paise: 10000 }],
    pass_through_expenses: [{ description: 'VFS', amount_paise: 5000 }],
  };
  const pool = {
    query: async (sql) => {
      if (sql.includes('SELECT id, lead_id, type, gstin FROM customers')) return { rows: [{ id: 9, lead_id: 12 }] };
      if (sql.includes('FROM discount_requests')) return { rows: [request] };
      if (sql.includes('SELECT id, gst_rate_bp, sac FROM items')) {
        return { rows: [{ id: 3, gst_rate_bp: 1800, sac: '998599' }, { id: 4, gst_rate_bp: 1800, sac: '998599' }] };
      }
      if (sql.includes('SELECT id, agreement_service_key FROM items')) {
        return { rows: [{ id: 3, agreement_service_key: 'GOC' }, { id: 4, agreement_service_key: 'VISA_GENERAL' }] };
      }
      if (sql.includes('SELECT name FROM users')) return { rows: [{ name: 'Consultant' }] };
      throw new Error(`Unexpected query: ${sql}`);
    },
  };
  const service = loadWithMocks(t, '../src/services/invoice.service', [
    ['../src/repositories/invoice.repository', {
      create: async (invoice) => { createdInvoice = invoice; return { ...invoice, id: 32 }; },
    }],
    ['../src/models/invoice', {
      generateInvoiceNumber: async () => 'INV999',
      generateToken: () => 'chairman-token',
    }],
    ['../src/services/email.service', { sendChairmanApprovalMail: async () => {} }],
    ['../src/config/db', pool],
  ]);
  service.getInvoicePdfBuffer = async () => ({ pdfBuffer: Buffer.from('pdf') });

  await service.createInvoice({
    customer_id: 9,
    customer_name: 'Test Customer',
    lead_id: 12,
    created_by: 7,
    invoice_type: 'Including Tax',
    total_amount: 1000,
    discount: 100,
    tax_percent: 18,
    paid_amount: 0,
    items: [
      {
        line_key: 'primary', item_id: 3, description: 'Visa Service', applicant_type: 'Main Applicant',
        quantity: 1, unit_price: 1000, amount: 1000, taxable: true,
      },
      {
        line_key: 'spouse-service', item_id: 4, description: 'Spouse Service', applicant_type: 'Spouse',
        quantity: 2, unit_price: 250, amount: 500, taxable: true,
      },
      { description: 'Translation', amount: 100, taxable: true },
      { description: 'VFS', amount: 50, taxable: false },
    ],
    pax: [
      { name: 'Test 2', email: 'main@example.com', applicant_type: 'Main Applicant', service_line_keys: ['primary'] },
      { name: 'Spouse 1', email: 'spouse1@example.com', applicant_type: 'Spouse', service_line_keys: ['spouse-service'] },
      { name: 'Spouse 2', email: 'spouse2@example.com', applicant_type: 'Spouse', service_line_keys: ['spouse-service'] },
    ],
    discount_request_id: 21,
  }, { id: 7, role: 'consultant' });

  assert.equal(createdInvoice.total_amount, 1600);
  assert.equal(createdInvoice.subtotal, 1271.18);
  assert.equal(createdInvoice.tax_amount, 228.82);
  assert.equal(createdInvoice.grand_total, 1550);
  assert.equal(createdInvoice.price_snapshot.pass_through_paise, 5000);
  assert.deepEqual(createdInvoice.items.slice(0, 2).map((item) => item.agreement_service_key), ['GOC', 'VISA_GENERAL']);
});

test('approved discount invoice rejects add-on lines changed after the request', async (t) => {
  let createCalled = false;
  const request = {
    id: 21,
    lead_id: 12,
    requested_by: 7,
    status: 'Approved',
    expires_at: new Date(Date.now() + 60 * 60 * 1000),
    fee_paise: 100000,
    approved_paise: 10000,
    item_id: 3,
    price_mode: 'exclusive',
    gst_rate_bp: 1800,
    pax: [{ name: 'Test Client' }],
    additional_services: [{ description: 'Translation', amount_paise: 10000 }],
    pass_through_expenses: [],
  };
  const pool = {
    query: async (sql) => {
      if (sql.includes('SELECT id, lead_id, type, gstin FROM customers')) return { rows: [{ id: 9, lead_id: 12 }] };
      if (sql.includes('SELECT id, gst_rate_bp, sac FROM items')) {
        return { rows: [{ id: 3, gst_rate_bp: 1800, sac: '998599' }] };
      }
      if (sql.includes('FROM discount_requests')) return { rows: [request] };
      throw new Error(`Unexpected query: ${sql}`);
    },
  };
  const service = loadWithMocks(t, '../src/services/invoice.service', [
    ['../src/repositories/invoice.repository', {
      create: async () => { createCalled = true; return { id: 31 }; },
    }],
    ['../src/models/invoice', {
      generateInvoiceNumber: async () => 'INV999',
      generateToken: () => 'chairman-token',
    }],
    ['../src/services/email.service', { sendChairmanApprovalMail: async () => {} }],
    ['../src/config/db', pool],
  ]);

  await assert.rejects(service.createInvoice({
    customer_id: 9,
    lead_id: 12,
    created_by: 7,
    invoice_type: 'Excluding Tax',
    total_amount: 1000,
    discount: 100,
    tax_percent: 18,
    items: [
      {
        line_key: 'primary', item_id: 3, description: 'Visa Service',
        applicant_type: 'Main Applicant', quantity: 1, unit_price: 1000,
        amount: 1000, taxable: true,
      },
      { description: 'Translation', amount: 101, taxable: true },
    ],
    pax: [{
      name: 'Test Client', email: 'client@example.com',
      applicant_type: 'Main Applicant', service_line_keys: ['primary'],
    }],
    discount_request_id: 21,
  }, { id: 7, role: 'consultant' }), /must match the approved discount request/);
  assert.equal(createCalled, false);
});

test('invoice creation rejects incomplete applicant/service assignments on the server', async (t) => {
  let createCalled = false;
  const pool = {
    query: async (sql) => {
      if (sql.includes('SELECT id, lead_id, type, gstin FROM customers')) return { rows: [{ id: 9, lead_id: 12 }] };
      throw new Error(`Unexpected query: ${sql}`);
    },
  };
  const service = loadWithMocks(t, '../src/services/invoice.service', [
    ['../src/repositories/invoice.repository', {
      create: async () => { createCalled = true; return { id: 31 }; },
    }],
    ['../src/models/invoice', {
      generateInvoiceNumber: async () => 'INV999',
      generateToken: () => 'chairman-token',
    }],
    ['../src/services/email.service', { sendChairmanApprovalMail: async () => {} }],
    ['../src/config/db', pool],
  ]);

  await assert.rejects(service.createInvoice({
    customer_id: 9,
    customer_name: 'Primary Client',
    customer_email: 'main@example.com',
    lead_id: 12,
    created_by: 7,
    invoice_type: 'Excluding Tax',
    total_amount: 1000,
    discount: 0,
    tax_percent: 18,
    paid_amount: 0,
    items: [{
      line_key: 'primary',
      item_id: 3,
      description: 'Visa service',
      applicant_type: 'Main Applicant',
      quantity: 1,
      amount: 1000,
    }],
    pax: [{
      name: 'Primary Client',
      email: 'main@example.com',
      applicant_type: 'Main Applicant',
      service_line_keys: [],
    }],
  }, { id: 7, role: 'consultant' }), /Applicant\/service allocation is incomplete/);
  assert.equal(createCalled, false);
});

test('regular invoice uses catalog GST regardless of payment mode and requires policy acknowledgment', async (t) => {
  const createdInvoices = [];
  const pool = {
    query: async (sql) => {
      if (sql.includes('SELECT id, lead_id, type, gstin FROM customers')) return { rows: [{ id: 9, lead_id: 12 }] };
      if (sql.includes('SELECT id, gst_rate_bp, sac FROM items')) {
        return { rows: [{ id: 3, gst_rate_bp: 1800, sac: '998599' }] };
      }
      if (sql.includes('SELECT id, agreement_service_key FROM items')) {
        return { rows: [{ id: 3, agreement_service_key: 'VISA_GENERAL' }] };
      }
      if (sql.includes('SELECT name FROM users')) return { rows: [{ name: 'Consultant' }] };
      throw new Error(`Unexpected query: ${sql}`);
    },
  };
  const service = loadWithMocks(t, '../src/services/invoice.service', [
    ['../src/repositories/invoice.repository', {
      create: async (invoice) => {
        createdInvoices.push(invoice);
        return { ...invoice, id: 40 + createdInvoices.length };
      },
    }],
    ['../src/models/invoice', {
      generateInvoiceNumber: async () => 'INV1000',
      generateToken: () => 'chairman-token',
    }],
    ['../src/services/email.service', { sendChairmanApprovalMail: async () => {} }],
    ['../src/config/db', pool],
  ]);
  service.getInvoicePdfBuffer = async () => ({ pdfBuffer: Buffer.from('pdf') });

  const invoiceData = {
    customer_id: 9,
    customer_name: 'Test Customer',
    customer_email: 'customer@example.com',
    lead_id: 12,
    created_by: 7,
    invoice_type: 'Excluding Tax',
    currency: 'INR',
    invoice_date: '2026-12-31',
    payment_mode: 'Cash',
    total_amount: 1000,
    discount: 100,
    tax_percent: 0,
    paid_amount: 0,
    items: [{
      line_key: 'primary', item_id: 3, description: 'Visa Service',
      applicant_type: 'Main Applicant', quantity: 1, unit_price: 1000,
      amount: 1000, taxable: true,
    }],
    pax: [{
      name: 'Test Customer', email: 'customer@example.com',
      applicant_type: 'Main Applicant', service_line_keys: ['primary'],
    }],
  };

  await service.createInvoice(invoiceData, { id: 7, role: 'consultant' });
  assert.equal(createdInvoices[0].tax_percent, 18);
  assert.equal(createdInvoices[0].tax_amount, 162);
  assert.equal(createdInvoices[0].grand_total, 1062);
  assert.equal(createdInvoices[0].price_snapshot.rate_bp, 1800);
  assert.equal(createdInvoices[0].items[0].sac, '998599');

  await service.createInvoice({
    ...invoiceData,
    invoice_type: 'Including Tax',
    discount: 0,
    items: [
      ...invoiceData.items,
      { description: 'Dummy tickets', amount: 50, taxable: false },
    ],
  }, { id: 7, role: 'consultant' });
  assert.equal(createdInvoices[1].grand_total, 1050);
  assert.equal(createdInvoices[1].price_snapshot.pass_through_paise, 5000);

  for (const payment_mode of ['Bank Transfer', 'UPI']) {
    await service.createInvoice({
      ...invoiceData,
      payment_mode,
    }, { id: 7, role: 'consultant' });
  }
  for (const invoice of createdInvoices.slice(2)) {
    assert.equal(invoice.tax_percent, 18);
    assert.equal(invoice.tax_amount, 162);
    assert.equal(invoice.grand_total, 1062);
  }

  await assert.rejects(
    service.createInvoice({
      ...invoiceData,
      paid_amount: 100,
      payment_date: '2026-12-31',
    }, { id: 7, role: 'consultant' }),
    /received and accepted the refund policy/
  );
  assert.equal(createdInvoices.length, 4);
});
