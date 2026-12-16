const test = require('node:test');
const assert = require('node:assert/strict');
const { servicesAccess, servicesCreateAccess } = require('../src/middlewares/auth.middleware');

const runMiddleware = (middleware, user) => {
  let nextCalled = false;
  let statusCode = null;
  let body = null;
  const res = {
    status(code) {
      statusCode = code;
      return this;
    },
    json(value) {
      body = value;
      return this;
    },
  };
  middleware({ user }, res, () => { nextCalled = true; });
  return { nextCalled, statusCode, body };
};

test('service permission allows employees to create services but not edit or deactivate them', () => {
  const employee = { role: 'employee', permissions: { services: true } };

  assert.equal(runMiddleware(servicesCreateAccess, employee).nextCalled, true);

  const managementResult = runMiddleware(servicesAccess, employee);
  assert.equal(managementResult.statusCode, 403);
  assert.equal(managementResult.body.message, "You don't have access to manage services");
});

test('employees without service permission cannot create services', () => {
  const result = runMiddleware(servicesCreateAccess, {
    role: 'employee',
    permissions: { services: false },
  });

  assert.equal(result.statusCode, 403);
  assert.equal(result.body.message, "You don't have access to add services");
});

test('employee-created services are active even if the request supplies another status', async (t) => {
  const servicePath = require.resolve('../src/services/item.service');
  const controllerPath = require.resolve('../src/controllers/item.controller');
  const previousService = require.cache[servicePath];
  const previousController = require.cache[controllerPath];
  let submittedData;
  require.cache[servicePath] = {
    id: servicePath,
    filename: servicePath,
    loaded: true,
    exports: {
      createItem: async (data) => {
        submittedData = data;
        return { id: 1, ...data };
      },
    },
  };
  delete require.cache[controllerPath];

  t.after(() => {
    delete require.cache[controllerPath];
    if (previousController) require.cache[controllerPath] = previousController;
    if (previousService) require.cache[servicePath] = previousService;
    else delete require.cache[servicePath];
  });

  const itemController = require(controllerPath);
  let responseBody;
  await itemController.create({
    body: { service_name: 'New service', status: 'Inactive' },
    user: { id: 7, role: 'employee' },
  }, {
    json(body) {
      responseBody = body;
    },
  });

  assert.equal(submittedData.status, 'Active');
  assert.equal(responseBody.success, true);
});
