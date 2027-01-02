// The values that go on page 1 and in the editable parts of the text.
// Prefilled from the customer and the invoice, then edited by the consultant while the agreement is a Draft.
const { rupeesInWords } = require('./amountWords');
const { BRANCHES, branchKeyFrom, getBranch } = require('../agreements/branches');

const toInt = (v) => {
  if (v === '' || v === null || v === undefined) return null;
  const n = Number(String(v).replace(/,/g, ''));
  return Number.isFinite(n) ? n : NaN;
};
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) && !Number.isNaN(Date.parse(s));
const text = (v) => (v === undefined || v === null ? '' : String(v).trim());
const hasRequiredText = (v) => {
  const value = text(v);
  return value !== '' && !/^(?:undefined|null|-|–|—)+$/i.test(value);
};

// Today in India as YYYY-MM-DD.
const todayIST = (now = new Date()) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(now);

const joinAddress = (c) => [c.address, c.city, c.state].map(text).filter(Boolean).join(', ');

// Prefill. invoice amounts are whole rupees here; anything with paise is rounded to the nearest rupee.
const buildDraftFields = ({
  customer = {},
  invoice = {},
  template = {},
  lead = {},
  applicant = {},
  paidDate = null,
  now = new Date(),
}) => {
  const defaults = template.defaults || {};
  const priceSnapshot = (() => {
    if (invoice.price_snapshot && typeof invoice.price_snapshot === 'object') return invoice.price_snapshot;
    if (typeof invoice.price_snapshot !== 'string') return null;
    try {
      const parsed = JSON.parse(invoice.price_snapshot);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
    } catch {
      return null;
    }
  })();
  const isPrimaryApplicant = Number(applicant.index || 0) === 0;
  const applicantName = text(applicant.name) || text(customer.name);
  const applicantEmail = text(applicant.email) || (isPrimaryApplicant ? text(customer.email) : '');
  const applicantAddress = text(applicant.address) || (isPrimaryApplicant ? joinAddress(customer) : '');
  const applicantFatherName = text(applicant.father_name) || (isPrimaryApplicant ? text(customer.father_name) : '');
  const applicantPassport = text(applicant.passport_number) || (isPrimaryApplicant ? text(customer.passport_number) : '');
  const serviceCharges = invoice.subtotal === undefined || invoice.subtotal === null || invoice.subtotal === ''
    ? null
    : Math.round(Number(invoice.subtotal));
  const approvedDiscount = Math.round(Number(invoice.discount || 0)) || 0;
  const gst = Math.round(Number(invoice.tax_amount || 0)) || 0;
  const total = Math.round(Number(invoice.grand_total ?? invoice.total_amount ?? 0)) || 0;
  const visaThirdPartyValue = invoice.visa_third_party_charges;
  const visaThirdPartyCharges = visaThirdPartyValue === undefined || visaThirdPartyValue === null
    ? 0
    : Math.round(Number(visaThirdPartyValue));
  const verifiedPaid = Number(invoice.verified_paid_amount);
  const invoicePaid = Number(invoice.paid_amount);
  const paidSource = Number.isFinite(verifiedPaid) && verifiedPaid > 0
    ? verifiedPaid
    : Number.isFinite(invoicePaid) ? invoicePaid : 0;
  const paid = Math.round(paidSource) || 0;
  const outstanding = Math.max(
    Math.round(Number(invoice.balance_amount ?? (total - paid))),
    0,
  );
  const leadCountries = Array.isArray(lead.interested_countries) ? lead.interested_countries : [];
  const serviceKey = template.service_key || 'GOC';
  const isGoc = serviceKey === 'GOC' || serviceKey === 'GOC_PDF';
  const durationMonths = Number(defaults.service_duration_months) || 4;
  const startDate = todayIST(now);
  const endDate = new Date(`${startDate}T00:00:00Z`);
  endDate.setUTCMonth(endDate.getUTCMonth() + durationMonths);
  return {
    branch_key: branchKeyFrom(lead.branch || customer.branch),
    branch_name: getBranch(branchKeyFrom(lead.branch || customer.branch)).label,
    customer_id: text(customer.customer_id),
    invoice_reference: text(invoice.reference_no || invoice.invoice_number),
    invoice_number: text(invoice.invoice_number),
    agreement_date: todayIST(now),
    client_name: applicantName,
    father_name: applicantFatherName,
    date_of_birth: applicant.date_of_birth
      ? String(applicant.date_of_birth).slice(0, 10)
      : (isPrimaryApplicant && customer.date_of_birth ? String(customer.date_of_birth).slice(0, 10) : ''),
    occupation: text(applicant.occupation) || (isPrimaryApplicant ? text(customer.occupation) : ''),
    email: applicantEmail,
    passport_number: applicantPassport,
    phone: text(applicant.phone) || (isPrimaryApplicant ? text(customer.phone) : ''),
    address: applicantAddress,
    service_label: text(defaults.service_label || template.name),
    service_charges: serviceCharges,
    approved_discount: approvedDiscount,
    approved_discount_code: text(
      invoice.approved_discount_code || invoice.discount_code || invoice.discount_request_code
      || priceSnapshot?.discount_code,
    ),
    visa_third_party_charges: visaThirdPartyCharges,
    gst_amount: gst,
    gst_percent: Number(invoice.tax_percent || 0) || 0,
    payments_received: paid,
    outstanding_balance: outstanding,
    total_amount: total,
    paid_amount: paid,
    paid_date: String(invoice.verified_paid_date || paidDate || (paid > 0 ? invoice.invoice_date : '') || '').slice(0, 10),
    due_amount: outstanding,
    due_date: String(invoice.due_date || '').slice(0, 10),
    show_father_name: isGoc || ['RESUME_MARKETING', 'AUSTRALIA_PR'].includes(serviceKey),
    show_date_of_birth: isGoc || ['CANADA_DEPENDENT', 'AUSTRALIA_PR', 'CANADA_PR'].includes(serviceKey),
    show_occupation: isGoc || ['RESUME_MARKETING', 'AUSTRALIA_PR', 'CANADA_PR'].includes(serviceKey),
    show_email: isGoc,
    show_passport: Boolean(applicantPassport),
    show_phone: isGoc,
    blocked_account_text: text(defaults.blocked_account_text),
    refund_days_text: text(defaults.refund_days_text),
    country: text(defaults.country || (serviceKey === 'VISA_GENERAL' ? '' : leadCountries[0] || '')),
    visa_type: text(defaults.visa_type || invoice.service_type || template.name),
    payment_mode: text(defaults.payment_mode || invoice.payment_mode || ''),
    service_duration_months: durationMonths,
    service_start_date: startDate,
    service_end_date: endDate.toISOString().slice(0, 10),
    payment_terms: text(defaults.payment_terms || 'including taxes / GST as per management fee rules'),
    company_countries: text(defaults.company_countries || 'Canada, Australia, USA & Germany'),
    father_relationship: text(defaults.father_relationship || ({
      VISA_GENERAL: 'W/O / S/O',
      RESUME_MARKETING: 'S/O',
      CANADA_DEPENDENT: 'S/O or W/O',
      AUSTRALIA_PR: 'S/O or D/O',
      CANADA_PR: 'S/O, D/O or W/O',
    }[serviceKey] || 'S/O')),
    other_party_name: applicantFatherName,
    registered_post_address: applicantAddress,
    authorized_signatory: text(defaults.authorized_signatory),
    consultant_signature: '',
    witness_one: '',
    witness_two: '',
  };
};

