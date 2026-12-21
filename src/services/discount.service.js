const repo = require('../repositories/discount.repository');
const transporter = require('../config/email');
const invoiceService = require('./invoice.service');
const pool = require('../config/db');
const { validateDiscountRequest, formatIST } = require('../utils/discountRules');
const { priceCharge, toPaise, formatRupees } = require('../utils/pricing');
const {
  EMAIL_ACTION_TOKEN_HOURS,
  createEmailActionToken,
  hashEmailActionToken,
  validateEmailActionDecision,
} = require('../utils/discountEmailActions');

const MAX_EMAIL_ATTEMPTS = 5;
const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[char]));
const formatEmailRupees = (rupees) => new Intl.NumberFormat('en-IN', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
}).format(Number(rupees));
const emailActionAppUrl = () => (
  process.env.DISCOUNT_APPROVAL_APP_URL
  || (process.env.NODE_ENV === 'production' ? 'https://invoice.vjcoverseas.com' : 'http://localhost:5173')
).replace(/\/+$/, '');

// Net base / GST / payable for a discount, using the service's own mode and rate.
// For exclusive services the discount comes off the base; for inclusive it comes off the gross.
const normalizePax = (input) => {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input)) throw new Error('Travelers must be a list');
  if (input.length > 100) throw new Error('A discount request cannot include more than 100 travelers');

  return input.map((traveler) => {
    const name = String(typeof traveler === 'string' ? traveler : traveler?.name || '').trim();
    if (name.length > 200) throw new Error('Traveler names cannot exceed 200 characters');
    return { name };
  }).filter((traveler) => traveler.name);
};

const normalizeServiceLines = async (input, primaryItem) => {
  const lines = input === undefined || input === null
    ? [{ item_id: primaryItem.id, applicant_type: 'Main Applicant', quantity: 1 }]
    : input;
  if (!Array.isArray(lines) || lines.length === 0) throw new Error('At least one service is required');
  if (lines.length > 100) throw new Error('A discount request cannot include more than 100 service lines');
  if (Number(lines[0]?.item_id) !== Number(primaryItem.id)) {
    throw new Error('The primary service must match the selected discounted service');
  }

  const normalized = [];
  for (const [index, line] of lines.entries()) {
    const item = index === 0 ? primaryItem : await repo.getItem(line?.item_id);
    if (!item || !item.active) throw new Error('A selected service is missing or inactive');

    const quantity = Number(line?.quantity ?? line?.qty ?? 1);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 100) {
      throw new Error('Service quantities must be whole numbers from 1 to 100');
    }

    const applicantType = String(line?.applicant_type || (index === 0 ? 'Main Applicant' : 'Dependent')).trim();
    if (!applicantType || applicantType.length > 100) {
      throw new Error('Applicant types must be between 1 and 100 characters');
    }

    const unitPricePaise = toPaise(item.price);
    const amountPaise = unitPricePaise * quantity;
    if (!Number.isSafeInteger(amountPaise) || unitPricePaise <= 0) {
      throw new Error('Selected services must have a valid price');
    }

    normalized.push({
      item_id: Number(item.id),
      service_name: String(item.service_name || 'Service'),
      applicant_type: applicantType,
      quantity,
      unit_price_paise: unitPricePaise,
      amount_paise: amountPaise,
    });
  }
  return normalized;
};

const normalizeChargeLines = (input, label, fallbackDescription) => {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input)) throw new Error(`${label} must be a list`);
  if (input.length > 100) throw new Error(`A discount request cannot include more than 100 ${label.toLowerCase()}`);

  return input.flatMap((line) => {
    const description = String(line?.description ?? line?.d ?? '').trim();
    const rawAmount = line?.amount ?? line?.a;
    if (!description && (rawAmount === undefined || rawAmount === null || String(rawAmount).trim() === '')) return [];

    const amount = Number(rawAmount);
    if (!Number.isFinite(amount) || amount <= 0) {
      throw new Error(`${label} amounts must be greater than zero`);
    }
    if (description.length > 200) throw new Error(`${label} descriptions cannot exceed 200 characters`);
    const amountPaise = toPaise(amount);
    if (!Number.isInteger(amountPaise) || amountPaise <= 0) {
      throw new Error(`${label} amounts must be at least ₹0.01`);
    }

    return [{ description: description || fallbackDescription, amount_paise: amountPaise }];
  });
};

