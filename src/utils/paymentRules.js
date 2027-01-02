// Payment and adjustment rules (spec section 05). Pure functions: no database.
// All money is integer paise, so there are no rounding surprises.

const { toPaise } = require('./pricing');

const VERIFIED_STATUS = 'Verified';
const RECORDED_STATUS = 'Recorded';

// Checks a payment receipt before it is stored. Returns a list of problems.
const validateReceipt = (input = {}) => {
  const errors = [];
  const amount = Number(input.amount);
  if (input.amount === undefined || input.amount === '' || !Number.isFinite(amount)) {
    errors.push('Amount must be a number');
  } else if (toPaise(amount) <= 0) {
    errors.push('Amount must be more than zero');
  }
  if (!String(input.payment_mode || '').trim()) {
    errors.push('Payment mode is required');
  }
  if (!input.paid_date) {
    errors.push('Payment date is required');
  } else if (!/^\d{4}-\d{2}-\d{2}$/.test(String(input.paid_date))) {
    errors.push('Payment date must be YYYY-MM-DD');
  }
  if (!['Cash', 'Manual'].includes(input.payment_mode)
    && !String(input.reference || '').trim()) {
    errors.push('Transaction reference is required for this payment mode');
  }
  return errors;
};

// Balance of an invoice, counting only verified money and notes.
//   balance = grand total - verified payments - credit notes + debit notes
const invoiceBalance = ({ grandTotalPaise, verifiedPaise = 0, creditPaise = 0, debitPaise = 0 }) => {
  const balancePaise = grandTotalPaise - verifiedPaise - creditPaise + debitPaise;
  let status;
  if (balancePaise <= 0) status = 'Paid';
  else if (verifiedPaise > 0) status = 'Partially Paid';
  else status = 'Unpaid';
  return { balancePaise, status };
};

// A verified payment may not take the invoice past its outstanding balance.
const canVerifyPayment = ({ entryPaise, outstandingPaise }) => {
  if (entryPaise > outstandingPaise) {
    return [`Verified amount exceeds the outstanding balance of ${outstandingPaise / 100}`];
  }
  return [];
};

// A credit note reduces what the customer owes. It may not push the balance below zero
// (returning money to a customer is a separate process, not handled here).
const canIssueCredit = ({ amountPaise, balancePaise }) => {
  if (amountPaise > balancePaise) {
    return [`Credit note exceeds the balance still due (${balancePaise / 100}). Refunds are handled separately.`];
  }
  return [];
};

const validateAdjustment = (input = {}) => {
  const errors = [];
  if (!['Credit', 'Debit'].includes(input.note_type)) {
    errors.push('Note type must be Credit or Debit');
  }
  const amount = Number(input.amount);
  if (!Number.isFinite(amount) || toPaise(amount) <= 0) {
    errors.push('Note amount must be more than zero');
  }
  if (!String(input.reason || '').trim()) {
    errors.push('A reason is required for a credit or debit note');
  }
  return errors;
};

// Note numbers: CN-000001 / DN-000001 from one shared sequence.
const formatNoteNumber = (noteType, seq) => {
  const prefix = noteType === 'Debit' ? 'DN' : 'CN';
  return `${prefix}-${String(seq).padStart(6, '0')}`;
};

module.exports = {
  VERIFIED_STATUS,
  RECORDED_STATUS,
  validateReceipt,
  invoiceBalance,
  canVerifyPayment,
  canIssueCredit,
  validateAdjustment,
  formatNoteNumber,
};
