const test = require('node:test');
const assert = require('node:assert/strict');

test('invoice creation atomically stores initial payment details and policy acknowledgment', async (t) => {
  const calls = [];
  const client = {
    query: async (sql, values = []) => {
      calls.push({ sql, values });
      if (sql.includes('INSERT INTO invoices')) return { rows: [{ id: 88 }] };
      return { rows: [] };
    },
    release: () => {},
  };
  const poolPath = require.resolve('../src/config/db');
  const previousPool = require.cache[poolPath];
  require.cache[poolPath] = {
    id: poolPath,
    filename: poolPath,
    loaded: true,
    exports: { connect: async () => client },
  };

  const repositoryPath = require.resolve('../src/repositories/invoice.repository');
  const previousRepository = require.cache[repositoryPath];
  delete require.cache[repositoryPath];
  const repository = require(repositoryPath);
  t.after(() => {
    delete require.cache[repositoryPath];
    if (previousRepository) require.cache[repositoryPath] = previousRepository;
    if (previousPool) require.cache[poolPath] = previousPool;
    else delete require.cache[poolPath];
  });

  await repository.create({
    invoice_number: 'INV-TEST-PAYMENT',
    customer_id: 9,
    customer_name: 'Test Client',
    customer_email: 'client@example.test',
    items: [],
    pax: [],
    invoice_type: 'Excluding Tax',
    currency: 'INR',
    invoice_date: '2026-12-31',
    payment_mode: 'UPI',
    reference_no: 'UTR-123',
    paid_date: '2026-12-31',
    subtotal: 100,
    tax_percent: 18,
    tax_type: 'IGST',
    tax_amount: 18,
    total_amount: 100,
    discount: 0,
    grand_total: 118,
    paid_amount: 25,
    balance_amount: 93,
    due_date: '2027-01-10',
    service_type: 'Visa',
    state_by: 'Telangana',
    notes: '',
    chairman_token: 'token',
    created_by: 7,
    price_snapshot: { fee_paise: 10000 },
    refund_policy_acknowledged: true,
    refund_policy_acknowledged_at: '2026-12-31T10:00:00.000Z',
    refund_policy_acknowledged_by: 7,
  });

  const invoiceInsert = calls.find((call) => call.sql.includes('INSERT INTO invoices'));
  const paymentInsert = calls.find((call) => call.sql.includes('INSERT INTO payment_entries'));
  assert.equal(invoiceInsert.values.length, 36);
  assert.match(invoiceInsert.sql, /paid_date/);
  assert.match(invoiceInsert.sql, /refund_policy_acknowledged/);
  assert.deepEqual(paymentInsert.values.slice(0, 6), [88, 25, 'UPI', 'UTR-123', '2026-12-31', 7]);
  assert.match(paymentInsert.sql, /'Verified'/);
  assert.match(paymentInsert.sql, /refund_policy_acknowledged/);
  assert.ok(calls.findIndex((call) => call.sql === 'BEGIN')
    < calls.findIndex((call) => call.sql.includes('INSERT INTO invoices')));
  assert.ok(calls.findIndex((call) => call.sql.includes('INSERT INTO payment_entries'))
    < calls.findIndex((call) => call.sql === 'COMMIT'));
});