const requestPricing = (request, discountPaise) => {
  const feePaise = Number(request.fee_paise);
  const rateBp = Number(request.gst_rate_bp);
  const priced = priceCharge({
    mode: request.price_mode,
    feePaise,
    discountPaise: Number(discountPaise),
    rateBp,
  });

  const additionalServices = Array.isArray(request.additional_services) ? request.additional_services : [];
  const passThroughExpenses = Array.isArray(request.pass_through_expenses) ? request.pass_through_expenses : [];
  const serviceLines = Array.isArray(request.service_lines) ? request.service_lines : [];
  const additionalPaise = additionalServices.reduce((sum, line) => sum + Number(line.amount_paise || 0), 0);
  const otherServiceLinesPaise = serviceLines.slice(1)
    .reduce((sum, line) => sum + Number(line.amount_paise || 0), 0);
  const taxableAdditionalPaise = additionalPaise + otherServiceLinesPaise;
  const passThroughPaise = passThroughExpenses.reduce((sum, line) => sum + Number(line.amount_paise || 0), 0);
  let base = priced.base;
  let gst = priced.gst;
  let taxablePayable = priced.payable;

  if (request.price_mode === 'exclusive') {
    base += taxableAdditionalPaise;
    gst = Math.round((base * rateBp) / 10000);
    taxablePayable = base + gst;
  } else if (taxableAdditionalPaise > 0) {
    const additionalPricing = priceCharge({
      mode: request.price_mode,
      feePaise: taxableAdditionalPaise,
      discountPaise: 0,
      rateBp,
    });
    base += additionalPricing.base;
    gst += additionalPricing.gst;
    taxablePayable += additionalPricing.payable;
  }

  return {
    feePaise,
    discountPaise: Number(discountPaise),
    basePaise: base,
    gstPaise: gst,
    additionalPaise,
    otherServiceLinesPaise,
    passThroughPaise,
    payablePaise: taxablePayable + passThroughPaise,
  };
};

const previewFor = (item, discountPaise, request = {}) => {
  const priced = requestPricing({
    fee_paise: request.fee_paise ?? toPaise(item.price),
    price_mode: request.price_mode || item.price_mode,
    gst_rate_bp: request.gst_rate_bp ?? item.gst_rate_bp,
    service_lines: request.service_lines,
    additional_services: request.additional_services,
    pass_through_expenses: request.pass_through_expenses,
  }, discountPaise);
  return {
    base: formatRupees(priced.basePaise),
    gst: formatRupees(priced.gstPaise),
    payable: formatRupees(priced.payablePaise),
  };
};

