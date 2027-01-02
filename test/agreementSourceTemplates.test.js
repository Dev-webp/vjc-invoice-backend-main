const test = require('node:test');
const assert = require('node:assert');
const templates = require('../src/agreements/sourceTemplates');
const sourceTemplateContent = require('../src/agreements/sourceTemplates.json');
const { render } = require('../src/agreements');
const legacyGoc = require('../src/agreements/goc.v1');
const fields = require('../src/utils/agreementFields');
const { withWords } = fields;

const definitions = [
  ['VISA_GENERAL', 'Visa Service Agreement', 3],
  ['RESUME_MARKETING', 'Resume Marketing Services Agreement', 3],
  ['CANADA_DEPENDENT', 'Canada PR Dependent Visa', 3],
  ['AUSTRALIA_PR', 'Australia PR Visa', 4],
  ['CANADA_PR', 'Canada PR Visa', 4],
  ['GOC_PDF', 'Germany Opportunity Card (Source PDF)', 4],
];

test('source agreements fill client, invoice and template placeholders', () => {
  for (const [serviceKey, name, pageCount] of definitions) {
    const draft = fields.buildDraftFields({
      customer: {
        name: 'Test Client', father_name: 'Test Parent', occupation: 'Engineer',
        email: 'client@example.com', phone: '+91 90000 00000', passport_number: 'P1234567',
        customer_id: 'CUS123',
        date_of_birth: '1990-01-01', address: '1 Test Road', city: 'Hyderabad', state: 'Telangana',
      },
      invoice: { invoice_number: 'INV-2026-0012', service_type: 'Work Visa', total_amount: 1000, paid_amount: 500 },
      lead: { interested_countries: ['Canada'] },
      paidDate: '2026-12-10',
      template: {
        service_key: serviceKey,
        name,
        defaults: serviceKey === 'GOC_PDF'
          ? { service_label: 'Germany Opportunity Card', blocked_account_text: '14 to 15 lakh', refund_days_text: '45 to 60 working days' }
          : {},
      },
      now: new Date('2026-12-12T09:00:00Z'),
    });
    const pages = templates[serviceKey].pages(withWords(draft));
    const agreementText = pages.join('\n');
    assert.equal(pages.length, pageCount);
    assert.ok(pages[0].includes('Test Client'));
    assert.ok(pages[0].includes('P1234567'));
    assert.equal(draft.customer_id, 'CUS123');
    assert.equal(draft.invoice_reference, 'INV-2026-0012');
    assert.equal(draft.invoice_number, 'INV-2026-0012');
    assert.ok(pages[0].includes('1,000'));
    assert.ok(pages.every((page) => !/\[[^\]]+\]/.test(page)), `${serviceKey} has an unfilled template field`);
    assert.doesNotMatch(agreementText, /cash payments carry no GST|only where payment is made online|visa fees and government charges carry no GST/i, serviceKey);
    if (['GOC_PDF', 'VISA_GENERAL', 'CANADA_DEPENDENT', 'AUSTRALIA_PR', 'CANADA_PR'].includes(serviceKey)) {
      assert.match(agreementText, /GST, if applicable, will be charged as shown on the approved invoice and in accordance with applicable tax law\. Payment method does not determine GST treatment\./, serviceKey);
    }
  }
});

test('edited source pages override the defaults and carry their template version', async () => {
  const serviceKey = 'VISA_GENERAL';
  const draft = fields.buildDraftFields({
    customer: { name: 'Template Editor Client', address: '1 Test Road' },
    invoice: { invoice_number: 'INV-TEMPLATE', total_amount: 1000, paid_amount: 0 },
    template: { service_key: serviceKey, name: 'Visa Service Agreement', defaults: {} },
    now: new Date('2026-12-12T09:00:00Z'),
  });
  const editedPages = [...sourceTemplateContent[serviceKey].pages];
  editedPages[0] += '\nADMIN EDITED MASTER CLAUSE.';
  const result = await render(serviceKey, draft, {}, {
    htmlOnly: true,
    templatePages: editedPages,
    templateVersion: 7,
  });

  assert.equal(result.version, 7);
  assert.ok(result.html.includes('ADMIN EDITED MASTER CLAUSE.'));
  assert.doesNotThrow(() => templates[serviceKey].pages(withWords(draft), editedPages.slice(0, 1)));
});

