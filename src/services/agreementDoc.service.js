// Digital service agreements. Draft -> Generated (locked) -> Signed, or Cancelled.
const crypto = require('crypto');
const repo = require('../repositories/agreement.repository');
const emailService = require('./email.service');
const rules = require('../utils/agreementRules');
const F = require('../utils/agreementFields');
const { render, calibration, TEMPLATES } = require('../agreements');
const sourceTemplateDefaults = {
  ...require('../agreements/sourceTemplates.json'),
  GOC: require('../agreements/legacyGocTemplate.json'),
};
const { signPage } = require('../agreements/signPage');
const { listBranches } = require('../agreements/branches');
const { buildInvoiceAllocation } = require('../utils/applicantAllocations');
const agreementServiceMapping = require('../utils/agreementServiceMapping');

class AgreementError extends Error {
  constructor(message, status = 400, extra = {}) { super(message); this.status = status; Object.assign(this, extra); }
}

const OTP_TTL_MS = 10 * 60 * 1000;
const OTP_SESSION_TTL_MS = 15 * 60 * 1000;
const CUSTOMER_CONSENT_TEXT = 'I have reviewed this agreement and consent to sign it electronically.';
const validEmail = (value) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(value || '').trim());
const maskEmail = (email) => {
  const [local, domain] = String(email || '').split('@');
  return local && domain ? `${local.slice(0, 1)}***@${domain}` : '';
};
const otpPepper = () => {
  const value = process.env.AGREEMENT_OTP_SECRET || process.env.JWT_SECRET;
  if (!value) throw new AgreementError('Agreement email verification is not configured', 503);
  return value;
};
const hmac = (purpose, agreementId, value) => crypto
  .createHmac('sha256', otpPepper())
  .update(`${purpose}:${agreementId}:${value}`)
  .digest('hex');
const sameHash = (left, right) => {
  const a = Buffer.from(String(left || ''), 'hex');
  const b = Buffer.from(String(right || ''), 'hex');
  return a.length === b.length && a.length > 0 && crypto.timingSafeEqual(a, b);
};
const signingLinkFor = (token) => {
  const configured = String(process.env.AGREEMENT_SIGNING_BASE_URL || '').trim().replace(/\/+$/, '');
  if (configured) return `${configured}/${encodeURIComponent(token)}`;
  const apiUrl = String(process.env.INVOICE_API_PUBLIC_URL || '').trim().replace(/\/+$/, '');
  if (apiUrl) return `${apiUrl}/agreements/public/${encodeURIComponent(token)}`;
  const appUrl = String(process.env.INVOICE_APP_PUBLIC_URL || '').trim().replace(/\/+$/, '');
  if (appUrl) return `${appUrl}/api/agreements/public/${encodeURIComponent(token)}`;
  if (process.env.NODE_ENV !== 'production') {
    return `http://localhost:${Number(process.env.PORT) || 5000}/api/agreements/public/${encodeURIComponent(token)}`;
  }
  throw new AgreementError('Agreement signing URL is not configured', 503);
};

const mustTemplate = async (key) => {
  const t = await repo.getTemplate(key);
  if (!t || !t.active || !TEMPLATES[key]) throw new AgreementError('Unknown or inactive agreement service', 404);
  return t;
};
const renderTemplate = (serviceKey, fields, template) => render(
  serviceKey,
  fields,
  template.defaults || {},
  {
    templatePages: template.source_content?.pages,
    templateVersion: Number(template.version),
  },
);
const listEditableTemplates = async () => (await repo.listTemplates())
  .filter((template) => Object.prototype.hasOwnProperty.call(sourceTemplateDefaults, template.service_key))
  .map((template) => ({
    service_key: template.service_key,
    name: template.name,
    version: template.version,
    updated_at: template.updated_at,
    pages: template.source_content?.pages || sourceTemplateDefaults[template.service_key].pages,
  }));
const updateTemplateContent = async ({ serviceKey, name, pages, userId }) => {
  const template = await mustTemplate(serviceKey);
  const original = sourceTemplateDefaults[serviceKey];
  if (!original) throw new AgreementError('This agreement template does not support text editing', 400);

  const cleanName = String(name || '').trim();
  if (!cleanName || cleanName.length > 120) {
    throw new AgreementError('Template name must be between 1 and 120 characters', 400);
  }
  if (!Array.isArray(pages) || pages.length < 1 || pages.length > 10) {
    throw new AgreementError('A template must contain between 1 and 10 pages', 400);
  }
  const cleanPages = pages.map((page) => typeof page === 'string' ? page.replace(/\r\n?/g, '\n').trim() : '');
  if (cleanPages.some((page) => !page || page.length > 20000) || cleanPages.join('\n').length > 60000) {
    throw new AgreementError('Each page must contain text and be no longer than 20,000 characters', 400);
  }

  const sample = F.buildDraftFields({
    customer: {
      name: 'Template Preview Client',
      father_name: 'Template Preview Parent',
      email: 'preview@example.com',
      phone: '0000000000',
      passport_number: 'TEMPLATE123',
      customer_id: 'TEMPLATE-PREVIEW',
      address: 'Template Preview Address',
    },
    invoice: {
      invoice_number: 'TEMPLATE-PREVIEW',
      service_type: cleanName,
      total_amount: 1000,
      paid_amount: 0,
      grand_total: 1000,
    },
    lead: {},
    template: {
      service_key: serviceKey,
      name: cleanName,
      defaults: {
        ...template.defaults,
        country: template.defaults?.country || 'Canada',
        visa_type: template.defaults?.visa_type || 'PR',
        service_label: template.defaults?.service_label || cleanName,
        blocked_account_text: template.defaults?.blocked_account_text || 'As per applicable requirements',
        refund_days_text: template.defaults?.refund_days_text || 'As per applicable requirements',
      },
    },
    now: new Date('2026-01-01T00:00:00.000Z'),
  });
  try {
    TEMPLATES[serviceKey].pages(F.withWords(sample), cleanPages);
  } catch (error) {
    throw new AgreementError(`Template cannot be rendered: ${error.message}`, 400);
  }

  const updated = await repo.updateTemplateContent(serviceKey, cleanName, { pages: cleanPages }, userId);
  return {
    service_key: updated.service_key,
    name: updated.name,
    version: updated.version,
    updated_at: updated.updated_at,
    pages: updated.source_content.pages,
  };
};
const mustInvoice = async (id) => {
  const inv = await repo.getInvoice(id);
  if (!inv) throw new AgreementError('Invoice not found', 404);
  if (!['Approved', 'Paid'].includes(String(inv.status))) {
    throw new AgreementError('The invoice must be approved before an agreement can be created', 409);
  }
  return inv;
};
const mustAgreement = async (id) => {
  const a = await repo.get(id);
  if (!a) throw new AgreementError('Agreement not found', 404);
  return a;
};
const clean = (a) => a; // metadata only: the PDF and the signed file are never in this object

