// Service agreements (Germany Opportunity Card etc.). Draft -> Generated (locked) -> Signed, or Cancelled.
const crypto = require('crypto');
const repo = require('../repositories/agreement.repository');
const rules = require('../utils/agreementRules');
const F = require('../utils/agreementFields');
const { render, calibration, TEMPLATES } = require('../agreements');
const { listBranches } = require('../agreements/branches');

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
  if (inv.status !== 'Approved') throw new AgreementError('The invoice must be approved before an agreement can be created', 409);
  return inv;
};
const mustAgreement = async (id) => {
  const a = await repo.get(id);
  if (!a) throw new AgreementError('Agreement not found', 404);
  return a;
};
const clean = (a) => a; // metadata only: the PDF and the signed file are never in this object

const paidDateOf = (inv) => (inv.invoice_date ? String(inv.invoice_date).slice(0, 10) : null);

const draftFor = async (inv, template) => {
  const [customer, lead] = await Promise.all([repo.getCustomer(inv.customer_id), repo.getLead(inv.lead_id)]);
  if (!customer) throw new AgreementError('Customer not found', 404);
  return { customer, lead, fields: F.buildDraftFields({ customer, lead: lead || {}, invoice: inv, template, paidDate: paidDateOf(inv) }) };
};

const listServices = async () => (await repo.listTemplates()).filter((t) => TEMPLATES[t.service_key])
  .map((t) => ({ service_key: t.service_key, name: t.name, version: t.version, defaults: t.defaults }));

// What the form shows: the prefilled values, the branches, and any live agreement already there.
const prefill = async (invoiceId, serviceKey) => {
  const template = await mustTemplate(serviceKey);
  const inv = await mustInvoice(invoiceId);
  const existing = await repo.getLive(inv.id, serviceKey);
  const { fields } = await draftFor(inv, template);
  return { existing: existing || null, fields, branches: listBranches(), invoice_total: Math.round(Number(inv.total_amount ?? inv.grand_total ?? 0)) };
};

const createDraft = async ({ invoiceId, serviceKey, edits = {}, userId }) => {
  const template = await mustTemplate(serviceKey);
  const inv = await mustInvoice(invoiceId);
  if (await repo.getLive(inv.id, serviceKey)) throw new AgreementError('An agreement already exists for this invoice and service', 409);
  const { fields } = await draftFor(inv, template);
  const merged = F.applyEdits(fields, edits);
  let row;
  try {
    row = await repo.insertDraft({ customerId: inv.customer_id, leadId: inv.lead_id, invoiceId: inv.id, serviceKey, version: template.version, fields: merged, userId });
  } catch (e) {
    if (e.code === '23505') throw new AgreementError('An agreement already exists for this invoice and service', 409);
    throw e;
  }
  await repo.addEvent(row.id, 'Draft created', userId);
  return view(row.id, inv);
};

const view = async (id, inv) => {
  const a = await mustAgreement(id);
  const invoice = inv || (await repo.getInvoice(a.invoice_id));
  let words = null;
  try { words = { total: F.withWords(a.fields).total_words, paid: F.withWords(a.fields).paid_words, due: F.withWords(a.fields).due_words }; } catch { /* amount not valid yet */ }
  return { agreement: clean(a), words, problems: a.status === 'Draft' ? F.validateFields(a.fields) : [], warnings: F.compareWithInvoice(a.fields, invoice || {}) };
};

const updateDraft = async ({ id, edits, userId }) => {
  const a = await mustAgreement(id);
  if (!rules.canEdit(a)) throw new AgreementError('This agreement is locked and cannot be edited', 409);
  const next = F.applyEdits(a.fields, edits);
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
  const problems = F.validateFields(a.fields);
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
    await repo.markGenerated(c, { id, agreementNo: no, pdf: r.pdf, sha, userId });
    await repo.saveCustomerExtras(c, a.customer_id, a.fields);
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
  if (await repo.getLive(a.invoice_id, a.service_key)) throw new AgreementError('A live agreement already exists', 409);
  const t = await mustTemplate(a.service_key);
  const row = await repo.insertDraft({ customerId: a.customer_id, leadId: a.lead_id, invoiceId: a.invoice_id, serviceKey: a.service_key, version: t.version, fields: a.fields, replacesId: a.id, userId });
  await repo.addEvent(row.id, 'Draft created from cancelled agreement', userId, { replaces: a.id });
  return view(row.id);
};

const calibrationPdf = async (serviceKey) => calibration((await mustTemplate(serviceKey)).defaults || {});

// For the lead drawer: the approved invoices (the button shows only if there is one) and what already exists.
const eligible = async (leadId) => ({
  invoices: await repo.approvedInvoicesForLead(leadId),
  agreements: await repo.list({ leadId }),
});

const listFor = async (q) => (await repo.list(q)).map(clean);
const history = async (id) => repo.events(id);

// The case-officer gate: true only when a Signed agreement exists for this customer and service.
const signedCheck = async ({ customerId, serviceKey }) => {
  const s = await repo.signedFor(customerId, serviceKey);
  return { signed: !!s, agreement_no: s?.agreement_no || null, signed_at: s?.signed_at || null };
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
  AgreementError, listServices, prefill, createDraft, view, updateDraft, previewPdf, generate, downloadPdf,
  uploadSigned, downloadSigned, cancel, recreateFromCancelled, calibrationPdf, eligible, listFor, history, signedCheck, updateDefaults,
};
