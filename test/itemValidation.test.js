// Run with: node --test test/itemValidation.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const { validateItemInput } = require('../src/utils/itemValidation');

const good = { service_name: 'Canada PR', price: 100000, price_mode: 'exclusive', gst_rate_bp: 1800 };

test('a complete service record has no errors', () => {
  assert.deepEqual(validateItemInput(good), []);
});

test('missing service name is rejected', () => {
  assert.ok(validateItemInput({ ...good, service_name: '  ' }).includes('Service name is required'));
});

test('negative fee is rejected', () => {
  assert.ok(validateItemInput({ ...good, price: -1 }).includes('Standard fee cannot be negative'));
});

test('non-numeric fee is rejected', () => {
  assert.ok(validateItemInput({ ...good, price: 'abc' }).includes('Standard fee must be a number'));
});

test('pricing mode must be exclusive or inclusive', () => {
  assert.ok(validateItemInput({ ...good, price_mode: 'gst-free' }).length > 0);
});

test('GST rate is required and never silently becomes zero', () => {
  const errors = validateItemInput({ ...good, gst_rate_bp: undefined });
  assert.ok(errors.includes('GST rate is required'));
});

test('GST rate of 0 is allowed only when explicitly given', () => {
  assert.deepEqual(validateItemInput({ ...good, gst_rate_bp: 0 }), []);
});

test('GST rate must be a whole number of basis points within range', () => {
  assert.ok(validateItemInput({ ...good, gst_rate_bp: 18.5 }).length > 0);
  assert.ok(validateItemInput({ ...good, gst_rate_bp: 20000 }).length > 0);
});
