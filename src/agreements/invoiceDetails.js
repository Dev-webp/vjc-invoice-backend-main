const { dotDate } = require('./html');

const formatAmount = (paise) => `₹${(Number(paise || 0) / 100).toLocaleString('en-IN', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
})}`;

const paiseFromRupees = (value) => Math.round(Number(value || 0) * 100);

const invoiceDetailsRows = (fields) => {
  const breakdown = fields.invoice_breakdown || {};
  const discountPaise = breakdown.approved_discount_paise ?? paiseFromRupees(fields.approved_discount);
  const netServiceFeePaise = breakdown.net_service_fee_paise ?? paiseFromRupees(fields.service_charges);
  const rows = [
    { label: 'Service', value: fields.service_line_label || fields.service_label || '' },
    { label: 'Payment mode', value: fields.payment_mode || 'Online / Cash' },
    {
      label: 'VJC Standard Service Fee',
      value: formatAmount(breakdown.standard_service_fee_paise
        ?? (netServiceFeePaise + discountPaise)),
    },
  ];
  const discountCode = String(fields.approved_discount_code || '').trim();
  if (discountPaise > 0) {
    rows.push({
      label: `Approved Discount${discountCode ? ` (${discountCode})` : ''}`,
      value: `− ${formatAmount(discountPaise)}`,
    });
  } else if (discountCode) {
    rows.push({ label: 'Approved Discount Code', value: discountCode });
  }
  const thirdPartyPaise = breakdown.visa_third_party_charges_paise
    ?? paiseFromRupees(fields.visa_third_party_charges);
  rows.push(
    {
      label: 'Visa / Third-Party Charges',
      value: thirdPartyPaise > 0 ? formatAmount(thirdPartyPaise) : '—',
    },
    { label: 'Net VJC Service Fee', value: formatAmount(breakdown.net_service_fee_paise ?? netServiceFeePaise) },
    {
      label: 'Taxable Value',
      value: formatAmount(breakdown.taxable_value_paise ?? netServiceFeePaise),
    },
    {
      label: breakdown.gst_label || (fields.gst_percent
        ? `Applicable GST (${fields.gst_percent}%)`
        : 'Applicable GST'),
      value: formatAmount(breakdown.gst_amount_paise ?? paiseFromRupees(fields.gst_amount)),
    },
    {
      label: 'Total amount',
      value: formatAmount(breakdown.total_amount_paise ?? paiseFromRupees(fields.total_amount)),
    },
  );
  const paidPaise = breakdown.payments_received_paise
    ?? paiseFromRupees(fields.payments_received ?? fields.paid_amount);
  rows.push({
    label: 'Payments received',
    value: `${formatAmount(paidPaise)}${paidPaise > 0 ? ` on ${dotDate(fields.paid_date)}` : ' (no payments received)'}`,
  });
  const outstandingPaise = breakdown.outstanding_balance_paise
    ?? paiseFromRupees(fields.outstanding_balance ?? fields.due_amount);
  rows.push({
    label: 'Outstanding balance',
    value: `${formatAmount(outstandingPaise)}${outstandingPaise > 0 ? ` due on ${dotDate(fields.due_date)}` : ' (no balance due)'}`,
  });
  return rows;
};

module.exports = { invoiceDetailsRows, formatAmount };