// Builds the subject and HTML for each kind of email. Kept in one place so a
// failed email can be rebuilt and re-sent from the log.
const buildEmail = async (kind, request, emailActionToken) => {
  const lead = await repo.getLeadContact(request.lead_id);
  const item = await repo.getItem(request.item_id);
  const leadName = lead?.lead_name || 'Lead';
  const serviceName = item?.service_name || 'Service';
  const requestedPaise = Number(request.requested_paise);
  const travelers = Array.isArray(request.pax) ? request.pax : [];
  const serviceLines = Array.isArray(request.service_lines) && request.service_lines.length
    ? request.service_lines
    : [{
      service_name: serviceName,
      applicant_type: 'Main Applicant',
      quantity: 1,
      unit_price_paise: Number(request.fee_paise),
      amount_paise: Number(request.fee_paise),
    }];
  const additionalServices = Array.isArray(request.additional_services) ? request.additional_services : [];
  const passThroughExpenses = Array.isArray(request.pass_through_expenses) ? request.pass_through_expenses : [];
  const emailLines = (lines) => lines.map((line) => (
    `${escapeHtml(line.description)} — INR ${formatRupees(Number(line.amount_paise || 0))}`
  )).join('<br>');
  const serviceSummary = serviceLines.map((line) => {
    const quantity = Number(line.quantity || 1);
    const unitPrice = Number(line.unit_price_paise || 0);
    const amount = Number(line.amount_paise || unitPrice * quantity);
    return `${escapeHtml(line.service_name || 'Service')} — ${escapeHtml(line.applicant_type || 'Applicant')}, Qty ${quantity}, INR ${formatRupees(unitPrice)} each, INR ${formatRupees(amount)} total`;
  }).join('<br>');
  const applicantCount = travelers.length || serviceLines.reduce(
    (sum, line) => sum + Number(line.quantity || 1),
    0
  );
  const serviceLabel = `${item?.country ? `${escapeHtml(item.country)} ` : ''}${escapeHtml(serviceName)} (${applicantCount} ${applicantCount === 1 ? 'Applicant' : 'Applicants'})`;
  const travelerNames = travelers.map((traveler) => escapeHtml(traveler.name)).filter(Boolean).join(', ');

  if (kind === 'discount_requested_directors') {
    const p = previewFor(item, requestedPaise, request);
    const customerName = await repo.getCustomerName(request.customer_id, request.lead_id) || leadName;
    const requester = request.requested_by ? await repo.getUserSummary(request.requested_by) : null;
    const roleLabel = requester?.role
      ? requester.role.replace(/[-_]/g, ' ').replace(/\b\w/g, (letter) => letter.toUpperCase())
      : 'Consultant';
    const requestedBy = requester?.name
      ? `${requester.name} (${roleLabel})`
      : 'Consultant';
    const reviewUrl = `${emailActionAppUrl()}/discount-email-action/${emailActionToken}`;
    const discountPercent = Number(request.fee_paise) > 0
      ? ((requestedPaise / Number(request.fee_paise)) * 100).toFixed(2)
      : '0.00';
    const detailRow = (label, value, background = '#ffffff') => `
      <tr style="background:${background};">
        <td style="padding:10px 12px;color:#526174;font-weight:600;width:40%;border-bottom:1px solid #e8eef5;">${label}</td>
        <td style="padding:10px 12px;color:#182538;border-bottom:1px solid #e8eef5;">${value}</td>
      </tr>`;
    const details = [
      detailRow('Customer', escapeHtml(customerName), '#f8fafc'),
      detailRow('Requested by', escapeHtml(requestedBy)),
      detailRow('Requested on', escapeHtml(request.created_at ? formatIST(request.created_at) : '—'), '#f8fafc'),
      detailRow('Service(s)', serviceLabel),
      detailRow('Service line details', serviceSummary, '#f8fafc'),
      detailRow('Discount applies to', 'Primary service only', '#f8fafc'),
      detailRow('Primary service total', `₹${formatEmailRupees(Number(request.fee_paise) / 100)}`),
      detailRow('Requested discount', `₹${formatEmailRupees(requestedPaise / 100)} (${discountPercent}%)`),
      detailRow('Proposed payable', `₹${formatEmailRupees(Number(p.payable))}`, '#f0f7ff'),
      detailRow('Requested validity', `${escapeHtml(request.validity_hours)} hours`, '#f8fafc'),
      ...(travelerNames ? [detailRow('Travelers', travelerNames)] : []),
      ...(additionalServices.length ? [detailRow('Additional services (taxable)', emailLines(additionalServices), '#f8fafc')] : []),
      ...(passThroughExpenses.length ? [detailRow('Pass-through expenses (no GST)', emailLines(passThroughExpenses))] : []),
      detailRow('Reason', escapeHtml(request.requested_reason || '—'), '#f8fafc'),
    ].join('');
    return {
      subject: `Discount request #${request.id} needs approval — ${customerName}`,
      html: `<!doctype html>
<html>
  <body style="margin:0;padding:0;background:#f1f5f9;font-family:Arial,sans-serif;color:#1f2937;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="padding:24px 12px;background:#f1f5f9;">
      <tr><td align="center">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:620px;background:#ffffff;border:1px solid #dbe3ec;border-radius:12px;overflow:hidden;">
          <tr>
            <td style="padding:16px 22px;background:#123d70;color:#ffffff;">
              <div style="font-size:16px;font-weight:700;">Director - Discount Approval</div>
              <div style="margin-top:5px;font-size:13px;color:#dbeafe;">Pending Request #${request.id}</div>
            </td>
          </tr>
          <tr>
            <td style="padding:20px 22px 10px;">
              <p style="margin:0 0 14px;font-size:14px;line-height:1.5;color:#46566c;">A discount request is waiting for your decision. Review the request details below.</p>
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #e2e8f0;border-collapse:collapse;font-size:13px;">
                ${details}
              </table>
            </td>
          </tr>
          <tr>
            <td align="center" style="padding:14px 22px 22px;">
              <a href="${escapeHtml(reviewUrl)}" style="display:inline-block;background:#23844d;color:#ffffff;padding:12px 24px;text-decoration:none;border-radius:6px;font-size:14px;font-weight:700;">Review &amp; Decide</a>
              <p style="margin:12px 0 0;font-size:11px;line-height:1.5;color:#64748b;">This secure review link expires in ${EMAIL_ACTION_TOKEN_HOURS} hours. Opening the page does not submit a decision.</p>
            </td>
          </tr>
        </table>
      </td></tr>
    </table>
  </body>
</html>`,
    };
  }

  const approvedPaise = Number(request.approved_paise);
  const p = previewFor(item, approvedPaise, request);
  const expiry = formatIST(request.expires_at);
  const approvedDiscountPercent = Number(request.fee_paise) > 0
    ? ((approvedPaise / Number(request.fee_paise)) * 100).toFixed(2)
    : '0.00';
  const approvedDetailRow = (label, value, background = '#ffffff') => `
    <tr style="background:${background};">
      <td style="padding:9px 11px;color:#526174;font-weight:600;width:42%;border-bottom:1px solid #e8eef5;">${label}</td>
      <td style="padding:9px 11px;color:#182538;border-bottom:1px solid #e8eef5;">${value}</td>
    </tr>`;
  const approvedDetails = [
    approvedDetailRow('Customer', escapeHtml(leadName), '#f8fafc'),
    approvedDetailRow('Service(s)', serviceLabel),
    approvedDetailRow('Service line details', serviceSummary, '#f8fafc'),
    approvedDetailRow('Discount applies to', 'Primary service only', '#f8fafc'),
    approvedDetailRow('Approved Discount', `₹${formatEmailRupees(approvedPaise / 100)} (${approvedDiscountPercent}%)`, '#f8fafc'),
    ...(travelerNames ? [approvedDetailRow('Travelers', travelerNames)] : []),
    ...(additionalServices.length ? [approvedDetailRow('Additional Services (taxable)', emailLines(additionalServices), '#f8fafc')] : []),
    ...(passThroughExpenses.length ? [approvedDetailRow('Pass-Through Expenses (no GST)', emailLines(passThroughExpenses))] : []),
    approvedDetailRow('Final Amount (incl. GST)', `₹${formatEmailRupees(Number(p.payable))}`, '#f0fff7'),
    approvedDetailRow('Validity', `Till ${escapeHtml(expiry)} (${escapeHtml(request.validity_hours)} Hours)`, '#f8fafc'),
  ].join('');
  const approvedEmailHtml = ({ consultant = false } = {}) => `<!doctype html>
<html>
  <body style="margin:0;padding:0;background:#f1f5f9;font-family:Arial,sans-serif;color:#1f2937;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="padding:20px 10px;background:#f1f5f9;">
      <tr><td align="center">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border:1px solid #dbe3ec;border-radius:10px;overflow:hidden;">
          <tr>
            <td style="padding:12px 18px;background:#123d70;color:#ffffff;font-size:14px;font-weight:700;">VJC Overseas · Approved Discount</td>
          </tr>
          <tr>
            <td align="center" style="padding:18px 18px 14px;background:#f0fff7;">
              <div style="font-size:23px;line-height:1;margin-bottom:7px;">🎉 <span style="display:inline-block;width:32px;height:32px;border-radius:50%;background:#20a464;color:#ffffff;font-size:22px;line-height:32px;font-weight:700;">&#10003;</span> 🎉</div>
              <h1 style="margin:0 0 3px;font-size:20px;color:#152238;">Congratulations!</h1>
              <p style="margin:0;font-size:14px;font-weight:700;color:#304158;">Your Discount is Approved</p>
              <div style="display:inline-block;margin-top:12px;padding:8px 18px;border:1px solid #b9e8cb;border-radius:7px;background:#ffffff;">
                <div style="margin-bottom:3px;font-size:11px;color:#5a6878;">Discount Code</div>
                <div style="font-size:17px;font-weight:700;letter-spacing:.3px;color:#147d4b;">${escapeHtml(request.discount_code)}</div>
              </div>
            </td>
          </tr>
          <tr>
            <td style="padding:12px 16px 8px;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #e2e8f0;border-collapse:collapse;font-size:12px;">
                ${approvedDetails}
              </table>
            </td>
          </tr>
          ${consultant
            ? `<tr><td style="padding:10px 16px 16px;font-size:12px;line-height:1.5;color:#526174;">Please use this approved discount when creating the invoice. The discount code is ready to use until the validity shown above.</td></tr>`
            : `<tr><td style="padding:10px 16px 16px;font-size:12px;line-height:1.5;color:#526174;">Your consultant will create the invoice using this approved discount. Please pay after you receive the invoice.</td></tr>`}
          <tr>
            <td align="center" style="padding:10px;background:#f8fafc;border-top:1px solid #e2e8f0;font-size:11px;color:#64748b;">VJC Overseas</td>
          </tr>
        </table>
      </td></tr>
    </table>
  </body>
</html>`;

  if (kind === 'discount_approved_consultant') {
    return {
      subject: `Discount approved — ${leadName} (${serviceName})`,
      html: approvedEmailHtml({ consultant: true }),
    };
  }

  if (kind === 'discount_approved_customer') {
    return {
      subject: 'Your VJC Overseas discount has been approved',
      html: approvedEmailHtml(),
    };
  }

  throw new Error(`Unknown email kind: ${kind}`);
};

