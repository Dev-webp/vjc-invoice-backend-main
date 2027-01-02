const asArray = (value) => {
  if (Array.isArray(value)) return value;
  if (typeof value !== 'string') return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

const text = (value) => String(value ?? '').trim();
const { invoiceAmounts } = require('./invoiceTax');
const emailIsValid = (value) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(text(value));
const amountPaise = (value) => {
  const amount = Number(value);
  return Number.isFinite(amount) && amount >= 0 ? Math.round(amount * 100) : null;
};

const normalizeInvoiceAllocation = ({ items, pax, customerName, customerEmail }) => {
  const normalizedItems = asArray(items).map((item, index) => {
    if (!item || typeof item !== 'object') return item;
    return {
      ...item,
      ...(item.item_id != null ? { line_key: text(item.line_key) || (index === 0 ? 'primary' : `line-${index}`) } : {}),
    };
  });
  const serviceLines = normalizedItems
    .map((item, index) => ({ item, index }))
    .filter(({ item }) => item && item.item_id != null);
  const rawApplicants = asArray(pax);
  const hasExplicitAssignments = rawApplicants.map((person) => (
    Boolean(person && typeof person === 'object' && Array.isArray(person.service_line_keys))
  ));
  const normalizedApplicants = (rawApplicants.length ? rawApplicants : [{ name: customerName }])
    .map((person, index) => {
      const source = typeof person === 'string' ? { name: person } : person || {};
      return {
        name: text(source.name),
        email: text(source.email || (index === 0 ? customerEmail : '')),
        applicant_type: text(source.applicant_type),
        service_line_keys: Array.isArray(source.service_line_keys)
          ? [...new Set(source.service_line_keys.map(text).filter(Boolean))]
          : [],
      };
    });

  if (normalizedApplicants.length === 1 && serviceLines.length === 1) {
    const { item } = serviceLines[0];
    if (Number(item.quantity || 1) === 1 && !hasExplicitAssignments[0]) {
      normalizedApplicants[0].applicant_type ||= text(item.applicant_type) || 'Main Applicant';
      normalizedApplicants[0].service_line_keys = [text(item.line_key)];
    }
    if (!text(item.applicant_type)) item.applicant_type = normalizedApplicants[0].applicant_type || 'Main Applicant';
    if (!Number.isInteger(Number(item.quantity)) || Number(item.quantity) < 1) item.quantity = 1;
  }

  const problems = [];
  if (!serviceLines.length) problems.push('Add at least one service line with an item ID.');
  if (!normalizedApplicants.length) problems.push('Add at least one named applicant.');
  if (rawApplicants.length > 100) problems.push('An invoice cannot include more than 100 applicants.');

  const lineKeys = new Set();
  for (const { item, index } of serviceLines) {
    const key = text(item.line_key);
    if (!key || lineKeys.has(key)) problems.push(`Service line ${index + 1} needs a unique line key.`);
    lineKeys.add(key);
    const quantity = Number(item.quantity);
    if (!text(item.applicant_type) || !Number.isInteger(quantity) || quantity < 1 || quantity > 100) {
      problems.push(`Service line ${index + 1} needs an applicant type and a quantity from 1 to 100.`);
    }
    if (amountPaise(item.amount) === null) problems.push(`Service line ${index + 1} needs a valid non-negative amount.`);
  }

  normalizedApplicants.forEach((person, index) => {
    if (!person.name) problems.push(`Applicant ${index + 1} needs a name.`);
    if (!emailIsValid(person.email)) problems.push(`Applicant ${index + 1} needs a valid email address.`);
    if (!person.applicant_type) problems.push(`Applicant ${index + 1} needs a relationship or role.`);
    if (!person.service_line_keys.length) problems.push(`Assign at least one service line to applicant ${index + 1}.`);
    for (const key of person.service_line_keys) {
      if (!lineKeys.has(key)) problems.push(`Applicant ${index + 1} is assigned to an unknown service line.`);
    }
  });

  for (const { item, index } of serviceLines) {
    const key = text(item.line_key);
    const assigned = normalizedApplicants.filter((person) => person.service_line_keys.includes(key));
    const quantity = Number(item.quantity);
    if (assigned.length !== quantity) {
      problems.push(`Service line ${index + 1} requires ${quantity} applicant assignment${quantity === 1 ? '' : 's'}; found ${assigned.length}.`);
    }
    if (assigned.some((person) => person.applicant_type !== text(item.applicant_type))) {
      problems.push(`Applicants assigned to service line ${index + 1} must have the "${text(item.applicant_type)}" role.`);
    }
  }

  return { items: normalizedItems, applicants: normalizedApplicants, serviceLines, problems };
};

const splitWholeAmount = (amount, entries) => {
  const total = Math.round(Number(amount));
  if (!Number.isFinite(total) || total < 0 || !entries.length) return entries.map(() => null);
  const weightsTotal = entries.reduce((sum, entry) => sum + entry.weight, 0);
  if (!(weightsTotal > 0)) return entries.map(() => 0);
  const shares = entries.map((entry, index) => {
    const exact = total * entry.weight / weightsTotal;
    const floor = Math.floor(exact);
    return { index, value: floor, remainder: exact - floor };
  });
  let remainder = total - shares.reduce((sum, share) => sum + share.value, 0);
  shares.sort((a, b) => b.remainder - a.remainder || a.index - b.index);
  for (let i = 0; i < remainder; i += 1) shares[i].value += 1;
  shares.sort((a, b) => a.index - b.index);
  return shares.map((share) => share.value);
};

const buildInvoiceAllocation = (invoice, { customerName, customerEmail } = {}) => {
  const invoiceItems = asArray(invoice.items);
  const hasServiceItem = invoiceItems.some((item) => item && item.item_id != null);
  const allocationItems = !hasServiceItem && text(invoice.service_type)
    ? [{
      item_id: invoice.item_id ?? 'invoice-service',
      line_key: 'primary',
      description: invoice.service_type,
      agreement_service_key: invoice.agreement_service_key || null,
      applicant_type: 'Main Applicant',
      quantity: 1,
      amount: invoice.subtotal ?? invoice.total_amount ?? invoice.grand_total,
    }]
    : invoiceItems;
  const normalized = normalizeInvoiceAllocation({
    items: allocationItems,
    pax: invoice.pax,
    customerName: customerName || invoice.customer_name,
    customerEmail: customerEmail || invoice.customer_email,
  });
  if (normalized.problems.length) {
    const error = new Error(`Applicant/service allocation is incomplete: ${normalized.problems.join(' ')}`);
    error.problems = normalized.problems;
    throw error;
  }

  const entries = [];
  const serviceCharges = new Map();
  for (const { item } of normalized.serviceLines) {
    const assigned = normalized.applicants
      .map((applicant, applicantIndex) => ({ applicant, applicantIndex }))
      .filter(({ applicant }) => applicant.service_line_keys.includes(item.line_key));
    const lineAmountPaise = amountPaise(item.amount);
    const lineServiceCharges = splitWholeAmount(
      Math.round(Number(item.amount)),
      assigned.map(() => ({ weight: 1 })),
    );
    assigned.forEach(({ applicant, applicantIndex }, assignedIndex) => {
      entries.push({
        applicant,
        applicantIndex,
        item,
        weight: lineAmountPaise / assigned.length,
      });
      serviceCharges.set(`${applicantIndex}:${item.line_key}`, lineServiceCharges[assignedIndex]);
    });
  }

  const total = Math.round(Number(invoice.grand_total ?? invoice.total_amount ?? 0));
  const amounts = invoiceAmounts(invoice);
  const verifiedPaid = Number(invoice.verified_paid_amount);
  const paid = Math.round(Number.isFinite(verifiedPaid) && verifiedPaid > 0
    ? verifiedPaid
    : Number(invoice.paid_amount || 0));
  const outstanding = Math.max(Math.round(Number(invoice.balance_amount ?? (total - paid))), 0);
  const split = (value) => splitWholeAmount(value, entries);
  const splitPaise = (value) => splitWholeAmount(value, entries);
  const discounts = split(invoice.discount || 0);
  const gst = split(invoice.tax_amount || 0);
  const thirdPartyCharges = split(amounts.passThroughPaise / 100);
  const totals = split(total);
  const payments = split(paid);
  const balances = split(outstanding);
  const exactPaidPaise = verifiedPaid > 0 ? amountPaise(verifiedPaid) : amounts.paidPaise;
  const exactOutstandingPaise = invoice.balance_amount !== undefined && invoice.balance_amount !== null
    ? amountPaise(invoice.balance_amount)
    : Math.max(amounts.grandTotalPaise - exactPaidPaise, 0);
  const standardServiceFeePaise = splitPaise(amounts.standardServiceFeePaise);
  const approvedDiscountPaise = splitPaise(amounts.discountPaise);
  const netServiceFeePaise = splitPaise(amounts.netServiceFeePaise);
  const visaThirdPartyChargesPaise = splitPaise(amounts.passThroughPaise);
  const taxableValuePaise = splitPaise(amounts.taxableValuePaise);
  const gstAmountPaise = splitPaise(amounts.taxPaise);
  const totalAmountPaise = splitPaise(amounts.grandTotalPaise);
  const paymentsReceivedPaise = splitPaise(exactPaidPaise);
  const outstandingBalancePaise = splitPaise(exactOutstandingPaise);

  const allocations = entries.map((entry, index) => ({
    applicant_index: entry.applicantIndex,
    service_line_key: entry.item.line_key,
    applicant: entry.applicant,
    service_line: entry.item,
    service_charges: serviceCharges.get(`${entry.applicantIndex}:${entry.item.line_key}`),
    approved_discount: discounts[index],
    visa_third_party_charges: thirdPartyCharges[index],
    gst_amount: gst[index],
    standard_service_fee_paise: standardServiceFeePaise[index],
    approved_discount_paise: approvedDiscountPaise[index],
    net_service_fee_paise: netServiceFeePaise[index],
    visa_third_party_charges_paise: visaThirdPartyChargesPaise[index],
    taxable_value_paise: taxableValuePaise[index],
    gst_amount_paise: gstAmountPaise[index],
    total_amount_paise: totalAmountPaise[index],
    payments_received_paise: paymentsReceivedPaise[index],
    outstanding_balance_paise: outstandingBalancePaise[index],
    total_amount: totals[index],
    payments_received: payments[index],
    outstanding_balance: balances[index],
    paid_date: String(invoice.verified_paid_date || (paid > 0 ? invoice.invoice_date : '') || '').slice(0, 10),
    due_date: String(invoice.due_date || '').slice(0, 10),
  }));
  return { ...normalized, allocations };
};

module.exports = { normalizeInvoiceAllocation, buildInvoiceAllocation };