const paidDateOf = (inv) => (inv.verified_paid_date ? String(inv.verified_paid_date).slice(0, 10) : null);
const invoiceSnapshotOf = (invoice) => {
  let snapshot = invoice.price_snapshot;
  if (typeof snapshot === 'string') {
    try { snapshot = JSON.parse(snapshot); } catch { snapshot = null; }
  }
  return snapshot && typeof snapshot === 'object' && !Array.isArray(snapshot) ? snapshot : null;
};
const discountCodeOf = (invoice) => {
  const snapshot = invoiceSnapshotOf(invoice);
  return String(
    invoice.approved_discount_code || invoice.discount_code || invoice.discount_request_code
    || snapshot?.discount_code || '',
  ).trim();
};
const currentInvoiceDisplayFields = (fields, invoice, allocation) => {
  const snapshot = invoiceSnapshotOf(invoice);
  const rate = Number(invoice.tax_percent || (snapshot?.rate_bp != null ? Number(snapshot.rate_bp) / 100 : 0));
  const rateText = Number.isFinite(rate) && rate > 0 ? String(Number(rate.toFixed(2))) : '';
  const gstLabel = !rateText
    ? 'Applicable GST'
    : `Applicable GST (${rateText} %)`;
  return {
    ...fields,
    approved_discount_code: discountCodeOf(invoice),
    service_charges: allocation.service_charges,
    approved_discount: allocation.approved_discount,
    visa_third_party_charges: allocation.visa_third_party_charges,
    gst_amount: allocation.gst_amount,
    gst_percent: Number(invoice.tax_percent || 0),
    tax_type: invoice.tax_type || '',
    total_amount: allocation.total_amount,
    payments_received: allocation.payments_received,
    paid_amount: allocation.payments_received,
    outstanding_balance: allocation.outstanding_balance,
    due_amount: allocation.outstanding_balance,
    paid_date: allocation.paid_date || paidDateOf(invoice) || '',
    due_date: allocation.outstanding_balance > 0 ? allocation.due_date || '' : '',
    payment_mode: invoice.payment_mode || fields.payment_mode,
    invoice_breakdown: {
      standard_service_fee_paise: allocation.standard_service_fee_paise,
      approved_discount_paise: allocation.approved_discount_paise,
      net_service_fee_paise: allocation.net_service_fee_paise,
      visa_third_party_charges_paise: allocation.visa_third_party_charges_paise,
      taxable_value_paise: allocation.taxable_value_paise,
      gst_amount_paise: allocation.gst_amount_paise,
      total_amount_paise: allocation.total_amount_paise,
      payments_received_paise: allocation.payments_received_paise,
      outstanding_balance_paise: allocation.outstanding_balance_paise,
      gst_label: gstLabel,
    },
  };
};

const invoiceAllocation = async (inv) => {
  const customer = await repo.getCustomer(inv.customer_id);
  try {
    const invoiceItems = Array.isArray(inv.items) ? inv.items : (() => {
      try { return JSON.parse(inv.items || '[]'); } catch { return []; }
    })();
    const legacyItems = invoiceItems.filter((item) => item?.item_id != null
      && !Object.prototype.hasOwnProperty.call(item, 'agreement_service_key'));
    const hasServiceItem = invoiceItems.some((item) => item?.item_id != null);
    const legacyInvoiceItem = !hasServiceItem && inv.item_id != null ? [{ item_id: inv.item_id }] : [];
    const itemIds = agreementServiceMapping.itemIds([...legacyItems, ...legacyInvoiceItem]);
    const mappings = itemIds.length ? await repo.getAgreementTemplateMappings(itemIds) : [];
    const invoiceItemId = Number(inv.item_id);
    const mappedInvoice = {
      ...inv,
      items: agreementServiceMapping.hydrateLegacy(invoiceItems, mappings),
      agreement_service_key: mappings.find((item) => Number(item.id) === invoiceItemId)?.agreement_service_key || null,
    };
    return buildInvoiceAllocation(mappedInvoice, { customerName: customer?.name, customerEmail: customer?.email });
  } catch (e) {
    if (e instanceof AgreementError) throw e;
    if (e.code === '42703' && String(e.message).includes('agreement_service_key')) {
      throw new AgreementError('Agreement service mapping is not installed. Apply sql/2026-12-30_item_agreement_template_mapping.sql first.', 503);
    }
    throw new AgreementError(e.message, 409, { problems: e.problems || [] });
  }
};

