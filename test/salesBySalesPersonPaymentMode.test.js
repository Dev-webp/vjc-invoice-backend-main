const test = require('node:test');
const assert = require('node:assert/strict');

const mockModule = (requestPath, exports) => {
  const filename = require.resolve(requestPath);
  const previous = require.cache[filename];
  require.cache[filename] = { id: filename, filename, loaded: true, exports };
  return { filename, previous };
};

test('sales by salesperson returns payment modes and safely filters by selected mode', async (t) => {
  const queries = [];
  const mockedDb = mockModule('../src/config/db', {
    query: async (sql, values) => {
      queries.push({ sql, values });
      if (sql.includes('WITH mode_receipts')) {
        return { rows: [{ user_id: 7, payment_mode: 'UPI', amount: '500' }] };
      }
      return {
        rows: [{
          user_id: 7,
          person: 'Zakir',
          email: 'zakir@example.com',
          invoices: '2',
          payment_modes: 'Cash, UPI',
          amount: '1000',
          paid: '500',
          pending: '500',
        }],
      };
    },
  });
  const repositoryPath = require.resolve('../src/repositories/report.repository');
  const previousRepository = require.cache[repositoryPath];
  delete require.cache[repositoryPath];

  t.after(() => {
    delete require.cache[repositoryPath];
    if (previousRepository) require.cache[repositoryPath] = previousRepository;
    if (mockedDb.previous) require.cache[mockedDb.filename] = mockedDb.previous;
    else delete require.cache[mockedDb.filename];
  });

  const reportRepository = require(repositoryPath);
  const data = await reportRepository.salesBySalesPerson({
    role: 'chairman',
    year: '2026',
    month: '12',
    day: '16',
    paymentMode: 'UPI',
  });

  assert.match(queries[0].sql, /SELECT pe\.invoice_id/);
  assert.match(queries[0].sql, /pe\.payment_mode/);
  assert.match(queries[0].sql, /p\.payment_method/);
  assert.match(queries[0].sql, /LOWER\(BTRIM\(ipm\.mode\)\) = LOWER\(\$1::text\)/);
  assert.match(queries[0].sql, /EXTRACT\(YEAR FROM i\.invoice_date\) = 2026/);
  assert.deepEqual(queries[0].values, ['UPI']);
  assert.match(queries[1].sql, /GROUP BY user_id, payment_mode/);
  assert.deepEqual(queries[1].values, ['UPI']);
  assert.deepEqual(data, [{
    userId: 7,
    person: 'Zakir',
    email: 'zakir@example.com',
    invoices: 2,
    paymentModes: 'Cash, UPI',
    paymentModeBreakdown: [{ mode: 'UPI', amount: 500 }],
    amount: 1000,
    paid: 500,
    pending: 500,
  }]);
});

test('salesperson report controller forwards payment mode to the report query', async (t) => {
  let receivedParams;
  const mockedRepository = mockModule('../src/repositories/report.repository', {
    salesBySalesPerson: async (params) => {
      receivedParams = params;
      return [];
    },
  });
  const mockedDb = mockModule('../src/config/db', { query: async () => ({ rows: [] }) });
  const controllerPath = require.resolve('../src/controllers/report.controller');
  const previousController = require.cache[controllerPath];
  delete require.cache[controllerPath];

  t.after(() => {
    delete require.cache[controllerPath];
    if (previousController) require.cache[controllerPath] = previousController;
    for (const mocked of [mockedRepository, mockedDb]) {
      if (mocked.previous) require.cache[mocked.filename] = mocked.previous;
      else delete require.cache[mocked.filename];
    }
  });

  const reportController = require(controllerPath);
  await reportController.salesBySalesPerson({
    query: { paymentMode: 'Cash' },
    user: { role: 'chairman', id: 1 },
  }, {
    json: () => {},
  });

  assert.equal(receivedParams.paymentMode, 'Cash');
});
