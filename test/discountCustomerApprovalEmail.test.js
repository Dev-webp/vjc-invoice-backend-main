const test = require('node:test');
const assert = require('node:assert/strict');

test('customer and consultant receive matching styled discount approval emails', async (t) => {
  const request = {
    id: 7,
    lead_id: 12,
    item_id: 3,
    status: 'Pending',
    requested_paise: 50000,
    fee_paise: 100000,
    approved_paise: 50000,
    requested_by: 4,
    validity_hours: 24,
    discount_code: 'VJC-DIS-202612-0007',
    expires_at: '2026-12-11T05:50:00.000Z',
  };
  const approvedRequest = {
    ...request,
    status: 'Approved',
  };
  const sentMessages = [];
  const notificationLogs = [];
  const fakeRepository = {
    getById: async () => request,
    approveAtomic: async () => approvedRequest,
    getLeadContact: async () => ({ lead_name: 'Test Customer', email: 'customer@example.com' }),
    getUserEmail: async () => 'consultant@example.com',
    getItem: async () => ({
      service_name: 'Test Visa Service',
      price: 1000,
      price_mode: 'exclusive',
      gst_rate_bp: 1800,
    }),
    logNotification: async (entry) => notificationLogs.push(entry),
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
  const previousInstructions = process.env.DISCOUNT_PAYMENT_INSTRUCTIONS;
  delete process.env.DISCOUNT_PAYMENT_INSTRUCTIONS;
  delete require.cache[servicePath];

  t.after(() => {
    delete require.cache[servicePath];
    if (previousService) require.cache[servicePath] = previousService;
    for (const { filename, previous } of mockedModules) {
      if (previous) require.cache[filename] = previous;
      else delete require.cache[filename];
    }
    if (previousInstructions === undefined) delete process.env.DISCOUNT_PAYMENT_INSTRUCTIONS;
    else process.env.DISCOUNT_PAYMENT_INSTRUCTIONS = previousInstructions;
  });

  const discountService = require(servicePath);
  await discountService.approveRequest(7, { reason: 'Approved' }, { id: 2, role: 'chairman' });

  const customerEmail = sentMessages.find((message) => message.to === 'customer@example.com');
  assert.ok(customerEmail);
  assert.equal(customerEmail.subject, 'Your VJC Overseas discount has been approved');
  assert.match(customerEmail.html, /Your Discount is Approved/);
  assert.match(customerEmail.html, /Test Customer/);
  assert.match(customerEmail.html, /Test Visa Service/);
  assert.match(customerEmail.html, /VJC-DIS-202612-0007/);
  assert.match(customerEmail.html, /Congratulations!/);
  assert.match(customerEmail.html, /Approved Discount/);
  assert.match(customerEmail.html, /Final Amount \(incl\. GST\)/);
  assert.doesNotMatch(customerEmail.html, /Pay Now/i);
  assert.doesNotMatch(customerEmail.html, /undefined/);
  const consultantEmail = sentMessages.find((message) => message.to === 'consultant@example.com');
  assert.ok(consultantEmail);
  assert.match(consultantEmail.html, /Congratulations!/);
  assert.match(consultantEmail.html, /VJC-DIS-202612-0007/);
  assert.match(consultantEmail.html, /Final Amount \(incl\. GST\)/);
  assert.match(consultantEmail.html, /creating the invoice/i);
  assert.doesNotMatch(consultantEmail.html, /undefined/);
  assert.ok(notificationLogs.some((log) => (
    log.kind === 'discount_approved_customer' && log.status === 'Sent'
  )));
  assert.ok(notificationLogs.some((log) => (
    log.kind === 'discount_approved_consultant' && log.status === 'Sent'
  )));
});
