// Digital service agreements. Draft -> Generated (locked) -> Signed, or Cancelled.
const crypto = require('crypto');
const repo = require('../repositories/agreement.repository');
const rules = require('../utils/agreementRules');
const F = require('../utils/agreementFields');
const { render, calibration, TEMPLATES } = require('../agreements');
const { signPage } = require('../agreements/signPage');
const { listBranches } = require('../agreements/branches');
const { buildInvoiceAllocation } = require('../utils/applicantAllocations');
const agreementServiceMapping = require('../utils/agreementServiceMapping');

class AgreementError extends Error {
  constructor(message, status = 400, extra = {}) { super(message); this.status = status; Object.assign(this, extra); }
}

const mustTemplate = async (key) => {
  const t = await repo.getTemplate(key);
  if (!t || !t.active || !TEMPLATES[key]) throw new AgreementError('Unknown or inactive agreement service', 404);
  return t;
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
    tax_amount: allocation.gst_amount,
    grand_total: allocation.total_amount,
    total_amount: allocation.total_amount,
    paid_amount: allocation.payments_received,
    verified_paid_amount: allocation.payments_received,
    balance_amount: allocation.outstanding_balance,
    due_date: allocation.due_date || null,
    service_type: allocation.service_line.description || inv.service_type,
  };
  const fields = F.buildDraftFields({
    customer,
    lead: lead || {},
    invoice: allocatedInvoice,
    template,
    paidDate: allocation.paid_date || paidDateOf(inv),
    applicant: { ...allocation.applicant, index: allocation.applicant_index },
  });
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
    if (allowUnmappedTemplate && !allocation.service_line.agreement_service_key) return allocation;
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
    .filter(({ item }) => allowUnmappedTemplate
      ? !item.agreement_service_key
      : item.agreement_service_key === serviceKey)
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
  merged.manual_template_override = !allocation.service_line.agreement_service_key;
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
  const fields = { ...a.fields };
  if (a.status === 'Draft' && Number(fields.payments_received ?? fields.paid_amount) > 0
    && !F.isDate(fields.paid_date) && invoice?.verified_paid_date) {
    fields.paid_date = String(invoice.verified_paid_date).slice(0, 10);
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
  const next = F.applyEdits(a.fields, edits);
  const invoice = await repo.getInvoice(a.invoice_id);
  const plan = await invoiceAllocation(invoice);
  const allocation = allocationForAgreement(plan, a.service_key, a.applicant_index, a.service_line_key, true);
  next.manual_template_override = !allocation.service_line.agreement_service_key;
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
  const t = await mustTemplate(a.service_key);
  const r = await render(a.service_key, a.fields, t.defaults || {});
  return r.pdf;
};