const draftFor = async (inv, template, allocation) => {
  const [customer, lead] = await Promise.all([repo.getCustomer(inv.customer_id), repo.getLead(inv.lead_id)]);
  if (!customer) throw new AgreementError('Customer not found', 404);
  const allocatedInvoice = {
    ...inv,
    subtotal: allocation.service_charges,
    discount: allocation.approved_discount,
    approved_discount_code: discountCodeOf(inv),
    visa_third_party_charges: allocation.visa_third_party_charges,
    tax_amount: allocation.gst_amount,
    grand_total: allocation.total_amount,
    total_amount: allocation.total_amount,
    paid_amount: allocation.payments_received,
    verified_paid_amount: allocation.payments_received,
    balance_amount: allocation.outstanding_balance,
    due_date: allocation.due_date || null,
    service_type: allocation.service_line.description || inv.service_type,
  };
  const fields = currentInvoiceDisplayFields(F.buildDraftFields({
    customer,
    lead: lead || {},
    invoice: allocatedInvoice,
    template,
    paidDate: allocation.paid_date || paidDateOf(inv),
    applicant: { ...allocation.applicant, index: allocation.applicant_index },
  }), inv, allocation);
  fields.applicant_index = allocation.applicant_index;
  fields.service_line_key = allocation.service_line_key;
  fields.applicant_role = allocation.applicant.applicant_type;
  fields.service_line_label = allocation.service_line.description || fields.service_label;
  fields.service_label = fields.service_line_label;
  fields.invoice_total_amount = allocation.total_amount;
  return { customer, lead, fields };
};

const listServices = async () => (await repo.listTemplates()).filter((t) => TEMPLATES[t.service_key])
  .map((t) => ({ service_key: t.service_key, name: t.name, version: t.version, defaults: t.defaults }));

const servicesForInvoice = async (invoiceId) => {
  const inv = await mustInvoice(invoiceId);
  const plan = await invoiceAllocation(inv);
  const serviceKeys = new Set(plan.serviceLines.map(({ item }) => item.agreement_service_key).filter(Boolean));
  return (await listServices()).filter((service) => serviceKeys.has(service.service_key));
};

const invoiceServiceOptions = async (invoiceId) => {
  const inv = await mustInvoice(invoiceId);
  const plan = await invoiceAllocation(inv);
  const allServices = await listServices();
  const serviceKeys = new Set(plan.serviceLines.map(({ item }) => item.agreement_service_key).filter(Boolean));
  return {
    services: allServices.filter((service) => serviceKeys.has(service.service_key)),
    all_services: allServices,
    unmapped_service_line_keys: plan.serviceLines
      .filter(({ item }) => !item.agreement_service_key)
      .map(({ item }) => item.line_key),
  };
};

const allocationForAgreement = (plan, serviceKey, applicantIndex, serviceLineKey, allowUnmappedTemplate = false) => {
  const allocation = plan.allocations.find((entry) => (
    entry.applicant_index === applicantIndex && entry.service_line_key === serviceLineKey
  ));
  if (!allocation) throw new AgreementError('This applicant is not assigned to the selected invoice service line', 422);
  if (allocation.service_line.agreement_service_key !== serviceKey) {
    if (allowUnmappedTemplate) return allocation;
    throw new AgreementError('The selected invoice service line is not mapped to this agreement template. Check the service mapping before creating the agreement.', 422);
  }
  return allocation;
};

// What the form shows: the prefilled values, the branches, and any live agreement already there.
const prefill = async (invoiceId, serviceKey, applicantIndex = null, serviceLineKey = null, listOnly = false, allowUnmappedTemplate = false) => {
  const template = await mustTemplate(serviceKey);
  const inv = await mustInvoice(invoiceId);
  const plan = await invoiceAllocation(inv);
  const serviceLines = plan.serviceLines
    .filter(({ item }) => allowUnmappedTemplate || item.agreement_service_key === serviceKey)
    .map(({ item }) => ({
    line_key: item.line_key,
    description: item.description || 'Service',
    agreement_service_key: item.agreement_service_key,
    applicant_type: item.applicant_type,
    quantity: Number(item.quantity),
    amount: Number(item.amount),
    assigned_applicants: plan.allocations
      .filter((entry) => entry.service_line_key === item.line_key)
      .map((entry) => entry.applicant_index),
  }));
  const eligibleApplicantIndexes = new Set(serviceLines.flatMap((line) => line.assigned_applicants));
  const applicants = plan.applicants
    .map((applicant, index) => ({
      index,
      name: applicant.name,
      email: applicant.email,
      applicant_type: applicant.applicant_type,
      service_line_keys: applicant.service_line_keys,
    }))
    .filter((applicant) => eligibleApplicantIndexes.has(applicant.index));
  if (listOnly) {
    return { existing: null, fields: null, applicants, service_lines: serviceLines, branches: listBranches() };
  }
  if (applicantIndex === null && !serviceLineKey) {
    applicantIndex = 0;
    serviceLineKey = serviceLines[0]?.line_key || '';
  }
  if (applicantIndex === null || !serviceLineKey) {
    throw new AgreementError('Choose an applicant and an assigned invoice service line', 400);
  }
  const allocation = allocationForAgreement(plan, serviceKey, applicantIndex, serviceLineKey, allowUnmappedTemplate);
  const existing = await repo.getLive(inv.id, serviceKey, applicantIndex, serviceLineKey);
  const { fields } = await draftFor(inv, template, allocation);
  return {
    existing: existing || null,
    fields,
    applicants,
    service_lines: serviceLines,
    branches: listBranches(),
    invoice_total: allocation.total_amount,
  };
};

const createDraft = async ({ invoiceId, serviceKey, applicantIndex = 0, serviceLineKey = 'primary', allowUnmappedTemplate = false, edits = {}, userId }) => {
  const template = await mustTemplate(serviceKey);
  const inv = await mustInvoice(invoiceId);
  if (!Number.isInteger(applicantIndex) || applicantIndex < 0 || !serviceLineKey) {
    throw new AgreementError('Choose an applicant and an assigned invoice service line', 400);
  }
  const plan = await invoiceAllocation(inv);
  const allocation = allocationForAgreement(plan, serviceKey, applicantIndex, serviceLineKey, allowUnmappedTemplate);
  if (await repo.getLive(inv.id, serviceKey, applicantIndex, serviceLineKey)) {
    throw new AgreementError('An agreement already exists for this applicant, service and invoice line', 409);
  }
  const { fields } = await draftFor(inv, template, allocation);
  const merged = F.applyEdits(fields, edits);
  merged.manual_template_override = allocation.service_line.agreement_service_key !== serviceKey;
  const signToken = crypto.randomBytes(20).toString('hex');
  let row;
  try {
    row = await repo.insertDraft({
      customerId: inv.customer_id,
      leadId: inv.lead_id,
      invoiceId: inv.id,
      serviceKey,
      applicantIndex,
      serviceLineKey,
      version: template.version,
      fields: merged,
      userId,
      signToken,
    });
  } catch (e) {
    if (e.code === '23505') throw new AgreementError('An agreement already exists for this applicant, service and invoice line', 409);
    throw e;
  }
  await repo.addEvent(row.id, 'Draft created', userId, {
    applicant_index: applicantIndex,
    service_line_key: serviceLineKey,
  });
  return view(row.id, inv);
};

