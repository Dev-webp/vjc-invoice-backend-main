// Whole rupees in words, Indian grouping, in the style used on the agreement:
// 41300 -> "Forty-One Thousand and Three Hundred"; 75000 -> "Seventy-Five Thousand".
const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten',
  'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

const below100 = (n) => {
  if (n < 20) return ONES[n];
  return TENS[Math.floor(n / 10)] + (n % 10 ? '-' + ONES[n % 10] : '');
};

const below1000 = (n) => {
  const h = Math.floor(n / 100);
  const r = n % 100;
  if (!h) return below100(r);
  return `${ONES[h]} Hundred${r ? ' and ' + below100(r) : ''}`;
};

// 0 -> "Zero". Throws on anything that is not a whole, non-negative number of rupees.
const rupeesInWords = (value) => {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || !Number.isInteger(n)) {
    throw new Error('Amount must be a whole number of rupees');
  }
  if (n === 0) return 'Zero';
  if (n >= 1e9) throw new Error('Amount is too large');

  const crore = Math.floor(n / 10000000);
  const lakh = Math.floor((n % 10000000) / 100000);
  const thousand = Math.floor((n % 100000) / 1000);
  const rest = n % 1000;

  const parts = [];
  if (crore) parts.push(`${below1000(crore)} Crore`);
  if (lakh) parts.push(`${below100(lakh)} Lakh`);
  if (thousand) parts.push(`${below100(thousand)} Thousand`);

  let out = parts.join(' ');
  if (rest) {
    out += (out ? ' and ' : '') + below1000(rest);
  }
  return out;
};

const formatIndian = (value) => Number(value).toLocaleString('en-IN', { maximumFractionDigits: 0 });

// "41,300/- (Forty-One Thousand and Three Hundred only)"
const amountLine = (value) => `${formatIndian(value)}/- (${rupeesInWords(value)} only)`;

module.exports = { rupeesInWords, formatIndian, amountLine };