test('branch selection updates company addresses in every source agreement', () => {
  for (const serviceKey of Object.keys(templates)) {
    const draft = fields.buildDraftFields({
      customer: { name: 'Test Client', address: '1 Test Road' },
      invoice: { total_amount: 1000 },
      lead: { branch: 'Bengaluru' },
      template: { service_key: serviceKey, name: serviceKey, defaults: {} },
    });
    const pages = templates[serviceKey].pages(withWords(draft)).join('\n');

    assert.equal(draft.branch_key, 'BLR', serviceKey);
    assert.match(pages, /Raheja Arcade/, serviceKey);
    assert.doesNotMatch(pages, /Sundari Reddy Bhavan|#?62\/A|Hyderabad - 500038/, serviceKey);
  }
});

test('sparse source pages are rebalanced without dropping or reordering agreement terms', () => {
  const buildPages = (serviceKey, name) => {
    const draft = fields.buildDraftFields({
      customer: { name: 'Test Client', father_name: 'Test Parent', address: '1 Test Road' },
      invoice: { total_amount: 1000, paid_amount: 500 },
      template: {
        service_key: serviceKey,
        name,
        defaults: { country: 'Canada', visa_type: 'Visitor Visa', service_label: 'Germany Opportunity Card' },
      },
      now: new Date('2026-12-12T09:00:00Z'),
    });
    return templates[serviceKey].pages(withWords(draft));
  };
  const visaPages = buildPages('VISA_GENERAL', 'Visa Service Agreement');
  const resumePages = buildPages('RESUME_MARKETING', 'Resume Marketing Services Agreement');
  const dependentPages = buildPages('CANADA_DEPENDENT', 'Canada PR Dependent Visa');
  const sourceGocPages = buildPages('GOC_PDF', 'Germany Opportunity Card (Source PDF)');
  const legacyDraft = fields.buildDraftFields({
    customer: { name: 'Test Client' },
    invoice: { total_amount: 1000 },
    template: { service_key: 'GOC', name: 'Germany Opportunity Card', defaults: {} },
    now: new Date('2026-12-12T09:00:00Z'),
  });
  const legacyGocPages = legacyGoc.pages(withWords(legacyDraft));

  assert.doesNotMatch(visaPages[1], /7\. CONFIDENTIALITY/);
  assert.match(visaPages[2], /7\. CONFIDENTIALITY[\s\S]*13\. ACCEPTANCE/);
  assert.doesNotMatch(resumePages[1], /11\. VJC is a private limited company/);
  assert.match(resumePages[2], /class="sourceListMarker">11\.<\/span><span>VJC is a private limited company[\s\S]*class="sourceListMarker">18\.<\/span><span>This agreement is subject/);
  assert.doesNotMatch(dependentPages[1], /7\. CONFIDENTIALITY/);
  assert.match(dependentPages[2], /7\. CONFIDENTIALITY[\s\S]*13\. ACCEPTANCE/);
  assert.doesNotMatch(sourceGocPages[2], /Only genuine complaints are entertained/);
  assert.match(sourceGocPages[3], /Only genuine complaints are entertained[\s\S]*8\. NOTICE/);
  assert.match(legacyGocPages[1], /2\. Communications:[\s\S]*B\./);
  assert.match(legacyGocPages[2], /2\. Communications \(continued\):[\s\S]*C\./);
  assert.doesNotMatch(legacyGocPages[3], /Blocked Account/);
  assert.match(legacyGocPages[4], /Blocked Account[\s\S]*7\. Complaints/);
  assert.match(legacyGocPages[5], /9\) FORCE MAJEURE/);
});