// Sends one email and writes the outcome to the log. Never throws.
const sendLogged = async ({ requestId, to, kind, attempts = 0, subject, html }) => {
  if (!to) {
    await repo.logNotification({ requestId, recipient: null, kind, status: 'Held', lastError: 'no recipient address' });
    return;
  }
  try {
    await transporter.sendMail({
      from: `"VJC Overseas" <${process.env.EMAIL_USER_INVOICE || process.env.EMAIL_USER}>`,
      to,
      subject,
      html,
    });
    await repo.logNotification({ requestId, recipient: to, kind, status: 'Sent', attempts: attempts + 1 });
  } catch (err) {
    await repo.logNotification({
      requestId, recipient: to, kind, status: 'Failed',
      attempts: attempts + 1, lastError: String(err.message || err).slice(0, 500),
    });
  }
};

const notifyDirectors = async (request) => {
  const testRecipient = String(process.env.DISCOUNT_APPROVAL_TEST_EMAIL || '').trim();
  const approvalRecipient = String(process.env.DISCOUNT_APPROVAL_EMAIL || '').trim();
  const to = testRecipient
    ? [testRecipient]
    : approvalRecipient
      ? approvalRecipient.split(',').map((a) => a.trim()).filter(Boolean)
      : await repo.getChairmanEmails();
  if (to.length === 0) {
    await repo.logNotification({ requestId: request.id, recipient: null, kind: 'discount_requested_directors', status: 'Held', lastError: 'no chairman email' });
    return;
  }
  for (const addr of to) {
    const token = createEmailActionToken();
    await repo.createEmailActionToken({
      requestId: request.id,
      tokenHash: hashEmailActionToken(token),
      recipient: addr,
      expiresAt: new Date(Date.now() + EMAIL_ACTION_TOKEN_HOURS * 60 * 60 * 1000),
    });
    const email = await buildEmail('discount_requested_directors', request, token);
    await sendLogged({ requestId: request.id, to: addr, kind: 'discount_requested_directors', ...email });
  }
};

