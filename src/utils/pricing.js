// Invoice pricing engine (spec section 02, "Calculation rules").
//
// All money is handled as integer paise (1 rupee = 100 paise) so no
// floating-point drift creeps in. Tax rates are integer basis points
// (18% = 1800), which keeps the rate exact too.
//
// Exclusive: the fee is the taxable base; GST is added on top.
//   base = fee - base discount;  gst = base x rate;  payable = base + gst
//
// Inclusive: the fee already contains GST.
//   gross = fee - gross discount;  base = gross / (1 + rate);  gst = gross - base
//   (the rounding difference lands in gst, so base + gst always equals gross)

const PRICE_MODES = Object.freeze({ EXCLUSIVE: 'exclusive', INCLUSIVE: 'inclusive' });
const BP_DENOMINATOR = 10000;

const assertNonNegativeInt = (value, name) => {
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`${name} must be a non-negative whole number of paise`);
  }
};

// Rupees (e.g. 100000.5) -> paise (10000050). Rounds to the nearest paisa.
const toPaise = (rupees) => Math.round(Number(rupees) * 100);

// Paise -> rupees with exactly two decimal places, as a string (no float output).
const formatRupees = (paise) => {
  const sign = paise < 0 ? '-' : '';
  const abs = Math.abs(paise);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
};

// Exclusive pricing: GST added on top of the base.
const priceExclusive = ({ feePaise, discountPaise = 0, rateBp }) => {
  assertNonNegativeInt(feePaise, 'fee');
  assertNonNegativeInt(discountPaise, 'discount');
  assertNonNegativeInt(rateBp, 'rate');
  if (discountPaise > feePaise) throw new Error('discount cannot exceed the fee');

  const base = feePaise - discountPaise;
  const gst = Math.round((base * rateBp) / BP_DENOMINATOR);
  return { mode: PRICE_MODES.EXCLUSIVE, base, gst, payable: base + gst };
};

// Inclusive pricing: GST is already inside the fee and is taken out of it.
const priceInclusive = ({ feePaise, discountPaise = 0, rateBp }) => {
  assertNonNegativeInt(feePaise, 'fee');
  assertNonNegativeInt(discountPaise, 'discount');
  assertNonNegativeInt(rateBp, 'rate');
  if (discountPaise > feePaise) throw new Error('discount cannot exceed the fee');

  const gross = feePaise - discountPaise;
  const base = Math.round((gross * BP_DENOMINATOR) / (BP_DENOMINATOR + rateBp));
  const gst = gross - base; // residual rounding goes to the tax, never to the base
  return { mode: PRICE_MODES.INCLUSIVE, base, gst, payable: gross };
};

const priceCharge = ({ mode, feePaise, discountPaise = 0, rateBp }) => {
  if (mode === PRICE_MODES.EXCLUSIVE) return priceExclusive({ feePaise, discountPaise, rateBp });
  if (mode === PRICE_MODES.INCLUSIVE) return priceInclusive({ feePaise, discountPaise, rateBp });
  throw new Error(`Unknown price mode: ${mode}`);
};

// Splits GST into CGST/SGST (intra-state) or IGST (inter-state).
// The odd paisa, if any, goes to SGST so the two halves always add back to gst.
const splitTax = (gst, placeOfSupply) => {
  if (placeOfSupply === 'intra') {
    const cgst = Math.floor(gst / 2);
    return { type: 'CGST_SGST', cgst, sgst: gst - cgst, igst: 0 };
  }
  if (placeOfSupply === 'inter') {
    return { type: 'IGST', cgst: 0, sgst: 0, igst: gst };
  }
  throw new Error('placeOfSupply must be "intra" or "inter"');
};

module.exports = {
  PRICE_MODES,
  toPaise,
  formatRupees,
  priceExclusive,
  priceInclusive,
  priceCharge,
  splitTax,
};
