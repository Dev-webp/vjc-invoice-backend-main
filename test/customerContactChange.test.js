const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

const dbPath = require.resolve('../src/config/db');
const dbStub = new Module(dbPath, module);
dbStub.filename = dbPath;
dbStub.loaded = true;
dbStub.exports = { query: async () => ({ rows: [] }), connect: async () => { throw new Error('Unexpected database connection'); } };
require.cache[dbPath] = dbStub;

const repositoryPath = require.resolve('../src/repositories/customer.repository');
const repositoryModule = new Module(repositoryPath, module);
repositoryModule.filename = repositoryPath;
repositoryModule.loaded = true;
const customer = { id: 7, email: 'old@example.com', phone: '111-222-3333' };
let updateCall;
repositoryModule.exports = {
  getById: async () => customer,
  update: async (...args) => { updateCall = args; return { ...customer, ...args[1] }; },
};
require.cache[repositoryPath] = repositoryModule;

const customerService = require('../src/services/customer.service');

test('registered contact changes require MIS or Chairman authorization and a reason', async () => {
  updateCall = null;
  await assert.rejects(
    customerService.updateCustomer(7, { email: customer.email, phone: '999-888-7777' }, { role: 'employee', userId: 12 }),
    (error) => error.status === 403,
  );
  assert.equal(updateCall, null);

  await assert.rejects(
    customerService.updateCustomer(7, { email: 'new@example.com', phone: customer.phone }, { role: 'mis-executive', userId: 12 }),
    (error) => error.status === 400,
  );
  assert.equal(updateCall, null);
});

test('authorized contact changes store old/new values and the reason with the update', async () => {
  const updated = await customerService.updateCustomer(7, {
    email: 'new@example.com',
    phone: '999-888-7777',
    contact_change_reason: 'Customer requested update',
  }, { role: 'chairman', userId: 3 });

  assert.equal(updated.email, 'new@example.com');
  assert.equal(updateCall[2].userId, 3);
  assert.equal(updateCall[2].role, 'chairman');
  assert.equal(updateCall[2].reason, 'Customer requested update');
  assert.deepEqual(
    [updateCall[2].oldEmail, updateCall[2].newEmail, updateCall[2].oldPhone, updateCall[2].newPhone],
    ['old@example.com', 'new@example.com', '111-222-3333', '999-888-7777'],
  );
});

test('case-only email changes do not create contact-change audit entries', async () => {
  await customerService.updateCustomer(7, {
    email: 'OLD@example.com',
    phone: customer.phone,
  }, { role: 'employee', userId: 12 });
  assert.equal(updateCall[2], null);
});