// Consultant signature image: PNG/JPEG data URL only, capped so the fields JSON stays small.
const SIG_IMAGE_RE = /^data:image\/(?:png|jpe?g);base64,[A-Za-z0-9+/=\s]+$/;
const cleanSignatureImage = (v) => {
  const s = text(v);
  return SIG_IMAGE_RE.test(s) && s.length <= 2.5 * 1024 * 1024 ? s : '';
};

const EDITABLE = [
  'branch_key', 'agreement_date', 'client_name', 'father_name', 'date_of_birth', 'occupation', 'email', 'passport_number',
  'phone', 'address', 'service_label',
  'show_father_name', 'show_date_of_birth', 'show_occupation', 'show_email', 'show_passport', 'show_phone',
  'blocked_account_text', 'refund_days_text',
  'country', 'visa_type', 'payment_mode', 'service_duration_months', 'service_start_date', 'service_end_date',
  'payment_terms', 'company_countries', 'father_relationship', 'other_party_name', 'registered_post_address',
  'authorized_signatory', 'consultant_signature', 'witness_one', 'witness_two',
];

// Financial values come from the approved invoice; older drafts without a balance retain the legacy calculation.
const applyEdits = (current, edits = {}) => {
  const next = { ...current };
  for (const k of EDITABLE) {
    if (!(k in edits)) continue;
    if (k === 'total_amount' || k === 'paid_amount') next[k] = toInt(edits[k]);
    else if (k === 'service_duration_months') next[k] = toInt(edits[k]);
    else if (k === 'consultant_signature') next[k] = cleanSignatureImage(edits[k]);
    else if (k.startsWith('show_')) next[k] = !!edits[k];
    else if (k === 'branch_key') {
      next[k] = text(edits[k]).toUpperCase();
      next.branch_name = getBranch(next[k]).label;
    }
    else next[k] = text(edits[k]);
  }
  const invoiceBalance = Number(next.outstanding_balance);
  if (Number.isFinite(invoiceBalance)) {
    next.due_amount = Math.max(invoiceBalance, 0);
  } else {
    const t = Number(next.total_amount);
    const p = Number(next.paid_amount);
    next.due_amount = Number.isFinite(t) && Number.isFinite(p) ? Math.max(t - p, 0) : 0;
  }
  return next;
};

