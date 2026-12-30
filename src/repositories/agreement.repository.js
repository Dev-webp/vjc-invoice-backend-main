const pool = require('../config/db');

const META = `a.id, a.agreement_no, a.customer_id, a.lead_id, a.invoice_id, a.service_key, a.applicant_index, a.service_line_key, a.template_version,
  a.status, a.fields, a.stamp_paper_no, a.stamp_paper_date, a.pdf_sha256, a.generated_by, a.generated_at,
  a.sign_method, a.signed_file_name, a.signed_file_mime, a.signed_by, a.signed_at,
  a.sign_token, a.signer_name, a.scan_name, a.scan_mime,
  a.cancelled_by, a.cancelled_at, a.cancel_reason, a.replaces_id, a.created_by, a.created_at, a.updated_at`;

const q = (c, sql, p) => (c || pool).query(sql, p);

const getTemplate = async (key) => (await q(null, 'SELECT * FROM agreement_templates WHERE service_key=$1', [key])).rows[0];
const listTemplates = async () => (await q(null, 'SELECT * FROM agreement_templates WHERE active ORDER BY name')).rows;
const getAgreementTemplateMappings = async (itemIds) => {
  if (!itemIds.length) return [];
  return (await q(null,
    'SELECT id, agreement_service_key FROM items WHERE id=ANY($1::int[])',
    [itemIds])).rows;
};
const setTemplateDefaults = async (key, defaults, userId) =>
  (await q(null, 'UPDATE agreement_templates SET defaults=$2, updated_by=$3, updated_at=NOW() WHERE service_key=$1 RETURNING *', [key, defaults, userId])).rows[0];

const getInvoice = async (id) => (await q(null, `
  SELECT i.*,
    (SELECT COALESCE(SUM(pe.amount), 0)
       FROM payment_entries pe
      WHERE pe.invoice_id=i.id
        AND pe.verification_status='Verified') AS verified_paid_amount,
    COALESCE(
      (SELECT pe.paid_date::text
         FROM payment_entries pe
        WHERE pe.invoice_id=i.id
          AND pe.verification_status='Verified'
          AND pe.paid_date IS NOT NULL
        ORDER BY pe.paid_date DESC, pe.id DESC
        LIMIT 1),
      (SELECT p.paid_date::text
         FROM payments p
        WHERE (p.invoice_id=i.id::text OR p.invoice_id=i.invoice_number)
          AND p.status IN ('Paid', 'Partially Paid')
          AND p.amount_received > 0
          AND p.paid_date IS NOT NULL
        ORDER BY p.paid_date DESC, p.id DESC
        LIMIT 1),
      NULLIF(COALESCE(to_jsonb(i)->>'paid_date', to_jsonb(i)->>'payment_date'), ''),
      CASE WHEN COALESCE(i.paid_amount, 0) > 0 THEN i.invoice_date::text END
    ) AS verified_paid_date
  FROM invoices i
  WHERE i.id=$1
`, [id])).rows[0];
const getCustomer = async (id) => (await q(null, 'SELECT * FROM customers WHERE id=$1', [id])).rows[0];
const getLead = async (id) => (id ? (await q(null, 'SELECT * FROM leads WHERE id=$1', [id])).rows[0] : null);

const get = async (id, c) => (await q(c, `SELECT ${META} FROM agreements a WHERE a.id=$1`, [id])).rows[0];
const getForUpdate = async (id, c) => (await q(c, 'SELECT * FROM agreements WHERE id=$1 FOR UPDATE', [id])).rows[0];
const getLive = async (invoiceId, serviceKey, applicantIndex = 0, serviceLineKey = 'primary') =>
  (await q(null, `SELECT ${META} FROM agreements a
    WHERE invoice_id=$1 AND service_key=$2 AND applicant_index=$3 AND service_line_key=$4 AND status<>'Cancelled'`,
  [invoiceId, serviceKey, applicantIndex, serviceLineKey])).rows[0];

