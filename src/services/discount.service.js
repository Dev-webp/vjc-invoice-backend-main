const repo = require('../repositories/discount.repository');
const transporter = require('../config/email');
const invoiceService = require('./invoice.service');
const pool = require('../config/db');
const { validateDiscountRequest, computeExpiry, formatIST } = require('../utils/discountRules');
const { priceCharge, toPaise, formatRupees } = require('../utils/pricing');

const MAX_EMAIL_ATTEMPTS = 5;

// Net base / GST / payable for a discount, using the service's own mode and rate.
// For exclusive services the discount comes off the base; for inclusive it comes off the gross.
const previewFor = (item, discountPaise) => {
  const priced = priceCharge({
    mode: item.price_mode,
    feePaise: toPaise(item.price),
    discountPaise,
    rateBp: Number(item.gst_rate_bp),
  });
  return {
    base: formatRupees(priced.base),
    gst: formatRupees(priced.gst),
    payable: formatRupees(priced.payable),
  };
};

// Builds the subject and HTML for each kind of email. Kept in one place so a
// failed email can be rebuilt and re-sent from the log.
const buildEmail = async (kind, request) => {
  const lead = await repo.getLeadContact(request.lead_id);
  const item = await repo.getItem(request.item_id);
  const leadName = lead?.lead_name || 'Lead';
  const serviceName = item?.service_name || 'Service';
  const requested = formatRupees(request.requested_paise);

  if (kind === 'discount_requested_directors') {
    const p = previewFor(item, request.requested_paise);
    return {
      subject: `Discount request #${request.id} needs approval — ${leadName}`,
      html: `<p>A discount of INR ${requested} is requested for <b>${leadName}</b> (${serviceName}).</p>
             <p>Net base ${p.base}, GST ${p.gst}, payable ${p.payable}.</p>
             <p>Reason: ${request.requested_reason}. Validity after approval: ${request.validity_hours} hours.</p>`,
    };
  }

  const approved = formatRupees(request.approved_paise);
  const p = previewFor(item, request.approved_paise);
  const expiry = formatIST(request.expires_at);

  if (kind === 'discount_approved_consultant') {
    return {
      subject: `Discount approved — ${leadName} (${serviceName})`,
      html: `<p>The discount request #${request.id} for <b>${leadName}</b> is approved.</p>
             <p>Service: ${serviceName}. Original price: INR ${formatRupees(toPaise(item.price))}.</p>
             <p>Approved discount: INR ${approved}. Net amount ${p.base}, GST ${p.gst}, payable ${p.payable}.</p>
             <p>Valid until: ${expiry}.</p>`,
    };
  }

  if (kind === 'discount_approved_customer') {
    return {
      subject: 'Your VJC Overseas discount has been approved',
      html: `<p>Congratulations! Your discount for ${serviceName} has been approved. Your total payable amount is INR ${p.payable} including GST.</p>
             <p>This offer is valid until ${expiry}. Please complete the required payment within this period using our official payment channels.</p>
             <p>${process.env.DISCOUNT_PAYMENT_INSTRUCTIONS}</p>
             <p>Contact your consultant for assistance.</p>`,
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
  const to = await repo.getChairmanEmails();
  if (to.length === 0) {
    await repo.logNotification({ requestId: request.id, recipient: null, kind: 'discount_requested_directors', status: 'Held', lastError: 'no chairman email' });
    return;
  }
  const email = await buildEmail('discount_requested_directors', request);
  for (const addr of to) {
    await sendLogged({ requestId: request.id, to: addr, kind: 'discount_requested_directors', ...email });
  }
};

// After approval: consultant and customer. A customer with no email address is
// flagged for collection; a missing payment-instructions setting holds the customer email.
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
  if (!process.env.DISCOUNT_PAYMENT_INSTRUCTIONS) {
    await repo.logNotification({ requestId: request.id, recipient: lead.email, kind: 'discount_approved_customer', status: 'Held', lastError: 'DISCOUNT_PAYMENT_INSTRUCTIONS not set' });
    return;
  }
  const customerMail = await buildEmail('discount_approved_customer', request);
  await sendLogged({ requestId: request.id, to: lead.email, kind: 'discount_approved_customer', ...customerMail });
};

const { customerGateErrors } = require('../utils/customerGate');

// Auto-creates the invoice from an approved discount (spec: approval → invoice).
// Only GST-exclusive services are supported — the invoice checker rejects
// inclusive approvals, so those are logged and skipped rather than failing
// the approval itself.
const createInvoiceFromApproval = async (request, actor) => {
  if (request.price_mode !== 'exclusive') {
    await repo.logNotification({
      requestId: request.id, recipient: null,
      kind: 'invoice_auto_created', status: 'Held',
      lastError: 'inclusive-priced services cannot auto-create invoices yet',
    });
    return null;
  }

  const customer = await pool.query(
    'SELECT id, name, email, state FROM customers WHERE id = $1', [request.customer_id]
  ).then((r) => r.rows[0]);
  const item = await repo.getItem(request.item_id);
  if (!customer || !item) throw new Error('Customer or service missing for approved discount');

  const invoice = await invoiceService.createInvoice({
    customer_id: customer.id,
    customer_name: customer.name,
    customer_email: customer.email,
    lead_id: request.lead_id,
    created_by: request.requested_by || actor?.id || null,
    invoice_type: 'Excluding Tax',
    currency: 'INR',
    invoice_date: new Date().toISOString().slice(0, 10),
    payment_mode: null,
    reference_no: null,
    items: [{ description: item.service_name, amount: Number(request.fee_paise) / 100, taxable: true }],
    pax: [],
    service_type: item.service_name,
    state_by: customer.state || 'Telangana',
    tax_type: String(customer.state || '').toLowerCase() === 'telangana' ? 'CGST_SGST' : 'IGST',
    tax_percent: Number(request.gst_rate_bp) / 100,
    total_amount: Number(request.fee_paise) / 100,
    discount: Number(request.approved_paise ?? request.requested_paise) / 100,
    paid_amount: 0,
    due_date: null,
    notes: `Auto-created from approved discount request #${request.id}`,
    discount_request_id: request.id,
    is_discount_only: false,
  });

  await repo.logNotification({
    requestId: request.id, recipient: null,
    kind: 'invoice_auto_created', status: 'Sent',
    lastError: `invoice ${invoice.invoice_number} created`,
  });
  return invoice;
};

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

    const requestedPaise = toPaise(body.requested_discount);
    const preview = previewFor(item, requestedPaise); // throws if discount > fee

    const request = await repo.create({
      lead_id: body.lead_id,
      item_id: body.item_id,
      item_version: item.version,
      price_mode: item.price_mode,
      gst_rate_bp: item.gst_rate_bp,
      fee_paise: toPaise(item.price),
      requested_paise: requestedPaise,
      requested_by: actor?.id,
      requested_reason: String(body.reason).trim(),
      validity_hours: Number(body.validity_hours),
      customer_id: customer.id,
    });

    await notifyDirectors(request);
    return { request, preview };
  },

  listRequests: async (actor) => repo.list({ role: actor?.role, userId: actor?.id }),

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

    try {
      await notifyApproval(row);
    } catch (err) {
      console.error('Discount approval emails failed (approval kept):', err.message);
    }

    // Auto-create the invoice from the approved discount. Failures are logged
    // but never roll back the approval — staff can still create it manually.
    try {
      await createInvoiceFromApproval(row, actor);
    } catch (err) {
      console.error('Auto invoice creation failed (approval kept):', err.message);
      await repo.logNotification({
        requestId: row.id, recipient: null,
        kind: 'invoice_auto_created', status: 'Failed', lastError: err.message,
      }).catch(() => {});
    }
    return row;
  },

  rejectRequest: async (id, body, actor) => {
    const reason = String(body?.reason || '').trim();
    if (!reason) throw new Error('A reason is required to reject a discount');

    const row = await repo.rejectAtomic(id, { reason, decidedBy: actor?.id });
    if (!row) throw new Error('Already processed');
    return row;
  },

  // Run on a schedule: mark expired approvals, then retry failed emails.
  runMaintenance: async () => {
    const expired = await repo.expireDue();

    const failed = await repo.failedNotifications();
    let retried = 0;
    for (const entry of failed) {
      if (entry.attempts >= MAX_EMAIL_ATTEMPTS) continue;
      try {
        const request = await repo.getById(entry.request_id);
        if (!request || !entry.recipient) continue;
        const email = await buildEmail(entry.kind, request);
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
    return { expired, retried };
  },
};

module.exports = discountService;
