const { test } = require('node:test');
const assert = require('node:assert/strict');
const { customerGateErrors } = require('../src/utils/customerGate');

test('no customer means the discount or invoice is refused', () => {
  assert.equal(customerGateErrors({ customer: null, leadId: 5 }).length, 1);
});

test('customer linked to the same lead is accepted', () => {
  assert.deepEqual(customerGateErrors({ customer: { id: 1, lead_id: 5 }, leadId: 5 }), []);
});

test('customer linked to another lead is refused', () => {
  assert.equal(customerGateErrors({ customer: { id: 1, lead_id: 6 }, leadId: 5 }).length, 1);
});

test('customer without a lead is accepted for a direct invoice', () => {
  assert.deepEqual(customerGateErrors({ customer: { id: 1, lead_id: null }, leadId: undefined }), []);
});
