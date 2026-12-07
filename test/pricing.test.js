// Run with: node --test test/
// Expected numbers come straight from the developer spec (section 02, 03 and 06).
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  toPaise,
  formatRupees,
  priceExclusive,
  priceInclusive,
  priceCharge,
  splitTax,
} = require('../src/utils/pricing');

const RATE_18 = 1800; // 18% in basis points

test('exclusive 100,000 at 18% -> base 100,000, GST 18,000, payable 118,000', () => {
  const r = priceExclusive({ feePaise: toPaise(100000), rateBp: RATE_18 });
  assert.equal(formatRupees(r.base), '100000.00');
  assert.equal(formatRupees(r.gst), '18000.00');
  assert.equal(formatRupees(r.payable), '118000.00');
});

test('inclusive 100,000 at 18% -> base 84,745.76, GST 15,254.24, total 100,000', () => {
  const r = priceInclusive({ feePaise: toPaise(100000), rateBp: RATE_18 });
  assert.equal(formatRupees(r.base), '84745.76');
  assert.equal(formatRupees(r.gst), '15254.24');
  assert.equal(formatRupees(r.payable), '100000.00');
});

test('exclusive with approved base discount 10,000 -> base 90,000, GST 16,200, payable 106,200', () => {
  const r = priceExclusive({
    feePaise: toPaise(100000),
    discountPaise: toPaise(10000),
    rateBp: RATE_18,
  });
  assert.equal(formatRupees(r.base), '90000.00');
  assert.equal(formatRupees(r.gst), '16200.00');
  assert.equal(formatRupees(r.payable), '106200.00');
});

test('inclusive base always plus GST equals the gross payable (no paisa lost)', () => {
  for (const fee of [1, 99, 100000, 123456.78, 999999.99]) {
    const r = priceInclusive({ feePaise: toPaise(fee), rateBp: RATE_18 });
    assert.equal(r.base + r.gst, r.payable, `fee ${fee}`);
  }
});

test('exclusive base plus GST equals payable for odd amounts', () => {
  for (const fee of [1, 99, 123456.78, 999999.99]) {
    const r = priceExclusive({ feePaise: toPaise(fee), rateBp: RATE_18 });
    assert.equal(r.base + r.gst, r.payable, `fee ${fee}`);
  }
});

test('discount larger than the fee is rejected', () => {
  assert.throws(
    () => priceExclusive({ feePaise: toPaise(100), discountPaise: toPaise(101), rateBp: RATE_18 }),
    /cannot exceed/
  );
});

test('negative or fractional paise are rejected', () => {
  assert.throws(() => priceExclusive({ feePaise: -1, rateBp: RATE_18 }), /non-negative/);
  assert.throws(() => priceExclusive({ feePaise: 10.5, rateBp: RATE_18 }), /non-negative/);
});

test('priceCharge dispatches on mode and rejects unknown modes', () => {
  const ex = priceCharge({ mode: 'exclusive', feePaise: toPaise(100000), rateBp: RATE_18 });
  const inc = priceCharge({ mode: 'inclusive', feePaise: toPaise(100000), rateBp: RATE_18 });
  assert.equal(formatRupees(ex.payable), '118000.00');
  assert.equal(formatRupees(inc.payable), '100000.00');
  assert.throws(() => priceCharge({ mode: 'bogus', feePaise: 1, rateBp: RATE_18 }), /Unknown price mode/);
});

test('intra-state split: CGST and SGST add back to GST, odd paisa goes to SGST', () => {
  const t = splitTax(1525424, 'intra'); // 15,254.24
  assert.equal(t.type, 'CGST_SGST');
  assert.equal(t.cgst + t.sgst, 1525424);
  assert.equal(t.cgst, 762712);
  assert.equal(t.sgst, 762712);

  const odd = splitTax(1525425, 'intra');
  assert.equal(odd.cgst + odd.sgst, 1525425);
  assert.equal(odd.sgst - odd.cgst, 1);
});

test('inter-state uses IGST with the full GST amount', () => {
  const t = splitTax(1525424, 'inter');
  assert.deepEqual(t, { type: 'IGST', cgst: 0, sgst: 0, igst: 1525424 });
});

test('formatRupees prints exactly two decimals', () => {
  assert.equal(formatRupees(0), '0.00');
  assert.equal(formatRupees(5), '0.05');
  assert.equal(formatRupees(1000000), '10000.00');
});