const view = async (id, inv) => {
  const a = await mustAgreement(id);
  const invoice = inv || (await repo.getInvoice(a.invoice_id));
  let fields = { ...a.fields };
  if (a.status === 'Draft' && invoice) {
    const plan = await invoiceAllocation(invoice);
    const allocation = allocationForAgreement(plan, a.service_key, a.applicant_index, a.service_line_key, true);
    fields = currentInvoiceDisplayFields(fields, invoice, allocation);
  }
  let words = null;
  try { words = { total: F.withWords(fields).total_words, paid: F.withWords(fields).paid_words, due: F.withWords(fields).due_words }; } catch { /* amount not valid yet */ }
  return {
    agreement: clean({ ...a, fields }),
    words,
    problems: a.status === 'Draft' ? F.validateFields(fields, a.service_key) : [],
    warnings: F.compareWithInvoice(a.fields, invoice || {}),
  };
};

const updateDraft = async ({ id, edits, userId }) => {
  const a = await mustAgreement(id);
  if (!rules.canEdit(a)) throw new AgreementError('This agreement is locked and cannot be edited', 409);
  const invoice = await repo.getInvoice(a.invoice_id);
  const plan = await invoiceAllocation(invoice);
  const allocation = allocationForAgreement(plan, a.service_key, a.applicant_index, a.service_line_key, true);
  const next = F.applyEdits(currentInvoiceDisplayFields(a.fields, invoice, allocation), edits);
  next.manual_template_override = allocation.service_line.agreement_service_key !== a.service_key;
  if (Number(next.payments_received ?? next.paid_amount) > 0 && invoice?.verified_paid_date) {
    next.paid_date = String(invoice.verified_paid_date).slice(0, 10);
  }
  if (!(await repo.updateDraftFields(id, next))) throw new AgreementError('This agreement is locked and cannot be edited', 409);
  await repo.addEvent(id, 'Draft edited', userId, { keys: Object.keys(edits || {}) });
  return view(id);
};

// Preview of a Draft (same pages as the final). Not stored.
const previewPdf = async (id) => {
  const a = await mustAgreement(id);
  const invoice = await repo.getInvoice(a.invoice_id);
  if (!invoice) throw new AgreementError('Invoice not found', 404);
  const plan = await invoiceAllocation(invoice);
  const allocation = allocationForAgreement(plan, a.service_key, a.applicant_index, a.service_line_key, true);
  const t = await mustTemplate(a.service_key);
  const fields = currentInvoiceDisplayFields(a.fields, invoice, allocation);
  const r = await renderTemplate(a.service_key, fields, t);
  return r.pdf;
};

