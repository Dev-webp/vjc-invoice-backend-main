// The values that go on page 1 and in the editable parts of the text.
// Prefilled from the customer and the invoice, then edited by the consultant while the agreement is a Draft.
const { rupeesInWords } = require('./amountWords');
const { BRANCHES, branchKeyFrom } = require('../agreements/branches');

const toInt = (v) => {
  if (v === '' || v === null || v === undefined) return null;
  const n = Number(String(v).replace(/,/g, ''));
  return Number.isFinite(n) ? n : NaN;
};
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) && !Number.isNaN(Date.parse(s));
const text = (v) => (v === undefined || v === null ? '' : String(v).trim());

// Today in India as YYYY-MM-DD.
const todayIST = (now = new Date()) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(now);

const joinAddress = (c) => [c.address, c.city, c.state].map(text).filter(Boolean).join(', ');

// Prefill. invoice amounts are whole rupees here; anything with paise is rounded to the nearest rupee.
const buildDraftFields = ({ customer = {}, invoice = {}, template = {}, lead = {}, paidDate = null, now = new Date() }) => {
  const defaults = template.defaults || {};
  const total = Math.round(Number(invoice.total_amount ?? invoice.grand_total ?? 0)) || 0;
  const paid = Math.round(Number(invoice.paid_amount || 0)) || 0;
  return {
    branch_key: branchKeyFrom(lead.branch || customer.branch),
    agreement_date: todayIST(now),
    client_name: text(customer.name),
    father_name: text(customer.father_name),
    date_of_birth: customer.date_of_birth ? String(customer.date_of_birth).slice(0, 10) : '',
    occupation: text(customer.occupation),
    email: text(customer.email),
    passport_number: text(customer.passport_number),
    phone: text(customer.phone),
    address: joinAddress(customer),
    service_label: text(template.name),
    total_amount: total,
    paid_amount: paid,
    paid_date: paidDate ? String(paidDate).slice(0, 10) : '',
    due_amount: Math.max(total - paid, 0),
    due_date: '',
    show_father_name: true,
    show_date_of_birth: true,
    show_occupation: true,
    show_email: true,
    show_passport: true,
    show_phone: true,
    blocked_account_text: text(defaults.blocked_account_text),
    refund_days_text: text(defaults.refund_days_text),
  };
};

const EDITABLE = [
  'branch_key', 'agreement_date', 'client_name', 'father_name', 'date_of_birth', 'occupation', 'email', 'passport_number',
  'phone', 'address', 'service_label', 'total_amount', 'paid_amount', 'paid_date', 'due_date',
  'show_father_name', 'show_date_of_birth', 'show_occupation', 'show_email', 'show_passport', 'show_phone',
  'blocked_account_text', 'refund_days_text',
];

// Apply the consultant's edits; the due amount is always total minus paid.
const applyEdits = (current, edits = {}) => {
  const next = { ...current };
  for (const k of EDITABLE) {
    if (!(k in edits)) continue;
    if (k === 'total_amount' || k === 'paid_amount') next[k] = toInt(edits[k]);
    else if (k.startsWith('show_')) next[k] = !!edits[k];
    else if (k === 'branch_key') next[k] = text(edits[k]).toUpperCase();
    else next[k] = text(edits[k]);
  }
  const t = Number(next.total_amount);
  const p = Number(next.paid_amount);
  next.due_amount = Number.isFinite(t) && Number.isFinite(p) ? Math.max(t - p, 0) : 0;
  return next;
};

// Returns a list of problems (empty = ready to generate).
const validateFields = (f) => {
  const errs = [];
  if (!BRANCHES[f.branch_key]) errs.push('Branch is required');
  if (!isDate(f.agreement_date)) errs.push('Agreement date is required');
  if (!text(f.client_name)) errs.push('Client name is required');
  if (!text(f.address)) errs.push('Address is required');
  if (!text(f.service_label)) errs.push('Service is required');
  if (f.show_father_name && !text(f.father_name)) errs.push('S/O is required (or switch it off)');
  if (f.show_date_of_birth && !isDate(f.date_of_birth)) errs.push('Date of birth is required (or switch it off)');
  if (f.show_occupation && !text(f.occupation)) errs.push('Occupation is required (or switch it off)');
  if (f.show_phone && !/^\+?[0-9 ()-]{7,15}$/.test(text(f.phone))) errs.push('A valid phone number is required (or switch it off)');
  if (f.show_email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(text(f.email))) errs.push('A valid email is required (or switch it off)');
  if (f.show_passport && !text(f.passport_number)) errs.push('Passport number is required (or switch it off)');

  const total = Number(f.total_amount), paid = Number(f.paid_amount);
  const whole = (n) => Number.isInteger(n) && n >= 0;
  if (!whole(total) || total === 0) errs.push('Total amount must be a whole number of rupees above zero');
  if (!whole(paid)) errs.push('Paid amount must be a whole number of rupees');
  if (whole(total) && whole(paid)) {
    if (paid > total) errs.push('Paid amount cannot be more than the total');
    if (paid > 0 && !isDate(f.paid_date)) errs.push('Paid date is required when an amount is paid');
    if (total - paid > 0 && !isDate(f.due_date)) errs.push('Due date is required when an amount is due');
  }
  if (!text(f.blocked_account_text)) errs.push('Blocked account amount is required');
  if (!text(f.refund_days_text)) errs.push('Refund clearing time is required');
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
  const invTotal = Math.round(Number(invoice.total_amount ?? invoice.grand_total ?? 0)) || 0;
  const warnings = [];
  if (Number(f.total_amount) !== invTotal) {
    warnings.push({ field: 'total_amount', agreement: Number(f.total_amount), invoice: invTotal });
  }
  return warnings;
};

module.exports = { buildDraftFields, applyEdits, validateFields, withWords, compareWithInvoice, todayIST, EDITABLE };
