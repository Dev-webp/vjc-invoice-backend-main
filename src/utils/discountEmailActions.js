const { createHash, randomBytes } = require('crypto');
const { toPaise } = require('./pricing');

const EMAIL_ACTION_TOKEN_HOURS = 72;

const createEmailActionToken = () => randomBytes(32).toString('hex');
const hashEmailActionToken = (token) => createHash('sha256').update(token).digest('hex');

const validateEmailActionDecision = (body, request) => {
  const action = body?.action;
  if (action !== 'approve' && action !== 'reject') throw new Error('Choose approve or reject');
  const reason = String(body?.reason || '').trim();
  if (!reason) throw new Error('A reason is required to decide a discount');

  if (action === 'reject') return { action, reason };

  const approvedPaise = body.approved_amount !== undefined && body.approved_amount !== ''
    ? toPaise(body.approved_amount)
    : Number(request.requested_paise);
  if (!Number.isInteger(approvedPaise) || approvedPaise < 0) throw new Error('Approved amount must be zero or more');
  if (approvedPaise > Number(request.fee_paise)) throw new Error('Approved amount cannot exceed the fee');
  return { action, reason, approvedPaise };
};

module.exports = {
  EMAIL_ACTION_TOKEN_HOURS,
  createEmailActionToken,
  hashEmailActionToken,
  validateEmailActionDecision,
};