const notifyDecision = async (row, action) => {
  if (action === 'approve') {
    try {
      await notifyApproval(row);
    } catch (err) {
      console.error('Discount approval emails failed (approval kept):', err.message);
    }
  }
};

// After approval: notify the consultant and customer. Missing optional payment
// instructions must not prevent the customer from receiving the approval email.
const notifyApproval = async (request) => {
  const lead = await repo.getLeadContact(request.lead_id);

  const consultantEmail = await repo.getUserEmail(request.requested_by);
  const consultantMail = await buildEmail('discount_approved_consultant', request);
  await sendLogged({ requestId: request.id, to: consultantEmail, kind: 'discount_approved_consultant', ...consultantMail });

  if (!lead?.email) {
    await repo.setCustomerEmailMissing(request.id);
    await repo.logNotification({ requestId: request.id, recipient: null, kind: 'discount_approved_customer', status: 'Held', lastError: 'customer email missing' });
    return;
  }
  const customerMail = await buildEmail('discount_approved_customer', request);
  await sendLogged({ requestId: request.id, to: lead.email, kind: 'discount_approved_customer', ...customerMail });
};

const withInvoicePreview = (request) => {
  const discountPaise = Number(request.approved_paise ?? request.requested_paise);
  const pricing = requestPricing(request, discountPaise);
  return {
    ...request,
    invoice_preview: {
      fee_paise: pricing.feePaise,
      discount_paise: pricing.discountPaise,
      base_paise: pricing.basePaise,
      gst_paise: pricing.gstPaise,
      additional_services_paise: pricing.additionalPaise,
      other_service_lines_paise: pricing.otherServiceLinesPaise,
      pass_through_paise: pricing.passThroughPaise,
      payable_paise: pricing.payablePaise,
    },
  };
};

