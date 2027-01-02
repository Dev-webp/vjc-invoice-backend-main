const transporter = require('../config/email');
const pool = require('../config/db');
const buildClientInvoiceHtml = require('./invoiceTemplate');
const { parseSnapshot, taxBreakdown, invoiceAmounts } = require('../utils/invoiceTax');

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
  const rupees = Math.floor(paise / 100);
  const fraction = paise % 100;
  return `${words(rupees)} Rupees and ${words(fraction)} Paise Only`;
};

const formatAmount = (paise) => `INR ${(Number(paise || 0) / 100).toLocaleString('en-IN', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
})}`;

const formatInvoiceDate = (value) => {
  if (!value) return '—';
  const text = String(value);
  const date = new Date(/^\d{4}-\d{2}-\d{2}$/.test(text) ? `${text}T00:00:00` : text);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleDateString('en-GB').replace(/\//g, '-');
};

const escapeEmailHtml = (value) => String(value ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;');

const renderInvoicePayments = (invoice, amounts) => {
  let payments = Array.isArray(invoice.payment_entries) ? invoice.payment_entries : [];
  if (!payments.length && amounts.paidPaise > 0) {
    payments = [{
      amount: amounts.paidPaise / 100,
      payment_mode: invoice.payment_mode,
      reference: invoice.reference_no,
      paid_date: invoice.paid_date || invoice.invoice_date,
      refund_policy_acknowledged: invoice.refund_policy_acknowledged,
      refund_policy_acknowledged_at: invoice.refund_policy_acknowledged_at,
    }];
  }
  if (!payments.length) return '';

  const accepted = payments.some((payment) => payment.refund_policy_acknowledged === true);
  const acceptedAt = payments.find((payment) => payment.refund_policy_acknowledged === true)
    ?.refund_policy_acknowledged_at;
  return `
    <div style="margin-top:12px;">
      <div style="font-size:12px;font-weight:700;color:#222;margin-bottom:4px;">Payments Received</div>
      <table style="width:100%;border-collapse:collapse;font-size:11px;color:#333;">
        <tr style="background:#edf3f8;font-weight:700;">
          <td style="padding:4px 6px;">Payment Date</td>
          <td style="padding:4px 6px;">Payment Mode</td>
          <td style="padding:4px 6px;">Transaction Reference</td>
          <td style="padding:4px 6px;text-align:right;">Amount</td>
        </tr>
        ${payments.map((payment) => `
          <tr>
            <td style="padding:4px 6px;">${formatInvoiceDate(payment.paid_date)}</td>
            <td style="padding:4px 6px;">${payment.payment_mode || '—'}</td>
            <td style="padding:4px 6px;">${payment.reference || '—'}</td>
            <td style="padding:4px 6px;text-align:right;">INR ${Number(payment.amount || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</td>
          </tr>`).join('')}
      </table>
      ${accepted ? `<div style="font-size:10px;color:#555;margin-top:4px;">Refund policy acceptance confirmed by staff before payment${acceptedAt ? ` on ${formatInvoiceDate(acceptedAt)}` : ''}.</div>` : ''}
    </div>`;
};

const renderInvoiceTotals = (invoice, tax) => {
  const amounts = invoiceAmounts(invoice);
  const snapshot = parseSnapshot(invoice.price_snapshot);
  const inclusive = invoice.invoice_type === 'Including Tax'
    || snapshot?.price_mode === 'inclusive';
  const taxAmountTotal = tax.isIGST ? tax.igst : tax.cgst + tax.sgst;
  const discountLabel = invoice.discount_request_id || snapshot?.discount_request_id
    ? 'Approved Discount'
    : 'Discount';
  return `
    <div style="padding:12px 20px 0;">
      <table style="width:100%;border-collapse:collapse;font-size:11.5px;">
        <tr><td style="padding:3px 0;">Standard Service Fee</td><td style="padding:3px 0;text-align:right;">${formatAmount(amounts.standardServiceFeePaise)}</td></tr>
        ${amounts.discountPaise > 0 ? `<tr><td style="padding:3px 0;color:#b42318;">${discountLabel}</td><td style="padding:3px 0;text-align:right;color:#b42318;">− ${formatAmount(amounts.discountPaise)}</td></tr>` : ''}
        <tr><td style="padding:3px 0;font-weight:700;">Net Service Fee${inclusive ? ' (incl. GST)' : ''}</td><td style="padding:3px 0;text-align:right;font-weight:700;">${formatAmount(amounts.netServiceFeePaise)}</td></tr>
        ${amounts.passThroughPaise > 0 ? `<tr><td style="padding:3px 0;">Additional Service Charges (non-taxable)</td><td style="padding:3px 0;text-align:right;">${formatAmount(amounts.passThroughPaise)}</td></tr>` : ''}
        <tr><td style="padding:3px 0;">Taxable Value</td><td style="padding:3px 0;text-align:right;">${formatAmount(amounts.taxableValuePaise)}</td></tr>
        ${tax.isIGST
          ? `<tr><td style="padding:3px 0;">IGST (${tax.rate}%)</td><td style="padding:3px 0;text-align:right;">INR ${taxAmountTotal.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</td></tr>`
          : `<tr><td style="padding:3px 0;">CGST (${tax.halfRate}%)</td><td style="padding:3px 0;text-align:right;">INR ${tax.cgst.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</td></tr>
             <tr><td style="padding:3px 0;">SGST (${tax.halfRate}%)</td><td style="padding:3px 0;text-align:right;">INR ${tax.sgst.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</td></tr>`}
        <tr style="font-weight:800;border-top:1px solid #ddd;"><td style="padding:5px 0;">Grand Total</td><td style="padding:5px 0;text-align:right;">${formatAmount(amounts.grandTotalPaise)}</td></tr>
        ${amounts.paidPaise > 0 ? `<tr style="color:#167344;"><td style="padding:3px 0;">Payments Received</td><td style="padding:3px 0;text-align:right;">${formatAmount(amounts.paidPaise)}</td></tr>` : ''}
        <tr style="font-weight:700;color:${amounts.balancePaise === 0 ? '#167344' : '#b42318'};">
          <td style="padding:3px 0;">Outstanding Balance</td>
          <td style="padding:3px 0;text-align:right;">${amounts.balancePaise === 0 ? 'Fully Paid' : formatAmount(amounts.balancePaise)}</td>
        </tr>
        ${amounts.balancePaise > 0 ? `<tr><td style="padding:3px 0;">Due Date</td><td style="padding:3px 0;text-align:right;">${formatInvoiceDate(invoice.due_date)}</td></tr>` : ''}
      </table>
      <div style="text-align:right;font-size:10.5px;color:#555;margin-top:4px;">Grand Total in Words: <strong>${numberToWords(amounts.grandTotalPaise / 100)}</strong></div>
      ${amounts.paidPaise > 0 ? `<div style="text-align:right;font-size:10.5px;color:#167344;margin-top:2px;">Paid Amount in Words: <strong>${numberToWords(amounts.paidPaise / 100)}</strong></div>` : ''}
      ${renderInvoicePayments(invoice, amounts)}
    </div>`;
};

const paymentCancellationRefundPolicy = `
<section class="vjc-policy-card">
  <h2>Payment, Cancellation &amp; Refund Policy</h2>
  <ol class="vjc-policy-list">
    <li>All booking fees, advance payments and partial payments shall be adjusted against the agreed service charges.</li>
    <li>In the event of voluntary cancellation, change of mind, personal or financial circumstances, or unwillingness to continue the services, the client shall not be entitled to an automatic refund.</li>
    <li>VJC Overseas reserves the right to retain reasonable charges for services rendered, administrative work completed and documented non-recoverable third-party expenses.</li>
    <li>Any eligible refund shall be assessed in accordance with the applicable service-specific refund policy and applicable law. This policy does not restrict the client's statutory rights.</li>
  </ol>
</section>`;

const configuredInvoiceApiBaseUrl = String(process.env.INVOICE_API_PUBLIC_URL || '').trim();
const productionInvoiceAppUrl = String(
  process.env.INVOICE_APP_PUBLIC_URL || 'https://invoice.vjcoverseas.com'
).trim().replace(/\/+$/, '');
const isProductionDeployment = process.env.NODE_ENV === 'production'
  || process.env.VERCEL_ENV === 'production'
  || (process.env.VERCEL === '1' && !process.env.VERCEL_ENV);
const invoiceApiBaseUrl = (
  configuredInvoiceApiBaseUrl ||
  (isProductionDeployment ? `${productionInvoiceAppUrl}/api` : '')
).replace(/\/+$/, '');

const getInvoiceApprovalRecipient = () => (
  String(process.env.INVOICE_APPROVAL_EMAIL || 'vjcmani@gmail.com').trim().toLowerCase()
);

const emailService = {

  sendChairmanApprovalMail: async (invoice) => {
    const approvalActionsHtml = invoiceApiBaseUrl && invoice.chairman_token ? `
<div class="vjc-btn-wrap" style="margin-top:20px;text-align:center;">
  <a href="${invoiceApiBaseUrl}/invoices/preview-pdf/${invoice.chairman_token}" target="_blank" style="display:inline-block;background:#1976d2;color:#fff;
    padding:12px 0;text-decoration:none;border-radius:6px;font-size:15px;
    font-weight:700;width:92%;max-width:380px;margin:6px;">
    📄 VIEW FULL INVOICE PDF
  </a>
</div>
<div style="margin-top:10px;text-align:center;">
  <a href="${invoiceApiBaseUrl}/invoices/approve/${invoice.chairman_token}" style="display:inline-block;background:#2e7d32;color:#fff;
    padding:14px 0;text-decoration:none;border-radius:6px;font-size:16px;
    font-weight:700;width:45%;max-width:180px;margin:6px;">
    ✅ APPROVE
  </a>
  <a href="${invoiceApiBaseUrl}/invoices/reject/${invoice.chairman_token}" style="display:inline-block;background:#d32f2f;color:#fff;
    padding:14px 0;text-decoration:none;border-radius:6px;font-size:16px;
    font-weight:700;width:45%;max-width:180px;margin:6px;">
    ❌ REJECT
  </a>
</div>` : `
<div style="margin-top:20px;text-align:center;color:#555;">
  The invoice PDF is attached. Please approve or reject this invoice in the invoice portal.
</div>`;

    const html = `
<style>
  @media only screen and (max-width: 600px) {
    .vjc-stack-table, .vjc-stack-table tr, .vjc-stack-table td {
      display: block !important;
      width: 100% !important;
      box-sizing: border-box !important;
    }
    .vjc-btn-wrap a {
      display: block !important;
      width: 100% !important;
      box-sizing: border-box !important;
      margin: 8px 0 !important;
      text-align: center !important;
    }
  }
</style>
<div style="font-family:Arial,sans-serif;background:#f4f6f9;padding:20px;">
  <div style="max-width:900px;margin:auto;background:#fff;border-radius:8px;overflow:hidden;border:1px solid #ddd;">
 
    <div style="background:#0f9d94;color:#fff;padding:18px 25px;position:relative;">

  <img
    src="https://vjc-invoice-backend.vercel.app/vjc-overseas-logo.png"
    style="height:55px;display:block;"
  />

  <h2 style="margin:15px 0 5px;">
    Invoice Approval Request
  </h2>

  <div
    style="
      display:inline-block;
      background:#fff3cd;
      color:#856404;
      padding:6px 12px;
      border-radius:20px;
      font-size:13px;
      font-weight:bold;
    ">
    🟡 Pending Approval
  </div>

</div>

<div style="padding:20px 25px 0 25px;
font-size:15px;
color:#555;
line-height:24px;">

Dear Chairman,

<br><br>

A new invoice has been created and is awaiting your approval.

Please review the invoice details below before approving or rejecting it.

</div>

<div style="padding:25px;">
  <table style="width:100%;border-collapse:collapse;font-size:14px;">
    <tr style="background:#f8f9fa;">
      <td style="padding:10px 14px;font-weight:700;width:40%;color:#444;">Client Name</td>
      <td style="padding:10px 14px;">${invoice.customer_name}</td>
    </tr>
    <tr>
      <td style="padding:10px 14px;font-weight:700;color:#444;">Invoice Number</td>
      <td style="padding:10px 14px;">${invoice.invoice_number}</td>
    </tr>
    <tr style="background:#f8f9fa;">
      <td style="padding:10px 14px;font-weight:700;color:#444;">Sales Consultant</td>
      <td style="padding:10px 14px;">${invoice.sales_consultant || '—'}</td>
    </tr>
    ${invoice.customer_gstin ? `
    <tr style="background:#f8f9fa;">
      <td style="padding:10px 14px;font-weight:700;color:#444;">GSTIN</td>
      <td style="padding:10px 14px;">${invoice.customer_gstin}</td>
    </tr>` : ''}
    ${invoice.customer_address ? `
    <tr>
      <td style="padding:10px 14px;font-weight:700;color:#444;">Address</td>
      <td style="padding:10px 14px;">${invoice.customer_address}</td>
    </tr>` : ''}
       <tr style="background:#f8f9fa;">
      <td style="padding:10px 14px;font-weight:700;color:#444;">Subtotal</td>
      <td style="padding:10px 14px;">₹${Number(invoice.subtotal || 0).toLocaleString('en-IN')}</td>
    </tr>
       ${Number(invoice.discount || 0) > 0 ? `
    <tr>
      <td style="padding:10px 14px;font-weight:700;color:#d32f2f;">Discount (${((Number(invoice.discount || 0) / (Number(invoice.subtotal || 0) + Number(invoice.discount || 0))) * 100).toFixed(0)}%)</td>
      <td style="padding:10px 14px;color:#d32f2f;">- ₹${Number(invoice.discount || 0).toLocaleString('en-IN')}</td>
    </tr>` : ''}
    ${!invoice.is_discount_only ? `
    <tr>
      <td style="padding:10px 14px;font-weight:700;color:#444;">Paid Amount</td>
      <td style="padding:10px 14px;color:#2e7d32;font-weight:700;">₹${Number(invoice.paid_amount || 0).toLocaleString('en-IN')}</td>
    </tr>
    <tr style="background:#f8f9fa;">
      <td style="padding:10px 14px;font-weight:700;color:#444;">Tax %</td>
      <td style="padding:10px 14px;">${invoice.tax_percent || 0}%</td>
    </tr>
    <tr>
      <td style="padding:10px 14px;font-weight:700;color:#444;">Balance Amount</td>
      <td style="padding:10px 14px;color:#d32f2f;font-weight:700;">₹${Number(invoice.balance_amount || 0).toLocaleString('en-IN')}</td>
    </tr>
    <tr style="background:#f8f9fa;">
      <td style="padding:10px 14px;font-weight:700;color:#444;">Tax Amount</td>
      <td style="padding:10px 14px;">₹${Number(invoice.tax_amount || 0).toLocaleString('en-IN')}</td>
    </tr>
    <tr>
      <td style="padding:10px 14px;font-weight:700;color:#444;">Due Date</td>
      <td style="padding:10px 14px;">${invoice.due_date ? new Date(invoice.due_date).toLocaleDateString('en-GB',{day:'2-digit',month:'short',year:'numeric'}) : '-'}</td>
    </tr>` : ''}
 ${invoice.notes ? `
    <tr style="background:#f8f9fa;">
      <td style="padding:10px 14px;font-weight:700;color:#444;">Description</td>
      <td style="padding:10px 14px;">${invoice.notes}</td>
    </tr>` : ''}
    ${(Array.isArray(invoice.pax) && invoice.pax.length > 0) ? `
    <tr>
      <td style="padding:10px 14px;font-weight:700;color:#444;vertical-align:top;">Travelers</td>
      <td style="padding:10px 14px;">${invoice.pax.map(p => p.name).join(', ')}</td>
    </tr>` : ''}
  </table>
${invoice.screenshot_base64 ? `
<div style="margin-top:25px;">

<h3
style="
margin-bottom:10px;
color:#1976d2;
">

Payment Screenshot

</h3>

<img
src="${invoice.screenshot_base64}"
style="
width:100%;
border:1px solid #ddd;
border-radius:8px;
"
/>

</div>
` : ''}
${approvalActionsHtml}

          </div>

<hr style="margin-top:35px;border:none;border-top:1px solid #ddd;">

<div
style="
padding:18px;
text-align:center;
font-size:13px;
color:#666;
">

Regards,

<br><br>

<b>VJC Overseas</b>

</div>

    </div>
  </div>
</div>
    `;

    const approvalRecipient = getInvoiceApprovalRecipient();
    if (!approvalRecipient) {
      console.error('No invoice approval recipient configured; approval mail not sent for', invoice.invoice_number);
      return;
    }

    await transporter.sendMail({
      from: `"VJC Invoice" <${process.env.EMAIL_USER}>`,
      to: approvalRecipient,
          subject: invoice.is_discount_only
       ? `Discount Approval From ${invoice.sales_consultant || 'Consultant'} - ${invoice.invoice_number}`
       : `Invoice Approval Required - ${invoice.invoice_number}`,
      html,
          attachments: invoice.approvalPdfBuffer ? [{
            filename: `${invoice.invoice_number}.pdf`,
            content: Buffer.from(invoice.approvalPdfBuffer),
            contentType: 'application/pdf',
          }] : [],
    });
    console.log('✅ Chairman mail sent!');
  },

  sendClientInvoiceMail: async (invoice, pdfBuffer) => {
    if (!Buffer.isBuffer(pdfBuffer) || pdfBuffer.length === 0) {
      throw new Error('A generated invoice PDF is required to email the client');
    }

    const grandTotalNum = Number(invoice.grand_total || invoice.total_amount || 0);
    await transporter.invoice.sendMail({
      from: `"VJC Overseas" <${process.env.EMAIL_USER_INVOICE}>`,
      to: invoice.customer_email,
      subject: `Invoice ${invoice.invoice_number} - ?${grandTotalNum.toLocaleString('en-IN')}`,
      html: `<div style="font-family:Arial,Helvetica,sans-serif;color:#202b38;">
        <p>Dear ${escapeEmailHtml(invoice.customer_name || 'Customer')},</p>
        <p>Your invoice <strong>${escapeEmailHtml(invoice.invoice_number || '')}</strong> is attached as a PDF.</p>
        <p>Regards,<br><strong>VJC Overseas</strong></p>
      </div>`,
      attachments: [{
        filename: `Invoice-${String(invoice.invoice_number || 'invoice').replace(/[^\w.-]/g, '_')}.pdf`,
        content: pdfBuffer,
        contentType: 'application/pdf',
      }],
    });
    console.log('? Client mail sent!');
  },
  buildClientInvoiceHtml,

  // ─── NEW: Quote → Customer mail ───────────────────────────────
  sendQuoteToCustomerMail: async (quote) => {
    const totalAmount = Number(quote.total_amount || 0);

    const html = `
<style>
  @media only screen and (max-width: 600px) {
    .vjc-stack-table, .vjc-stack-table tr, .vjc-stack-table td {
      display: block !important;
      width: 100% !important;
      box-sizing: border-box !important;
      text-align: left !important;
    }
  }
</style>
<div style="font-family:Arial,Helvetica,sans-serif;background:#eef1f4;padding:20px;">
  <div style="max-width:600px;margin:auto;background:#fff;border:1px solid #e2e2e2;border-radius:8px;overflow:hidden;">

    <table style="width:100%;border-collapse:collapse;background:#1976d2;">
  <tr>
    <td style="vertical-align:middle;width:60%;padding:20px 0 20px 28px;">
  <div style="background:#fff;display:inline-block;padding:8px 12px;border-radius:4px;">
    <img src="https://vjc-invoice-backend-main.vercel.app/public/quote-logo.png"
      style="height:55px;display:block;" />
  </div>
</td>
    <td style="vertical-align:middle;width:40%;text-align:right;padding:20px 28px 20px 0;">
  <div style="font-size:19px;font-weight:800;color:#fff;letter-spacing:0.5px;">PROFORMA INVOICE</div>
  <div style="font-size:11.5px;color:#cfe3fb;margin-top:4px;">
    VJC Immigration And Visa Consultants Pvt. Ltd.,
  </div>
</td>
  </tr>
</table>

    <div style="padding:28px;">
      <div style="font-size:16px;color:#222;margin-bottom:4px;">
        Hi ${quote.customer_name || 'Customer'},
      </div>
      <div style="font-size:13.5px;color:#555;line-height:1.6;margin-bottom:20px;">
        Thank you for your interest in our services. Please find your quote details below.
      </div>

      <table class="vjc-stack-table" style="width:100%;border-collapse:collapse;font-size:13px;color:#333;margin-bottom:18px;">
        <tr>
          <td style="padding:8px 10px;font-weight:700;">Quote Number</td>
          <td style="padding:8px 10px;text-align:right;">${quote.quote_number || quote.quote_id || '-'}</td>
        </tr>
        <tr style="background:#f8f9fa;">
          <td style="padding:8px 10px;font-weight:700;">Quote Date</td>
          <td style="padding:8px 10px;text-align:right;">${quote.quote_date
  ? new Date(quote.quote_date).toLocaleDateString("en-GB").replace(/\//g, "-")
  : "-"
}</td>
        </tr>
       <tr>
  <td style="padding:8px 10px;font-weight:700;">Valid Until</td>
  <td style="padding:8px 10px;text-align:right;color:#d32f2f;font-weight:700;">
    ${quote.expiry_date
      ? new Date(quote.expiry_date).toLocaleDateString("en-GB").replace(/\//g, "-")
      : "-"
    }
  </td>
</tr>
        ${quote.salesperson ? `
        <tr style="background:#f8f9fa;">
          <td style="padding:8px 10px;font-weight:700;">Salesperson</td>
          <td style="padding:8px 10px;text-align:right;">${quote.salesperson}</td>
        </tr>` : ''}
      </table>

      ${(() => {
        const items = quote.line_items || [];
        if (!items.length) return '';

        let subTotal = 0, totalGST = 0;

        const rows = items.map((li) => {
          const qty      = Number(li.qty || 1);
          const rate     = Number(li.rate || 0);
          const discount = Number(li.discount || 0);
          const gstPct   = Number(li.gst || 0);

          const base    = qty * rate;
          const discAmt = base * (discount / 100);
          const taxable = base - discAmt;
          const gstAmt  = taxable * (gstPct / 100);
          const lineTotal = taxable + gstAmt;

          subTotal += taxable;
          totalGST += gstAmt;

          return `
            <tr>
              <td style="padding:8px 10px;border-bottom:1px solid #eee;">${li.description || '-'}</td>
              <td style="padding:8px 10px;border-bottom:1px solid #eee;text-align:center;">${qty}</td>
              <td style="padding:8px 10px;border-bottom:1px solid #eee;text-align:right;">₹${rate.toLocaleString('en-IN')}</td>
              <td style="padding:8px 10px;border-bottom:1px solid #eee;text-align:center;">${gstPct}%</td>
              <td style="padding:8px 10px;border-bottom:1px solid #eee;text-align:right;font-weight:600;">₹${lineTotal.toLocaleString('en-IN')}</td>
            </tr>`;
        }).join('');

        return `
        <div style="font-size:13px;font-weight:700;color:#222;margin-bottom:8px;">Service Details</div>
        <table style="width:100%;border-collapse:collapse;font-size:12.5px;color:#333;margin-bottom:16px;">
          <thead>
            <tr style="background:#f0f4f8;">
              <th style="padding:8px 10px;text-align:left;">Service</th>
              <th style="padding:8px 10px;text-align:center;">Qty</th>
              <th style="padding:8px 10px;text-align:right;">Rate</th>
              <th style="padding:8px 10px;text-align:center;">GST %</th>
              <th style="padding:8px 10px;text-align:right;">Amount</th>
            </tr>
          </thead>
          <tbody>
            ${rows}
          </tbody>
        </table>
        <table style="width:100%;border-collapse:collapse;font-size:12.5px;color:#333;margin-bottom:16px;">
          <tr>
            <td style="padding:3px 10px;">Sub Total</td>
            <td style="padding:3px 10px;text-align:right;">₹${subTotal.toLocaleString('en-IN')}</td>
          </tr>
          <tr>
            <td style="padding:3px 10px;">GST</td>
            <td style="padding:3px 10px;text-align:right;">₹${totalGST.toLocaleString('en-IN')}</td>
          </tr>
        </table>`;
      })()}

      <div style="background:#f0f7ff;border-radius:6px;padding:18px 20px;text-align:right;margin-bottom:20px;">
        <div style="font-size:12px;color:#555;">Total Quote Amount</div>
        <div style="font-size:24px;font-weight:800;color:#1565c0;">
          ₹${totalAmount.toLocaleString('en-IN')}
        </div>
      </div>

      ${quote.notes ? `
      <div style="font-size:12.5px;color:#555;line-height:1.6;border-top:1px solid #eee;padding-top:14px;">
        ${quote.notes}
      </div>` : ''}

      <div style="font-size:12.5px;color:#777;margin-top:22px;line-height:1.6;">
        Please reply to this email if you'd like to proceed or have any questions.
        We look forward to working with you.
      </div>
    </div>

    <div style="background:#111;color:#ddd;text-align:center;font-size:11px;padding:13px 18px;">
      VJC Immigration And Visa Consultants Pvt. Ltd., - Raheja Arcade, 16 &amp; 17, 5th Block,
      Koramangala, Bengaluru, Karnataka 560095
    </div>
  </div>
</div>
    `;

      await transporter.proforma.sendMail({
      from: `"VJC Overseas" <${process.env.EMAIL_USER_PROFORMA}>`,
      to: quote.customer_email,
      subject: `Quote ${quote.quote_number || quote.quote_id} from VJC Overseas - ₹${totalAmount.toLocaleString('en-IN')}`,
      html,
    });
    console.log('✅ Quote mail sent to customer!');
  },

  // ─── NEW: Payment → Customer reminder mail ───────────────────────
  sendPaymentReminderMail: async (payment, stage, note) => {
    const amountDue      = Number(payment.amount_due || 0);
    const amountReceived = Number(payment.amount_received || 0);
    const balance         = amountDue - amountReceived;

    const stageColor = stage === 'Overdue' ? '#d32f2f' : '#ed6c02';
    const stageLabel  = stage === 'Overdue' ? '⚠️ Payment Overdue' : `🔔 ${stage}`;

    const html = `
<style>
  @media only screen and (max-width: 600px) {
    .vjc-stack-table, .vjc-stack-table tr, .vjc-stack-table td {
      display: block !important;
      width: 100% !important;
      box-sizing: border-box !important;
      text-align: left !important;
    }
  }
</style>
<div style="font-family:Arial,Helvetica,sans-serif;background:#eef1f4;padding:20px;">
  <div style="max-width:600px;margin:auto;background:#fff;border:1px solid #e2e2e2;border-radius:8px;overflow:hidden;">

    <div style="background:${stageColor};padding:24px 28px;">
      <div style="font-size:20px;font-weight:800;color:#fff;">VJC OVERSEAS</div>
      <div style="font-size:11px;color:#fde8e8;letter-spacing:1px;margin-top:2px;">
        IMMIGRATION &amp; VISA CONSULTANTS
      </div>
    </div>

    <div style="padding:28px;">
      <div style="display:inline-block;background:${stageColor};color:#fff;font-size:11px;
        font-weight:700;letter-spacing:0.5px;padding:4px 10px;border-radius:3px;margin-bottom:14px;">
        ${stageLabel}
      </div>

      <div style="font-size:16px;color:#222;margin-bottom:4px;">
        Hi ${payment.customer_name || 'Customer'},
      </div>
      <div style="font-size:13.5px;color:#555;line-height:1.6;margin-bottom:20px;">
        This is a reminder that payment for the invoice below is still pending.
        Please make the payment at the earliest to avoid any service delays.
      </div>

      <table class="vjc-stack-table" style="width:100%;border-collapse:collapse;font-size:13px;color:#333;margin-bottom:18px;">
        <tr>
          <td style="padding:8px 10px;font-weight:700;">Payment Reference</td>
          <td style="padding:8px 10px;text-align:right;">${payment.payment_no || '-'}</td>
        </tr>
        <tr style="background:#f8f9fa;">
          <td style="padding:8px 10px;font-weight:700;">Invoice #</td>
          <td style="padding:8px 10px;text-align:right;">${payment.invoice_id || 'MANUAL'}</td>
        </tr>
        <tr>
          <td style="padding:8px 10px;font-weight:700;">Due Date</td>
          <td style="padding:8px 10px;text-align:right;color:#d32f2f;font-weight:700;">
 ${payment.due_date
  ? new Date(payment.due_date).toLocaleDateString("en-GB").replace(/\//g, "-")
  : "-"
}
          </td>
        </tr>
      </table>

      <table style="width:100%;border-collapse:collapse;font-size:12.5px;color:#333;margin-bottom:16px;">
  <tr>
    <td style="padding:3px 10px;">Amount Due</td>
    <td style="padding:3px 10px;text-align:right;">
      ₹${amountDue.toLocaleString('en-IN')}
    </td>
  </tr>
</table>
      <div style="background:#fff3f0;border-radius:6px;padding:18px 20px;text-align:right;margin-bottom:20px;">
        <div style="font-size:12px;color:#555;">Balance Due</div>
        <div style="font-size:24px;font-weight:800;color:${stageColor};">
          ₹${balance.toLocaleString('en-IN')}
        </div>
      </div>

      ${note ? `
      <div style="font-size:12.5px;color:#555;line-height:1.6;border-top:1px solid #eee;padding-top:14px;">
        ${note}
      </div>` : ''}

      <div style="font-size:12.5px;color:#777;margin-top:22px;line-height:1.6;">
        If you've already made this payment, please disregard this email or share the
        payment reference with us so we can update our records.
      </div>
    </div>

    <div style="background:#111;color:#ddd;text-align:center;font-size:11px;padding:13px 18px;">
      VJC Immigration And Visa Consultants Pvt. Ltd., - Raheja Arcade, 16 &amp; 17, 5th Block,
      Koramangala, Bengaluru, Karnataka 560095
    </div>
  </div>
</div>
    `;

        await transporter.payment.sendMail({
      from: `"VJC Overseas" <${process.env.EMAIL_USER_PAYMENT}>`,
      to: payment.email,
      subject: `${stageLabel} — Payment Due ₹${balance.toLocaleString('en-IN')} (${payment.payment_no || ''})`,
      html,
    });
    console.log('✅ Payment reminder mail sent to customer!');
  },
  // ─── NEW: Build Quote HTML (for PDF download, reused from mail template) ───
  buildQuoteHtml: (quote) => {
    const totalAmount = Number(quote.total_amount || 0);

    const html = `
<style>
  @media only screen and (max-width: 600px) {
    .vjc-stack-table, .vjc-stack-table tr, .vjc-stack-table td {
      display: block !important;
      width: 100% !important;
      box-sizing: border-box !important;
      text-align: left !important;
    }
  }
</style>
<div style="font-family:Arial,Helvetica,sans-serif;background:#eef1f4;padding:20px;">
  <div style="max-width:600px;margin:auto;background:#fff;border:1px solid #e2e2e2;border-radius:8px;overflow:hidden;">

    <table style="width:100%;border-collapse:collapse;background:#1976d2;">
  <tr>
    <td style="vertical-align:middle;width:60%;padding:20px 0 20px 28px;">
      <div style="background:#fff;display:inline-block;padding:8px 12px;border-radius:4px;">
        <img src="https://vjc-invoice-backend-main.vercel.app/public/quote-logo.png"
          style="height:55px;display:block;" />
      </div>
    </td>
    <td style="vertical-align:middle;width:40%;text-align:right;padding:20px 28px 20px 0;">
      <div style="font-size:19px;font-weight:800;color:#fff;letter-spacing:0.5px;">PROFORMA INVOICE</div>
      <div style="font-size:11.5px;color:#cfe3fb;margin-top:4px;">
        VJC Immigration And Visa Consultants Pvt. Ltd.,
      </div>
    </td>
  </tr>
</table>

    <div style="padding:28px;">
      <div style="font-size:16px;color:#222;margin-bottom:4px;">
        Hi ${quote.customer_name || 'Customer'},
      </div>
      <div style="font-size:13.5px;color:#555;line-height:1.6;margin-bottom:20px;">
        Thank you for your interest in our services. Please find your quote details below.
      </div>

      <table class="vjc-stack-table" style="width:100%;border-collapse:collapse;font-size:13px;color:#333;margin-bottom:18px;">
        <tr>
          <td style="padding:8px 10px;font-weight:700;">Quote Number</td>
          <td style="padding:8px 10px;text-align:right;">${quote.quote_number || quote.quote_id || '-'}</td>
        </tr>
        <tr style="background:#f8f9fa;">
          <td style="padding:8px 10px;font-weight:700;">Quote Date</td>
          <td style="padding:8px 10px;text-align:right;">${quote.quote_date
  ? new Date(quote.quote_date).toLocaleDateString("en-GB").replace(/\//g, "-")
  : "-"
}</td>
        </tr>
       <tr>
  <td style="padding:8px 10px;font-weight:700;">Valid Until</td>
  <td style="padding:8px 10px;text-align:right;color:#d32f2f;font-weight:700;">
    ${quote.expiry_date
      ? new Date(quote.expiry_date).toLocaleDateString("en-GB").replace(/\//g, "-")
      : "-"
    }
  </td>
</tr>
        ${quote.salesperson ? `
        <tr style="background:#f8f9fa;">
          <td style="padding:8px 10px;font-weight:700;">Salesperson</td>
          <td style="padding:8px 10px;text-align:right;">${quote.salesperson}</td>
        </tr>` : ''}
      </table>

      ${(() => {
        const items = quote.line_items || [];
        if (!items.length) return '';

        let subTotal = 0, totalGST = 0;

        const rows = items.map((li) => {
          const qty      = Number(li.qty || 1);
          const rate     = Number(li.rate || 0);
          const discount = Number(li.discount || 0);
          const gstPct   = Number(li.gst || 0);

          const base    = qty * rate;
          const discAmt = base * (discount / 100);
          const taxable = base - discAmt;
          const gstAmt  = taxable * (gstPct / 100);
          const lineTotal = taxable + gstAmt;

          subTotal += taxable;
          totalGST += gstAmt;

          return `
            <tr>
              <td style="padding:8px 10px;border-bottom:1px solid #eee;">${li.description || '-'}</td>
              <td style="padding:8px 10px;border-bottom:1px solid #eee;text-align:center;">${qty}</td>
              <td style="padding:8px 10px;border-bottom:1px solid #eee;text-align:right;">₹${rate.toLocaleString('en-IN')}</td>
              <td style="padding:8px 10px;border-bottom:1px solid #eee;text-align:center;">${gstPct}%</td>
              <td style="padding:8px 10px;border-bottom:1px solid #eee;text-align:right;font-weight:600;">₹${lineTotal.toLocaleString('en-IN')}</td>
            </tr>`;
        }).join('');

        return `
        <div style="font-size:13px;font-weight:700;color:#222;margin-bottom:8px;">Service Details</div>
        <table style="width:100%;border-collapse:collapse;font-size:12.5px;color:#333;margin-bottom:16px;">
          <thead>
            <tr style="background:#f0f4f8;">
              <th style="padding:8px 10px;text-align:left;">Service</th>
              <th style="padding:8px 10px;text-align:center;">Qty</th>
              <th style="padding:8px 10px;text-align:right;">Rate</th>
              <th style="padding:8px 10px;text-align:center;">GST %</th>
              <th style="padding:8px 10px;text-align:right;">Amount</th>
            </tr>
          </thead>
          <tbody>
            ${rows}
          </tbody>
        </table>
        <table style="width:100%;border-collapse:collapse;font-size:12.5px;color:#333;margin-bottom:16px;">
          <tr>
            <td style="padding:3px 10px;">Sub Total</td>
            <td style="padding:3px 10px;text-align:right;">₹${subTotal.toLocaleString('en-IN')}</td>
          </tr>
          <tr>
            <td style="padding:3px 10px;">GST</td>
            <td style="padding:3px 10px;text-align:right;">₹${totalGST.toLocaleString('en-IN')}</td>
          </tr>
        </table>`;
      })()}

      <div style="background:#f0f7ff;border-radius:6px;padding:18px 20px;text-align:right;margin-bottom:20px;">
        <div style="font-size:12px;color:#555;">Total Quote Amount</div>
        <div style="font-size:24px;font-weight:800;color:#1565c0;">
          ₹${totalAmount.toLocaleString('en-IN')}
        </div>
      </div>

      ${quote.notes ? `
      <div style="font-size:12.5px;color:#555;line-height:1.6;border-top:1px solid #eee;padding-top:14px;">
        ${quote.notes}
      </div>` : ''}

      <div style="font-size:12.5px;color:#777;margin-top:22px;line-height:1.6;">
        Please reply to this email if you'd like to proceed or have any questions.
        We look forward to working with you.
      </div>
    </div>

    <div style="background:#111;color:#ddd;text-align:center;font-size:11px;padding:13px 18px;">
      VJC Immigration And Visa Consultants Pvt. Ltd., - Raheja Arcade, 16 &amp; 17, 5th Block,
      Koramangala, Bengaluru, Karnataka 560095
    </div>
  </div>
</div>
    `;

    return html;
  },

  // NEW — Agreement PDF mail (Client + Director; Manager intentionally skipped for now)
  sendAgreementSigningLink: async (data) => {
    if (!data.customer_email || !data.sign_link) throw new Error('Customer email and signing link are required');
    const name = escapeEmailHtml(data.customer_name || 'Customer');
    await transporter.agreement.sendMail({
      from: `"VJC Overseas" <${process.env.EMAIL_USER_AGREEMENT}>`,
      to: data.customer_email,
      subject: `Please review and sign Agreement ${data.agreement_number}`,
      html: `<div style="font-family:Arial,sans-serif;max-width:600px;margin:auto;padding:24px;color:#202b38">
        <h2 style="color:#173b60">Your VJC Overseas service agreement</h2>
        <p>Dear ${name},</p>
        <p>Your agreement <strong>${escapeEmailHtml(data.agreement_number)}</strong> is ready for review.</p>
        <p>Open the secure link below. We will send a one-time verification code to your registered email before you can sign.</p>
        <p style="text-align:center;margin:24px 0"><a href="${escapeEmailHtml(data.sign_link)}" style="display:inline-block;padding:12px 20px;background:#173b60;color:#fff;text-decoration:none;border-radius:6px;font-weight:700">Review agreement</a></p>
        <p style="font-size:12px;color:#64748b">If you did not expect this agreement, contact VJC Overseas before signing.</p>
      </div>`,
    });
  },

  sendAgreementOtp: async ({ customerEmail, customerName, agreementNo, otp, expiresMinutes }) => {
    if (!customerEmail || !/^\d{6}$/.test(String(otp || ''))) throw new Error('A registered email and valid verification code are required');
    await transporter.agreement.sendMail({
      from: `"VJC Overseas" <${process.env.EMAIL_USER_AGREEMENT}>`,
      to: customerEmail,
      subject: `Email verification code for Agreement ${agreementNo}`,
      html: `<div style="font-family:Arial,sans-serif;max-width:600px;margin:auto;padding:24px;color:#202b38">
        <h2 style="color:#173b60">Verify your email to sign</h2>
        <p>Dear ${escapeEmailHtml(customerName || 'Customer')},</p>
        <p>Enter this one-time code on the agreement page:</p>
        <p style="font-size:28px;font-weight:800;letter-spacing:6px;color:#173b60">${otp}</p>
        <p>This code expires in ${Number(expiresMinutes)} minutes. VJC staff will never ask you to share it.</p>
        <p style="font-size:12px;color:#64748b">Agreement ${escapeEmailHtml(agreementNo)} · If you did not request this code, ignore this email.</p>
      </div>`,
    });
  },

  sendSignedAgreementCopy: async (data, pdfBuffer) => {
    if (!data.customer_email || !Buffer.isBuffer(pdfBuffer) || !pdfBuffer.length) {
      throw new Error('Customer email and signed agreement PDF are required');
    }
    await transporter.agreement.sendMail({
      from: `"VJC Overseas" <${process.env.EMAIL_USER_AGREEMENT}>`,
      to: data.customer_email,
      subject: `Signed agreement ${data.agreement_number} — VJC Overseas`,
      html: `<div style="font-family:Arial,sans-serif;max-width:600px;margin:auto;padding:24px;color:#202b38">
        <h2 style="color:#173b60">Your signed agreement</h2>
        <p>Dear ${escapeEmailHtml(data.customer_name || 'Customer')},</p>
        <p>Attached is the signed copy of agreement <strong>${escapeEmailHtml(data.agreement_number)}</strong>. This document is locked after signing.</p>
        <p>Regards,<br><strong>VJC Overseas</strong></p>
      </div>`,
      attachments: [{
        filename: `${String(data.agreement_number || 'agreement').replace(/[^\w.-]/g, '_')}-signed.pdf`,
        content: pdfBuffer,
        contentType: 'application/pdf',
      }],
    });
  },

  sendAgreementMail: async (data, pdfBuffer) => {
    const recipients = [data.customer_email, process.env.DIRECTOR_EMAIL].filter(Boolean);
    if (recipients.length === 0) {
      console.log('⚠️ Agreement mail skipped — no recipient email found');
      return;
    }

    const html = `
<style>
  @media only screen and (max-width: 600px) {
    .vjc-agreement-table, .vjc-agreement-table tr, .vjc-agreement-table td {
      display: block !important;
      width: 100% !important;
      box-sizing: border-box !important;
      text-align: left !important;
    }
    .vjc-agreement-wrap { padding: 16px !important; }
  }
</style>
<div style="font-family:Arial,sans-serif;background:#f4f6f9;padding:20px;">
  <div class="vjc-agreement-wrap" style="max-width:600px;margin:auto;background:#fff;border-radius:8px;border:1px solid #ddd;padding:24px;color:#333;">
    <h2 style="color:#0f9d94;margin-top:0;">Service Agreement — VJC Overseas</h2>
    <p>Dear ${data.customer_name || 'Customer'},</p>
    <p>Please find attached your Service Agreement with VJC Overseas.</p>
    <table class="vjc-agreement-table" style="width:100%;font-size:14px;margin-top:10px;border-collapse:collapse;">
      <tr><td style="padding:6px 10px 6px 0;font-weight:700;">Total Amount</td><td style="padding:6px 0;">₹${Number(data.total_amount || 0).toLocaleString('en-IN')}</td></tr>
      <tr><td style="padding:6px 10px 6px 0;font-weight:700;color:#2e7d32;">Paid Amount</td><td style="padding:6px 0;color:#2e7d32;">₹${Number(data.paid_amount || 0).toLocaleString('en-IN')}</td></tr>
<tr><td style="padding:6px 10px 6px 0;font-weight:700;color:#d32f2f;">Balance Amount</td><td style="padding:6px 0;color:#d32f2f;">₹${Number(data.balance_amount || 0).toLocaleString('en-IN')}</td></tr>
    </table>
    ${data.sign_link ? `
    <div style="text-align:center;margin:20px 0 6px;">
      <a href="${data.sign_link}" style="background:#0f9d94;color:#fff;text-decoration:none;padding:12px 26px;border-radius:6px;display:inline-block;font-weight:bold;">
        Review &amp; Sign Agreement
      </a>
    </div>
    <p style="color:#888;font-size:12px;text-align:center;">Please review and digitally sign this agreement at your earliest convenience.</p>
    ` : ''}
    <p style="margin-top:20px;color:#666;">Regards,<br/><strong>VJC Overseas</strong></p>
  </div>
</div>
    `;

        await transporter.agreement.sendMail({
      from: `"VJC Overseas" <${process.env.EMAIL_USER_AGREEMENT}>`,
      to: recipients.join(','),
      subject: `Service Agreement - ${data.customer_name || ''} (${data.agreement_number || ''})`,
      html,
      attachments: [
        {
          filename: `Agreement-${data.agreement_number || 'VJC'}.pdf`,
          content: pdfBuffer,
        },
      ],
    });
    console.log('✅ Agreement mail sent to client + director!');
  },
};

module.exports = emailService;