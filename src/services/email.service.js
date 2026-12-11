const transporter = require('../config/email');
const pool = require('../config/db');
const { taxBreakdown, visibleLines } = require('../utils/invoiceTax');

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
  String(process.env.INVOICE_APPROVAL_EMAIL || 'srikanthjangeti29@gmail.com').trim().toLowerCase()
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

  sendClientInvoiceMail: async (invoice) => {
    // ── tax split from the stored breakdown (same source as the PDF) ───────
    const tax = taxBreakdown(invoice);
    const isIGST = tax.isIGST;
    const taxAmountTotal = isIGST ? tax.igst : tax.cgst + tax.sgst;
    const halfTaxPercent = tax.halfRate;
    const cgstAmount = tax.cgst;
    const sgstAmount = tax.sgst;

    const grandTotalNum = Number(invoice.grand_total || invoice.total_amount || 0);
    const subtotalNum = Number(invoice.subtotal || 0);
    const invoiceAmountNum = Number(
      invoice.invoice_amount ?? (subtotalNum - taxAmountTotal)
    );

    // Amount in words (simple Indian numbering, integer rupees only)
    const numberToWords = (num) => {
      const a = [
        '', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten',
        'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen',
        'Eighteen', 'Nineteen',
      ];
      const b = [
        '', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety',
      ];
      const inWords = (n) => {
        if (n < 20) return a[n];
        if (n < 100) return b[Math.floor(n / 10)] + (n % 10 ? ' ' + a[n % 10] : '');
        if (n < 1000)
          return a[Math.floor(n / 100)] + ' Hundred' + (n % 100 ? ' ' + inWords(n % 100) : '');
        if (n < 100000)
          return inWords(Math.floor(n / 1000)) + ' Thousand' + (n % 1000 ? ' ' + inWords(n % 1000) : '');
        if (n < 10000000)
          return inWords(Math.floor(n / 100000)) + ' Lakh' + (n % 100000 ? ' ' + inWords(n % 100000) : '');
        return inWords(Math.floor(n / 10000000)) + ' Crore' + (n % 10000000 ? ' ' + inWords(n % 10000000) : '');
      };
      const intPart = Math.round(num);
      if (intPart === 0) return 'Zero';
      return inWords(intPart);
    };

    const grandTotalWords = `${numberToWords(grandTotalNum)} Only`;
    const currency = invoice.currency || 'INR';

  const html = `
<head>
<style>
  @media only screen and (max-width: 600px) {
    .vjc-stack-table, .vjc-stack-table tr, .vjc-stack-table td {
      display: block !important;
      width: 100% !important;
      box-sizing: border-box !important;
      text-align: left !important;
    }
    .vjc-logo {
      height: 75px !important;
    }
    .vjc-label {
      white-space: normal !important;
    }
    .vjc-outer-pad {
      padding-left: 14px !important;
      padding-right: 14px !important;
    }
  }
  @media only screen and (min-width: 601px) and (max-width: 820px) {
    .vjc-logo {
      height: 80px !important;
    }
  }
</style>
</head>
<body>
<div style="font-family:Arial,Helvetica,sans-serif;background:#eef1f4;padding:20px;">
  <div class="vjc-outer-pad" style="max-width:760px;margin:auto;background:#fff;border:1px solid #e2e2e2;border-radius:4px;overflow:hidden;">

    <div style="height:5px;background:#1976d2;"></div>

    <!-- Header -->
    <table class="vjc-stack-table" style="width:100%;border-collapse:collapse;padding:0;">
      <tr>
<td style="vertical-align:top;width:30%;padding:22px 0 0 28px;">
  <img
src="https://vjc-invoice-backend.vercel.app/vjc-overseas-logo.png"
    alt="VJC Overseas"
    class="vjc-logo"
    style="height:90px;display:block;margin:0;padding:0;"
  />
</td>
        <td style="vertical-align:top;width:70%;text-align:right;padding:22px 28px 0 0;">
          <div style="font-size:24px;font-weight:800;color:#111;letter-spacing:0.5px;">INVOICE</div>
          <div style="font-size:12.5px;font-weight:700;color:#222;margin-top:5px;">
            VJC Immigration And Visa Consultants Pvt. Ltd.,
          </div>
          <div style="font-size:11.5px;color:#555;margin-top:3px;line-height:1.5;">
            GST No: ${invoice.company_gstin || '36AAFCV2627Q1ZR'}<br/>
            Company Number: ${invoice.company_phone || '+919160449000'}<br/>
            Email: ${invoice.company_email || 'info@vjcoverseas.com'}
          </div>
        </td>
      </tr>
    </table>

    <div style="padding:0 28px;">
      <hr style="border:none;border-top:1px solid #e6e6e6;margin:4px 0 12px 0;" />
    </div>
    <!-- Bill To / Invoice meta -->
    <table class="vjc-stack-table" style="width:100%;border-collapse:collapse;padding:0 28px;">
      <tr>
        <td style="vertical-align:top;width:55%;padding:0 0 0 28px;">
          <div style="font-size:13px;font-weight:700;color:#222;margin-bottom:7px;">Bill To</div>
          <table style="font-size:12px;color:#333;border-collapse:collapse;">
<tr><td class="vjc-label" style="font-weight:700;padding:2px 6px 2px 0;white-space:nowrap;">Name :</td><td style="padding:2px 0;">${invoice.customer_name || '-'}</td></tr>           <tr><td class="vjc-label" style="font-weight:700;padding:2px 6px 2px 0;white-space:nowrap;">Email :</td><td style="padding:2px 0;">${invoice.customer_email || '-'}</td></tr>
            <tr><td class="vjc-label" style="font-weight:700;padding:2px 6px 2px 0;white-space:nowrap;">Mobile :</td><td style="padding:2px 0;">${invoice.customer_phone || '-'}</td></tr>
<tr><td class="vjc-label" style="font-weight:700;padding:2px 6px 2px 0;white-space:nowrap;vertical-align:top;">Address :</td><td style="padding:2px 0;">${invoice.customer_address || '-'}</td></tr>
${invoice.customer_gstin ? `<tr><td class="vjc-label" style="font-weight:700;padding:2px 6px 2px 0;white-space:nowrap;">GSTIN :</td><td style="padding:2px 0;">${invoice.customer_gstin}</td></tr>` : ''}
          </table>
        </td>
        <td style="vertical-align:top;width:45%;padding:0 28px 0 0;">
          <table class="vjc-stack-table" style="font-size:12px;color:#333;border-collapse:collapse;margin-left:auto;">
            <tr><td class="vjc-label" style="font-weight:700;padding:2px 6px 2px 0;white-space:nowrap;">Client ID :</td><td style="padding:2px 0;text-align:right;">${invoice.customer_id || '-'}</td></tr>
            <tr><td class="vjc-label" style="font-weight:700;padding:2px 6px 2px 0;white-space:nowrap;">Service Type :</td><td style="padding:2px 0;text-align:right;">${invoice.service_type || '-'}</td></tr>
                       <tr><td class="vjc-label" style="font-weight:700;padding:2px 6px 2px 0;white-space:nowrap;">Invoice Number :</td><td style="padding:2px 0;text-align:right;">${invoice.invoice_number || '-'}</td></tr>
<tr><td class="vjc-label" style="font-weight:700;padding:2px 6px 2px 0;white-space:nowrap;">Invoice Date :</td><td style="padding:2px 0;text-align:right;">${invoice.invoice_date ? new Date(invoice.invoice_date).toLocaleDateString("en-GB").replace(/\//g, "-") : "-"}</td></tr>
          </table>
        </td>
      </tr>
    </table>

    ${(invoice.pax && invoice.pax.length > 0) ? `
    <div style="padding:16px 28px 0 28px;">
      <div style="font-size:13px;font-weight:700;color:#222;margin-bottom:6px;">Travelers</div>
      <table style="width:100%;border-collapse:collapse;font-size:12px;color:#333;">
        ${invoice.pax.map((p, i) => `
        <tr style="${i % 2 === 0 ? 'background:#f8f9fa;' : ''}">
          <td style="padding:5px 10px;">${i + 1}. ${p.name || '-'}</td>
        </tr>`).join('')}
      </table>
    </div>` : ''}

    ${(() => {
      let items = [];
      try { items = typeof invoice.items === 'string' ? JSON.parse(invoice.items) : (invoice.items || []); } catch (e) { items = []; }
      if (!items.length || (items.length < 2 && !items.some((item) => item?.applicant_type))) return '';

      const taxableItems = items.filter((it) => it.taxable !== false);       // old items (no `taxable` field) → treated as taxable, unchanged
      const passThroughItems = items.filter((it) => it.taxable === false);

      const renderRows = (arr) => arr.map((it, i) => `
        <tr style="${i % 2 === 0 ? 'background:#f8f9fa;' : ''}">
          <td style="padding:5px 10px;">${it.description || '-'}</td>
          <td style="padding:5px 10px;">${it.applicant_type || '-'}</td>
          <td style="padding:5px 10px;text-align:right;">${it.quantity || '-'}</td>
          <td style="padding:5px 10px;text-align:right;">${it.unit_price == null ? '-' : `₹${Number(it.unit_price).toLocaleString('en-IN', { minimumFractionDigits: 2 })}`}</td>
          <td style="padding:5px 10px;text-align:right;">₹${Number(it.amount || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</td>
        </tr>`).join('');
      const renderTable = (rows) => `
        <tr style="background:#edf3f8;font-weight:700;">
          <td style="padding:6px 10px;">Service</td>
          <td style="padding:6px 10px;">Applicant Type</td>
          <td style="padding:6px 10px;text-align:right;">Qty</td>
          <td style="padding:6px 10px;text-align:right;">Unit Fee</td>
          <td style="padding:6px 10px;text-align:right;">Amount</td>
        </tr>${renderRows(rows)}`;

      return `
    ${taxableItems.length > 0 ? `
    <div style="padding:16px 28px 0 28px;">
      <div style="font-size:13px;font-weight:700;color:#222;margin-bottom:6px;">Professional / Service Charges</div>
      <table style="width:100%;border-collapse:collapse;font-size:12px;color:#333;">
        ${renderTable(taxableItems)}
      </table>
    </div>` : ''}
    ${passThroughItems.length > 0 ? `
    <div style="padding:16px 28px 0 28px;">
      <div style="font-size:13px;font-weight:700;color:#222;margin-bottom:6px;">Reimbursement of Expenses (At Actuals)</div>
      <table style="width:100%;border-collapse:collapse;font-size:12px;color:#333;">
        ${renderTable(passThroughItems)}
      </table>
    </div>` : ''}`;
    })()}

   <!-- Totals -->
    <div style="padding:22px 28px 0 28px;">
      <table style="width:100%;border-collapse:collapse;font-size:12.5px;">
<tr>
  <td style="padding:4px 0;color:#333;font-weight:600;">Sub Total :</td>
  <td style="padding:4px 0;text-align:right;font-weight:700;color:#222;">
    INR ${subtotalNum.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
  </td>
</tr>
${Number(invoice.discount || 0) > 0 ? `
<tr>
  <td style="padding:4px 0;color:#d32f2f;font-weight:600;">Discount (${((Number(invoice.discount || 0) / (subtotalNum + Number(invoice.discount || 0))) * 100).toFixed(0)}%) :</td>
  <td style="padding:4px 0;text-align:right;font-weight:700;color:#d32f2f;">
    - INR ${Number(invoice.discount).toLocaleString('en-IN', { minimumFractionDigits: 2 })}
  </td>
</tr>
` : ''}

${!(invoice.pax && invoice.pax.length > 0) ? `
<tr>
  <td style="padding:4px 0;color:#333;font-weight:600;">Invoice Amount :</td>
  <td style="padding:4px 0;text-align:right;font-weight:700;color:#222;">
    INR ${invoiceAmountNum.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
  </td>
</tr>
` : ''}
${isIGST ? `
<tr>
  <td style="padding:4px 0;color:#333;font-weight:600;">IGST (${tax.rate}%) :</td>
  <td style="padding:4px 0;text-align:right;font-weight:700;color:#222;">
    INR ${taxAmountTotal.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
  </td>
</tr>
` : `
<tr>
  <td style="padding:4px 0;color:#333;font-weight:600;">CGST (${halfTaxPercent}%) :</td>
  <td style="padding:4px 0;text-align:right;font-weight:700;color:#222;">
    INR ${cgstAmount.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
  </td>
</tr>

<tr>
  <td style="padding:4px 0;color:#333;font-weight:600;">SGST (${halfTaxPercent}%) :</td>
  <td style="padding:4px 0;text-align:right;font-weight:700;color:#222;">
    INR ${sgstAmount.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
  </td>
</tr>
`}
        ${Number(invoice.paid_amount || 0) > 0 ? `
        <tr style="background:#f0fdf4;">
          <td style="padding:4px 0 4px 6px;color:#16a34a;font-weight:700;">Paid Amount:</td>
          <td style="padding:4px 6px 4px 0;text-align:right;font-weight:700;color:#16a34a;">
 INR ${Number(invoice.paid_amount).toLocaleString('en-IN', { minimumFractionDigits: 2 })}
          </td>
        </tr>
        <tr style="background:#fff3f0;">
          <td style="padding:4px 0 10px 6px;color:#d32f2f;font-weight:700;">Balance Amount:</td>
          <td style="padding:4px 6px 10px 0;text-align:right;font-weight:700;color:#d32f2f;">
INR ${Number(invoice.balance_amount).toLocaleString('en-IN', { minimumFractionDigits: 2 })}          </td>
        </tr>
        <tr style="background:#fff8e1;">
          <td style="padding:4px 0 10px 6px;color:#856404;font-weight:700;">Due Date:</td>
          <td style="padding:4px 6px 10px 0;text-align:right;font-weight:700;color:#856404;">
${invoice.due_date ? new Date(invoice.due_date).toLocaleDateString("en-GB").replace(/\//g, "-") : "-"}          </td>
        </tr>` : ''}
      </table>
      <hr style="border:none;border-top:1px solid #e6e6e6;margin:0 0 8px 0;" />
      <table style="width:100%;border-collapse:collapse;">
        <tr>
          <td style="padding:2px 0;font-size:14px;font-weight:800;color:#111;">Grand Total :</td>
          <td style="padding:2px 0;text-align:right;font-size:14px;font-weight:800;color:#1565c0;">
 INR ${grandTotalNum.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
          </td>
        </tr>
      </table>
      <div style="text-align:right;font-size:11.5px;color:#555;margin-top:3px;">
        Grand Total in Word : <strong>${grandTotalWords}</strong>
      </div>
      ${Number(invoice.paid_amount || 0) > 0 ? `
      <div style="margin-top:6px;text-align:right;font-size:11.5px;color:#16a34a;font-weight:700;">
        Paid Amount in Word : <strong>${numberToWords(Number(invoice.paid_amount))} Only</strong>
      </div>` : ''}
    </div>

    <!-- Description -->
    ${invoice.notes ? `
    <div style="padding:16px 28px 0 28px;">
      <div style="font-size:13px;font-weight:700;color:#222;margin-bottom:5px;">Description</div>
      <div style="font-size:12px;color:#555;background:#f8f9fa;padding:10px 14px;border-radius:4px;line-height:1.6;">
        ${invoice.notes}
      </div>
    </div>` : ''}
    <!-- Terms -->
    <div style="padding:20px 28px 24px 28px;">
      <div style="font-size:13px;font-weight:700;color:#222;margin-bottom:5px;">Notes / Terms &amp; Conditions</div>
      <div style="font-size:11px;color:#555;line-height:1.6;">
        <strong>Invoice Terms &amp; Conditions</strong><br/>
        <strong>Mode of Payment</strong><br/>
        Payments can be made via bank transfer, UPI, cheque, or any other method as communicated.
        All charges related to international transfers (if applicable) must be borne by the client.<br/>
        <strong>Service Delivery</strong><br/>
        Services will be rendered as per the agreed scope. VJC Overseas is not responsible for delays
        or failures due to incomplete documentation or non-cooperation by the client.<br/>
        <strong>Third-Party Charges</strong><br/>
        Any government, embassy, university, or third-party fees are not included in this invoice
        unless specifically mentioned. The client is solely responsible for paying these charges.<br/>
        <strong>Changes and Cancellations</strong><br/>
        Any changes in service scope requested after payment may result in additional charges.
        Cancellations must be made in writing and are subject to VJC Overseas' cancellation policy.<br/>
        <strong>Limitation of Liability</strong><br/>
        VJC Overseas will not be liable for any losses arising from visa rejection, university admission
        denial, or any outcome beyond our direct control.
      </div>
    </div>

    <div style="background:#111;color:#ddd;text-align:center;font-size:11px;padding:13px 18px;">
      VJC Immigration And Visa Consultants Pvt. Ltd., - 62/A, Sundari Reddy Bhavan, Ground Floor, Vengalrao Nagar,
      S.R.Nagar, Hyderabad-500038, Telangana, India.
    </div>
  </div>
</div>
</body>
    `;

        await transporter.invoice.sendMail({
      from: `"VJC Overseas" <${process.env.EMAIL_USER_INVOICE}>`,
      to: invoice.customer_email,
      subject: `Invoice ${invoice.invoice_number} - ₹${grandTotalNum.toLocaleString('en-IN')}`,
      html,
    });
    console.log('✅ Client mail sent!');
  },
  buildClientInvoiceHtml: (invoice) => {
    // Tax rows come from the stored breakdown (spec section 04): exact paise,
    // residual paisa goes to SGST/IGST, rate shown exactly (e.g. 2.5%, not 3%).
    const tax = taxBreakdown(invoice);
    const isIGST = tax.isIGST;
    const taxAmountTotal = isIGST ? tax.igst : tax.cgst + tax.sgst;
    const halfTaxPercent = tax.halfRate;
    const cgstAmount = tax.cgst;
    const sgstAmount = tax.sgst;

    const grandTotalNum = Number(invoice.grand_total || invoice.total_amount || 0);
    const subtotalNum = Number(invoice.subtotal || 0);
    const invoiceAmountNum = Number(
      invoice.invoice_amount ?? (subtotalNum - taxAmountTotal)
    );

    const numberToWords = (num) => {
      const a = [
        '', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten',
        'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen',
        'Eighteen', 'Nineteen',
      ];
      const b = [
        '', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety',
      ];
      const inWords = (n) => {
        if (n < 20) return a[n];
        if (n < 100) return b[Math.floor(n / 10)] + (n % 10 ? ' ' + a[n % 10] : '');
        if (n < 1000)
          return a[Math.floor(n / 100)] + ' Hundred' + (n % 100 ? ' ' + inWords(n % 100) : '');
        if (n < 100000)
          return inWords(Math.floor(n / 1000)) + ' Thousand' + (n % 1000 ? ' ' + inWords(n % 1000) : '');
        if (n < 10000000)
          return inWords(Math.floor(n / 100000)) + ' Lakh' + (n % 100000 ? ' ' + inWords(n % 100000) : '');
        return inWords(Math.floor(n / 10000000)) + ' Crore' + (n % 10000000 ? ' ' + inWords(n % 10000000) : '');
      };
      const intPart = Math.round(num);
      if (intPart === 0) return 'Zero';
      return inWords(intPart);
    };

    const grandTotalWords = `${numberToWords(grandTotalNum)} Only`;

    const html = `
<head>
<style>
  @media only screen and (max-width: 600px) {
    .vjc-stack-table, .vjc-stack-table tr, .vjc-stack-table td {
      display: block !important;
      width: 100% !important;
      box-sizing: border-box !important;
      text-align: left !important;
    }
    .vjc-logo {
      height: 75px !important;
    }
    .vjc-label {
      white-space: normal !important;
    }
    .vjc-outer-pad {
      padding-left: 14px !important;
      padding-right: 14px !important;
    }
  }
  @media only screen and (min-width: 601px) and (max-width: 820px) {
    .vjc-logo {
      height: 80px !important;
    }
  }
</style>
</head>
<body>
<div style="font-family:Arial,Helvetica,sans-serif;background:#eef1f4;padding:20px;">
  <div class="vjc-outer-pad" style="max-width:760px;margin:auto;background:#fff;border:1px solid #e2e2e2;border-radius:4px;overflow:hidden;">

    <div style="height:5px;background:#1976d2;"></div>

    <table class="vjc-stack-table" style="width:100%;border-collapse:collapse;padding:0;">
      <tr>
<td style="vertical-align:top;width:30%;padding:22px 0 0 28px;">
  <img
src="https://vjc-invoice-backend.vercel.app/vjc-overseas-logo.png"
    alt="VJC Overseas"
    class="vjc-logo"
    style="height:90px;display:block;margin:0;padding:0;"
  />
</td>
        <td style="vertical-align:top;width:70%;text-align:right;padding:22px 28px 0 0;">
          <div style="font-size:24px;font-weight:800;color:#111;letter-spacing:0.5px;">INVOICE</div>
          <div style="font-size:12.5px;font-weight:700;color:#222;margin-top:5px;">
            VJC Immigration And Visa Consultants Pvt. Ltd.,
          </div>
          <div style="font-size:11.5px;color:#555;margin-top:3px;line-height:1.5;">
            GST No: ${invoice.company_gstin || '36AAFCV2627Q1ZR'}<br/>
            Company Number: ${invoice.company_phone || '+919160449000'}<br/>
            Email: ${invoice.company_email || 'info@vjcoverseas.com'}
          </div>
        </td>
      </tr>
    </table>

    <div style="padding:0 28px;">
      <hr style="border:none;border-top:1px solid #e6e6e6;margin:4px 0 12px 0;" />
    </div>
    <table class="vjc-stack-table" style="width:100%;border-collapse:collapse;padding:0 28px;">
      <tr>
        <td style="vertical-align:top;width:55%;padding:0 0 0 28px;">
          <div style="font-size:13px;font-weight:700;color:#222;margin-bottom:7px;">Bill To</div>
          <table style="font-size:12px;color:#333;border-collapse:collapse;">
<tr><td class="vjc-label" style="font-weight:700;padding:2px 6px 2px 0;white-space:nowrap;">Name :</td><td style="padding:2px 0;">${invoice.customer_name || '-'}</td></tr>           <tr><td class="vjc-label" style="font-weight:700;padding:2px 6px 2px 0;white-space:nowrap;">Email :</td><td style="padding:2px 0;">${invoice.customer_email || '-'}</td></tr>
            <tr><td class="vjc-label" style="font-weight:700;padding:2px 6px 2px 0;white-space:nowrap;">Mobile :</td><td style="padding:2px 0;">${invoice.customer_phone || '-'}</td></tr>
<tr><td class="vjc-label" style="font-weight:700;padding:2px 6px 2px 0;white-space:nowrap;vertical-align:top;">Address :</td><td style="padding:2px 0;">${invoice.customer_address || '-'}</td></tr>
${invoice.customer_gstin ? `<tr><td class="vjc-label" style="font-weight:700;padding:2px 6px 2px 0;white-space:nowrap;">GSTIN :</td><td style="padding:2px 0;">${invoice.customer_gstin}</td></tr>` : ''}
          </table>
        </td>
        <td style="vertical-align:top;width:45%;padding:0 28px 0 0;">
          <table class="vjc-stack-table" style="font-size:12px;color:#333;border-collapse:collapse;margin-left:auto;">
            <tr><td class="vjc-label" style="font-weight:700;padding:2px 6px 2px 0;white-space:nowrap;">Client ID :</td><td style="padding:2px 0;text-align:right;">${invoice.customer_id || '-'}</td></tr>
            <tr><td class="vjc-label" style="font-weight:700;padding:2px 6px 2px 0;white-space:nowrap;">Service Type :</td><td style="padding:2px 0;text-align:right;">${invoice.service_type || '-'}</td></tr>
            <tr><td class="vjc-label" style="font-weight:700;padding:2px 6px 2px 0;white-space:nowrap;">Invoice Number :</td><td style="padding:2px 0;text-align:right;">${invoice.invoice_number || '-'}</td></tr>
           <tr><td class="vjc-label" style="font-weight:700;padding:2px 6px 2px 0;white-space:nowrap;">Invoice Date :</td><td style="padding:2px 0;text-align:right;">${invoice.invoice_date ? new Date(invoice.invoice_date).toLocaleDateString("en-GB").replace(/\//g, "-") : "-"}</td></tr>
          </table>
</td>
      </tr>
    </table>

    ${(invoice.pax && invoice.pax.length > 0) ? `
    <div style="padding:16px 28px 0 28px;">
      <div style="font-size:13px;font-weight:700;color:#222;margin-bottom:6px;">Travelers</div>
      <table style="width:100%;border-collapse:collapse;font-size:12px;color:#333;">
        ${invoice.pax.map((p, i) => `
        <tr style="${i % 2 === 0 ? 'background:#f8f9fa;' : ''}">
          <td style="padding:5px 10px;">${i + 1}. ${p.name || '-'}</td>
        </tr>`).join('')}
      </table>
    </div>` : ''}

    ${(() => {
      let items = [];
      try { items = typeof invoice.items === 'string' ? JSON.parse(invoice.items) : (invoice.items || []); } catch (e) { items = []; }
      if (!items.length || (items.length < 2 && !items.some((item) => item?.applicant_type))) return '';

      // Zero-value lines are not printed (spec section 04).
      const { taxable: taxableItems, passThrough: passThroughItems } = visibleLines(items);

      const renderRows = (arr) => arr.map((it, i) => `
        <tr style="${i % 2 === 0 ? 'background:#f8f9fa;' : ''}">
          <td style="padding:5px 10px;">${it.description || '-'}</td>
          <td style="padding:5px 10px;">${it.applicant_type || '-'}</td>
          <td style="padding:5px 10px;text-align:right;">${it.quantity || '-'}</td>
          <td style="padding:5px 10px;text-align:right;">${it.unit_price == null ? '-' : `₹${Number(it.unit_price).toLocaleString('en-IN', { minimumFractionDigits: 2 })}`}</td>
          <td style="padding:5px 10px;text-align:right;">₹${Number(it.amount || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</td>
        </tr>`).join('');
      const renderTable = (rows) => `
        <tr style="background:#edf3f8;font-weight:700;">
          <td style="padding:6px 10px;">Service</td>
          <td style="padding:6px 10px;">Applicant Type</td>
          <td style="padding:6px 10px;text-align:right;">Qty</td>
          <td style="padding:6px 10px;text-align:right;">Unit Fee</td>
          <td style="padding:6px 10px;text-align:right;">Amount</td>
        </tr>${renderRows(rows)}`;

      return `
    ${taxableItems.length > 0 ? `
    <div style="padding:16px 28px 0 28px;">
      <div style="font-size:13px;font-weight:700;color:#222;margin-bottom:6px;">Professional / Service Charges</div>
      <table style="width:100%;border-collapse:collapse;font-size:12px;color:#333;">
        ${renderTable(taxableItems)}
      </table>
    </div>` : ''}
    ${passThroughItems.length > 0 ? `
    <div style="padding:16px 28px 0 28px;">
      <div style="font-size:13px;font-weight:700;color:#222;margin-bottom:6px;">Reimbursement of Expenses (At Actuals)</div>
      <table style="width:100%;border-collapse:collapse;font-size:12px;color:#333;">
        ${renderTable(passThroughItems)}
      </table>
    </div>` : ''}`;
    })()}

        <div style="padding:22px 28px 0 28px;">
      <table style="width:100%;border-collapse:collapse;font-size:12.5px;">
<tr>
  <td style="padding:4px 0;color:#333;font-weight:600;">Sub Total :</td>
  <td style="padding:4px 0;text-align:right;font-weight:700;color:#222;">
    INR ${subtotalNum.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
  </td>
</tr>
${Number(invoice.discount || 0) > 0 ? `
<tr>
  <td style="padding:4px 0;color:#d32f2f;font-weight:600;">Discount (${((Number(invoice.discount || 0) / (subtotalNum + Number(invoice.discount || 0))) * 100).toFixed(0)}%) :</td>
  <td style="padding:4px 0;text-align:right;font-weight:700;color:#d32f2f;">
    - INR ${Number(invoice.discount).toLocaleString('en-IN', { minimumFractionDigits: 2 })}
  </td>
</tr>
` : ''}

${!(invoice.pax && invoice.pax.length > 0) ? `
<tr>
  <td style="padding:4px 0;color:#333;font-weight:600;">Invoice Amount :</td>
  <td style="padding:4px 0;text-align:right;font-weight:700;color:#222;">
    INR ${invoiceAmountNum.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
  </td>
</tr>
` : ''}

${isIGST ? `
<tr>
  <td style="padding:4px 0;color:#333;font-weight:600;">IGST (${tax.rate}%) :</td>
  <td style="padding:4px 0;text-align:right;font-weight:700;color:#222;">
    INR ${taxAmountTotal.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
  </td>
</tr>
` : `
<tr>
  <td style="padding:4px 0;color:#333;font-weight:600;">CGST (${halfTaxPercent}%) :</td>
  <td style="padding:4px 0;text-align:right;font-weight:700;color:#222;">
    INR ${cgstAmount.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
  </td>
</tr>

<tr>
  <td style="padding:4px 0;color:#333;font-weight:600;">SGST (${halfTaxPercent}%) :</td>
  <td style="padding:4px 0;text-align:right;font-weight:700;color:#222;">
    INR ${sgstAmount.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
  </td>
</tr>
`}
        ${Number(invoice.paid_amount || 0) > 0 ? `
        <tr style="background:#f0fdf4;">
          <td style="padding:4px 0 4px 6px;color:#16a34a;font-weight:700;">Paid Amount:</td>
          <td style="padding:4px 6px 4px 0;text-align:right;font-weight:700;color:#16a34a;">
 INR ${Number(invoice.paid_amount).toLocaleString('en-IN', { minimumFractionDigits: 2 })}
          </td>
        </tr>
        <tr style="background:#fff3f0;">
          <td style="padding:4px 0 10px 6px;color:#d32f2f;font-weight:700;">Balance Amount:</td>
          <td style="padding:4px 6px 10px 0;text-align:right;font-weight:700;color:#d32f2f;">
INR ${Number(invoice.balance_amount).toLocaleString('en-IN', { minimumFractionDigits: 2 })}          </td>
        </tr>
        <tr style="background:#fff8e1;">
          <td style="padding:4px 0 10px 6px;color:#856404;font-weight:700;">Due Date:</td>
          <td style="padding:4px 6px 10px 0;text-align:right;font-weight:700;color:#856404;">
${invoice.due_date ? new Date(invoice.due_date).toLocaleDateString("en-GB").replace(/\//g, "-") : "-"}          </td>
        </tr>` : ''}
      </table>
      <hr style="border:none;border-top:1px solid #e6e6e6;margin:0 0 8px 0;" />
      <table style="width:100%;border-collapse:collapse;">
        <tr>
          <td style="padding:2px 0;font-size:14px;font-weight:800;color:#111;">Grand Total :</td>
          <td style="padding:2px 0;text-align:right;font-size:14px;font-weight:800;color:#1565c0;">
 INR ${grandTotalNum.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
          </td>
        </tr>
      </table>
      <div style="text-align:right;font-size:11.5px;color:#555;margin-top:3px;">
        Grand Total in Word : <strong>${grandTotalWords}</strong>
      </div>
      ${Number(invoice.paid_amount || 0) > 0 ? `
      <div style="margin-top:6px;text-align:right;font-size:11.5px;color:#16a34a;font-weight:700;">
        Paid Amount in Word : <strong>${numberToWords(Number(invoice.paid_amount))} Only</strong>
      </div>` : ''}
    </div>

    ${invoice.notes ? `
    <div style="padding:16px 28px 0 28px;">
      <div style="font-size:13px;font-weight:700;color:#222;margin-bottom:5px;">Description</div>
      <div style="font-size:12px;color:#555;background:#f8f9fa;padding:10px 14px;border-radius:4px;line-height:1.6;">
        ${invoice.notes}
      </div>
    </div>` : ''}
    <div style="padding:20px 28px 24px 28px;">
      <div style="font-size:13px;font-weight:700;color:#222;margin-bottom:5px;">Notes / Terms &amp; Conditions</div>
      <div style="font-size:11px;color:#555;line-height:1.6;">
        <strong>Invoice Terms &amp; Conditions</strong><br/>
        <strong>Mode of Payment</strong><br/>
        Payments can be made via bank transfer, UPI, cheque, or any other method as communicated.
        All charges related to international transfers (if applicable) must be borne by the client.<br/>
        <strong>Service Delivery</strong><br/>
        Services will be rendered as per the agreed scope. VJC Overseas is not responsible for delays
        or failures due to incomplete documentation or non-cooperation by the client.<br/>
        <strong>Third-Party Charges</strong><br/>
        Any government, embassy, university, or third-party fees are not included in this invoice
        unless specifically mentioned. The client is solely responsible for paying these charges.<br/>
        <strong>Changes and Cancellations</strong><br/>
        Any changes in service scope requested after payment may result in additional charges.
        Cancellations must be made in writing and are subject to VJC Overseas' cancellation policy.<br/>
        <strong>Limitation of Liability</strong><br/>
        VJC Overseas will not be liable for any losses arising from visa rejection, university admission
        denial, or any outcome beyond our direct control.
      </div>
    </div>

    <div style="background:#111;color:#ddd;text-align:center;font-size:11px;padding:13px 18px;">
      VJC Immigration And Visa Consultants Pvt. Ltd., - 62/A, Sundari Reddy Bhavan, Ground Floor, Vengalrao Nagar,
      S.R.Nagar, Hyderabad-500038, Telangana, India.
    </div>
  </div>
</div>
</body>
    `;

    return html;
  },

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