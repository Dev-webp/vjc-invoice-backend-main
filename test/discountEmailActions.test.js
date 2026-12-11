const test = require('node:test');
const assert = require('node:assert/strict');
const {
  createEmailActionToken,
  hashEmailActionToken,
  validateEmailActionDecision,
} = require('../src/utils/discountEmailActions');

const pendingRequest = {
  requested_paise: '20000',
  fee_paise: '100000',
};

test('email action tokens are random and stored as a one-way SHA-256 digest', () => {
  const first = createEmailActionToken();
  const second = createEmailActionToken();

  assert.match(first, /^[a-f0-9]{64}$/);
  assert.notEqual(first, second);
  assert.match(hashEmailActionToken(first), /^[a-f0-9]{64}$/);
  assert.notEqual(hashEmailActionToken(first), first);
});

test('email approval rejects missing reasons and amounts above the service fee', async (t) => {
  assert.throws(
    () => validateEmailActionDecision({ action: 'approve', approved_amount: 10 }, pendingRequest),
    /reason is required/
  );
  assert.throws(
    () => validateEmailActionDecision({
      action: 'approve',
      approved_amount: 1001,
      reason: 'Approved amount exceeds fee',
    }, pendingRequest),
    /cannot exceed the fee/
  );
});

test('email rejection requires a reason and does not include an approval amount', () => {
  assert.deepEqual(
    validateEmailActionDecision({ action: 'reject', reason: 'Not justified' }, pendingRequest),
    { action: 'reject', reason: 'Not justified' }
  );
});