const generate = async ({ id, userId }) => {
  const a = await mustAgreement(id);
  if (!rules.canGenerate(a)) throw new AgreementError('This agreement has already been generated', 409);
  const invoice = await mustInvoice(a.invoice_id);
  const plan = await invoiceAllocation(invoice);
  allocationForAgreement(plan, a.service_key, a.applicant_index, a.service_line_key, true);
  const problems = F.validateFields(a.fields, a.service_key);
  if (problems.length) throw new AgreementError('Please complete the agreement first', 422, { problems });
  const t = await mustTemplate(a.service_key);
  let r;
  try { r = await render(a.service_key, a.fields, t.defaults || {}); }
  catch (e) { if (e.code === 'AGREEMENT_OVERFLOW') throw new AgreementError(e.message, 422, { problems: [e.message] }); throw e; }
  const sha = crypto.createHash('sha256').update(r.pdf).digest('hex');

  const c = await repo.pool.connect();
  try {
    await c.query('BEGIN');
    const locked = await repo.getForUpdate(id, c);
    if (!locked || locked.status !== 'Draft') throw new AgreementError('This agreement has already been generated', 409);
    const n = await repo.nextNumber(c);
    const no = `VJC-AGR-${a.fields.agreement_date.slice(0, 4)}-${String(n).padStart(5, '0')}`;
    const fields = { ...a.fields, sign_zones: r.signZones || [] };
    await repo.markGenerated(c, { id, agreementNo: no, pdf: r.pdf, sha, userId, fields });
    if (a.applicant_index === 0) await repo.saveCustomerExtras(c, a.customer_id, a.fields);
    await repo.addEvent(id, 'Generated', userId, { agreement_no: no, sha256: sha, template_version: r.version }, c);
    await c.query('COMMIT');
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally { c.release(); }
  return view(id);
};

const downloadPdf = async ({ id, userId }) => {
  const a = await repo.getPdf(id);
  if (!a) throw new AgreementError('Agreement not found', 404);
  if (!rules.canDownload(a)) throw new AgreementError('The agreement has not been generated yet', 409);
  await repo.addEvent(id, 'PDF downloaded', userId);
  return { buffer: a.pdf_data, name: `${a.agreement_no}.pdf` };
};

// Keep customers.agreement_signed in sync so the legacy "Send to Ops" gate passes.
const syncCustomerSigned = async (a, signerName) => {
  try { await repo.markCustomerAgreementSigned(a.customer_id, { agreementNo: a.agreement_no, signerName }); }
  catch (e) { console.error('customer agreement sync failed:', e.message); }
};

const detectMime = (buf) => {
  if (!buf || buf.length < 4) return null;
  if (buf.slice(0, 4).toString() === '%PDF') return 'application/pdf';
  if (buf[0] === 0x89 && buf.slice(1, 4).toString() === 'PNG') return 'image/png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  return null;
};

const uploadSigned = async ({ id, method, file, userId }) => {
  const a = await mustAgreement(id);
  if (!rules.canUploadSigned(a)) throw new AgreementError('Only a generated, unsigned agreement can receive a signed copy', 409);
  if (!file) throw new AgreementError('Attach the signed copy', 400);
  const real = detectMime(file.buffer);
  const bad = rules.validateSignedUpload({ method, mime: real, size: file.size });
  if (bad) throw new AgreementError(bad, 400);
  const name = String(file.originalname || 'signed').replace(/[^\w.\- ]/g, '_').slice(0, 120);
  const ok = await repo.markSigned({ id, method, data: file.buffer, name, mime: real, userId });
  if (!ok) throw new AgreementError('Only a generated, unsigned agreement can receive a signed copy', 409);
  await repo.addEvent(id, 'Signed copy uploaded', userId, { method, name, bytes: file.size });
  await syncCustomerSigned(a);
  return view(id);
};

const downloadSigned = async ({ id, userId }) => {
  const a = await repo.getSignedFile(id);
  if (!a || a.status !== 'Signed') throw new AgreementError('No signed copy yet', 404);
  await repo.addEvent(id, 'Signed copy downloaded', userId);
  return { buffer: a.signed_file_data, name: a.signed_file_name, mime: a.signed_file_mime };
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

const signPageHtml = async (token) => {
  const a = await publicAgreement(token);
  const [customer, template] = await Promise.all([repo.getCustomer(a.customer_id), repo.getTemplate(a.service_key)]);
  const info = {
    token, agreementNo: a.agreement_no, serviceName: template?.name || a.service_key,
    clientName: customer?.name || '', status: a.status,
  };
  const zones = Array.isArray(a.fields?.sign_zones) ? a.fields.sign_zones : null;
  return signPage({ ...info, hasScan: a.status === 'Generated', zones });
};

const publicScan = async (token) => {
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

const publicPdf = async (token) => {
  const a = await repo.getPdfByToken(token);
  if (!a || !a.pdf_data || a.status === 'Draft' || a.status === 'Cancelled') throw new AgreementError('Agreement not found', 404);
  return { buffer: a.pdf_data, name: `${a.agreement_no}.pdf` };
};

const PDF_DATAURL_RE = /^data:application\/pdf[^,]*base64,[A-Za-z0-9+/=\s]+$/;
const PNG_DATAURL_RE = /^data:image\/png;base64,[A-Za-z0-9+/=\s]+$/;

// Client signs the generated agreement (or an uploaded scan) in the browser; the signed
// PDF comes back here while the original generated PDF stays locked.
const clientSign = async ({ token, signedPdf, signerName, signature }) => {
  const a = await publicAgreement(token);
  if (a.status !== 'Generated') throw new AgreementError('This agreement is not waiting for a signature', 409);
  const document = await repo.getPdfByToken(token);
  if (!document || !document.pdf_data) throw new AgreementError('Agreement document not found', 404);
  const pdf64 = String(signedPdf || '');
  if (!PDF_DATAURL_RE.test(pdf64) || pdf64.length > 22 * 1024 * 1024) throw new AgreementError('Signed PDF is missing or too large', 400);
  const name = String(signerName || '').trim().replace(/\s+/g, ' ');
  if (name.length < 2 || name.length > 120) throw new AgreementError('Enter your full name', 400);
  const sig = PNG_DATAURL_RE.test(String(signature || '')) && String(signature).length < 4 * 1024 * 1024 ? String(signature) : null;
  const pdfBuffer = Buffer.from(pdf64.slice(pdf64.indexOf(',') + 1), 'base64');
  if (pdfBuffer.slice(0, 4).toString() !== '%PDF') throw new AgreementError('Signed file is not a valid PDF', 400);
  const ok = await repo.markESigned({ id: a.id, agreementNo: a.agreement_no, signatureImage: sig, signerName: name, pdf: pdfBuffer });
  if (!ok) throw new AgreementError('This agreement is not waiting for a signature', 409);
  await repo.addEvent(a.id, 'Signed digitally by client on scanned agreement', null, { signer: name, via: 'link' });
  await syncCustomerSigned(a, name);
  return { agreement_no: a.agreement_no, status: 'Signed' };
};

const clientUpload = async ({ token, file }) => {
  const a = await publicAgreement(token);
  if (a.status !== 'Generated') throw new AgreementError('This agreement is not waiting for a signature', 409);
  if (!file) throw new AgreementError('Attach the signed copy', 400);
  const real = detectMime(file.buffer);
  if (!real || !rules.SIGNED_MIME_TYPES.includes(real)) throw new AgreementError('The signed copy must be a PDF, JPG or PNG', 400);
  if (!file.size || file.size > rules.MAX_SIGNED_FILE_BYTES) throw new AgreementError('The signed file is larger than 15 MB', 400);
  const name = String(file.originalname || 'signed').replace(/[^\w.\- ]/g, '_').slice(0, 120);
  const ok = await repo.markSigned({ id: a.id, method: 'Client Upload', data: file.buffer, name, mime: real, userId: null });
  if (!ok) throw new AgreementError('This agreement is not waiting for a signature', 409);
  await repo.addEvent(a.id, 'Signed copy uploaded by client', null, { name, bytes: file.size, via: 'link' });
  await syncCustomerSigned(a);
  return { agreement_no: a.agreement_no, status: 'Signed' };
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
  AgreementError, listServices,   servicesForInvoice, invoiceServiceOptions, prefill, createDraft, view, updateDraft, previewPdf, generate, downloadPdf,
  uploadSigned, downloadSigned, cancel, recreateFromCancelled, calibrationPdf, eligible, listFor, history, signedCheck, updateDefaults,
  signPageHtml, publicPdf, publicScan, publicSignedFile, uploadScan, clientSign, clientUpload,
};
