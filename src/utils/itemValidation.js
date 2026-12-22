// Validation rules for service (items) master data (spec section 02).
// Pure functions, so they can be tested without a database.

const PRICE_MODES = ['exclusive', 'inclusive'];

// Returns a list of human-readable problems. An empty list means the input is valid.
// `input` is the full service record after merging with any existing values.
const validateItemInput = (input = {}) => {
  const errors = [];

  if (!input.service_name || !String(input.service_name).trim()) {
    errors.push('Service name is required');
  }

  const price = Number(input.price);
  if (input.price === undefined || input.price === null || input.price === '' || !Number.isFinite(price)) {
    errors.push('Standard fee must be a number');
  } else if (price < 0) {
    errors.push('Standard fee cannot be negative');
  }

  if (!PRICE_MODES.includes(input.price_mode)) {
    errors.push('Pricing mode must be "exclusive" (GST added) or "inclusive" (GST included)');
  }

  // GST must be stated explicitly; a missing rate must not silently become 0%.
  const rate = input.gst_rate_bp;
  if (rate === undefined || rate === null || rate === '') {
    errors.push('GST rate is required');
  } else if (!Number.isInteger(Number(rate)) || Number(rate) < 0 || Number(rate) > 10000) {
    errors.push('GST rate must be a whole number of basis points between 0 and 10000');
  }

  // Additional fee amounts (no GST, no discount). Optional; default 0.
  for (const [key, label] of [
    ['addon_insurance', 'Insurance'],
    ['addon_vendor_visa', 'Vendor/Visa fee'],
    ['addon_dummy_tickets', 'Dummy tickets'],
  ]) {
    const v = input[key];
    if (v === undefined || v === null || v === '') continue;
    if (!Number.isFinite(Number(v))) errors.push(`${label} amount must be a number`);
    else if (Number(v) < 0) errors.push(`${label} amount cannot be negative`);
  }

  return errors;
};

module.exports = { PRICE_MODES, validateItemInput };
