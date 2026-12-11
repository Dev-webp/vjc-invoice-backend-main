const test = require('node:test');
const assert = require('node:assert/strict');

test('discount requests and chairman emails preserve single, double, and triple applicant counts', async (t) => {
  let nextId = 1;
  const savedRequests = [];
  const sentMessages = [];
  const repository = {
    getCustomer: async (id) => ({ id, lead_id: 12 }),
    getLeadContact: async () => ({ lead_name: 'Test Customer', email: 'customer@example.com' }),
    getCustomerName: async () => 'Test Customer',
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
    create: async (request) => {
      const saved = { ...request, id: nextId++, status: 'Pending', created_at: '2026-12-10T10:00:00.000Z' };
      savedRequests.push(saved);
      return saved;
    },
    getChairmanEmails: async () => ['director@example.com'],
    createEmailActionToken: async () => {},
    getUserSummary: async () => ({ name: 'Test Consultant', role: 'consultant' }),
    logNotification: async () => {},
  };
  const modules = [
    ['../src/repositories/discount.repository', repository],
    ['../src/config/email', { sendMail: async (message) => sentMessages.push(message) }],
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
    for (const { filename, previous } of modules) {
      if (previous) require.cache[filename] = previous;
      else delete require.cache[filename];
    }
    if (previousAppUrl === undefined) delete process.env.DISCOUNT_APPROVAL_APP_URL;
    else process.env.DISCOUNT_APPROVAL_APP_URL = previousAppUrl;
  });

  const service = require(servicePath);
  const scenarios = [
    { pax: [{ name: 'Traveler One' }], expectedLabel: '1 Applicant' },
    { pax: [{ name: 'Traveler One' }, { name: 'Traveler Two' }], expectedLabel: '2 Applicants' },
    { pax: [{ name: 'Traveler One' }, { name: 'Traveler Two' }, { name: 'Traveler Three' }], expectedLabel: '3 Applicants' },
  ];

  for (const scenario of scenarios) {
    const result = await service.createRequest({
      lead_id: 12,
      item_id: 3,
      customer_id: 9,
      requested_discount: 5000,
      reason: 'Family discount request',
      validity_hours: 24,
      pax: scenario.pax,
    }, { id: 7, role: 'consultant' });

    const saved = savedRequests[savedRequests.length - 1];
    const email = sentMessages[sentMessages.length - 1];
    assert.deepEqual(saved.pax, scenario.pax);
    assert.equal(result.request.id, saved.id);
    assert.match(email.html, new RegExp(`USA B1/B2 Visa \\(${scenario.expectedLabel}\\)`));
    assert.match(email.html, /Requested discount/);
    assert.match(email.html, /Proposed payable/);
  }
});