const generate = async ({ id, userId }) => {
  const a = await mustAgreement(id);
  if (!rules.canGenerate(a)) throw new AgreementError('This agreement has already been generated', 409);
  const customer = await repo.getCustomer(a.customer_id);
  const customerEmail = String(customer?.email || '').trim();
  if (!validEmail(customerEmail)) {
    throw new AgreementError('Add a valid registered customer email before generating the agreement', 409);
  }
  if (!a.sign_token) throw new AgreementError('Agreement signing link is not configured', 503);
  const signLink = signingLinkFor(a.sign_token);
  const invoice = await mustInvoice(a.invoice_id);
  const plan = await invoiceAllocation(invoice);
  const allocation = allocationForAgreement(plan, a.service_key, a.applicant_index, a.service_line_key, true);
  const fields = currentInvoiceDisplayFields(a.fields, invoice, allocation);
  const problems = F.validateFields(fields, a.service_key);
  if (problems.length) throw new AgreementError('Please complete the agreement first', 422, { problems });
  const t = await mustTemplate(a.service_key);
  let r;
  try { r = await renderTemplate(a.service_key, fields, t); }
  catch (e) { if (e.code === 'AGREEMENT_OVERFLOW') throw new AgreementError(e.message, 422, { problems: [e.message] }); throw e; }
  const sha = crypto.createHash('sha256').update(r.pdf).digest('hex');

  const c = await repo.pool.connect();
  let no;
  try {
    await c.query('BEGIN');
    const locked = await repo.getForUpdate(id, c);
    if (!locked || locked.status !== 'Draft') throw new AgreementError('This agreement has already been generated', 409);
    const n = await repo.nextNumber(c);
    no = `VJC-AGR-${fields.agreement_date.slice(0, 4)}-${String(n).padStart(5, '0')}`;
    const generatedFields = { ...fields, sign_zones: r.signZones || [] };
    await repo.markGenerated(c, { id, agreementNo: no, pdf: r.pdf, sha, userId, fields: generatedFields, templateVersion: r.version });
    if (a.applicant_index === 0) await repo.saveCustomerExtras(c, a.customer_id, fields);
    await repo.addEvent(id, 'Generated', userId, { agreement_no: no, sha256: sha, template_version: r.version }, c);
    await c.query('COMMIT');
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally { c.release(); }

  try {
    await emailService.sendAgreementSigningLink({
      customer_name: customer.name,
      customer_email: customerEmail,
      agreement_number: no,
      sign_link: signLink,
    });
    await repo.addEvent(id, 'Signing link emailed to registered customer', userId, {
      email: customerEmail,
      template_version: r.version,
    });
  } catch (error) {
    await repo.addEvent(id, 'Signing link email failed', userId, {
      email: customerEmail,
      error_code: error.code || 'EMAIL_DELIVERY_FAILED',
    });
    throw new AgreementError('Agreement generated, but the signing email could not be sent. Use Resend signing link to retry.', 502);
  }
  return view(id);
};

const resendSigningLink = async ({ id, userId }) => {
  const a = await mustAgreement(id);
  if (a.status !== 'Generated') throw new AgreementError('Only an unsigned generated agreement can receive a signing link', 409);
  const customer = await repo.getCustomer(a.customer_id);
  const customerEmail = String(customer?.email || '').trim();
  if (!validEmail(customerEmail)) throw new AgreementError('The registered customer email is missing or invalid', 409);
  const signLink = signingLinkFor(a.sign_token);
  try {
    await emailService.sendAgreementSigningLink({
      customer_name: customer.name,
      customer_email: customerEmail,
      agreement_number: a.agreement_no,
      sign_link: signLink,
    });
  } catch (error) {
    await repo.addEvent(id, 'Signing link resend failed', userId, {
      email: customerEmail,
      error_code: error.code || 'EMAIL_DELIVERY_FAILED',
    });
    throw new AgreementError('The signing email could not be sent. Please try again or contact support.', 502);
  }
  await repo.addEvent(id, 'Signing link resent to registered customer', userId, {
    email: customerEmail,
    template_version: a.template_version,
  });
  return { sent: true, email: maskEmail(customerEmail) };
};

const downloadPdf = async ({ id, userId }) => {
  const a = await repo.getPdf(id);
  if (!a) throw new AgreementError('Agreement not found', 404);
  if (!rules.canDownload(a)) throw new AgreementError('The agreement has not been generated yet', 409);
  await repo.addEvent(id, 'PDF downloaded', userId);
  return { buffer: a.pdf_data, name: `${a.agreement_no}.pdf` };
};

const detectMime = (buf) => {
  if (!buf || buf.length < 4) return null;
  if (buf.slice(0, 4).toString() === '%PDF') return 'application/pdf';
  if (buf[0] === 0x89 && buf.slice(1, 4).toString() === 'PNG') return 'image/png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  return null;
};

const downloadSigned = async ({ id, userId }) => {
  const a = await repo.getSignedFile(id);
  if (!a || a.status !== 'Signed') throw new AgreementError('No signed copy yet', 404);
  await repo.addEvent(id, 'Signed copy downloaded', userId);
  return { buffer: a.signed_file_data, name: a.signed_file_name, mime: a.signed_file_mime };
};

const uploadSigned = async ({ id, method = 'Uploaded', file, userId }) => {
  const agreement = await mustAgreement(id);
  if (!rules.canUploadSignedFile(agreement)) {
    throw new AgreementError('Only a generated or signed agreement can receive a signed PDF', 409);
  }
  if (!file) throw new AgreementError('Attach the signed agreement PDF', 400);
  const real = detectMime(file.buffer);
  const bad = rules.validateSignedUpload({ method, mime: real, size: file.size });
  if (bad) throw new AgreementError(bad, 400);
  if (real !== 'application/pdf') throw new AgreementError('The signed agreement must be a PDF', 400);
  if (!Number.isSafeInteger(Number(userId)) || Number(userId) <= 0) {
    throw new AgreementError('The authenticated user could not be identified', 401);
  }
  if (agreement.status === 'Signed') {
    const invoice = await repo.getInvoice(agreement.invoice_id);
    if (invoice?.sent_to_ops) {
      throw new AgreementError('This agreement has already been sent to Ops and cannot be replaced', 409);
    }
  }

  const signerName = String(agreement.fields?.client_name || agreement.signer_name || '').trim();
  if (!signerName) throw new AgreementError('Customer name is missing from this agreement', 409);
  const fileName = `${agreement.agreement_no}-signed.pdf`;
  const signedHash = crypto.createHash('sha256').update(file.buffer).digest('hex');
  const saved = await repo.saveManualSignedFile({
    id,
    method,
    signerName,
    fileData: file.buffer,
    fileName,
    fileMime: 'application/pdf',
    signedHash,
    userId: Number(userId),
  });
  if (saved?.blockedByOps) {
    throw new AgreementError('This agreement has already been sent to Ops and cannot be replaced', 409);
  }
  if (!saved) throw new AgreementError('This agreement can no longer receive a signed PDF', 409);
  return view(id);
};

const resendSignedCopy = async ({ id, userId }) => {
  const agreement = await mustAgreement(id);
  if (agreement.status !== 'Signed') throw new AgreementError('Only a signed agreement can be resent', 409);
  const customer = await repo.getCustomer(agreement.customer_id);
  const customerEmail = String(customer?.email || '').trim();
  if (!validEmail(customerEmail)) throw new AgreementError('The registered customer email is missing or invalid', 409);
  const file = await repo.getSignedFile(id);
  if (!file?.signed_file_data) throw new AgreementError('Signed agreement file not found', 404);
  try {
    await emailService.sendSignedAgreementCopy({
      customer_name: customer.name,
      customer_email: customerEmail,
      agreement_number: agreement.agreement_no,
    }, file.signed_file_data);
  } catch (error) {
    await repo.addEvent(id, 'Signed PDF resend failed', userId, {
      email: maskEmail(customerEmail),
      error_code: error.code || 'EMAIL_DELIVERY_FAILED',
    });
    throw new AgreementError('The signed PDF could not be emailed. Please try again or contact support.', 502);
  }
  await repo.addEvent(id, 'Signed PDF resent to registered customer', userId, {
    email: maskEmail(customerEmail),
  });
  return { sent: true, email: maskEmail(customerEmail) };
};

const cancel = async ({ id, reason, role, userId }) => {
  const a = await mustAgreement(id);
  if (!rules.canCancel(a, role)) throw new AgreementError('Only the chairman can cancel a generated or signed agreement', 403);
  const why = String(reason || '').trim();
  if (why.length < 5) throw new AgreementError('Give a reason for cancelling (at least 5 characters)', 400);
  if (!(await repo.markCancelled({ id, reason: why, userId }))) throw new AgreementError('This agreement cannot be cancelled', 409);
  await repo.addEvent(id, 'Cancelled', userId, { reason: why });
  return view(id);
};

// After a cancel, start a fresh draft copied from the cancelled one.
const recreateFromCancelled = async ({ id, userId }) => {
  const a = await mustAgreement(id);
  if (a.status !== 'Cancelled') throw new AgreementError('Only a cancelled agreement can be recreated', 409);
  const invoice = await mustInvoice(a.invoice_id);
  const plan = await invoiceAllocation(invoice);
  allocationForAgreement(plan, a.service_key, a.applicant_index, a.service_line_key, true);
  if (await repo.getLive(a.invoice_id, a.service_key, a.applicant_index, a.service_line_key)) {
    throw new AgreementError('A live agreement already exists', 409);
  }
  const t = await mustTemplate(a.service_key);
  const signToken = crypto.randomBytes(20).toString('hex');
  const row = await repo.insertDraft({
    customerId: a.customer_id,
    leadId: a.lead_id,
    invoiceId: a.invoice_id,
    serviceKey: a.service_key,
    applicantIndex: a.applicant_index,
    serviceLineKey: a.service_line_key,
    version: t.version,
    fields: a.fields,
    replacesId: a.id,
    userId,
    signToken,
  });
  await repo.addEvent(row.id, 'Draft created from cancelled agreement', userId, { replaces: a.id });
  return view(row.id);
};

const calibrationPdf = async (serviceKey) => calibration((await mustTemplate(serviceKey)).defaults || {});

// For the lead drawer: the approved invoices (the button shows only if there is one) and what already exists.
const eligible = async (leadId) => {
  if (!Number.isFinite(Number(leadId))) return { invoices: [], agreements: [] };
  return {
    invoices: await repo.approvedInvoicesForLead(leadId),
    agreements: await repo.list({ leadId }),
  };
};

const listFor = async (q) => (await repo.list(q)).map(clean);
const history = async (id) => repo.events(id);

// The case-officer gate: true only when a Signed agreement exists for this customer and service.
const signedCheck = async ({ customerId, serviceKey }) => {
  const s = await repo.signedFor(customerId, serviceKey);
  return { signed: !!s, agreement_no: s?.agreement_no || null, signed_at: s?.signed_at || null };
};

// ---- Public client signing (token link, no login) ----

const publicAgreement = async (token) => {
  const a = await repo.getByToken(token);
  if (!a) throw new AgreementError('This signing link is not valid', 404);
  if (a.status === 'Draft') throw new AgreementError('This agreement has not been generated yet', 409);
  if (a.status === 'Cancelled') throw new AgreementError('This agreement was cancelled', 409);
  return a;
};

const requestSigningOtp = async ({ token, ip }) => {
  const a = await publicAgreement(token);
  if (a.status !== 'Generated') throw new AgreementError('This agreement is not waiting for a signature', 409);
  const recipient = await repo.getSigningRecipient(token);
  const email = String(recipient?.customer_email || '').trim();
  if (!validEmail(email)) throw new AgreementError('The registered customer email is missing or invalid', 409);

  const code = crypto.randomInt(0, 1_000_000).toString().padStart(6, '0');
  const expiresAt = new Date(Date.now() + OTP_TTL_MS);
  let challenge;
  try {
    challenge = await repo.createSigningOtp({
      agreementId: a.id,
      email,
      otpHash: hmac('otp', a.id, code),
      expiresAt,
      requestedIp: String(ip || '').slice(0, 64),
    });
  } catch (error) {
    if (error.code === 'OTP_COOLDOWN' || error.code === 'OTP_RATE_LIMIT') {
      throw new AgreementError(error.message, 429);
    }
    if (error.code === 'AGREEMENT_NOT_GENERATED') {
      throw new AgreementError('This agreement is not waiting for a signature', 409);
    }
    throw error;
  }

  try {
    await emailService.sendAgreementOtp({
      customerEmail: email,
      customerName: recipient.customer_name,
      agreementNo: a.agreement_no,
      otp: code,
      expiresMinutes: Math.round(OTP_TTL_MS / 60_000),
    });
  } catch (error) {
    await repo.invalidateSigningOtp(challenge.id);
    await repo.addEvent(a.id, 'Email OTP delivery failed', null, {
      email: maskEmail(email),
      ip: String(ip || '').slice(0, 64),
      error_code: error.code || 'EMAIL_DELIVERY_FAILED',
    });
    throw new AgreementError('Could not send the verification code. Please try again later.', 502);
  }

  await repo.addEvent(a.id, 'Email OTP sent to registered customer', null, {
    email: maskEmail(email),
    ip: String(ip || '').slice(0, 64),
    expires_at: challenge.expires_at,
  });
  return { sent: true, email: maskEmail(email), expires_in_seconds: OTP_TTL_MS / 1000 };
};

const verifySigningOtp = async ({ token, otp, ip }) => {
  const a = await publicAgreement(token);
  if (a.status !== 'Generated') throw new AgreementError('This agreement is not waiting for a signature', 409);
  const code = String(otp || '').trim();
  if (!/^\d{6}$/.test(code)) throw new AgreementError('Enter the six-digit email verification code', 400);
  const challenge = await repo.getActiveSigningOtp(a.id);
  if (!challenge) throw new AgreementError('The verification code has expired or has already been used', 400);
  if (Number(challenge.attempt_count) >= 5) {
    throw new AgreementError('Too many incorrect codes. Request a new verification code later', 429);
  }

  if (!sameHash(challenge.otp_hash, hmac('otp', a.id, code))) {
    const attempt = await repo.recordSigningOtpAttempt(challenge.id);
    await repo.addEvent(a.id, 'Customer email OTP verification failed', null, {
      email: maskEmail(challenge.customer_email),
      ip: String(ip || '').slice(0, 64),
      attempt_count: attempt?.attempt_count || 5,
    });
    if (!attempt || Number(attempt.attempt_count) >= 5) {
      throw new AgreementError('Too many incorrect codes. Request a new verification code later', 429);
    }
    throw new AgreementError('The verification code is incorrect', 400);
  }

  const sessionToken = crypto.randomBytes(32).toString('hex');
  const sessionHash = hmac('session', a.id, sessionToken);
  const saved = await repo.saveSigningOtpSession({
    id: challenge.id,
    otpHash: challenge.otp_hash,
    sessionHash,
    expiresAt: new Date(Date.now() + OTP_SESSION_TTL_MS),
  });
  if (!saved) throw new AgreementError('The verification code has expired or has already been used', 409);

  await repo.addEvent(a.id, 'Customer email OTP verified', null, {
    email: maskEmail(challenge.customer_email),
    ip: String(ip || '').slice(0, 64),
  });
  return { verified: true, session_token: sessionToken, expires_in_seconds: OTP_SESSION_TTL_MS / 1000 };
};

const requireVerifiedSession = async (agreement, sessionToken) => {
  const raw = String(sessionToken || '').trim();
  if (!/^[a-f0-9]{64}$/i.test(raw)) throw new AgreementError('Verify your registered email before continuing', 401);
  const session = await repo.getValidSigningSession(agreement.id, hmac('session', agreement.id, raw));
  if (!session) throw new AgreementError('Email verification has expired. Verify your email again', 401);
  return session;
};

const signPageHtml = async (token) => {
  const a = await publicAgreement(token);
  const [customer, template] = await Promise.all([repo.getCustomer(a.customer_id), repo.getTemplate(a.service_key)]);
  const info = {
    token, agreementNo: a.agreement_no, serviceName: template?.name || a.service_key,
    clientName: customer?.name || '', status: a.status,
    maskedEmail: maskEmail(customer?.email),
    consentText: CUSTOMER_CONSENT_TEXT,
  };
  const zones = Array.isArray(a.fields?.sign_zones) ? a.fields.sign_zones : null;
  return signPage({ ...info, hasScan: a.status === 'Generated', zones });
};

const publicScan = async (token, sessionToken) => {
  const agreement = await publicAgreement(token);
  await requireVerifiedSession(agreement, sessionToken);
  const a = await repo.getScanByToken(token);
  if (a && a.status === 'Generated' && a.scan_data) {
    return { buffer: a.scan_data, name: a.scan_name, mime: a.scan_mime };
  }
  const pdf = await repo.getPdfByToken(token);
  if (!pdf || pdf.status !== 'Generated' || !pdf.pdf_data) throw new AgreementError('Agreement document not found', 404);
  return { buffer: pdf.pdf_data, name: `${pdf.agreement_no}.pdf`, mime: 'application/pdf' };
};

// View/download only — the token never allows any change.
const publicSignedFile = async (token) => {
  const a = await repo.getByToken(token);
  if (!a || a.status !== 'Signed') throw new AgreementError('No signed copy yet', 404);
  const f = await repo.getSignedFile(a.id);
  if (!f || !f.signed_file_data) throw new AgreementError('No signed copy yet', 404);
  return { buffer: f.signed_file_data, name: f.signed_file_name, mime: f.signed_file_mime };
};

// Consultant uploads the scan of the printed (unsigned) bond paper agreement.
const uploadScan = async ({ id, file, userId }) => {
  const a = await mustAgreement(id);
  if (!rules.canUploadSigned(a)) throw new AgreementError('Only a generated, unsigned agreement can receive a scan', 409);
  if (!file) throw new AgreementError('Attach the scanned agreement', 400);
  const real = detectMime(file.buffer);
  const bad = rules.validateSignedUpload({ method: 'Uploaded', mime: real, size: file.size });
  if (bad) throw new AgreementError(bad, 400);
  const name = String(file.originalname || 'scan').replace(/[^\w.\- ]/g, '_').slice(0, 120);
  const ok = await repo.saveScan({ id, data: file.buffer, name, mime: real });
  if (!ok) throw new AgreementError('Only a generated, unsigned agreement can receive a scan', 409);
  await repo.addEvent(id, 'Bond paper scan uploaded', userId, { name, bytes: file.size });
  return view(id);
};

const publicPdf = async (token, sessionToken) => {
  const agreement = await publicAgreement(token);
  await requireVerifiedSession(agreement, sessionToken);
  const a = await repo.getPdfByToken(token);
  if (!a || !a.pdf_data || a.status === 'Draft' || a.status === 'Cancelled') throw new AgreementError('Agreement not found', 404);
  return { buffer: a.pdf_data, name: `${a.agreement_no}.pdf` };
};

const PDF_DATAURL_RE = /^data:application\/pdf[^,]*base64,[A-Za-z0-9+/=\s]+$/;
const PNG_DATAURL_RE = /^data:image\/png;base64,[A-Za-z0-9+/=\s]+$/;

const requireCustomerConsent = ({ consent, consentText }) => {
  if (consent !== true || consentText !== CUSTOMER_CONSENT_TEXT) {
    throw new AgreementError('Confirm your consent before signing the agreement', 400);
  }
};

const deliverSignedCopy = async ({ agreement, signerEmail, pdfBuffer }) => {
  const customer = await repo.getCustomer(agreement.customer_id);
  try {
    await emailService.sendSignedAgreementCopy({
      customer_name: customer?.name,
      customer_email: signerEmail,
      agreement_number: agreement.agreement_no,
    }, pdfBuffer);
  } catch (error) {
    await repo.addEvent(agreement.id, 'Signed PDF email delivery failed', null, {
      email: maskEmail(signerEmail),
      error_code: error.code || 'EMAIL_DELIVERY_FAILED',
    });
    throw new AgreementError('Agreement signed, but the signed PDF could not be emailed. The CRM can resend it.', 502);
  }
  await repo.addEvent(agreement.id, 'Signed PDF emailed to registered customer', null, {
    email: maskEmail(signerEmail),
  });
};

const clientSign = async ({ token, signedPdf, signerName, signature, otpSession, consent, consentText, ip }) => {
  const a = await publicAgreement(token);
  if (a.status !== 'Generated') throw new AgreementError('This agreement is not waiting for a signature', 409);
  const session = await requireVerifiedSession(a, otpSession);
  requireCustomerConsent({ consent, consentText });
  const document = await repo.getPdfByToken(token);
  if (!document || !document.pdf_data) throw new AgreementError('Agreement document not found', 404);
  const originalHash = crypto.createHash('sha256').update(document.pdf_data).digest('hex');
  if (!sameHash(a.pdf_sha256, originalHash)) throw new AgreementError('The agreement document fingerprint does not match', 409);
  const pdf64 = String(signedPdf || '');
  if (!PDF_DATAURL_RE.test(pdf64) || pdf64.length > 22 * 1024 * 1024) throw new AgreementError('Signed PDF is missing or too large', 400);
  const cleanSignerName = String(signerName || '').trim().replace(/\s+/g, ' ');
  if (cleanSignerName.length < 2 || cleanSignerName.length > 120) throw new AgreementError('Enter your full name', 400);
  const sig = PNG_DATAURL_RE.test(String(signature || '')) && String(signature).length < 4 * 1024 * 1024 ? String(signature) : null;
  const pdfBuffer = Buffer.from(pdf64.slice(pdf64.indexOf(',') + 1), 'base64');
  if (pdfBuffer.slice(0, 4).toString() !== '%PDF') throw new AgreementError('Signed file is not a valid PDF', 400);
  const signedHash = crypto.createHash('sha256').update(pdfBuffer).digest('hex');
  const ok = await repo.markVerifiedSigned({
    id: a.id,
    agreementNo: a.agreement_no,
    method: 'E-Sign',
    signatureImage: sig,
    signerName: cleanSignerName,
    pdf: pdfBuffer,
    fileName: `${a.agreement_no}-signed.pdf`,
    fileMime: 'application/pdf',
    signedIp: String(ip || '').slice(0, 64),
    signerEmail: session.customer_email,
    consentText: CUSTOMER_CONSENT_TEXT,
    originalHash,
    signedHash,
    sessionHash: hmac('session', a.id, otpSession),
    templateVersion: a.template_version,
  });
  if (!ok) throw new AgreementError('This agreement is not waiting for a signature', 409);
  await deliverSignedCopy({ agreement: a, signerEmail: session.customer_email, pdfBuffer });
  return { agreement_no: a.agreement_no, status: 'Signed', signed_file_sha256: signedHash };
};

const clientUpload = async ({ token, file, signerName, otpSession, consent, consentText, ip }) => {
  const a = await publicAgreement(token);
  if (a.status !== 'Generated') throw new AgreementError('This agreement is not waiting for a signature', 409);
  const session = await requireVerifiedSession(a, otpSession);
  requireCustomerConsent({ consent, consentText });
  if (!file) throw new AgreementError('Attach the signed copy', 400);
  const real = detectMime(file.buffer);
  if (real !== 'application/pdf') throw new AgreementError('The signed copy must be a PDF', 400);
  if (!file.size || file.size > rules.MAX_SIGNED_FILE_BYTES) throw new AgreementError('The signed file is larger than 15 MB', 400);
  const cleanSignerName = String(signerName || '').trim().replace(/\s+/g, ' ');
  if (cleanSignerName.length < 2 || cleanSignerName.length > 120) throw new AgreementError('Enter your full name', 400);
  const document = await repo.getPdfByToken(token);
  if (!document || !document.pdf_data) throw new AgreementError('Agreement document not found', 404);
  const originalHash = crypto.createHash('sha256').update(document.pdf_data).digest('hex');
  if (!sameHash(a.pdf_sha256, originalHash)) throw new AgreementError('The agreement document fingerprint does not match', 409);
  const signedHash = crypto.createHash('sha256').update(file.buffer).digest('hex');
  const ok = await repo.markVerifiedSigned({
    id: a.id,
    agreementNo: a.agreement_no,
    method: 'Client Upload',
    signatureImage: null,
    signerName: cleanSignerName,
    pdf: file.buffer,
    fileName: `${a.agreement_no}-signed.pdf`,
    fileMime: real,
    signedIp: String(ip || '').slice(0, 64),
    signerEmail: session.customer_email,
    consentText: CUSTOMER_CONSENT_TEXT,
    originalHash,
    signedHash,
    sessionHash: hmac('session', a.id, otpSession),
    templateVersion: a.template_version,
  });
  if (!ok) throw new AgreementError('This agreement is not waiting for a signature', 409);
  await deliverSignedCopy({ agreement: a, signerEmail: session.customer_email, pdfBuffer: file.buffer });
  return { agreement_no: a.agreement_no, status: 'Signed', signed_file_sha256: signedHash };
};

const updateDefaults = async ({ serviceKey, defaults, userId }) => {
  const t = await mustTemplate(serviceKey);
  const d = { ...(t.defaults || {}) };
  for (const k of ['blocked_account_text', 'refund_days_text']) if (k in defaults) d[k] = String(defaults[k] || '').trim();
  for (const k of ['print_offset_x_mm', 'print_offset_y_mm']) if (k in defaults) {
    const n = Number(defaults[k]);
    if (!Number.isFinite(n) || Math.abs(n) > 15) throw new AgreementError(`${k} must be a number between -15 and 15`, 400);
    d[k] = n;
  }
  if (!d.blocked_account_text || !d.refund_days_text) throw new AgreementError('Blocked account and refund time cannot be empty', 400);
  await repo.setTemplateDefaults(serviceKey, d, userId);
  return d;
};

module.exports = {
  AgreementError, listServices, listEditableTemplates, updateTemplateContent, servicesForInvoice, invoiceServiceOptions, prefill, createDraft, view, updateDraft, previewPdf, generate, resendSigningLink, downloadPdf,
  downloadSigned, resendSignedCopy, cancel, recreateFromCancelled, calibrationPdf, eligible, listFor, history, signedCheck, updateDefaults,
  signPageHtml, requestSigningOtp, verifySigningOtp, publicPdf, publicScan, publicSignedFile, uploadScan, clientSign, clientUpload, uploadSigned,
};
