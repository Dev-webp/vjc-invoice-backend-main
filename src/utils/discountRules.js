// Discount approval rules (spec section 03). Pure functions: no database, no email.

const VALIDITY_HOURS = [6, 12, 24, 48, 72];
const BASES = ['exclusive_base', 'inclusive_gross'];

// Validates a new discount request. Returns a list of problems; empty means valid.
const validateDiscountRequest = (input = {}) => {
  const errors = [];

  if (!Number.isInteger(Number(input.lead_id)) || Number(input.lead_id) <= 0) {
    errors.push('A valid lead is required');
  }
  if (!Number.isInteger(Number(input.item_id)) || Number(input.item_id) <= 0) {
    errors.push('A valid service is required');
  }

  const amount = Number(input.requested_discount);
  if (input.requested_discount === undefined || input.requested_discount === '' || !Number.isFinite(amount)) {
    errors.push('Requested discount must be a number');
  } else if (amount <= 0) {
    errors.push('Requested discount must be more than zero');
  }

  if (!String(input.reason || '').trim()) {
    errors.push('A reason for the discount is required');
  }

  if (!VALIDITY_HOURS.includes(Number(input.validity_hours))) {
    errors.push('Validity must be 6, 12, 24, 48 or 72 hours');
  }

  if (input.basis !== undefined && !BASES.includes(input.basis)) {
    errors.push('Discount basis must be exclusive_base or inclusive_gross');
  }

  return errors;
};

// Expiry starts when a director approves, never when the request is made.
const computeExpiry = (approvedAt, validityHours) => {
  const start = approvedAt instanceof Date ? approvedAt : new Date(approvedAt);
  return new Date(start.getTime() + Number(validityHours) * 60 * 60 * 1000);
};

// An approval can be used only while it is approved and not yet expired.
// (Payments verified inside the validity window are handled by the invoice step.)
const isApprovalUsable = (request, now = new Date()) => {
  if (!request || request.status !== 'Approved') return false;
  if (!request.expires_at) return false;
  return now.getTime() < new Date(request.expires_at).getTime();
};

// Formats an instant as IST for the customer email, e.g. "08 Dec 2026, 02:30 PM IST".
const formatIST = (date) => {
  const d = date instanceof Date ? date : new Date(date);
  const text = d.toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit', month: 'short', year: 'numeric',
    hour: '2-digit', minute: '2-digit', hour12: true,
  });
  return `${text.replace(/\b(am|pm)\b/, (m) => m.toUpperCase())} IST`;
};

// Checks an approved discount against the invoice being created (spec section 03, "Invoice").
// Every number must match what the director approved; anything else is rejected.
// `request` is the discount_requests row; amounts are integer paise.
const checkApprovalForInvoice = ({ request, now = new Date(), leadId, feePaise, discountPaise, rateBp, invoiceType }) => {
  if (!request) return ['Discount approval not found'];

  const errors = [];
  if (request.status === 'Approved' && !isApprovalUsable(request, now)) {
    errors.push('Discount approval has expired; a new approval is needed');
  } else if (request.status !== 'Approved') {
    errors.push(`Discount approval is ${request.status}, so it cannot be used`);
  }

  if (Number(request.lead_id) !== Number(leadId)) {
    errors.push('Discount approval belongs to a different lead');
  }
  if (Number(request.fee_paise) !== Number(feePaise)) {
    errors.push('Invoice fee differs from the approved service price');
  }
  if (Number(request.approved_paise) !== Number(discountPaise)) {
    errors.push('Invoice discount differs from the approved discount');
  }
  if (Number(request.gst_rate_bp) !== Number(rateBp)) {
    errors.push('Invoice GST rate differs from the approved rate');
  }

  const invoiceMode = invoiceType === 'Excluding Tax' ? 'exclusive'
    : invoiceType === 'Including Tax' ? 'inclusive' : null;
  if (invoiceMode !== request.price_mode) {
    errors.push('Invoice tax type differs from the approved pricing mode');
  }
  return errors;
};

const canCreateApprovedDiscountInvoice = (request, actor) => (
  actor?.role === 'chairman'
  || (actor?.id != null && request?.requested_by != null
    && Number(actor.id) === Number(request.requested_by))
);

module.exports = {
  VALIDITY_HOURS,
  BASES,
  validateDiscountRequest,
  computeExpiry,
  isApprovalUsable,
  checkApprovalForInvoice,
  canCreateApprovedDiscountInvoice,
  formatIST,
};
