const test = require('node:test');
const assert = require('node:assert/strict');

test('receipt verification refuses entries without prior refund-policy acknowledgment', async (t) => {
  const calls = [];
  const client = {
    query: async (sql) => {
      calls.push(sql);
      if (sql.includes('SELECT * FROM payment_entries')) {
        return {
          rows: [{
            id: 12,
            invoice_id: 34,
            amount: 100,
            verification_status: 'Recorded',
            refund_policy_acknowledged: false,
          }],
        };
      }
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

  const servicePath = require.resolve('../src/repositories/paymentControls.repository');
  const previousService = require.cache[servicePath];
  delete require.cache[servicePath];
  const controls = require(servicePath);
  t.after(() => {
    delete require.cache[servicePath];
    if (previousService) require.cache[servicePath] = previousService;
    if (previousPool) require.cache[poolPath] = previousPool;
    else delete require.cache[poolPath];
  });

  await assert.rejects(
    controls.verifyReceipt({ entryId: 12, actorId: 5 }),
    /Refund-policy acceptance must be confirmed before payment verification/
  );
  assert.equal(calls.some((sql) => sql.includes('UPDATE invoices')), false);
});
