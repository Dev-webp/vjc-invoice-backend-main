const test = require('node:test');
const assert = require('node:assert/strict');

const mockModule = (requestPath, exports) => {
  const filename = require.resolve(requestPath);
  const previous = require.cache[filename];
  require.cache[filename] = { id: filename, filename, loaded: true, exports };
  return { filename, previous };
};

test('client invoice HTML and PDF include the payment, cancellation and refund policy', async (t) => {
  const sentMessages = [];
  const mockedModules = [
    mockModule('../src/config/email', {
      invoice: { sendMail: async (message) => sentMessages.push(message) },
    }),
    mockModule('../src/config/db', { query: async () => ({ rows: [] }) }),
  ];
  const servicePath = require.resolve('../src/services/email.service');
  const previousService = require.cache[servicePath];
  delete require.cache[servicePath];

  t.after(() => {
    delete require.cache[servicePath];
    if (previousService) require.cache[servicePath] = previousService;
    for (const { filename, previous } of mockedModules) {
      if (previous) require.cache[filename] = previous;
      else delete require.cache[filename];
    }
  });

  const emailService = require(servicePath);
  const invoice = {
    invoice_number: 'INV-POLICY-1',
    invoice_date: '2026-12-31',
    customer_name: 'Test Client',
    customer_email: 'client@example.test',
    customer_gstin: '36ABCDE1234F1Z5',
    place_of_supply: 'Telangana',
    invoice_type: 'Excluding Tax',
    tax_type: 'CGST_SGST',
    tax_percent: 18,
    total_amount: 22881.36,
    subtotal: 22685.36,
    discount: 196,
    tax_amount: 4083.36,
    grand_total: 26768.72,
    paid_amount: 26768.72,
    balance_amount: 0,
    due_date: '2027-01-10',
    discount_request_id: 21,
    discount_code: 'VJC-DIS-202612-0003',
    price_snapshot: {
      price_mode: 'exclusive',
      discount_request_id: 21,
      fee_paise: 2288136,
      discount_paise: 19600,
      base_paise: 2268536,
      gst_paise: 408336,
      pass_through_paise: 0,
    },
    items: [{
      item_id: 3,
      description: 'Visa Service',
      sac: '998599',
      applicant_type: 'Main Applicant',
      quantity: 1,
      unit_price: 22881.36,
      amount: 22881.36,
      taxable: true,
    }],
    payment_entries: [{
      amount: 26768.72,
      payment_mode: 'UPI',
      reference: 'UPI-REF-123',
      paid_date: '2026-12-31',
      refund_policy_acknowledged: true,
      refund_policy_acknowledged_at: '2026-12-31T10:00:00.000Z',
    }],
  };
  const policyLabels = [
    'Payment, Cancellation &amp; Refund Policy',
    'All booking fees, advance payments and partial payments shall be adjusted against the agreed service charges.',
    'the client shall not be entitled to an automatic refund.',
    'documented non-recoverable third-party expenses.',
    'This policy does not restrict the client&#39;s statutory rights.',
    'Invoice Terms &amp; Conditions',
    'Mode of Payment:',
    'Service Delivery:',
    'Third-Party Charges:',
    'Changes and Cancellations:',
    "VJC Overseas&#39; cancellation policy.",
    'Limitation of Liability:',
    'VJC Overseas will not be liable for any losses arising from visa rejection, university admission denial, or any outcome beyond our direct control.',
  ];

  const pdfHtml = emailService.buildClientInvoiceHtml(invoice);
  const pdfBuffer = Buffer.from('%PDF-invoice');
  await emailService.sendClientInvoiceMail(invoice, pdfBuffer);

  assert.equal(sentMessages.length, 1);
  assert.match(sentMessages[0].html, /invoice.*attached as a PDF/i);
  assert.doesNotMatch(sentMessages[0].html, /class="invoice-page"/);
  assert.equal(sentMessages[0].attachments.length, 1);
  assert.equal(sentMessages[0].attachments[0].filename, 'Invoice-INV-POLICY-1.pdf');
  assert.equal(sentMessages[0].attachments[0].contentType, 'application/pdf');
  assert.deepEqual(sentMessages[0].attachments[0].content, pdfBuffer);
  for (const text of policyLabels) {
    assert.ok(pdfHtml.includes(text), `PDF HTML should include "${text}"`);
  }
  for (const html of [pdfHtml]) {
    assert.match(html, /@page\s*\{\s*size:\s*A4 portrait;\s*margin:\s*0;/);
    assert.match(html, /\.invoice-page\s*\{[^}]*width:\s*210mm;\s*height:\s*297mm;[^}]*overflow:\s*visible;/);
    assert.doesNotMatch(html, /break-before:\s*page|page-break-before:\s*always|transform:\s*scale/);
    assert.match(html, /\.terms p\{font-size:8pt/);
    assert.match(html, /\.terms h4\{font-size:8pt/);
    assert.match(html, /\.totals \.amt\{font-size:11\.5pt/);
    assert.match(html, /\.parties \.detail\{[^}]*font-size:8\.8pt/);
    assert.match(html, /\.items td\{[^}]*font-size:9\.2pt/);
    assert.match(html, /\.amount-words\{margin-top:2mm;font-size:8\.5pt/);
    assert.match(html, /class="logo-box"><img src="data:image\/png;base64,/);
    assert.match(html, /\.logo-box\{position:relative;width:34mm;height:25mm/);
    assert.match(html, /\.logo-box img\{position:absolute;[^}]*width:61mm/);
    assert.match(html, /\.header\{[^}]*padding:7\.5mm 9mm;width:210mm/);
    assert.match(html, /TAX INVOICE/);
    assert.match(html, /#173B60/);
    assert.match(html, /#F28C28/);
    assert.match(html, /Notes \/ Terms &amp; Conditions/);
    assert.match(html, /Standard Service Fee/);
    assert.match(html, /Approved Discount/);
    assert.match(html, /Approved Discount \(VJC-DIS-202612-0003\)/);
    assert.match(html, /Net VJC Service Fee/);
    assert.match(html, /Visa \/ Third-Party Charges/);
    assert.match(html, /Taxable Value/);
    assert.match(html, /GSTIN \(B2B\)/);
    assert.match(html, /Place of Supply/);
    assert.match(html, /SAC Code/);
    assert.match(html, /998599/);
    assert.match(html, /₹ 22,881\.36/);
    assert.match(html, /₹ 22,685\.36/);
    assert.match(html, /Applicable GST \(18 %\)/);
    assert.match(html, /₹ 4,083\.36/);
    assert.equal((html.match(/<tr class="gst">/g) || []).length, 1);
    assert.doesNotMatch(html, /Applicable GST \((?:CGST|SGST|IGST)\b/);
    assert.match(html, /Payment Mode/);
    assert.match(html, /Payment Date/);
    assert.match(html, /UPI-REF-123/);
    assert.match(html, /Invoice Notes:<\/strong>/);
    assert.match(html, /Fully Paid/);
    assert.doesNotMatch(html, /<div class="label">Due Date<\/div>/);
    assert.match(html, /Grand Total in words:<\/strong> <span class="wl">Rupees Twenty Six Thousand Seven Hundred Sixty Eight and Seventy Two Paise Only/);
    assert.match(html, /Amount received in words:<\/strong> <span class="wl">Rupees Twenty Six Thousand Seven Hundred Sixty Eight and Seventy Two Paise Only/);
    assert.match(html, /Refund policy acceptance confirmed by staff before payment/);
  }

  const additionalChargeHtml = emailService.buildClientInvoiceHtml({
    ...invoice,
    grand_total: 28768.72,
    balance_amount: 2000,
    paid_amount: 26768.72,
    price_snapshot: { ...invoice.price_snapshot, pass_through_paise: 200000 },
    items: [
      ...invoice.items,
      { description: 'dummy', amount: 1000, taxable: false },
      { description: 'health', amount: 1000, taxable: false },
    ],
    payment_entries: [],
  });
  assert.equal((additionalChargeHtml.match(/Visa \/ Third-Party Charges/g) || []).length, 1);
  assert.match(additionalChargeHtml, /Visa \/ Third-Party Charges<\/td><td class="money">₹ 2,000\.00/);
  assert.doesNotMatch(additionalChargeHtml, /Third-Party Charges \(if applicable\)|Third-party charge:|dummy|health/);
  assert.ok(
    additionalChargeHtml.indexOf('Approved Discount (VJC-DIS-202612-0003)')
      < additionalChargeHtml.indexOf('Visa / Third-Party Charges')
      < additionalChargeHtml.indexOf('Net VJC Service Fee'),
    'third-party charges should follow the approved discount and precede the net service fee'
  );

  const missingPlaceOfSupplyHtml = emailService.buildClientInvoiceHtml({
    ...invoice,
    place_of_supply: null,
    state_by: 'Karnataka',
  });
  assert.match(missingPlaceOfSupplyHtml, /Place of Supply:<\/strong> Not specified/);

  const interStateTaxHtml = emailService.buildClientInvoiceHtml({
    ...invoice,
    tax_type: 'IGST',
  });
  assert.match(interStateTaxHtml, /Applicable GST \(18 %\)/);
  assert.match(interStateTaxHtml, /₹ 4,083\.36/);
  assert.equal((interStateTaxHtml.match(/<tr class="gst">/g) || []).length, 1);
  assert.doesNotMatch(interStateTaxHtml, /Applicable GST \((?:CGST|SGST|IGST)\b/);
});
