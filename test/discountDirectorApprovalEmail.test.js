const test = require('node:test');
const assert = require('node:assert/strict');

test('director discount request email contains a branded approval summary and review link', async (t) => {
  const sentMessages = [];
  const request = {
    id: 8,
    lead_id: 12,
    item_id: 3,
    requested_by: 4,
    status: 'Pending',
    requested_paise: 500000,
    fee_paise: 3000000,
    price_mode: 'exclusive',
    gst_rate_bp: 1800,
    requested_reason: 'Customer negotiated for family discount.',
    validity_hours: 24,
    created_at: '2026-12-10T05:50:00.000Z',
    pax: [{ name: 'John Doe' }, { name: 'Jane Doe' }, { name: 'Sam Doe' }],
    additional_services: [],
    pass_through_expenses: [],
  };
  const fakeRepository = {
    getCustomer: async () => ({ id: 88, lead_id: 12 }),
    getLeadContact: async () => ({ lead_name: 'John Doe' }),
    getCustomerName: async () => 'John Doe',
    getItem: async () => ({
      id: 3,
      service_name: 'B1/B2 Visa',
      country: 'USA',
      price: 30000,
      price_mode: 'exclusive',
      gst_rate_bp: 1800,
      version: 1,
      active: true,
    }),
    create: async (data) => ({ ...request, ...data }),
    getChairmanEmails: async () => ['director@example.com'],
    createEmailActionToken: async () => {},
    getUserSummary: async () => ({ name: 'Meena P', role: 'consultant' }),
    logNotification: async () => {},
  };
  const fakeTransporter = {
    sendMail: async (message) => sentMessages.push(message),
  };
  const mockedModules = [
    ['../src/repositories/discount.repository', fakeRepository],
    ['../src/config/email', fakeTransporter],
    ['../src/services/invoice.service', {}],
    ['../src/config/db', { query: async () => ({ rows: [] }) }],
  ].map(([modulePath, exports]) => {
    const filename = require.resolve(modulePath);
    const previous = require.cache[filename];
    require.cache[filename] = { id: filename, filename, loaded: true, exports };
    return { filename, previous };
  });
  const servicePath = require.resolve('../src/services/discount.service');
  const previousService = require.cache[servicePath];
  const previousAppUrl = process.env.DISCOUNT_APPROVAL_APP_URL;
  process.env.DISCOUNT_APPROVAL_APP_URL = 'https://invoice.example.com';
  delete require.cache[servicePath];

  t.after(() => {
    delete require.cache[servicePath];
    if (previousService) require.cache[servicePath] = previousService;
    for (const { filename, previous } of mockedModules) {
      if (previous) require.cache[filename] = previous;
      else delete require.cache[filename];
    }
    if (previousAppUrl === undefined) delete process.env.DISCOUNT_APPROVAL_APP_URL;
    else process.env.DISCOUNT_APPROVAL_APP_URL = previousAppUrl;
  });

  const discountService = require(servicePath);
  await discountService.createRequest({
    lead_id: 12,
    item_id: 3,
    customer_id: 88,
    requested_discount: 5000,
    reason: request.requested_reason,
    validity_hours: 24,
    pax: request.pax,
  }, { id: 4, role: 'consultant' });

  const email = sentMessages.find((message) => message.to === 'director@example.com');
  assert.ok(email);
  assert.match(email.subject, /needs approval/);
  assert.match(email.html, /Director - Discount Approval/);
  assert.match(email.html, /Pending Request #8/);
  assert.match(email.html, /John Doe/);
  assert.match(email.html, /Meena P \(Consultant\)/);
  assert.match(email.html, /USA B1\/B2 Visa \(3 Applicants\)/);
  assert.match(email.html, /₹30,000\.00/);
  assert.match(email.html, /₹5,000\.00 \(16\.67%\)/);
  assert.match(email.html, /₹29,500\.00/);
  assert.match(email.html, /Review &amp; Decide/);
  assert.match(email.html, /https:\/\/invoice\.example\.com\/discount-email-action\/[a-f0-9]{64}/);
  assert.doesNotMatch(email.html, /undefined/);
});