const list = async ({ leadId, customerId, invoiceId }) => {
  const where = []; const p = [];
  if (leadId) { p.push(leadId); where.push(`a.lead_id=$${p.length}`); }
  if (customerId) { p.push(customerId); where.push(`a.customer_id=$${p.length}`); }
  if (invoiceId) { p.push(invoiceId); where.push(`a.invoice_id=$${p.length}`); }
  if (!where.length) return [];
  return (await q(null, `SELECT ${META} FROM agreements a WHERE ${where.join(' AND ')} ORDER BY a.id DESC`, p)).rows;
};

const approvedInvoicesForLead = async (leadId) =>
  (await q(null, `SELECT id, invoice_number, customer_id, service_type, total_amount, grand_total, paid_amount, invoice_date, sent_to_ops FROM invoices WHERE lead_id=$1 AND status='Approved' ORDER BY id DESC`, [leadId])).rows;

const insertDraft = async ({ customerId, leadId, invoiceId, serviceKey, applicantIndex = 0, serviceLineKey = 'primary', version, fields, replacesId, userId, signToken }) =>
  (await q(null,
    `INSERT INTO agreements (customer_id, lead_id, invoice_id, service_key, applicant_index, service_line_key, template_version, fields, replaces_id, created_by, sign_token)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
    [customerId, leadId || null, invoiceId, serviceKey, applicantIndex, serviceLineKey, version, fields, replacesId || null, userId, signToken || null])).rows[0];

const updateDraftFields = async (id, fields) =>
  (await q(null, `UPDATE agreements SET fields=$2, updated_at=NOW() WHERE id=$1 AND status='Draft' RETURNING id`, [id, fields])).rows[0];
const deleteDraft = async (id) => (await q(null, `DELETE FROM agreements WHERE id=$1 AND status='Draft'`, [id])).rowCount;

const nextNumber = async (c) => (await q(c, `SELECT nextval('agreement_no_seq') AS n`)).rows[0].n;
const markGenerated = async (c, { id, agreementNo, pdf, sha, userId, stampNo, stampDate, fields }) =>
  (await q(c,
    `UPDATE agreements SET status='Generated', agreement_no=$2, pdf_data=$3, pdf_sha256=$4, generated_by=$5, generated_at=NOW(),
       stamp_paper_no=$6, stamp_paper_date=$7, fields=$8, updated_at=NOW()
     WHERE id=$1 AND status='Draft' RETURNING id`, [id, agreementNo, pdf, sha, userId, stampNo || null, stampDate || null, fields || null])).rows[0];

const getPdf = async (id) => (await q(null, 'SELECT id, agreement_no, status, pdf_data FROM agreements WHERE id=$1', [id])).rows[0];
const getSignedFile = async (id) =>
  (await q(null, 'SELECT id, agreement_no, status, signed_file_data, signed_file_name, signed_file_mime FROM agreements WHERE id=$1', [id])).rows[0];

const markSigned = async ({ id, method, data, name, mime, userId }) =>
  (await q(null,
    `UPDATE agreements SET status='Signed', sign_method=$2, signed_file_data=$3, signed_file_name=$4, signed_file_mime=$5,
       signed_by=$6, signed_at=NOW(), updated_at=NOW()
     WHERE id=$1 AND status='Generated' RETURNING id`, [id, method, data, name, mime, userId])).rows[0];
const markCancelled = async ({ id, reason, userId }) =>
  (await q(null,
    `UPDATE agreements SET status='Cancelled', cancelled_by=$2, cancelled_at=NOW(), cancel_reason=$3, updated_at=NOW()
     WHERE id=$1 AND status IN ('Generated','Signed') RETURNING id`, [id, userId, reason])).rows[0];

// Public signing link lookups (no auth — the token is the credential).
const getByToken = async (token) =>
  (await q(null, `SELECT ${META} FROM agreements a WHERE a.sign_token=$1`, [String(token || '')])).rows[0];
const getPdfByToken = async (token) =>
  (await q(null, `SELECT id, agreement_no, status, pdf_data FROM agreements WHERE sign_token=$1`, [String(token || '')])).rows[0];

// Consultant's scan of the printed bond paper — the document the client signs.
const saveScan = async ({ id, data, name, mime }) =>
  (await q(null,
    `UPDATE agreements SET scan_data=$2, scan_name=$3, scan_mime=$4, updated_at=NOW()
     WHERE id=$1 AND status='Generated' RETURNING id`, [id, data, name, mime])).rows[0];
const getScan = async (id) =>
  (await q(null, `SELECT id, agreement_no, status, scan_data, scan_name, scan_mime FROM agreements WHERE id=$1`, [id])).rows[0];
const getScanByToken = async (token) =>
  (await q(null, `SELECT id, agreement_no, status, scan_data, scan_name, scan_mime FROM agreements WHERE sign_token=$1`, [String(token || '')])).rows[0];

// Client digital signature: stores the signature image + signer and the stamped PDF
// as the signed copy. pdf_data stays untouched — the generated PDF is locked by trigger.
const markESigned = async ({ id, agreementNo, signatureImage, signerName, pdf }) =>
  (await q(null,
    `UPDATE agreements SET status='Signed', sign_method='E-Sign', signature_image=$2, signer_name=$3,
       signed_file_data=$4, signed_file_name=$5, signed_file_mime='application/pdf',
       signed_at=NOW(), updated_at=NOW()
     WHERE id=$1 AND status='Generated' RETURNING id`,
    [id, signatureImage, signerName, pdf, `${agreementNo}-signed.pdf`])).rows[0];

const saveCustomerExtras = async (c, customerId, f) =>
  q(c, `UPDATE customers SET
          father_name = COALESCE(NULLIF($2,''), father_name),
          date_of_birth = COALESCE(NULLIF($3,'')::date, date_of_birth),
          occupation = COALESCE(NULLIF($4,''), occupation),
          passport_number = COALESCE(NULLIF($5,''), passport_number)
        WHERE id=$1`, [customerId, f.father_name || '', f.date_of_birth || '', f.occupation || '', f.passport_number || '']);

const addEvent = async (agreementId, event, actorId, detail, c) =>
  q(c, 'INSERT INTO agreement_events (agreement_id, event, actor_id, detail) VALUES ($1,$2,$3,$4)', [agreementId, event, actorId || null, detail || null]);
const events = async (agreementId) =>
  (await q(null, 'SELECT id, event, actor_id, detail, at FROM agreement_events WHERE agreement_id=$1 ORDER BY id', [agreementId])).rows;

// Keep the legacy customer flags in sync so the existing "Send to Ops" gate passes.
const markCustomerAgreementSigned = async (customerId, { agreementNo, signerName }) =>
  q(null,
    `UPDATE customers SET agreement_generated = true, agreement_signed = true,
       agreement_signed_at = NOW(), agreement_signed_name = $2, agreement_number = $3
     WHERE id = $1`, [customerId, signerName || null, agreementNo || null]);

const signedFor = async (customerId, serviceKey) =>
  (await q(null, `SELECT id, agreement_no, signed_at FROM agreements WHERE customer_id=$1 AND service_key=$2 AND status='Signed' ORDER BY id DESC LIMIT 1`, [customerId, serviceKey])).rows[0];

const signedForInvoice = async (invoiceId) =>
  (await q(null, `SELECT id, agreement_no, sign_token, service_key, applicant_index, service_line_key
    FROM agreements
    WHERE invoice_id=$1 AND status='Signed' AND sign_token IS NOT NULL
    ORDER BY applicant_index, service_line_key, id`, [invoiceId])).rows;

module.exports = {
  approvedInvoicesForLead, pool, getTemplate, listTemplates, getAgreementTemplateMappings, setTemplateDefaults, getInvoice, getCustomer, getLead, get, getForUpdate, getLive, list,
  insertDraft, updateDraftFields, deleteDraft, nextNumber, markGenerated, getPdf, getSignedFile, markSigned, markCancelled,
  getByToken, getPdfByToken, markESigned, saveScan, getScan, getScanByToken,
  signedForInvoice,
  saveCustomerExtras, addEvent, events, signedFor, markCustomerAgreementSigned,
};
