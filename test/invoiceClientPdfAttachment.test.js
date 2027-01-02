const test = require('node:test');
const assert = require('node:assert/strict');

const mockModule = (requestPath, exports) => {
  const filename = require.resolve(requestPath);
  const previous = require.cache[filename];
  require.cache[filename] = { id: filename, filename, loaded: true, exports };
  return { filename, previous };
};

test('both invoice approval routes generate and send the client PDF attachment', async (t) => {
  const events = [];
  const sentMessages = [];
  const invoice = {
    id: 27,
    status: 'Pending',
    is_discount_only: false,
    customer_id: 9,
    customer_name: 'Test Client',
    customer_email: 'client@example.test',
    invoice_number: 'INV-27',
    items: [],
    paid_amount: 0,
    balance_amount: 100,
    grand_total: 100,
    total_amount: 100,
    tax_amount: 0,
    discount_request_id: null,
  };
  const approved = { ...invoice, status: 'Approved' };
  const repository = {
    getByToken: async () => invoice,
    getById: async () => invoice,
    approve: async () => {
      events.push('approve:token');
      return approved;
    },
    approveById: async () => {
      events.push('approve:id');
      return approved;
    },
  };
  const pool = {
    query: async (sql) => {
      if (sql.includes('FROM customers')) {
        return { rows: [{ customer_id: 'CUS-9', phone: '1234567890', state: 'Telangana' }] };
      }
      if (sql.includes('FROM payment_entries')) return { rows: [] };
      if (sql.startsWith('UPDATE customers')) return { rows: [] };
      throw new Error(`Unexpected query: ${sql}`);
    },
  };
  const mockedModules = [
    mockModule('../src/repositories/invoice.repository', repository),
    mockModule('../src/config/db', pool),
    mockModule('../src/services/email.service', {
      sendClientInvoiceMail: async (...args) => sentMessages.push(args),
    }),
  ];
  const servicePath = require.resolve('../src/services/invoice.service');
  const previousService = require.cache[servicePath];
  delete require.cache[servicePath];
  const service = require(servicePath);
  const pdfBuffer = Buffer.from('%PDF-invoice');
  service.getInvoicePdfBuffer = async (id) => {
    events.push(`pdf:${id}`);
    return { pdfBuffer };
  };
  service._generateAgreementIfNeeded = async () => {};

  t.after(() => {
    delete require.cache[servicePath];
    if (previousService) require.cache[servicePath] = previousService;
    for (const { filename, previous } of mockedModules) {
      if (previous) require.cache[filename] = previous;
      else delete require.cache[filename];
    }
  });

  await service.approveInvoice('approval-token');
  await service.approveInvoiceById(27);

  assert.deepEqual(events, ['pdf:27', 'approve:token', 'pdf:27', 'approve:id']);
  assert.equal(sentMessages.length, 2);
  for (const [mailPayload, attachedPdf] of sentMessages) {
    assert.equal(mailPayload.customer_email, 'client@example.test');
    assert.deepEqual(attachedPdf, pdfBuffer);
  }
});
