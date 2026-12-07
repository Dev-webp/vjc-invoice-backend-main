// Payment verification, invoice ledger, and credit/debit notes (spec section 05).
const controls = require('../repositories/paymentControls.repository');

const fail = (res, err) => {
  const msg = err.message || 'Request failed';
  // Business-rule refusals are 409/422; anything else is a server error.
  const status = /not found/i.test(msg) ? 404 : /immutable|cannot|must be|exceeds|only|required|must|Verified/i.test(msg) ? 422 : 500;
  res.status(status).json({ error: msg });
};

// PUT /api/payments/entries/:entryId/verify  (chairman)
const verifyEntry = async (req, res) => {
  try {
    const out = await controls.verifyReceipt({ entryId: req.params.entryId, actorId: req.user?.id });
    res.json({ entry: out.entry, already_verified: !!out.alreadyVerified });
  } catch (err) { fail(res, err); }
};

// GET /api/invoices/:id/ledger
const ledger = async (req, res) => {
  try {
    const out = await controls.getLedger(req.params.id);
    if (!out) return res.status(404).json({ error: 'Invoice not found' });
    res.json(out);
  } catch (err) { fail(res, err); }
};

// POST /api/invoices/:id/adjustments  (chairman) body: { note_type, amount, reason }
const addAdjustment = async (req, res) => {
  try {
    const out = await controls.addAdjustment({
      invoiceId: req.params.id,
      data: req.body || {},
      actorId: req.user?.id,
      idempotencyKey: req.headers['idempotency-key'] || null,
    });
    res.status(out.duplicate ? 200 : 201).json(out.note);
  } catch (err) { fail(res, err); }
};

module.exports = { verifyEntry, ledger, addAdjustment };
