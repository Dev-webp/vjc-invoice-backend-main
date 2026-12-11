// Run with: node --test test/discountRules.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  validateDiscountRequest, computeExpiry, isApprovalUsable, formatIST,
  canCreateApprovedDiscountInvoice,
} = require('../src/utils/discountRules');

const good = { lead_id: 5, item_id: 9, requested_discount: 10000, reason: 'Repeat client', validity_hours: 24 };

test('a complete request is valid', () => {
  assert.deepEqual(validateDiscountRequest(good), []);
});

test('only the spec validity options are accepted', () => {
  for (const h of [6, 12, 24, 48, 72]) assert.deepEqual(validateDiscountRequest({ ...good, validity_hours: h }), []);
  assert.ok(validateDiscountRequest({ ...good, validity_hours: 30 }).length > 0);
});

test('reason is required', () => {
  assert.ok(validateDiscountRequest({ ...good, reason: '  ' }).includes('A reason for the discount is required'));
});

test('discount must be positive', () => {
  assert.ok(validateDiscountRequest({ ...good, requested_discount: 0 }).length > 0);
  assert.ok(validateDiscountRequest({ ...good, requested_discount: -5 }).length > 0);
});

test('expiry is counted from approval time, not from the request', () => {
  const approvedAt = new Date('2026-12-08T10:00:00Z');
  const expires = computeExpiry(approvedAt, 24);
  assert.equal(expires.toISOString(), '2026-12-09T10:00:00.000Z');
});

test('an approval is usable only before it expires and only when approved', () => {
  const expires = new Date('2026-12-09T10:00:00Z');
  assert.equal(isApprovalUsable({ status: 'Approved', expires_at: expires }, new Date('2026-12-09T09:59:00Z')), true);
  assert.equal(isApprovalUsable({ status: 'Approved', expires_at: expires }, new Date('2026-12-09T10:00:00Z')), false);
  assert.equal(isApprovalUsable({ status: 'Pending', expires_at: expires }, new Date('2026-12-08T00:00:00Z')), false);
  assert.equal(isApprovalUsable({ status: 'Rejected', expires_at: null }, new Date()), false);
});

test('expiry is shown in IST', () => {
  // 10:00 UTC is 15:30 IST
  assert.match(formatIST(new Date('2026-12-08T10:00:00Z')), /03:30 PM IST/);
});

const { checkApprovalForInvoice } = require('../src/utils/discountRules');

const approved = {
  id: 7, status: 'Approved', lead_id: 5, fee_paise: '10000000', approved_paise: '1000000',
  gst_rate_bp: 1800, price_mode: 'exclusive', expires_at: new Date('2026-12-09T10:00:00Z'),
};
const invoiceOk = {
  request: approved, now: new Date('2026-12-08T10:00:00Z'), leadId: 5,
  feePaise: 10000000, discountPaise: 1000000, rateBp: 1800, invoiceType: 'Excluding Tax',
};

test('a matching, unexpired approval passes', () => {
  assert.deepEqual(checkApprovalForInvoice(invoiceOk), []);
});

test('an expired approval is rejected', () => {
  const errors = checkApprovalForInvoice({ ...invoiceOk, now: new Date('2026-12-10T00:00:00Z') });
  assert.ok(errors.some((e) => /expired/.test(e)));
});

test('a pending or rejected approval is rejected', () => {
  assert.ok(checkApprovalForInvoice({ ...invoiceOk, request: { ...approved, status: 'Pending' } }).length > 0);
  assert.ok(checkApprovalForInvoice({ ...invoiceOk, request: { ...approved, status: 'Rejected' } }).length > 0);
});

test('a different lead, fee, discount or GST rate is rejected', () => {
  assert.ok(checkApprovalForInvoice({ ...invoiceOk, leadId: 6 }).some((e) => /different lead/.test(e)));
  assert.ok(checkApprovalForInvoice({ ...invoiceOk, feePaise: 9999999 }).some((e) => /fee differs/.test(e)));
  assert.ok(checkApprovalForInvoice({ ...invoiceOk, discountPaise: 500000 }).some((e) => /discount differs/.test(e)));
  assert.ok(checkApprovalForInvoice({ ...invoiceOk, rateBp: 1200 }).some((e) => /GST rate differs/.test(e)));
});

test('the invoice tax type must match the approved pricing mode', () => {
  assert.ok(checkApprovalForInvoice({ ...invoiceOk, invoiceType: 'Including Tax' }).some((e) => /tax type/.test(e)));
});

test('inclusive-priced approvals pass when the invoice pricing mode matches', () => {
  const inc = { ...approved, price_mode: 'inclusive' };
  assert.deepEqual(
    checkApprovalForInvoice({ ...invoiceOk, request: inc, invoiceType: 'Including Tax' }),
    []
  );
  assert.ok(
    checkApprovalForInvoice({ ...invoiceOk, request: inc, invoiceType: 'Excluding Tax' })
      .some((e) => /tax type/.test(e))
  );
});

test('a missing approval is reported', () => {
  assert.deepEqual(checkApprovalForInvoice({ ...invoiceOk, request: null }), ['Discount approval not found']);
});

test('only the requesting consultant or a chairman can create an approved discount invoice', () => {
  assert.equal(canCreateApprovedDiscountInvoice({ requested_by: 23 }, { id: 23, role: 'consultant' }), true);
  assert.equal(canCreateApprovedDiscountInvoice({ requested_by: 23 }, { id: 24, role: 'consultant' }), false);
  assert.equal(canCreateApprovedDiscountInvoice({ requested_by: 23 }, { id: 2, role: 'chairman' }), true);
});
