const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  taxBreakdown, invoiceAmounts, visibleLines, formatRate, parseSnapshot,
} = require('../src/utils/invoiceTax');

test('snapshot intra-state: CGST and SGST add back to exact GST', () => {
  const t = taxBreakdown({
    tax_type: 'CGST_SGST',
    price_snapshot: { gst_paise: 1525424, rate_bp: 1800 },
  });
  assert.equal(t.source, 'snapshot');
  assert.equal(t.isIGST, false);
  assert.equal(t.cgst, 7627.12);
  assert.equal(t.sgst, 7627.12);
  assert.equal(t.cgst + t.sgst, 15254.24);
  assert.equal(t.rate, '18');
  assert.equal(t.halfRate, '9');
});

test('odd paisa goes to SGST, never lost', () => {
  const t = taxBreakdown({
    tax_type: 'CGST_SGST',
    price_snapshot: { gst_paise: 1525425, rate_bp: 1800 },
  });
  assert.equal(t.cgst, 7627.12);
  assert.equal(t.sgst, 7627.13);
  assert.equal(t.cgst + t.sgst, 15254.25);
});

test('inter-state invoice shows IGST only', () => {
  const t = taxBreakdown({
    tax_type: 'IGST',
    price_snapshot: { gst_paise: 1525424, rate_bp: 1800 },
  });
  assert.equal(t.isIGST, true);
  assert.equal(t.igst, 15254.24);
  assert.equal(t.cgst, 0);
  assert.equal(t.sgst, 0);
});

test('fractional rate is shown exactly, not rounded', () => {
  const t = taxBreakdown({
    tax_type: 'CGST_SGST',
    price_snapshot: { gst_paise: 25000, rate_bp: 500 },
  });
  assert.equal(t.rate, '5');
  assert.equal(t.halfRate, '2.5');
});

test('legacy invoice without snapshot uses stored tax_amount, split safely', () => {
  const t = taxBreakdown({ tax_type: 'CGST_SGST', tax_amount: 100.01, tax_percent: 18 });
  assert.equal(t.source, 'legacy');
  assert.equal(Math.round((t.cgst + t.sgst) * 100), 10001);
  assert.equal(t.rate, '18');
});

test('commercial summary presents discount before taxable value using the sample sequence', () => {
  const amounts = invoiceAmounts({
    total_amount: 22881.36,
    subtotal: 22685.36,
    discount: 196,
    tax_amount: 4083.36,
    grand_total: 26768.72,
    paid_amount: 26768.72,
    balance_amount: 0,
    price_snapshot: {
      fee_paise: 2288136,
      discount_paise: 19600,
      base_paise: 2268536,
      gst_paise: 408336,
      pass_through_paise: 0,
    },
  });

  assert.equal(amounts.standardServiceFeePaise, 2288136);
  assert.equal(amounts.discountPaise, 19600);
  assert.equal(amounts.netServiceFeePaise, 2268536);
  assert.equal(amounts.taxableValuePaise, 2268536);
  assert.equal(amounts.passThroughPaise, 0);
  assert.equal(amounts.grandTotalPaise, 2676872);
  assert.equal(amounts.balancePaise, 0);

  const legacyAmounts = invoiceAmounts({
    total_amount: 22881.36,
    subtotal: 22685.36,
    discount: 196,
    tax_amount: 4083.36,
    grand_total: 26768.72,
    paid_amount: 26768.72,
    balance_amount: 0,
  });
  assert.equal(legacyAmounts.standardServiceFeePaise, 2288136);
  assert.equal(legacyAmounts.netServiceFeePaise, 2268536);
});

test('malformed snapshot string falls back to legacy path', () => {
  const t = taxBreakdown({ tax_type: 'CGST_SGST', tax_amount: 10, tax_percent: 18, price_snapshot: '{bad' });
  assert.equal(t.source, 'legacy');
});

test('formatRate and parseSnapshot basics', () => {
  assert.equal(formatRate(1800), '18');
  assert.equal(formatRate(250), '2.5');
  assert.equal(parseSnapshot(null), null);
  assert.deepEqual(parseSnapshot('{"a":1}'), { a: 1 });
});

test('zero-value lines are hidden from both groups', () => {
  const items = [
    { description: 'Visa fee', amount: 5000, taxable: true },
    { description: 'Free extra', amount: 0, taxable: true },
    { description: 'Courier', amount: 300, taxable: false },
    { description: 'Waived', amount: 0, taxable: false },
  ];
  const v = visibleLines(items);
  assert.deepEqual(v.taxable.map((i) => i.description), ['Visa fee']);
  assert.deepEqual(v.passThrough.map((i) => i.description), ['Courier']);
});

test('visibleLines tolerates bad input', () => {
  assert.deepEqual(visibleLines(null), { taxable: [], passThrough: [] });
  assert.deepEqual(visibleLines([null]), { taxable: [], passThrough: [] });
});