test('source-PDF GOC stays separate from the legacy GOC and includes the editable source terms', () => {
  const draft = fields.buildDraftFields({
    customer: {
      customer_id: 'CUS123',
      name: 'Test Client', father_name: 'Test Parent', date_of_birth: '1990-01-01',
      occupation: 'Engineer', email: 'client@example.com', phone: '+91 90000 00000',
      passport_number: 'P1234567', address: '1 Test Road', city: 'Hyderabad', state: 'Telangana',
    },
    invoice: {
      invoice_number: 'INV-TEST-1', subtotal: 1000, total_amount: 1000, paid_amount: 500,
      balance_amount: 500, due_date: '2026-12-20',
    },
    template: {
      service_key: 'GOC_PDF',
      name: 'Germany Opportunity Card (Source PDF)',
      defaults: { service_label: 'Germany Opportunity Card', blocked_account_text: '14 to 15 lakh', refund_days_text: '45 to 60 working days' },
    },
    now: new Date('2026-12-12T09:00:00Z'),
  });
  const pages = templates.GOC_PDF.pages(withWords(draft));

  assert.equal(draft.show_email, true);
  assert.equal(draft.blocked_account_text, '14 to 15 lakh');
  const completeDraft = { ...draft, paid_date: '2026-12-10', due_date: '2026-12-20' };
  assert.deepEqual(fields.validateFields(completeDraft, 'GOC_PDF'), []);
  assert.ok(fields.validateFields({
    ...completeDraft, blocked_account_text: '', refund_days_text: '',
  }, 'GOC_PDF').includes('Blocked account amount is required'));
  assert.equal(pages.length, 4);
  assert.match(pages[0], /class="serviceDetailsTitle">Details of service<\/div>/);
  assert.match(pages[0], /gocSource/);
  assert.match(pages[0], /class="sourcePartyItem"><b>Passport:<\/b><span>P1234567<\/span><\/div>/);
  assert.doesNotMatch(pages[0], /class="customerInfo/);
  assert.doesNotMatch(pages[0], /<h2 class="sourceHeading">P1234567<\/h2>/);
  assert.match(pages[0], /Germany Opportunity Card/);
  assert.match(pages[2], /45 to 60 working days/);
  assert.match(pages[2], /14 to 15 lakh/);
  assert.match(pages.join('\n'), /Resume marketing assistance for job search \(complimentary service for three \(3\) months only\)\./);
  assert.doesNotMatch(pages.join(''), /sourceSignatureGrid|Signature of Authorized Representative|Signature of Client\/Applicant/);
  assert.ok(pages.every((page) => !/\[[^\]]+\]/.test(page)));
  const partyDetails = templates.GOC_PDF.pages(withWords({ ...draft, show_email: false, show_phone: false }))[0];
  assert.match(partyDetails, /<b>Mail ID:<\/b><span>client@example\.com<\/span>/);
  assert.match(partyDetails, /<b>Phone Number:<\/b><span>\+91 90000 00000<\/span>/);
  assert.notEqual(templates.GOC_PDF.SERVICE_KEY, legacyGoc.SERVICE_KEY);
});

test('Australia PR refund policy replaces the previous skill-assessment refund terms', () => {
  const draft = fields.buildDraftFields({
    customer: { name: 'Test Client' },
    invoice: { total_amount: 1000 },
    template: { service_key: 'AUSTRALIA_PR', name: 'Australia PR Visa', defaults: {} },
  });
  const agreementText = templates.AUSTRALIA_PR.pages(withWords(draft)).join('\n');

  assert.match(agreementText, /VJC Overseas shall refund 50% of the processing fees paid by the applicant/);
  assert.match(agreementText, /Inappropriate Filing: Rejection of the visa application due to improper, incorrect, or inappropriate filing of the application by VJC Overseas\./);
  assert.match(agreementText, /The refund will be subject to verification that the rejection occurred due to an error or negligence in the application filing process by VJC Overseas\./);
  assert.doesNotMatch(agreementText, /partial payment|three attempts|Australian assessing body/);
  assert.match(agreementText, /100% non-refundable for the following reasons/);
});

test('Canada PR refund policy replaces the old points and ITA terms', () => {
  const draft = fields.buildDraftFields({
    customer: { name: 'Test Client' },
    invoice: { total_amount: 1000 },
    template: { service_key: 'CANADA_PR', name: 'Canada PR Visa', defaults: {} },
  });
  const agreementText = templates.CANADA_PR.pages(withWords(draft)).join('\n');

  assert.match(agreementText, /VJC Overseas shall refund 50% of the processing fees paid by the applicant/);
  assert.match(agreementText, /Inappropriate Filing: Rejection of the visa application due to improper, incorrect, or inappropriate filing of the application by VJC Overseas\./);
  assert.match(agreementText, /The refund will be subject to verification that the rejection occurred due to an error or negligence in the application filing process by VJC Overseas\./);
  assert.doesNotMatch(agreementText, /Points-based system|guarantee any client an ITA|CAP closes/);
  assert.match(agreementText, /100% non-refundable for the following reasons/);
});

test('source agreement fields are escaped before being added to the PDF HTML', () => {
  const draft = fields.buildDraftFields({
    customer: { name: '<script>alert(1)</script>', address: 'Test address' },
    invoice: { total_amount: 1000 },
    template: { service_key: 'VISA_GENERAL', name: 'Visa Service Agreement', defaults: { country: 'Canada', visa_type: 'Visitor Visa' } },
    now: new Date('2026-12-12T09:00:00Z'),
  });
  const page = templates.VISA_GENERAL.pages(withWords(draft))[0];
  assert.ok(page.includes('&lt;script&gt;'));
  assert.ok(!page.includes('<script>'));
});

