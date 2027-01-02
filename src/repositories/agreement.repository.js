const pool = require('../config/db');

const META = `a.id, a.agreement_no, a.customer_id, a.lead_id, a.invoice_id, a.service_key, a.applicant_index, a.service_line_key, a.template_version,
  a.status, a.fields, a.stamp_paper_no, a.stamp_paper_date, a.pdf_sha256, a.generated_by, a.generated_at,
  a.sign_method, a.signed_file_name, a.signed_file_mime, a.signed_by, a.signed_at,
  a.signed_ip, a.signer_email, a.consent_text, a.signed_file_sha256,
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
const updateTemplateContent = async (key, name, sourceContent, userId) =>
  (await q(null, `UPDATE agreement_templates
                    SET name=$2, source_content=$3, version=version+1, updated_by=$4, updated_at=NOW()
                  WHERE service_key=$1
                  RETURNING service_key, name, version, source_content, updated_at`, [key, name, sourceContent, userId])).rows[0];

const getInvoice = async (id) => (await q(null, `
  SELECT i.*, dr.discount_code AS approved_discount_code,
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
  LEFT JOIN discount_requests dr ON dr.id=i.discount_request_id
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
const markGenerated = async (c, { id, agreementNo, pdf, sha, userId, stampNo, stampDate, fields, templateVersion }) =>
  (await q(c,
    `UPDATE agreements SET status='Generated', agreement_no=$2, pdf_data=$3, pdf_sha256=$4, generated_by=$5, generated_at=NOW(),
       stamp_paper_no=$6, stamp_paper_date=$7, fields=$8, template_version=$9, updated_at=NOW()
     WHERE id=$1 AND status='Draft' RETURNING id`, [id, agreementNo, pdf, sha, userId, stampNo || null, stampDate || null, fields || null, templateVersion])).rows[0];

const getPdf = async (id) => (await q(null, 'SELECT id, agreement_no, status, pdf_data FROM agreements WHERE id=$1', [id])).rows[0];
const getSignedFile = async (id) =>
  (await q(null, 'SELECT id, agreement_no, status, signed_file_data, signed_file_name, signed_file_mime, signed_file_sha256 FROM agreements WHERE id=$1', [id])).rows[0];

const markCancelled = async ({ id, reason, userId }) =>
  (await q(null,
    `UPDATE agreements SET status='Cancelled', cancelled_by=$2, cancelled_at=NOW(), cancel_reason=$3, updated_at=NOW()
     WHERE id=$1 AND status IN ('Generated','Signed') RETURNING id`, [id, userId, reason])).rows[0];

// Public signing link lookups (no auth — the token is the credential).
const getByToken = async (token) =>
  (await q(null, `SELECT ${META} FROM agreements a WHERE a.sign_token=$1`, [String(token || '')])).rows[0];
const getSigningRecipient = async (token) =>
  (await q(null, `SELECT a.id, a.agreement_no, a.status, a.customer_id, a.template_version, a.pdf_sha256,
                        c.name AS customer_name, c.email AS customer_email
                   FROM agreements a
                   JOIN customers c ON c.id=a.customer_id
                  WHERE a.sign_token=$1`, [String(token || '')])).rows[0];
const getPdfByToken = async (token) =>
  (await q(null, `SELECT id, agreement_no, status, pdf_data FROM agreements WHERE sign_token=$1`, [String(token || '')])).rows[0];

const createSigningOtp = async ({ agreementId, email, otpHash, expiresAt, requestedIp }) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const agreement = await client.query(
      'SELECT status FROM agreements WHERE id=$1 FOR UPDATE',
      [agreementId]
    );
    if (agreement.rows[0]?.status !== 'Generated') {
      const error = new Error('This agreement is not waiting for a signature');
      error.code = 'AGREEMENT_NOT_GENERATED';
      throw error;
    }
    const rate = await client.query(
      `SELECT COUNT(*)::int AS count, MAX(sent_at) AS last_sent
         FROM agreement_signing_otps
        WHERE agreement_id=$1 AND sent_at > NOW() - INTERVAL '1 hour'`,
      [agreementId]
    );
    const { count, last_sent: lastSent } = rate.rows[0];
    if (lastSent && Date.now() - new Date(lastSent).getTime() < 60_000) {
      const error = new Error('Please wait before requesting another verification code');
      error.code = 'OTP_COOLDOWN';
      throw error;
    }
    if (count >= 5) {
      const error = new Error('Too many verification codes requested. Try again later');
      error.code = 'OTP_RATE_LIMIT';
      throw error;
    }
    await client.query(
      `UPDATE agreement_signing_otps SET invalidated_at=NOW()
        WHERE agreement_id=$1 AND invalidated_at IS NULL AND session_used_at IS NULL`,
      [agreementId]
    );
    const result = await client.query(
      `INSERT INTO agreement_signing_otps
         (agreement_id, customer_email, otp_hash, expires_at, requested_ip)
       VALUES ($1,$2,$3,$4,$5)
       RETURNING id, sent_at, expires_at`,
      [agreementId, email, otpHash, expiresAt, requestedIp || null]
    );
    await client.query('COMMIT');
    return result.rows[0];
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
};