// Returns a list of problems (empty = ready to generate).
const validateFields = (f, serviceKey = 'GOC') => {
  const errs = [];
  if (!BRANCHES[f.branch_key]) errs.push('Branch is required');
  if (!isDate(f.agreement_date)) errs.push('Agreement date is required');
  if (!hasRequiredText(f.customer_id)) errs.push('Customer ID is required');
  if (!hasRequiredText(f.invoice_reference)) errs.push('Invoice reference is required');
  if (!hasRequiredText(f.invoice_number || f.invoice_reference)) errs.push('Invoice number is required');
  if (!hasRequiredText(f.client_name)) errs.push('Client name is required');
  if (!hasRequiredText(f.other_party_name) && !hasRequiredText(f.father_name)) errs.push('S/O, D/O or W/O name is required');
  if (!isDate(f.date_of_birth)) errs.push('Date of birth is required');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(text(f.email))) errs.push('A valid email address is required');
  if (!hasRequiredText(f.address)) errs.push('Address is required');
  if (!hasRequiredText(f.service_label)) errs.push('Service is required');
  if (!hasRequiredText(f.passport_number) || !f.show_passport) errs.push('Passport number is required and must be included');
  if (serviceKey === 'VISA_GENERAL' && (!text(f.country) || !text(f.visa_type))) errs.push('Country and visa type are required');
  if (serviceKey === 'RESUME_MARKETING' && !text(f.country)) errs.push('Country is required');
  if (f.show_father_name && !hasRequiredText(f.father_name)) errs.push('S/O is required (or switch it off)');
  if (f.show_occupation && !hasRequiredText(f.occupation)) errs.push('Occupation is required (or switch it off)');
  if (f.show_phone && !/^\+?[0-9 ()-]{7,15}$/.test(text(f.phone))) errs.push('A valid phone number is required (or switch it off)');

  const total = Number(f.total_amount), paid = Number(f.paid_amount);
  const whole = (n) => Number.isInteger(n) && n >= 0;
  if (!whole(total) || total === 0) errs.push('Total amount must be a whole number of rupees above zero');
  if (!whole(paid)) errs.push('Paid amount must be a whole number of rupees');
  const invoiceAmounts = [
    ['Service charges', f.service_charges],
    ['Approved discount', f.approved_discount],
    ['Visa / third-party charges', f.visa_third_party_charges ?? 0],
    ['GST', f.gst_amount],
    ['Payments received', f.payments_received ?? f.paid_amount],
    ['Outstanding balance', f.outstanding_balance ?? f.due_amount],
  ];
  for (const [label, value] of invoiceAmounts) {
    if (value === '' || value === null || value === undefined || !Number.isFinite(Number(value)) || Number(value) < 0) {
      errs.push(`${label} must be fetched from the approved invoice`);
    }
  }
  if (whole(total) && whole(paid)) {
    if (paid > total) errs.push('Paid amount cannot be more than the total');
    if (paid > 0 && !isDate(f.paid_date)) errs.push('Paid date is required when an amount is paid');
    if (Number(f.due_amount) > 0 && !isDate(f.due_date)) errs.push('Due date is required when an amount is due');
  }
  if (serviceKey === 'GOC' || serviceKey === 'GOC_PDF') {
    if (!text(f.blocked_account_text)) errs.push('Blocked account amount is required');
    if (!text(f.refund_days_text)) errs.push('Refund clearing time is required');
  }
  if (serviceKey === 'RESUME_MARKETING') {
    if (!whole(Number(f.service_duration_months)) || Number(f.service_duration_months) < 1) errs.push('Service duration must be a positive number of months');
    if (!isDate(f.service_start_date) || !isDate(f.service_end_date)) errs.push('Service start and end dates are required');
  }
  return errs;
};

// The fields as the PDF needs them, with the words written from the numbers.
const withWords = (f) => ({
  ...f,
  total_words: rupeesInWords(f.total_amount),
  paid_words: rupeesInWords(f.paid_amount),
  due_words: rupeesInWords(f.due_amount),
});

// A mismatch with the invoice is a warning only; the consultant may have given a discount.
const compareWithInvoice = (f, invoice = {}) => {
  const invTotal = Math.round(Number(f.invoice_total_amount ?? invoice.total_amount ?? invoice.grand_total ?? 0)) || 0;
  const warnings = [];
  if (Number(f.total_amount) !== invTotal) {
    warnings.push({ field: 'total_amount', agreement: Number(f.total_amount), invoice: invTotal });
  }
  return warnings;
};

module.exports = { buildDraftFields, applyEdits, validateFields, withWords, compareWithInvoice, todayIST, isDate, EDITABLE };