const resendMissingApprovalLinks = async () => {
  const legacyNotifications = await repo.pendingDirectorEmailsMissingActionToken();
  let resent = 0;
  for (const request of legacyNotifications) {
    const token = createEmailActionToken();
    await repo.createEmailActionToken({
      requestId: request.id,
      tokenHash: hashEmailActionToken(token),
      recipient: request.recipient,
      expiresAt: new Date(Date.now() + EMAIL_ACTION_TOKEN_HOURS * 60 * 60 * 1000),
    });
    const email = await buildEmail('discount_requested_directors', request, token);
    await sendLogged({
      requestId: request.id,
      to: request.recipient,
      kind: 'discount_requested_directors',
      ...email,
    });
    resent += 1;
  }
  return resent;
};

const { customerGateErrors } = require('../utils/customerGate');

const discountService = {

  createRequest: async (body, actor) => {
    const errors = validateDiscountRequest(body);
    if (errors.length) throw new Error(errors.join('; '));

    // Customer first: the lead must have its customer saved before a discount is requested.
    const customer = body.customer_id ? await repo.getCustomer(body.customer_id) : null;
    const gateErrors = customerGateErrors({ customer, leadId: body.lead_id });
    if (gateErrors.length) throw new Error(gateErrors.join('; '));

    const lead = await repo.getLeadContact(body.lead_id);
    if (!lead) throw new Error('Lead not found');

    const item = await repo.getItem(body.item_id);
    if (!item || !item.active) throw new Error('Service not found or inactive');
    if (item.gst_rate_bp === null || item.gst_rate_bp === undefined) {
      throw new Error('This service has no GST rate yet, so a discount cannot be priced');
    }

    const pax = normalizePax(body.pax);
    const serviceLines = await normalizeServiceLines(body.service_lines, item);
    const additionalServices = normalizeChargeLines(
      body.additional_services,
      'Additional service',
      'Additional Service'
    );
    const passThroughExpenses = normalizeChargeLines(
      body.pass_through_expenses,
      'Pass-through expense',
      'Expense'
    );
    const requestedPaise = toPaise(body.requested_discount);
    const requestPricingData = {
      fee_paise: serviceLines[0].amount_paise,
      price_mode: item.price_mode,
      gst_rate_bp: item.gst_rate_bp,
      service_lines: serviceLines,
      additional_services: additionalServices,
      pass_through_expenses: passThroughExpenses,
    };
    const preview = previewFor(item, requestedPaise, requestPricingData); // throws if discount > fee

    const request = await repo.create({
      lead_id: body.lead_id,
      item_id: body.item_id,
      item_version: item.version,
      price_mode: item.price_mode,
      gst_rate_bp: item.gst_rate_bp,
      fee_paise: serviceLines[0].amount_paise,
      requested_paise: requestedPaise,
      requested_by: actor?.id,
      requested_reason: String(body.reason).trim(),
      validity_hours: Number(body.validity_hours),
      customer_id: customer.id,
      pax,
      service_lines: serviceLines,
      additional_services: additionalServices,
      pass_through_expenses: passThroughExpenses,
    });

    await notifyDirectors(request);
    return { request, preview };
  },

  listRequests: async (actor) => {
    const requests = await repo.list({ role: actor?.role, userId: actor?.id });
    return requests.map(withInvoicePreview);
  },

  getRequestDetails: async (id, actor) => {
    const request = await repo.getDetailsById(id);
    if (!request || (
      actor?.role !== 'chairman'
      && String(request.requested_by) !== String(actor?.id)
    )) {
      throw new Error('Request not found');
    }
    return withInvoicePreview(request);
  },

  approveRequest: async (id, body, actor) => {
    const reason = String(body?.reason || '').trim();
    if (!reason) throw new Error('A reason is required to approve a discount');

    const existing = await repo.getById(id);
    if (!existing) throw new Error('Request not found');
    if (existing.status !== 'Pending') throw new Error('Already processed');

    // A director may approve a different amount; it must still be valid for this fee.
    const approvedPaise = body.approved_amount !== undefined && body.approved_amount !== ''
      ? toPaise(body.approved_amount)
      : existing.requested_paise;
    if (!Number.isInteger(approvedPaise) || approvedPaise < 0) throw new Error('Approved amount must be zero or more');
    if (approvedPaise > Number(existing.fee_paise)) throw new Error('Approved amount cannot exceed the fee');

    const row = await repo.approveAtomic(id, {
      approvedPaise,
      reason,
      decidedBy: actor?.id,
      validityHours: existing.validity_hours,
    });
    if (!row) throw new Error('Already processed'); // another director decided first

    await notifyDecision(row, 'approve');
    return row;
  },

  getEmailActionRequest: async (token) => {
    const request = await repo.getEmailActionRequest(hashEmailActionToken(token));
    if (!request) throw new Error('This approval link is invalid, expired, or already used');
    if (request.status !== 'Pending') throw new Error('This discount request has already been processed');
    const lead = await repo.getLeadContact(request.lead_id);
    const customerName = await repo.getCustomerName(request.customer_id, request.lead_id);
    const item = await repo.getItem(request.item_id);
    const requester = request.requested_by ? await repo.getUserSummary(request.requested_by) : null;
    const requesterRole = requester?.role
      ? requester.role.replace(/[-_]/g, ' ').replace(/\b\w/g, (letter) => letter.toUpperCase())
      : 'Consultant';
    const pricing = requestPricing(request, Number(request.requested_paise));
    return {
      id: request.id,
      status: request.status,
      lead_name: customerName || lead?.lead_name || 'Lead',
      requested_by: requester?.name ? `${requester.name} (${requesterRole})` : 'Consultant',
      requested_on: request.created_at,
      service_name: item?.service_name || 'Service',
      service_country: item?.country || null,
      requested_paise: Number(request.requested_paise),
      fee_paise: Number(request.fee_paise),
      gst_rate_bp: Number(request.gst_rate_bp),
      price_mode: request.price_mode,
      proposed_payable_paise: pricing.payablePaise,
      other_service_lines_paise: pricing.otherServiceLinesPaise,
      service_lines: Array.isArray(request.service_lines) ? request.service_lines : [],
      pax: Array.isArray(request.pax) ? request.pax : [],
      additional_services: Array.isArray(request.additional_services) ? request.additional_services : [],
      pass_through_expenses: Array.isArray(request.pass_through_expenses) ? request.pass_through_expenses : [],
      requested_reason: request.requested_reason,
      validity_hours: request.validity_hours,
    };
  },

  decideByEmailToken: async (token, body) => {
    const tokenHash = hashEmailActionToken(token);
    const existing = await repo.getEmailActionRequest(tokenHash);
    if (!existing) throw new Error('This approval link is invalid, expired, or already used');
    if (existing.status !== 'Pending') throw new Error('This discount request has already been processed');
    const decision = validateEmailActionDecision(body, existing);
    const row = await repo.decideByEmailToken(tokenHash, {
      ...decision,
      validityHours: existing.validity_hours,
    });
    if (!row) throw new Error('This discount request was already processed or the approval link expired');
    await notifyDecision(row, decision.action);
    return row;
  },

  createInvoiceForApprovedRequest: async (id, actor) => {
    if (actor?.role !== 'chairman') throw new Error('Only a director can create an invoice from an approved discount');

    const request = await repo.getById(id);
    if (!request) throw new Error('Discount request not found');
    if (request.status !== 'Approved') throw new Error('Only an approved discount can create an invoice');
    if (request.used_at || request.used_invoice_id) throw new Error('This approved discount has already been used');

    const customer = (await pool.query(
      'SELECT id, name, email, state FROM customers WHERE id = $1',
      [request.customer_id]
    )).rows[0];
    const item = await repo.getItem(request.item_id);
    if (!customer || !item) throw new Error('Customer or service missing for approved discount');
    const serviceLines = Array.isArray(request.service_lines) && request.service_lines.length
      ? request.service_lines
      : [{
        item_id: item.id,
        service_name: item.service_name,
        applicant_type: 'Main Applicant',
        quantity: 1,
        unit_price_paise: Number(request.fee_paise),
        amount_paise: Number(request.fee_paise),
      }];

    return invoiceService.createInvoice({
      customer_id: customer.id,
      customer_name: customer.name,
      customer_email: customer.email,
      lead_id: request.lead_id,
      created_by: request.requested_by || actor.id,
      invoice_type: request.price_mode === 'inclusive' ? 'Including Tax' : 'Excluding Tax',
      currency: 'INR',
      invoice_date: new Date().toISOString().slice(0, 10),
      payment_mode: null,
      reference_no: null,
      items: [
        ...serviceLines.map((line) => ({
          item_id: line.item_id,
          description: line.service_name,
          applicant_type: line.applicant_type,
          quantity: Number(line.quantity || 1),
          unit_price: Number(line.unit_price_paise) / 100,
          amount: Number(line.amount_paise) / 100,
          taxable: true,
        })),
        ...(Array.isArray(request.additional_services) ? request.additional_services : []).map((line) => ({
          description: line.description,
          amount: Number(line.amount_paise) / 100,
          taxable: true,
        })),
        ...(Array.isArray(request.pass_through_expenses) ? request.pass_through_expenses : []).map((line) => ({
          description: line.description,
          amount: Number(line.amount_paise) / 100,
          taxable: false,
        })),
      ],
      pax: Array.isArray(request.pax) ? request.pax : [],
      service_type: serviceLines.map((line) => line.service_name).filter(Boolean).join(', '),
      state_by: customer.state || 'Telangana',
      tax_type: String(customer.state || '').toLowerCase() === 'telangana' ? 'CGST_SGST' : 'IGST',
      tax_percent: Number(request.gst_rate_bp) / 100,
      total_amount: Number(request.fee_paise) / 100,
      discount: Number(request.approved_paise) / 100,
      paid_amount: 0,
      due_date: null,
      notes: `Created from approved discount request #${request.id}`,
      discount_request_id: request.id,
      is_discount_only: false,
    }, actor);
  },

  rejectRequest: async (id, body, actor) => {
    const reason = String(body?.reason || '').trim();
    if (!reason) throw new Error('A reason is required to reject a discount');

    const row = await repo.rejectAtomic(id, { reason, decidedBy: actor?.id });
    if (!row) throw new Error('Already processed');
    return row;
  },

  resendMissingApprovalLinks,

  // Run on a schedule: mark expired approvals, then retry failed emails.
  // Passing a request ID limits recovery to that request's notification records.
  runMaintenance: async ({ requestId } = {}) => {
    const expired = requestId ? [] : await repo.expireDue();
    if (!requestId) await repo.deleteExpiredEmailActionTokens();
    const resent = requestId ? 0 : await resendMissingApprovalLinks();

    const failed = await repo.retryableNotifications(requestId);
    let retried = 0;
    for (const entry of failed) {
      if (entry.attempts >= MAX_EMAIL_ATTEMPTS) continue;
      try {
        const request = await repo.getById(entry.request_id);
        if (!request || !entry.recipient) continue;
        if (entry.kind === 'discount_requested_directors' && request.status !== 'Pending') {
          await repo.updateNotification(entry.id, {
            status: 'Held',
            attempts: entry.attempts,
            lastError: 'discount request is no longer pending',
          });
          continue;
        }
        if (entry.kind === 'discount_approved_customer' && request.status !== 'Approved') {
          await repo.updateNotification(entry.id, {
            status: 'Held',
            attempts: entry.attempts,
            lastError: 'discount approval is no longer active',
          });
          continue;
        }
        let token;
        if (entry.kind === 'discount_requested_directors') {
          token = createEmailActionToken();
          await repo.createEmailActionToken({
            requestId: request.id,
            tokenHash: hashEmailActionToken(token),
            recipient: entry.recipient,
            expiresAt: new Date(Date.now() + EMAIL_ACTION_TOKEN_HOURS * 60 * 60 * 1000),
          });
        }
        const email = await buildEmail(entry.kind, request, token);
        // Send directly and update the SAME log row (not a new one).
        await transporter.sendMail({
          from: `"VJC Overseas" <${process.env.EMAIL_USER_INVOICE || process.env.EMAIL_USER}>`,
          to: entry.recipient,
          subject: email.subject,
          html: email.html,
        });
        await repo.updateNotification(entry.id, { status: 'Sent', attempts: entry.attempts + 1, lastError: null });
        retried += 1;
      } catch (err) {
        await repo.updateNotification(entry.id, {
          status: 'Failed', attempts: entry.attempts + 1,
          lastError: String(err.message || err).slice(0, 500),
        });
      }
    }
    return { expired, retried, resent };
  },
};

module.exports = discountService;