const invalidateSigningOtp = async (id) =>
  q(null, `UPDATE agreement_signing_otps SET invalidated_at=NOW()
            WHERE id=$1 AND invalidated_at IS NULL`, [id]);

const getActiveSigningOtp = async (agreementId) =>
  (await q(null, `SELECT id, customer_email, otp_hash, expires_at, attempt_count
                    FROM agreement_signing_otps
                   WHERE agreement_id=$1 AND invalidated_at IS NULL
                     AND session_used_at IS NULL AND expires_at > NOW()
                   ORDER BY sent_at DESC, id DESC LIMIT 1`, [agreementId])).rows[0];

const recordSigningOtpAttempt = async (id) =>
  (await q(null, `UPDATE agreement_signing_otps
                     SET attempt_count=attempt_count+1
                   WHERE id=$1 AND attempt_count < 5
                     AND invalidated_at IS NULL AND session_used_at IS NULL
                     AND expires_at > NOW()
                   RETURNING attempt_count`, [id])).rows[0];

const saveSigningOtpSession = async ({ id, otpHash, sessionHash, expiresAt }) =>
  (await q(null, `UPDATE agreement_signing_otps
                     SET verified_at=NOW(), session_hash=$3, session_expires_at=$4
                   WHERE id=$1 AND otp_hash=$2 AND attempt_count < 5
                     AND invalidated_at IS NULL AND session_used_at IS NULL
                     AND expires_at > NOW()
                   RETURNING id`, [id, otpHash, sessionHash, expiresAt])).rows[0];

const getValidSigningSession = async (agreementId, sessionHash) =>
  (await q(null, `SELECT o.id, o.customer_email, a.template_version, a.pdf_sha256
                    FROM agreement_signing_otps o
                    JOIN agreements a ON a.id=o.agreement_id
                    JOIN customers c ON c.id=a.customer_id
                   WHERE o.agreement_id=$1 AND o.session_hash=$2
                     AND o.verified_at IS NOT NULL AND o.session_expires_at > NOW()
                     AND o.session_used_at IS NULL AND o.invalidated_at IS NULL
                     AND a.status='Generated'
                     AND LOWER(c.email)=LOWER(o.customer_email)`,
  [agreementId, sessionHash])).rows[0];

// Consultant's scan of the printed bond paper — the document the client signs.
const saveScan = async ({ id, data, name, mime }) =>
  (await q(null,
    `UPDATE agreements SET scan_data=$2, scan_name=$3, scan_mime=$4, updated_at=NOW()
     WHERE id=$1 AND status='Generated' RETURNING id`, [id, data, name, mime])).rows[0];
const getScan = async (id) =>
  (await q(null, `SELECT id, agreement_no, status, scan_data, scan_name, scan_mime FROM agreements WHERE id=$1`, [id])).rows[0];
const getScanByToken = async (token) =>
  (await q(null, `SELECT id, agreement_no, status, scan_data, scan_name, scan_mime FROM agreements WHERE sign_token=$1`, [String(token || '')])).rows[0];

// Completes a customer-verified signature and audit record atomically.
const markVerifiedSigned = async ({
  id, agreementNo, method, signatureImage, signerName, pdf, fileName, fileMime,
  signedIp, signerEmail, consentText, originalHash, signedHash, sessionHash,
  templateVersion,
}) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const proof = await client.query(
      `SELECT a.id, a.pdf_sha256, a.template_version, c.email
         FROM agreements a
         JOIN customers c ON c.id=a.customer_id
         JOIN agreement_signing_otps o ON o.agreement_id=a.id
        WHERE a.id=$1 AND a.status='Generated'
          AND a.pdf_sha256=$2 AND a.template_version=$3
          AND o.session_hash=$4 AND o.verified_at IS NOT NULL
          AND o.session_expires_at > NOW() AND o.session_used_at IS NULL
          AND o.invalidated_at IS NULL
          AND LOWER(c.email)=LOWER(o.customer_email)
        FOR UPDATE OF a, c, o`,
      [id, originalHash, templateVersion, sessionHash]
    );
    const verified = proof.rows[0];
    if (!verified) {
      await client.query('ROLLBACK');
      return null;
    }

    const updated = await client.query(
      `UPDATE agreements SET status='Signed', sign_method=$2, signature_image=$3,
         signer_name=$4, signed_file_data=$5, signed_file_name=$6, signed_file_mime=$7,
         signed_by=NULL, signer_email=$8, signed_ip=$9, consent_text=$10,
         signed_file_sha256=$11, signed_at=NOW(), updated_at=NOW()
       WHERE id=$1 AND status='Generated' RETURNING id`,
      [id, method, signatureImage || null, signerName, pdf, fileName, fileMime,
        signerEmail, signedIp || null, consentText, signedHash]
    );
    if (!updated.rows[0]) {
      await client.query('ROLLBACK');
      return null;
    }
    await client.query(
      `UPDATE agreement_signing_otps SET session_used_at=NOW()
        WHERE agreement_id=$1 AND session_hash=$2 AND session_used_at IS NULL`,
      [id, sessionHash]
    );
    await client.query(
      `UPDATE customers SET agreement_generated=TRUE, agreement_signed=TRUE,
         agreement_signed_at=NOW(), agreement_signed_name=$2, agreement_number=$3
       WHERE id=(SELECT customer_id FROM agreements WHERE id=$1)`,
      [id, signerName || null, agreementNo || null]
    );
    await client.query(
      `INSERT INTO agreement_events (agreement_id, event, actor_id, detail)
       VALUES ($1,$2,NULL,$3)`,
      [id, 'Signed by customer after email OTP verification', {
        signer: signerName,
        email: signerEmail,
        via: method,
        ip: signedIp || null,
        template_version: templateVersion,
        document_sha256: originalHash,
        signed_file_sha256: signedHash,
        consent_text: consentText,
      }]
    );
    await client.query('COMMIT');
    return updated.rows[0];
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
};