test('source page one follows the party and invoice table layouts', () => {
  const draft = fields.buildDraftFields({
    customer: {
      customer_id: 'CUS123', name: 'Test Client', father_name: 'Test Parent',
      passport_number: 'P1234567', address: '1 Test Road',
    },
    invoice: {
      invoice_number: 'INV-2026-0012', subtotal: 1000, discount: 0, tax_amount: 0,
      grand_total: 1000, paid_amount: 500, verified_paid_date: '2026-12-10', balance_amount: 500,
      due_date: '2026-12-20', payment_mode: 'Online',
    },
    template: {
      service_key: 'VISA_GENERAL',
      name: 'Visa Service Agreement',
      defaults: { country: 'Canada', visa_type: 'Visitor Visa' },
    },
    now: new Date('2026-12-12T09:00:00Z'),
  });
  const pages = templates.VISA_GENERAL.pages(withWords(draft));

  assert.match(pages[0], /class="sourceTitle"/);
  assert.match(pages[0], /class="sourceCompany"/);
  assert.doesNotMatch(pages[0], /class="customerInfo/);
  assert.match(pages[0], /class="sourcePartyGrid"/);
  assert.match(pages[0], /<b>Customer ID:<\/b><span>CUS123<\/span>/);
  assert.match(pages[0], /<b>Invoice reference:<\/b><span>INV-2026-0012<\/span>/);
  assert.match(pages[0], /<b>Name:<\/b><span>Test Client<\/span>/);
  assert.match(pages[0], /<b>W\/O \/ S\/O:<\/b><span>Test Parent<\/span>/);
  assert.match(pages[0], /<b>(?:Present|Residential) address:<\/b><span>1 Test Road<\/span>/);
  assert.match(pages[0], /<b>Passport:<\/b><span>P1234567<\/span>/);
  assert.match(pages[0], /class="serviceDetailsTitle">Details of service<\/div>/);
  assert.match(pages[0], /class="serviceDetailsTable"/);
  assert.match(pages[0], /<b>VJC Standard Service Fee<\/b><span>₹1,000\.00<\/span>/);
  assert.match(pages[0], /<b>Visa \/ Third-Party Charges<\/b><span>—<\/span>/);
  assert.match(pages[0], /<b>Net VJC Service Fee<\/b><span>₹1,000\.00<\/span>/);
  assert.match(pages[0], /<b>Applicable GST<\/b>/);
  assert.match(pages[0], /<b>Total amount<\/b>/);
  assert.match(pages[0], /<b>Payments received<\/b>/);
  assert.match(pages[0], /₹500\.00 on 10\.12\.2026/);
  assert.match(pages[0], /<b>Outstanding balance<\/b>/);
  assert.match(pages[0], /₹500\.00 due on 20\.12\.2026/);
  assert.match(pages[0], /Service charges, approved discounts and codes, Visa \/ Third-Party Charges, GST, payments received, outstanding balance and due dates are automatically fetched from the approved invoice\./);
  assert.doesNotMatch(pages[0], /<b>Approved Discount \(if any\)<\/b>/);
  assert.ok(pages[0].indexOf('<b>Applicable GST</b>') < pages[0].indexOf('<b>Total amount</b>'));
  assert.doesNotMatch(pages[0], /<b>Due date<\/b>/);
  assert.match(pages[1], /class="sourceHeading"/);
  assert.doesNotMatch(pages[1], /class="sourceTitle"/);

  const discountedDraft = fields.buildDraftFields({
    customer: {
      customer_id: 'CUS123', name: 'Test Client', father_name: 'Test Parent',
      passport_number: 'P1234567', address: '1 Test Road',
    },
    invoice: {
      invoice_number: 'INV-2026-0012', subtotal: 1000, discount: 100, tax_amount: 180, tax_percent: 18,
      grand_total: 1230, paid_amount: 0, balance_amount: 1230, due_date: '2026-12-20',
      approved_discount_code: 'VJC-DIS-202612-0003',
      visa_third_party_charges: 50,
    },
    template: { service_key: 'VISA_GENERAL', name: 'Visa Service Agreement', defaults: { country: 'Canada', visa_type: 'Visitor Visa' } },
    now: new Date('2026-12-12T09:00:00Z'),
  });
  const discountedPage = templates.VISA_GENERAL.pages(withWords({
    ...discountedDraft,
    invoice_breakdown: {
      standard_service_fee_paise: 110000,
      approved_discount_paise: 10000,
      net_service_fee_paise: 100000,
      visa_third_party_charges_paise: 5000,
      taxable_value_paise: 100000,
      gst_amount_paise: 18000,
      total_amount_paise: 123000,
      payments_received_paise: 0,
      outstanding_balance_paise: 123000,
      gst_label: 'Applicable GST (18 %)',
    },
  }))[0];
  assert.match(discountedPage, /<b>VJC Standard Service Fee<\/b><span>₹1,100\.00<\/span>/);
  assert.match(discountedPage, /<b>Approved Discount \(VJC-DIS-202612-0003\)<\/b><span>− ₹100\.00<\/span>/);
  assert.match(discountedPage, /<b>Visa \/ Third-Party Charges<\/b><span>₹50\.00<\/span>/);
  assert.match(discountedPage, /<b>Net VJC Service Fee<\/b><span>₹1,000\.00<\/span>/);
  assert.match(discountedPage, /<b>Taxable Value<\/b><span>₹1,000\.00<\/span>/);
  assert.match(discountedPage, /<b>Applicable GST \(18 %\)<\/b><span>₹180\.00<\/span>/);
  assert.ok(discountedPage.indexOf('<b>VJC Standard Service Fee</b>') < discountedPage.indexOf('<b>Approved Discount (VJC-DIS-202612-0003)</b>'));
  assert.ok(discountedPage.indexOf('<b>Approved Discount (VJC-DIS-202612-0003)</b>') < discountedPage.indexOf('<b>Visa / Third-Party Charges</b>'));
  assert.ok(discountedPage.indexOf('<b>Visa / Third-Party Charges</b>') < discountedPage.indexOf('<b>Net VJC Service Fee</b>'));
});

test('passport is always rendered and disabling it prevents agreement generation', () => {
  const makeDraft = (serviceKey, name) => fields.buildDraftFields({
    customer: { name: 'Test Client', passport_number: 'P1234567' },
    invoice: { invoice_number: 'INV-TEST-1', total_amount: 1000 },
    template: { service_key: serviceKey, name, defaults: {} },
  });
  const visa = makeDraft('VISA_GENERAL', 'Visa Service Agreement');
  const sourceGoc = makeDraft('GOC_PDF', 'Germany Opportunity Card (Source PDF)');
  const legacyFields = makeDraft('GOC', 'Germany Opportunity Card');

  assert.match(templates.VISA_GENERAL.pages(withWords(visa))[0], /<b>Passport:<\/b>/);
  assert.match(templates.VISA_GENERAL.pages(withWords(visa))[0], /<b>Passport:<\/b><span>P1234567<\/span>/);
  assert.match(legacyGoc.pages(withWords(legacyFields))[0], /<b>Passport:<\/b><span>P1234567<\/span>/);
  assert.match(templates.VISA_GENERAL.pages(withWords({ ...visa, show_passport: false }))[0], /<b>Passport:<\/b><span>P1234567<\/span>/);
  assert.match(templates.GOC_PDF.pages(withWords({ ...sourceGoc, show_passport: false }))[0], /<b>Passport:<\/b><span>P1234567<\/span>/);
  assert.match(legacyGoc.pages(withWords({ ...legacyFields, show_passport: false }))[0], /<b>Passport:<\/b><span>P1234567<\/span>/);
  assert.ok(fields.validateFields({ ...visa, show_passport: false }, 'VISA_GENERAL')
    .includes('Passport number is required and must be included'));
  assert.match(legacyGoc.pages(withWords(legacyFields))[0], /<b>Passport:<\/b><span>P1234567<\/span>/);
});

test('source service table stops before intro text and numbered terms keep hanging markers', () => {
  const buildPages = (serviceKey, name) => {
    const draft = fields.buildDraftFields({
      customer: { name: 'Test Client', address: '1 Test Road' },
      invoice: { total_amount: 1000, paid_amount: 500 },
      template: { service_key: serviceKey, name, defaults: { country: 'Australia', visa_type: 'PR Visa' } },
      now: new Date('2026-12-12T09:00:00Z'),
    });
    return templates[serviceKey].pages(withWords(draft));
  };
  const australiaPage = buildPages('AUSTRALIA_PR', 'Australia PR Visa')[0];
  const canadaPage = buildPages('CANADA_PR', 'Canada PR Visa')[0];
  const serviceTableEnd = (page) => page.indexOf('</p>', page.indexOf('invoiceSourceNote'));

  assert.ok(serviceTableEnd(australiaPage) < australiaPage.indexOf('Here in after VJC Overseas'));
  assert.ok(serviceTableEnd(canadaPage) < canadaPage.indexOf('Hereinafter VJC Overseas'));
  assert.doesNotMatch(australiaPage, /<b>Due date<\/b>|<b>Due amount and date<\/b>/);
  assert.doesNotMatch(canadaPage, /<b>Due date<\/b>|<b>Due amount and date<\/b>/);
  assert.match(australiaPage, /class="sourceListItem"><span class="sourceListMarker">a\.<\/span><span>VJC Overseas/);
});

test('semicolon-separated refund reasons render as individual bullets', () => {
  const draft = fields.buildDraftFields({
    customer: { name: 'Test Client', address: '1 Test Road' },
    invoice: { total_amount: 1000, paid_amount: 500 },
    template: { service_key: 'CANADA_PR', name: 'Canada PR Visa', defaults: { country: 'Canada' } },
    now: new Date('2026-12-12T09:00:00Z'),
  });
  const page = templates.CANADA_PR.pages(withWords(draft))[2];
  const bulletCount = (page.match(/class="sourceListMarker">•<\/span>/g) || []).length;

  assert.equal(bulletCount, 15);
  assert.match(page, /class="sourceListItem"><span class="sourceListMarker">•<\/span><span>the client signs up but later changes their mind[^<]*;<\/span><\/div>/);
  assert.match(page, /class="sourceListItem"><span class="sourceListMarker">•<\/span><span>a partial service or consultation fee has been paid\.<\/span><\/div>/);
  assert.match(page, /<p>All refund cases are cleared within 45 to 60 days\./);
});

test('Canada PR keeps witness rows without a duplicate party signature block', () => {
  const draft = fields.buildDraftFields({
    customer: { name: 'Test Client', address: '1 Test Road' },
    invoice: { total_amount: 1000 },
    template: { service_key: 'CANADA_PR', name: 'Canada PR Visa', defaults: { country: 'Canada' } },
    now: new Date('2026-12-12T09:00:00Z'),
  });
  const page = templates.CANADA_PR.pages(withWords(draft))[3];

  assert.doesNotMatch(page, /sourceSignatureGrid|Signature of Authorized Representative|Signature of Client\/Applicant/);
  assert.match(page, /class="witnessBlock"/);
  assert.equal((page.match(/class="witnessRow"/g) || []).length, 4);
});

test('all agreements keep witness rows and omit the duplicate party signature block', () => {
  const agreements = [...definitions.map(([serviceKey, name]) => [serviceKey, name]), ['GOC', 'Germany Opportunity Card']];
  for (const [serviceKey, name] of agreements) {
    const draft = fields.applyEdits(fields.buildDraftFields({
      customer: { name: 'Test Client', father_name: 'Test Parent', address: '1 Test Road' },
      invoice: { total_amount: 1000, paid_amount: 500 },
      template: {
        service_key: serviceKey,
        name,
        defaults: serviceKey === 'GOC_PDF'
          ? { blocked_account_text: '14 to 15 lakh', refund_days_text: '45 to 60 working days' }
          : { country: 'Canada', visa_type: 'Visitor Visa' },
      },
      now: new Date('2026-12-12T09:00:00Z'),
    }), { witness_one: 'Witness One', witness_two: 'Witness Two' });
    const pages = serviceKey === 'GOC'
      ? legacyGoc.pages(withWords(draft))
      : templates[serviceKey].pages(withWords(draft));
    const witnessBlocks = pages.join('').match(/class="witnessBlock"/g) || [];
    const lastPage = pages[pages.length - 1];

    assert.equal(witnessBlocks.length, 1, serviceKey);
    assert.match(lastPage, /class="witnessBlock"/, serviceKey);
    assert.doesNotMatch(pages.join(''), /sourceSignatureGrid|Signature of Authorized Representative|Signature of Client\/Applicant/, serviceKey);
    assert.match(lastPage, /First Party:[\s\S]*Second party:/, serviceKey);
    assert.match(lastPage, /Witness One[\s\S]*Witness Two/, serviceKey);
    assert.equal((lastPage.match(/class="witnessRow"/g) || []).length, 4, serviceKey);
  }
});
