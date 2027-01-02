const test = require('node:test');
const assert = require('node:assert/strict');

const mockModule = (requestPath, exports) => {
  const filename = require.resolve(requestPath);
  const previous = require.cache[filename];
  require.cache[filename] = { id: filename, filename, loaded: true, exports };
  return { filename, previous };
};

test('invoice PDF falls back when optional policy acknowledgment columns are not migrated', async (t) => {
  const paymentQueries = [];
  let printedInvoice;
  const invoice = {
    id: 33,
    invoice_number: 'INV-PDF-COMPATIBILITY',
    customer_id: 9,
    items: [],
    invoice_type: 'Excluding Tax',
    discount_request_id: 12,
    price_snapshot: {},
  };
  const pool = {
    query: async (sql) => {
      if (sql.includes('FROM customers')) return { rows: [] };
      if (sql.includes('FROM discount_requests')) {
        return { rows: [{ discount_code: 'VJC-DIS-202612-0012' }] };
      }
      if (sql.includes('FROM payment_entries')) {
        paymentQueries.push(sql);
        if (sql.includes('refund_policy_acknowledged')) {
          const error = new Error('column "refund_policy_acknowledged" does not exist');
          error.code = '42703';
          throw error;
        }
        return {
          rows: [{
            amount: 25,
            payment_mode: 'UPI',
            reference: 'UTR-123',
            paid_date: '2026-12-31',
          }],
        };
      }
      throw new Error(`Unexpected query: ${sql}`);
    },
  };
  const mockedModules = [
    mockModule('../src/config/db', pool),
    mockModule('../src/repositories/invoice.repository', {
      getById: async () => invoice,
    }),
    mockModule('../src/services/email.service', {
      buildClientInvoiceHtml: (data) => {
        printedInvoice = data;
        return '<html>invoice</html>';
      },
    }),
    mockModule('../src/services/pdf.service', {
      generateInvoicePdf: async () => Buffer.from('%PDF-test'),
      generatePdfFromHtml: async () => Buffer.from('%PDF-test'),
    }),
  ];
  const servicePath = require.resolve('../src/services/invoice.service');
  const previousService = require.cache[servicePath];
  delete require.cache[servicePath];
  const service = require(servicePath);

  t.after(() => {
    delete require.cache[servicePath];
    if (previousService) require.cache[servicePath] = previousService;
    for (const { filename, previous } of mockedModules) {
      if (previous) require.cache[filename] = previous;
      else delete require.cache[filename];
    }
  });

  const result = await service.getInvoicePdfBuffer(invoice.id);

  assert.equal(result.invoice_number, invoice.invoice_number);
  assert.equal(result.pdfBuffer.toString(), '%PDF-test');
  assert.equal(paymentQueries.length, 2);
  assert.doesNotMatch(paymentQueries[1], /refund_policy_acknowledged/);
  assert.equal(printedInvoice.payment_entries[0].reference, 'UTR-123');
  assert.equal(printedInvoice.discount_code, 'VJC-DIS-202612-0012');
});