const saveManualSignedFile = async ({
  id, method, signerName, fileData, fileName, fileMime, signedHash, userId,
}) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const locked = await client.query(
      `SELECT a.status, a.agreement_no, a.customer_id, a.signed_file_sha256,
              i.sent_to_ops
         FROM agreements a
         JOIN invoices i ON i.id=a.invoice_id
        WHERE a.id=$1
        FOR UPDATE OF a, i`,
      [id]
    );
    const agreement = locked.rows[0];
    if (!agreement || !['Generated', 'Signed'].includes(agreement.status)) {
      await client.query('ROLLBACK');
      return null;
    }
    if (agreement.sent_to_ops) {
      await client.query('ROLLBACK');
      return { blockedByOps: true };
    }
    const replacing = agreement.status === 'Signed';
    if (replacing) {
      await client.query(
        `SELECT set_config('vjc.allow_signed_file_replacement', 'on', true),
                set_config('vjc.signed_file_replaced_by', $1, true)`,
        [String(userId)]
      );
    }

    const updated = await client.query(
      `UPDATE agreements
          SET status='Signed', sign_method=$2, signature_image=NULL, signer_name=$3,
              signed_file_data=$4, signed_file_name=$5, signed_file_mime=$6,
              signed_by=$7, signed_at=NOW(), signed_ip=NULL, signer_email=NULL,
              consent_text=NULL, signed_file_sha256=$8, updated_at=NOW()
        WHERE id=$1 AND status=$9
        RETURNING id`,
      [id, method, signerName, fileData, fileName, fileMime, userId, signedHash, agreement.status]
    );
    if (!updated.rows[0]) {
      await client.query('ROLLBACK');
      return null;
    }
    await client.query(
      `UPDATE customers
          SET agreement_generated=TRUE, agreement_signed=TRUE,
              agreement_signed_at=NOW(), agreement_signed_name=$2, agreement_number=$3
        WHERE id=$1`,
      [agreement.customer_id, signerName, agreement.agreement_no]
    );
    await client.query(
      `INSERT INTO agreement_events (agreement_id, event, actor_id, detail)
       VALUES ($1,$2,$3,$4)`,
      [
        id,
        replacing ? 'Signed agreement replaced by staff upload' : 'Signed agreement uploaded by staff',
        userId,
        {
          method,
          replaced: replacing,
          previous_sha256: replacing ? agreement.signed_file_sha256 : null,
          signed_file_sha256: signedHash,
          file_name: fileName,
        },
      ]
    );
    await client.query('COMMIT');
    return { replaced };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
};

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
  approvedInvoicesForLead, pool, getTemplate, listTemplates, getAgreementTemplateMappings, setTemplateDefaults, updateTemplateContent, getInvoice, getCustomer, getLead, get, getForUpdate, getLive, list,
  insertDraft, updateDraftFields, deleteDraft, nextNumber, markGenerated, getPdf, getSignedFile, markCancelled,
  getByToken, getSigningRecipient, getPdfByToken,
  createSigningOtp, invalidateSigningOtp, getActiveSigningOtp, recordSigningOtpAttempt,
  saveSigningOtpSession, getValidSigningSession, markVerifiedSigned,
  saveManualSignedFile,
  saveScan, getScan, getScanByToken,
  signedForInvoice,
  saveCustomerExtras, addEvent, events, signedFor, markCustomerAgreementSigned,
};
