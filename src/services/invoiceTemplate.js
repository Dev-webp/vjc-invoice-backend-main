const fs = require('fs');
const path = require('path');
const { parseSnapshot, taxBreakdown, invoiceAmounts, visibleLines } = require('../utils/invoiceTax');

const defaultLogo = `data:image/png;base64,${fs.readFileSync(
  path.join(__dirname, '../../public/vjc-overseas-logo.png')
).toString('base64')}`;

const numberToWords = (value) => {
  const small = [
    '', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten',
    'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen',
    'Eighteen', 'Nineteen',
  ];
  const tens = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
  const words = (number) => {
    if (number < 20) return small[number] || 'Zero';
    if (number < 100) return tens[Math.floor(number / 10)] + (number % 10 ? ` ${small[number % 10]}` : '');
    if (number < 1000) return `${small[Math.floor(number / 100)]} Hundred${number % 100 ? ` ${words(number % 100)}` : ''}`;
    if (number < 100000) return `${words(Math.floor(number / 1000))} Thousand${number % 1000 ? ` ${words(number % 1000)}` : ''}`;
    if (number < 10000000) return `${words(Math.floor(number / 100000))} Lakh${number % 100000 ? ` ${words(number % 100000)}` : ''}`;
    return `${words(Math.floor(number / 10000000))} Crore${number % 10000000 ? ` ${words(number % 10000000)}` : ''}`;
  };
  const paise = Math.round(Math.abs(Number(value) || 0) * 100);
  return `Rupees ${words(Math.floor(paise / 100))} and ${words(paise % 100)} Paise Only`;
};

