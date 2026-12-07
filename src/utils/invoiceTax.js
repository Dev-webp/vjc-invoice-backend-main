// Tax and line-item presentation for the customer invoice PDF (spec section 04).
// Pure functions: the PDF builder calls these; nothing here touches the database.

const { splitTax, toPaise } = require('./pricing');

const parseSnapshot = (raw) => {
  if (!raw) return null;
  if (typeof raw === 'string') {
    try { return JSON.parse(raw); } catch { return null; }
  }
  return raw;
};

// 1800 basis points -> "18"; 500 -> "5"; 250 -> "2.5"
const formatRate = (bp) => String(Number((Number(bp) / 100).toFixed(2)));

// Tax breakdown for one invoice.
// Snapshot invoices use the exact GST saved at creation. Older invoices with no
// snapshot keep their stored tax, split the same way, so they still render.
const taxBreakdown = (invoice) => {
  const isIGST = invoice.tax_type === 'IGST';
  const place = isIGST ? 'inter' : 'intra';
  const snap = parseSnapshot(invoice.price_snapshot);

  if (snap && snap.gst_paise !== undefined && snap.rate_bp !== undefined) {
    const split = splitTax(Number(snap.gst_paise), place);
    const rateBp = Number(snap.rate_bp);
    return {
      source: 'snapshot',
      isIGST,
      cgst: split.cgst / 100,
      sgst: split.sgst / 100,
      igst: split.igst / 100,
      rate: formatRate(rateBp),
      halfRate: formatRate(rateBp / 2),
    };
  }

  const split = splitTax(toPaise(invoice.tax_amount || 0), place);
  const rateBp = Math.round(Number(invoice.tax_percent || 0) * 100);
  return {
    source: 'legacy',
    isIGST,
    cgst: split.cgst / 100,
    sgst: split.sgst / 100,
    igst: split.igst / 100,
    rate: formatRate(rateBp),
    halfRate: formatRate(rateBp / 2),
  };
};

// Line items to show on the customer PDF. Zero-value lines are hidden (spec section 04).
const visibleLines = (items) => {
  const list = Array.isArray(items) ? items : [];
  const nonZero = (it) => it && Number(it.amount || 0) !== 0;
  return {
    taxable: list.filter((it) => it && it.taxable !== false && nonZero(it)),
    passThrough: list.filter((it) => it && it.taxable === false && nonZero(it)),
  };
};

module.exports = { parseSnapshot, formatRate, taxBreakdown, visibleLines };
