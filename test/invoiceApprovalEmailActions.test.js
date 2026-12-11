const test = require('node:test');
const assert = require('node:assert/strict');

const mockModule = (requestPath, exports) => {
  const filename = require.resolve(requestPath);
  const previous = require.cache[filename];
  require.cache[filename] = { id: filename, filename, loaded: true, exports };
  return { filename, previous };
};

test('production invoice approval emails include action links without an API URL setting', async (t) => {
  const sentMessages = [];
  const originalEnvironment = {
    NODE_ENV: process.env.NODE_ENV,
    VERCEL: process.env.VERCEL,
    VERCEL_ENV: process.env.VERCEL_ENV,
    INVOICE_API_PUBLIC_URL: process.env.INVOICE_API_PUBLIC_URL,
    INVOICE_APP_PUBLIC_URL: process.env.INVOICE_APP_PUBLIC_URL,
  };
  process.env.NODE_ENV = 'test';
  process.env.VERCEL_ENV = 'production';
  delete process.env.VERCEL;
  delete process.env.INVOICE_API_PUBLIC_URL;
  process.env.INVOICE_APP_PUBLIC_URL = 'https://invoice.example.com/';

  const mockedModules = [
    mockModule('../src/config/email', {
      sendMail: async (message) => sentMessages.push(message),
    }),
    mockModule('../src/config/db', { query: async () => ({ rows: [] }) }),
  ];
  const servicePath = require.resolve('../src/services/email.service');
  const previousService = require.cache[servicePath];
  delete require.cache[servicePath];

  t.after(() => {
    delete require.cache[servicePath];
    if (previousService) require.cache[servicePath] = previousService;
    for (const { filename, previous } of mockedModules) {
      if (previous) require.cache[filename] = previous;
      else delete require.cache[filename];
    }
    for (const [key, value] of Object.entries(originalEnvironment)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const emailService = require(servicePath);
  await emailService.sendChairmanApprovalMail({
    invoice_number: 'INV062',
    chairman_token: 'approval-token',
    customer_name: 'Test',
    sales_consultant: 'Consultant',
    subtotal: 1000,
    discount: 100,
    paid_amount: 0,
    tax_percent: 18,
    balance_amount: 1080,
    tax_amount: 180,
    is_discount_only: false,
  });

  assert.equal(sentMessages.length, 1);
  assert.match(sentMessages[0].html, /https:\/\/invoice\.example\.com\/api\/invoices\/approve\/approval-token/);
  assert.match(sentMessages[0].html, /https:\/\/invoice\.example\.com\/api\/invoices\/reject\/approval-token/);
});