const escapeHtml = (value) => String(value ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;');

const formatAmount = (paise) => `₹ ${(Number(paise || 0) / 100).toLocaleString('en-IN', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
})}`;

const formatInvoiceDate = (value) => {
  if (!value) return '—';
  const text = String(value);
  const date = new Date(/^\d{4}-\d{2}-\d{2}$/.test(text) ? `${text}T00:00:00` : text);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleDateString('en-GB').replace(/\//g, '-');
};

const parseList = (value) => {
  if (Array.isArray(value)) return value;
  if (typeof value !== 'string') return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

const getPaymentRows = (invoice, amounts) => {
  const payments = Array.isArray(invoice.payment_entries) ? [...invoice.payment_entries] : [];
  if (!payments.length && amounts.paidPaise > 0) {
    payments.push({
      amount: amounts.paidPaise / 100,
      payment_mode: invoice.payment_mode,
      reference: invoice.reference_no,
      paid_date: invoice.paid_date || invoice.invoice_date,
      refund_policy_acknowledged: invoice.refund_policy_acknowledged,
      refund_policy_acknowledged_at: invoice.refund_policy_acknowledged_at,
    });
  }
  return payments;
};

const renderPaymentDetails = (invoice, amounts) => {
  const payments = getPaymentRows(invoice, amounts);
  if (!payments.length) return '<p class="payment-empty">No payments received.</p>';

  const acceptedPayment = payments.find((payment) => payment.refund_policy_acknowledged === true);
  return `
    <table class="payment-table" aria-label="Payment details">
      <thead><tr><th>Payment Date</th><th>Payment Mode</th><th>Transaction Reference</th><th>Amount</th></tr></thead>
      <tbody>${payments.map((payment) => `
        <tr>
          <td>${escapeHtml(formatInvoiceDate(payment.paid_date))}</td>
          <td>${escapeHtml(payment.payment_mode || '—')}</td>
          <td>${escapeHtml(payment.reference || '—')}</td>
          <td>${formatAmount(Math.round(Number(payment.amount || 0) * 100))}</td>
        </tr>`).join('')}
      </tbody>
    </table>
    ${acceptedPayment ? `<p class="acknowledgment">Refund policy acceptance confirmed by staff before payment${acceptedPayment.refund_policy_acknowledged_at ? ` on ${escapeHtml(formatInvoiceDate(acceptedPayment.refund_policy_acknowledged_at))}` : ''}.</p>` : ''}`;
};

const renderTaxRow = (tax, taxPaise) => {
  const label = `Applicable GST (${escapeHtml(tax.rate)} %)`;
  return `<tr class="gst"><td>${label}</td><td class="money">${formatAmount(taxPaise)}</td></tr>`;
};

const refundClauses = [
  'All booking fees, advance payments and partial payments shall be adjusted against the agreed service charges.',
  'In the event of voluntary cancellation, change of mind, personal or financial circumstances, or unwillingness to continue the services, the client shall not be entitled to an automatic refund.',
  'VJC Overseas reserves the right to retain reasonable charges for services rendered, administrative work completed and documented non-recoverable third-party expenses.',
  "Any eligible refund shall be assessed in accordance with the applicable service-specific refund policy and applicable law. This policy does not restrict the client's statutory rights.",
];

const invoiceTerms = [
  {
    heading: 'Mode of Payment:',
    text: 'Payments can be made via bank transfer, UPI, cheque, or any other method as communicated. All charges related to international transfers (if applicable) must be borne by the client.',
  },
  {
    heading: 'Service Delivery:',
    text: 'Services will be rendered as per the agreed scope. VJC Overseas is not responsible for delays or failures due to incomplete documentation or non-cooperation by the client.',
  },
  {
    heading: 'Third-Party Charges:',
    text: 'Any government, embassy, university, or third-party fees are not included in this invoice unless specifically mentioned. The client is solely responsible for paying these charges.',
  },
  {
    heading: 'Changes and Cancellations:',
    text: "Any changes in service scope requested after payment may result in additional charges. Cancellations must be made in writing and are subject to VJC Overseas' cancellation policy.",
  },
  {
    heading: 'Limitation of Liability:',
    text: 'VJC Overseas will not be liable for any losses arising from visa rejection, university admission denial, or any outcome beyond our direct control.',
  },
];

const renderInvoiceDetails = (items) => {
  const { taxable } = visibleLines(items);
  return taxable.length
    ? `<tr class="group-row"><td colspan="2">Service line items (included in VJC service fee)</td></tr>${renderInvoiceRows(taxable)}`
    : '';
};

const renderInvoiceRows = (lines, group = '') => lines.map((item) => {
    const details = [
      item.sac ? `SAC Code ${item.sac}` : (item.item_id != null ? 'SAC Code not configured' : ''),
      item.applicant_type || '',
      item.quantity ? `Qty ${item.quantity}` : '',
    ].filter(Boolean).join(' · ');
    return `
      <tr class="detail-row">
        <td>${escapeHtml(group ? `${group}: ${item.description || 'Additional service charge'}` : (item.description || 'VJC service'))}${details ? `<span class="line-meta">${escapeHtml(details)}</span>` : ''}</td>
        <td class="money">${formatAmount(Math.round(Number(item.amount || 0) * 100))}</td>
      </tr>`;
  }).join('');

const buildClientInvoiceHtml = (invoice) => {
  const amounts = invoiceAmounts(invoice);
  const tax = taxBreakdown(invoice);
  const snapshot = parseSnapshot(invoice.price_snapshot);
  const items = parseList(invoice.items);
  const travelers = parseList(invoice.pax);
  const serviceItems = visibleLines(items).taxable;
  const inclusive = invoice.invoice_type === 'Including Tax' || snapshot?.price_mode === 'inclusive';
  const discountCode = invoice.discount_code || invoice.discount_request_code || snapshot?.discount_code || '';
  const discountLabel = invoice.discount_request_id || snapshot?.discount_request_id
    ? `Approved Discount${discountCode ? ` (${discountCode})` : ''}`
    : 'Discount';
  const serviceName = invoice.service_type
    || serviceItems.map((item) => item.description).filter(Boolean).join(', ')
    || '—';
  const travelerNames = travelers
    .map((traveler) => String(typeof traveler === 'string' ? traveler : traveler?.name || '').trim())
    .filter(Boolean);
  const travelerCount = travelerNames.length || invoice.traveler_count || '—';
  const logoUrl = invoice.company_logo_url || defaultLogo;
  const companyName = 'VJC Immigration And Visa Consultants Pvt. Ltd.';
  const balance = amounts.balancePaise === 0
    ? `${formatAmount(0)} (Fully Paid)`
    : formatAmount(amounts.balancePaise);
  const dueDate = amounts.balancePaise > 0 && invoice.due_date
    ? formatInvoiceDate(invoice.due_date)
    : '—';
  const dueDateCell = amounts.balancePaise > 0 && invoice.due_date
    ? `<td class="tc"><div class="label">Due Date</div><div class="amt">${escapeHtml(dueDate)}</div></td>`
    : '';
  const policyHtml = refundClauses.map((clause) => `<p>${escapeHtml(clause)}</p>`).join('');
  const termsHtml = invoiceTerms.map((term) => `
    <div class="term-clause">
      <p><strong>${escapeHtml(term.heading)}</strong> ${escapeHtml(term.text)}</p>
    </div>`).join('');
  const invoiceNoteHtml = `<div class="invoice-note"><strong>Invoice Notes:</strong> ${escapeHtml(invoice.notes || '—')}</div>`;

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Tax Invoice ${escapeHtml(invoice.invoice_number || '')}</title>
  <style>
    @page { size: A4 portrait; margin: 0; }
    *{box-sizing:border-box;margin:0;padding:0;-webkit-print-color-adjust:exact;print-color-adjust:exact}
    html,body{width:210mm;height:297mm;margin:0;padding:0}
    :root{--navy:#173B60;--blue:#244F78;--orange:#F28C28;--bg:#F5F7FA;--border:#DCE3EA;--ink:#202B38;--muted:#64748B}
    body{font-family:Inter,Helvetica,Arial,sans-serif;font-size:9pt;line-height:1.4;color:var(--ink);background:#fff}
    table{width:100%;border-collapse:collapse}
    td,th{vertical-align:top;text-align:left;font-weight:normal}
    .invoice-page { width: 210mm; height: 297mm; padding: 8mm 9mm; display: flex; flex-direction: column; background: #fff; overflow: visible; }
    .r{text-align:right}.muted{color:var(--muted)}.green{color:#15803D}
    .label{font-size:7pt;font-weight:bold;letter-spacing:1px;text-transform:uppercase;color:var(--muted);margin-bottom:1.5mm}
    .header{background:var(--navy);margin:-8mm -9mm 0;padding:7.5mm 9mm;width:210mm}
    .hdr-inner{width:100%}
    .header td{vertical-align:middle}
    .logo-box{position:relative;width:34mm;height:25mm;overflow:hidden;background:#fff;border-radius:4px}
    .logo-box img{position:absolute;left:50%;top:50%;width:61mm;height:auto;max-width:none;display:block;transform:translate(-48.9%,-43.7%)}
    .title{font-size:23pt;font-weight:bold;color:#fff;letter-spacing:2px;text-align:right}
    .company{text-align:right;color:#C9D6E6;font-size:8.4pt;line-height:1.55;margin-top:1.5mm}
    .company b{color:#fff;font-size:9.8pt}
    .info{margin-top:4mm;background:var(--bg);border-radius:3px}
    .info td{padding:3mm 4mm;border-left:1px solid var(--border)}
    .info td:first-child{border-left:0}
    .info .v{font-size:10.5pt;font-weight:bold;color:var(--navy)}
    .info .balance{color:var(--orange)}
    .parties{margin-top:4mm}
    .parties td{width:50%;padding-right:6mm}
    .parties td+td{padding-right:0;padding-left:6mm;border-left:1px solid var(--border)}
    .parties .name{font-size:12pt;font-weight:bold;color:var(--navy);margin-bottom:.7mm;overflow-wrap:anywhere}
    .parties .detail{color:var(--ink);font-size:8.8pt;line-height:1.25;overflow-wrap:anywhere}
    .items{margin-top:4mm;table-layout:fixed}
    .items th{background:var(--navy);color:#fff;padding:2.6mm 3mm;font-size:8.4pt;font-weight:bold;letter-spacing:.3px}
    .items th.r{text-align:right}
    .items th:last-child,.items td.money{width:34%;text-align:right}
    .items td{padding:.7mm 3mm;border-bottom:1px solid var(--border);font-size:9.2pt;line-height:1.2;overflow-wrap:anywhere}
    .items .line-meta{display:block;color:var(--muted);font-size:6.8pt}
    .items .group-row td{padding-top:.8mm;padding-bottom:.5mm;color:var(--blue);font-size:7pt;font-weight:bold}
    .items .summary-row td{background:var(--bg);font-weight:bold}
    .items .discount td{color:#15803D}
    .items .net td,.items .gst td{font-weight:bold}
    .items .net td{color:var(--navy)}
    .amount-words{margin-top:2mm;font-size:8.5pt}
    .words-line{margin-bottom:.5mm}
    .wl{font-weight:bold;color:var(--navy)}
    .payment-history{margin-top:.5mm}
    .payment-history>strong{display:block;color:var(--navy);font-size:7pt;margin-bottom:.3mm}
    .payment-table{font-size:7pt;table-layout:fixed}
    .payment-table th,.payment-table td{padding:.4mm .8mm;border-top:1px solid var(--border);overflow-wrap:anywhere}
    .payment-table th{color:var(--muted);font-size:6.5pt;text-transform:uppercase}
    .payment-table th:last-child,.payment-table td:last-child{text-align:right}
    .payment-empty,.acknowledgment{margin:.3mm 0 0;color:var(--muted);font-size:6.8pt}
    .totals{margin-top:3mm;border-top:1px solid var(--border);border-bottom:1px solid var(--border)}
    .totals td.tc{width:33.333%;padding:3mm 4mm;vertical-align:top;border-left:1px solid var(--border)}
    .totals.has-due-date td.tc{width:25%}
    .totals td.tc:first-child{border-left:0}
    .totals .label{margin-bottom:1.5mm}
    .totals .amt{font-size:11.5pt;font-weight:bold;color:var(--navy);overflow-wrap:anywhere}
    .totals .amt.green{color:#15803D}
    .totals .gt-cell{background:var(--bg);border-left:3px solid var(--orange)}
    .totals .gt-amt{letter-spacing:.2px}
    .totals .gt-amt{font-size:17pt}
    .invoice-note{margin-top:.5mm;padding:.5mm 1mm;border:1px solid var(--border);border-radius:1mm;font-size:7.5pt}
    .terms-head{margin-top:2.5mm;font-size:8pt;font-weight:bold;color:var(--navy);letter-spacing:1px;text-transform:uppercase;border-bottom:1px solid var(--border);padding-bottom:1mm}
    .terms{display:grid;grid-template-columns:1fr 1fr;column-gap:0;margin-top:1.5mm;align-items:start}
    .terms>div{padding-right:6mm}
    .terms>div+div{padding-right:0;padding-left:6mm;border-left:1px solid var(--border)}
    .terms h4{font-size:8pt;color:var(--navy);letter-spacing:.4px;margin-bottom:1mm;line-height:1.25}
    .terms p{font-size:8pt;line-height:1.2;color:#2a3442;margin-bottom:1mm;overflow-wrap:anywhere}
    .term-clause{margin-bottom:.5mm}
    .term-clause strong{color:#2a3442}
    .terms .num{color:var(--orange);font-weight:bold}
    .footer{margin-top:auto;border-top:2px solid var(--navy);padding-top:2.5mm;text-align:left;color:var(--muted);font-size:7.6pt;line-height:1.5}
    .footer b{color:var(--navy);font-size:8.4pt}
    @media screen{.invoice-page{box-shadow:0 4px 24px rgba(23,59,96,.14)}}
    @media print{html,body{width:210mm;height:297mm;background:#fff}.invoice-page{margin:0;box-shadow:none}}
  </style>
</head>
<body>
  <main class="invoice-page">
    <header class="header" data-fit-section="Header">
      <table class="hdr-inner"><tr>
        <td style="width:46%"><div class="logo-box"><img src="${escapeHtml(logoUrl)}" alt="VJC Overseas"></div></td>
        <td>
          <div class="title">TAX INVOICE</div>
          <div class="company"><b>${companyName}</b><br>
            GSTIN: ${escapeHtml(invoice.company_gstin || '36AAFCV2627Q1ZR')}<br>
            ${escapeHtml(invoice.company_phone || '+919160449000')} &nbsp;·&nbsp; ${escapeHtml(invoice.company_email || 'info@vjcoverseas.com')} · ${escapeHtml(invoice.company_website || 'www.vjcoverseas.com')}
          </div>
        </td>
      </tr></table>
    </header>

    <table class="info" aria-label="Invoice information" data-fit-section="Invoice information"><tr>
      <td><div class="label">Invoice No.</div><div class="v">${escapeHtml(invoice.invoice_number || '—')}</div></td>
      <td><div class="label">Invoice Date</div><div class="v">${escapeHtml(formatInvoiceDate(invoice.invoice_date))}</div></td>
      <td><div class="label">Customer ID</div><div class="v">${escapeHtml(invoice.customer_id ?? '—')}</div></td>
      <td><div class="label">Balance Due</div><div class="v balance">${escapeHtml(balance)}</div></td>
    </tr></table>

    <table class="parties" data-fit-section="Customer and service details"><tr>
      <td>
        <div class="label">Bill To</div>
        <div class="name">${escapeHtml(invoice.customer_name || '—')}</div>
        <div class="detail">        ${escapeHtml(invoice.customer_phone || '—')}${invoice.customer_email ? ` &nbsp;·&nbsp; ${escapeHtml(invoice.customer_email)}` : ''}
          ${invoice.customer_address ? `<br>${escapeHtml(invoice.customer_address)}` : ''}
          ${invoice.customer_gstin ? `<br><strong>GSTIN (B2B):</strong> ${escapeHtml(invoice.customer_gstin)}` : ''}
          <br><strong>Place of Supply:</strong> ${escapeHtml(invoice.place_of_supply || 'Not specified')}
        </div>
      </td>
      <td>
        <div class="label">Service</div>
        <div class="name">${escapeHtml(serviceName)}</div>
        <div class="detail"><b>Travellers:</b> ${escapeHtml(travelerCount)}${travelerNames.length ? `<br><b>Names:</b> ${escapeHtml(travelerNames.join(', '))}` : ''}
          ${invoice.service_details ? `<br>${escapeHtml(invoice.service_details)}` : ''}
        </div>
      </td>
    </tr></table>

    <table class="items" aria-label="Invoice breakdown" data-fit-section="Invoice breakdown">
      <thead><tr><th>Description</th><th class="r">Amount (INR)</th></tr></thead>
      <tbody>
        ${renderInvoiceDetails(items)}
        <tr class="summary-row"><td>VJC Standard Service Fee</td><td class="money">${formatAmount(amounts.standardServiceFeePaise)}</td></tr>
        ${amounts.discountPaise > 0 ? `<tr class="discount"><td>${escapeHtml(discountLabel)}</td><td class="money">− ${formatAmount(amounts.discountPaise)}</td></tr>` : ''}
        <tr class="summary-row"><td>Visa / Third-Party Charges</td><td class="money">${amounts.passThroughPaise > 0 ? formatAmount(amounts.passThroughPaise) : '—'}</td></tr>
        <tr class="summary-row net"><td>Net VJC Service Fee${inclusive ? ' (GST inclusive)' : ''}</td><td class="money">${formatAmount(amounts.netServiceFeePaise)}</td></tr>
        <tr class="summary-row"><td>Taxable Value</td><td class="money">${formatAmount(amounts.taxableValuePaise)}</td></tr>
        ${renderTaxRow(tax, amounts.taxPaise)}
      </tbody>
    </table>

    <div class="totals${dueDateCell ? ' has-due-date' : ''}" data-fit-section="Invoice totals"><table><tr>
      <td class="tc gt-cell"><div class="label">Grand Total</div><div class="amt gt-amt">${formatAmount(amounts.grandTotalPaise)}</div></td>
      <td class="tc"><div class="label">Amount Received</div><div class="amt green">${formatAmount(amounts.paidPaise)}</div></td>
      <td class="tc"><div class="label">Balance Due</div><div class="amt">${escapeHtml(balance)}</div></td>
      ${dueDateCell}
    </tr></table></div>

    <section class="amount-words" data-fit-section="Amount and payment history">
      <div class="words-line"><strong>Grand Total in words:</strong> <span class="wl">${escapeHtml(numberToWords(amounts.grandTotalPaise / 100))}</span></div>
      <div class="words-line"><strong>Amount received in words:</strong> <span class="wl">${escapeHtml(numberToWords(amounts.paidPaise / 100))}</span></div>
      <div class="payment-history"><strong>Payment History</strong>${renderPaymentDetails(invoice, amounts)}</div>
    </section>
    ${invoiceNoteHtml}

    <div class="terms-head">Notes / Terms &amp; Conditions</div>
    <section class="terms" data-fit-section="Notes and terms">
      <div>
        <h4><span class="num">01.</span> Payment, Cancellation &amp; Refund Policy</h4>
        ${policyHtml}
      </div>
      <div>
        <h4><span class="num">02.</span> Invoice Terms &amp; Conditions</h4>
        ${termsHtml}
      </div>
    </section>

    <footer class="footer" data-fit-section="Footer">
      <b>${companyName}</b><br>
      62/A, Sundari Reddy Bhavan, Ground Floor, Vengal Rao Nagar, S.R. Nagar, Hyderabad-500038, Telangana, India.
    </footer>
  </main>
</body>
</html>`;
};

module.exports = buildClientInvoiceHtml;
