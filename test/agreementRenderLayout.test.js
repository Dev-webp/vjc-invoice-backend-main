const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const agreementFields = require('../src/utils/agreementFields');
const { render, TEMPLATES } = require('../src/agreements');
const legacyGocTemplate = require('../src/agreements/legacyGocTemplate.json');

const definitions = [
  ['GOC', 'Germany Opportunity Card'],
  ['VISA_GENERAL', 'Visa Service Agreement'],
  ['RESUME_MARKETING', 'Resume Marketing Services Agreement'],
  ['CANADA_DEPENDENT', 'Canada PR Dependent Visa'],
  ['AUSTRALIA_PR', 'Australia PR Visa'],
  ['CANADA_PR', 'Canada PR Visa'],
  ['GOC_PDF', 'Germany Opportunity Card (Source PDF)'],
];

test('all agreements follow the reference letterhead and repeat page numbers and signature footers', async () => {
  for (const [serviceKey, name] of definitions) {
    const fields = agreementFields.buildDraftFields({
      customer: {
        name: 'Test Client', father_name: 'Test Parent', occupation: 'Engineer',
        email: 'client@example.com', phone: '+91 90000 00000', passport_number: 'P1234567',
        customer_id: 'CUS123', date_of_birth: '1992-05-04',
        address: '1 Test Road', city: 'Hyderabad', state: 'Telangana',
      },
      invoice: { invoice_number: 'INV-2026-0012', service_type: 'Work Visa', total_amount: 1000, paid_amount: 500 },
      lead: { interested_countries: ['Canada'] },
      paidDate: '2026-12-10',
      template: {
        service_key: serviceKey,
        name,
        defaults: serviceKey === 'GOC_PDF'
          ? { country: 'Germany', visa_type: 'Germany Opportunity Card', service_label: 'Germany Opportunity Card', blocked_account_text: '14 to 15 lakh', refund_days_text: '45 to 60 working days' }
          : { country: 'Canada', visa_type: 'Visitor Visa' },
      },
      now: new Date('2026-12-12T09:00:00Z'),
    });
    const { html, pdf } = await render(serviceKey, fields, {}, {
      signature: 'data:image/png;base64,dGVzdA==',
      signatureName: 'Test Client',
    });
    const pageCount = TEMPLATES[serviceKey].pages(agreementFields.withWords(fields)).length;

    assert.ok((pdf.toString('latin1').match(/\/Type\s*\/Page\b/g) || []).length > 0, serviceKey);
    assert.equal((html.match(/<section class="pg /g) || []).length, pageCount, serviceKey);
    assert.equal((html.match(/class="brandHeader"/g) || []).length, pageCount, serviceKey);
    assert.equal((html.match(/class="docMeta"/g) || []).length, 0, serviceKey);
    assert.match(html, /Customer ID:<\/b><span>CUS123/);
    assert.match(html, /Invoice reference:<\/b><span>INV-2026-0012/);
    assert.match(html, /D\.O\.B:<\/b><span>04\/05\/1992/);
    assert.match(html, /Occupation:<\/b><span>Engineer/);
    assert.match(html, /Mail ID:<\/b><span>client@example\.com/);
    assert.match(html, /Phone Number:<\/b><span>\+91 90000 00000/);
    assert.match(html, /Residential address:<\/b><span>1 Test Road, Hyderabad, Telangana/);
    assert.match(html, /Passport:<\/b><span>P1234567/);
    assert.doesNotMatch(html, /class="docMeta"|<b>Created<\/b>|<b>Invoice no\./);
    assert.match(html, /\.pg\.standard:first-child \.body\{[^}]*top:38mm/);
    assert.doesNotMatch(html, /CUSTOMER INFORMATION|class="customerInfo/);
    assert.match(html, /class="serviceDetailsTable"/);
    assert.match(html, /class="sourcePartyGrid"/);
    assert.equal((html.match(/class="pageNumber"/g) || []).length, pageCount, serviceKey);
    assert.equal((html.match(/Digitally signed by Test Client/g) || []).length, pageCount, serviceKey);
    assert.equal((html.match(/data-sig="client"/g) || []).length, pageCount, serviceKey);
    assert.equal((html.match(/data-sig="consultant"/g) || []).length, pageCount, serviceKey);
    assert.doesNotMatch(html, /sourceSignatureGrid|Signature of Authorized Representative|Signature of Client\/Applicant/, serviceKey);
    assert.ok(html.includes(`Page ${pageCount} of ${pageCount}`), serviceKey);
    assert.ok(html.includes('data:image/png;base64,'), serviceKey);
    assert.match(html, /\.pn \.body\{[^}]*top:34mm/);
    assert.match(html, /\.brandInfo\{[^}]*font-family:Arial,Helvetica,sans-serif/);
    assert.match(html, /\.sourceText \.sourceHeading\{[^}]*border-left:1mm solid #197b8e/);
    assert.match(html, /\.sourceField\{[^}]*font-family:Arial,Helvetica,sans-serif/);
    assert.match(html, /\.foot\{[^}]*font-family:Arial,Helvetica,sans-serif/);
    if (serviceKey === 'RESUME_MARKETING') {
      assert.match(html, /class="sourceText resumeMarketing"/);
      assert.match(html, /\.sourceText \.sourcePartyGrid\{display:grid;grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);
    }
  }
});

test('selected branch controls source addresses and renders the provided agreement logo', async () => {
  const fields = agreementFields.buildDraftFields({
    customer: { name: 'Test Client', address: '1 Test Road' },
    invoice: { total_amount: 1000, paid_amount: 0 },
    lead: { branch: 'Bengaluru' },
    template: {
      service_key: 'GOC_PDF',
      name: 'Germany Opportunity Card (Source PDF)',
      defaults: { service_label: 'Germany Opportunity Card', blocked_account_text: '14 to 15 lakh', refund_days_text: '45 to 60 working days' },
    },
    now: new Date('2026-12-12T09:00:00Z'),
  });
  const { html } = await render('GOC_PDF', fields, {}, { htmlOnly: true });
  const agreementLogo = fs.readFileSync(path.join(__dirname, '..', 'public', 'vjc-agreement-logo.png')).toString('base64');

  assert.equal(fields.branch_key, 'BLR');
  assert.match(html, /Raheja Arcade/);
  assert.match(html, /Bengaluru, Karnataka - 560095/);
  assert.doesNotMatch(html, /Sundari Reddy Bhavan|Vengal Rao Nagar/);
  assert.ok(html.includes(agreementLogo));
});

test('legacy GOC reflows into available space without repeated same-page continuation headings', async () => {
  const fields = agreementFields.buildDraftFields({
    customer: {
      name: 'Test Client', father_name: 'Test Parent', occupation: 'Engineer',
      email: 'client@example.com', phone: '+91 90000 00000', passport_number: 'P1234567',
      address: '1 Test Road', city: 'Hyderabad', state: 'Telangana',
    },
    invoice: { total_amount: 1000, paid_amount: 500 },
    template: { service_key: 'GOC', name: 'Germany Opportunity Card', defaults: {} },
    now: new Date('2026-12-12T09:00:00Z'),
  });
  const sourcePages = TEMPLATES.GOC.pages(agreementFields.withWords(fields)).length;
  const { pdf } = await render('GOC', fields);
  const pdfPages = (pdf.toString('latin1').match(/\/Type\s*\/Page\b/g) || []).length;

  assert.equal(sourcePages, 6);
  assert.ok(pdfPages < sourcePages, `expected fewer than ${sourcePages} pages, received ${pdfPages}`);
});

test('legacy GOC terms are editable while invoice and customer details remain dynamic', async () => {
  const fields = agreementFields.buildDraftFields({
    customer: {
      name: 'Template Editor Client',
      passport_number: 'EDITABLE123',
      customer_id: 'CUS-EDITABLE',
      address: '1 Test Road',
    },
    invoice: { invoice_number: 'INV-EDITABLE', total_amount: 1000, paid_amount: 0 },
    template: { service_key: 'GOC', name: 'Germany Opportunity Card', defaults: {} },
    now: new Date('2026-12-12T09:00:00Z'),
  });
  const pages = [...legacyGocTemplate.pages];
  pages[1] += '\nADMIN EDITED LEGACY GOC CLAUSE.';
  const result = await render('GOC', fields, {}, {
    htmlOnly: true,
    templatePages: pages,
    templateVersion: 2,
  });

  assert.equal(result.version, 2);
  assert.ok(result.html.includes('ADMIN EDITED LEGACY GOC CLAUSE.'));
  assert.match(result.html, /CUS-EDITABLE/);
  assert.match(result.html, /INV-EDITABLE/);
  assert.match(result.html, /EDITABLE123/);
});
