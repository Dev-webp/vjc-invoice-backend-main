const { test } = require('node:test');
const assert = require('node:assert/strict');
const r = require('../src/utils/paymentRules');

test('a recorded but unverified receipt does not change the balance', () => {
  // Only verified amounts are passed in; recorded ones are simply not summed.
  const b = r.invoiceBalance({ grandTotalPaise: 11800000, verifiedPaise: 0 });
  assert.equal(b.balancePaise, 11800000);
  assert.equal(b.status, 'Unpaid');
});

test('partial verified payment leaves the right balance', () => {
  const b = r.invoiceBalance({ grandTotalPaise: 11800000, verifiedPaise: 5000000 });
  assert.equal(b.balancePaise, 6800000);
  assert.equal(b.status, 'Partially Paid');
});

test('full verified payment marks paid', () => {
  const b = r.invoiceBalance({ grandTotalPaise: 11800000, verifiedPaise: 11800000 });
  assert.equal(b.balancePaise, 0);
  assert.equal(b.status, 'Paid');
});

test('credit note reduces balance, debit note increases it', () => {
  const c = r.invoiceBalance({ grandTotalPaise: 10000, creditPaise: 2000 });
  assert.equal(c.balancePaise, 8000);
  const d = r.invoiceBalance({ grandTotalPaise: 10000, debitPaise: 500 });
  assert.equal(d.balancePaise, 10500);
});

test('verification cannot exceed the outstanding balance', () => {
  assert.deepEqual(r.canVerifyPayment({ entryPaise: 100, outstandingPaise: 99 }).length, 1);
  assert.deepEqual(r.canVerifyPayment({ entryPaise: 99, outstandingPaise: 99 }), []);
});

test('credit note cannot exceed the balance still due', () => {
  assert.equal(r.canIssueCredit({ amountPaise: 6000, balancePaise: 5000 }).length, 1);
  assert.deepEqual(r.canIssueCredit({ amountPaise: 5000, balancePaise: 5000 }), []);
});

test('receipt validation', () => {
  assert.ok(r.validateReceipt({ amount: 0 }).includes('Amount must be more than zero'));
  assert.ok(r.validateReceipt({ amount: 'abc' }).includes('Amount must be a number'));
  assert.ok(r.validateReceipt({
    amount: 10, payment_mode: 'UPI', reference: 'UTR-1', paid_date: '07/12/2026',
  }).includes('Payment date must be YYYY-MM-DD'));
  assert.deepEqual(r.validateReceipt({
    amount: 10, payment_mode: 'UPI', reference: 'UTR-1', paid_date: '2026-12-07',
  }), []);
  assert.ok(r.validateReceipt({
    amount: 10, payment_mode: 'UPI', paid_date: '2026-12-07',
  }).includes('Transaction reference is required for this payment mode'));
});

test('adjustment validation requires type, amount and reason', () => {
  assert.equal(r.validateAdjustment({ note_type: 'Other', amount: 5, reason: 'x' }).length, 1);
  assert.equal(r.validateAdjustment({ note_type: 'Credit', amount: 5, reason: '   ' }).length, 1);
  assert.deepEqual(r.validateAdjustment({ note_type: 'Debit', amount: 5, reason: 'late fee' }), []);
});

test('note numbers', () => {
  assert.equal(r.formatNoteNumber('Credit', 7), 'CN-000007');
  assert.equal(r.formatNoteNumber('Debit', 123), 'DN-000123');
});
