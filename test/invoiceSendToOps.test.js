const test = require('node:test');
const assert = require('node:assert/strict');

const replaceModule = (requestPath, exports) => {
  const filename = require.resolve(requestPath);
  const previous = require.cache[filename];
  require.cache[filename] = { id: filename, filename, loaded: true, exports };
  return { filename, previous };
};

test('sends a paid invoice and its signed agreement to Ops with actionable configuration errors', async (t) => {
  let invoice = {
    id: 41,
    status: 'Paid',
    customer_id: 9,
    customer_name: 'Test Client',
    customer_email: 'client@example.com',
    invoice_number: 'INV-41',
    total_amount: 1000,
    paid_amount: 1000,
    balance_amount: 0,
    sent_to_ops: false,
    items: [{ item_id: 3, agreement_service_key: 'VISA_GENERAL' }],
  };
  let signedAgreements = [{ sign_token: 'signed-token', service_key: 'VISA_GENERAL' }];
  const calls = [];
  const repository = { getById: async () => invoice };
  const agreementRepository = {
    getAgreementTemplateMappings: async () => [],
    signedForInvoice: async () => signedAgreements,
  };
  const pool = {
    query: async (sql) => {
      if (sql.includes('FROM customers')) return { rows: [{ phone: '9000000000', service_type: 'Visa' }] };
      if (sql.includes('FROM users')) return { rows: [{ email: 'consultant@example.com' }] };
      if (sql.includes('UPDATE invoices')) return { rows: [{ id: invoice.id }] };
      throw new Error(`Unexpected SQL in send-to-Ops test: ${sql}`);
    },
  };
  const axios = {
    post: async (...args) => { calls.push(args); return { status: 201 }; },
  };
  const modules = [
    replaceModule('../src/repositories/invoice.repository', repository),
    replaceModule('../src/repositories/agreement.repository', agreementRepository),
    replaceModule('../src/config/db', pool),
    replaceModule('../src/models/invoice', {}),
    replaceModule('../src/services/email.service', {}),
    replaceModule('../src/utils/pricing', {}),
    replaceModule('../src/utils/discountRules', {}),
    replaceModule('../src/utils/customerGate', {}),
    replaceModule('../src/utils/applicantAllocations', {}),
    replaceModule('axios', axios),
  ];
  const servicePath = require.resolve('../src/services/invoice.service');
  const previousService = require.cache[servicePath];
  delete require.cache[servicePath];
  const service = require('../src/services/invoice.service');

  const originalEnv = {
    OPS_PORTAL_API_URL: process.env.OPS_PORTAL_API_URL,
    OPS_INTERNAL_API_KEY: process.env.OPS_INTERNAL_API_KEY,
    INVOICE_APP_PUBLIC_URL: process.env.INVOICE_APP_PUBLIC_URL,
  };
  process.env.OPS_PORTAL_API_URL = 'https://ops.example.test/';
  process.env.OPS_INTERNAL_API_KEY = 'test-internal-key';
  process.env.INVOICE_APP_PUBLIC_URL = 'https://invoice.example.test/';

  t.after(() => {
    for (const [key, value] of Object.entries(originalEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    delete require.cache[servicePath];
    if (previousService) require.cache[servicePath] = previousService;
    for (const { filename, previous } of modules) {
      if (previous) require.cache[filename] = previous;
      else delete require.cache[filename];
    }
  });

  await service.sendToOps(41, 5);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], 'https://ops.example.test/api/leads/from-invoice');
  assert.equal(calls[0][1].payment_status, 'Paid');
  assert.equal(calls[0][1].agreement_pdf_url, 'https://invoice.example.test/api/agreements/public/signed-token/signed-file');
  assert.equal(calls[0][2].headers['x-internal-key'], 'test-internal-key');

  signedAgreements = [{ sign_token: 'wrong-service-token', service_key: 'CANADA_PR' }];
  await assert.rejects(service.sendToOps(41, 5), /do not match its mapped invoice lines/);
  assert.equal(calls.length, 1, 'a mismatched signed agreement must not be sent to Ops');

  invoice = {
    ...invoice,
    items: [{ line_key: 'manual-line', item_id: 4, agreement_service_key: null }],
  };
  signedAgreements = [{
    sign_token: 'manual-token',
    service_key: 'GOC',
    service_line_key: 'manual-line',
  }];
  await service.sendToOps(41, 5);
  assert.equal(calls.length, 2, 'a signed manual-template agreement may proceed for its unmapped invoice line');

  invoice = {
    ...invoice,
    items: [{ item_id: 3, agreement_service_key: 'VISA_GENERAL' }],
  };
  signedAgreements = [{ sign_token: 'signed-token', service_key: 'VISA_GENERAL' }];
  invoice = { ...invoice, sent_to_ops: true };
  await assert.rejects(service.sendToOps(41, 5), /already been sent/);
  invoice = { ...invoice, sent_to_ops: false };
  signedAgreements = [];
  await assert.rejects(service.sendToOps(41, 5), /Agreement not signed/);
  signedAgreements = [{ sign_token: 'signed-token', service_key: 'VISA_GENERAL' }];

  delete process.env.OPS_INTERNAL_API_KEY;
  await assert.rejects(service.sendToOps(41, 5), /integration is not configured/);
  assert.equal(calls.length, 1, 'configuration failures must not call the Ops Portal');
});
