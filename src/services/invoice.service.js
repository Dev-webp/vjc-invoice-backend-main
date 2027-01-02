const invoiceRepository = require('../repositories/invoice.repository');
const { generateInvoiceNumber, generateToken } = require('../models/invoice');
const emailService = require('./email.service');
const { priceExclusive, priceInclusive, toPaise, PRICE_MODES } = require('../utils/pricing');
const { checkApprovalForInvoice, canCreateApprovedDiscountInvoice } = require('../utils/discountRules');
const { customerGateErrors } = require('../utils/customerGate');
const { normalizeInvoiceAllocation } = require('../utils/applicantAllocations');
const agreementServiceMapping = require('../utils/agreementServiceMapping');
const agreementRepository = require('../repositories/agreement.repository');

const pool = require('../config/db');

// Step 1 — server-side pricing for "Excluding Tax" (GST exclusive) invoices.
// The browser's base / GST / total are ignored; the pricing engine computes them
// from the fee and discount, and the result is stored as a snapshot.
// "Including Tax" invoices keep their current behaviour until they are moved over.
const buildExclusiveSnapshot = (data, includeDiscountAddons = false) => {
  const rateBp = Math.round(Number(data.tax_percent || 0) * 100);
  const feePaise = toPaise(data.total_amount || 0);
  const discountPaise = toPaise(data.discount || 0);

  const priced = priceExclusive({ feePaise, discountPaise, rateBp });

  const invoiceItems = Array.isArray(data.items) ? data.items : [];
  const additionalTaxablePaise = includeDiscountAddons
    ? invoiceItems.slice(1)
      .filter((item) => item && item.taxable !== false)
      .reduce((sum, item) => sum + toPaise(item.amount || 0), 0)
    : 0;
  // Pass-through lines (taxable: false) are added on top of the GST-priced fee.
  const passThroughPaise = invoiceItems
    .filter((it) => it && it.taxable === false)
    .reduce((sum, it) => sum + toPaise(it.amount || 0), 0);

  const basePaise = priced.base + additionalTaxablePaise;
  const gstPaise = includeDiscountAddons
    ? Math.round((basePaise * rateBp) / 10000)
    : priced.gst;
  const taxablePayablePaise = basePaise + gstPaise;
  const grandPaise = taxablePayablePaise + passThroughPaise;
  const paidPaise = toPaise(data.paid_amount || 0);
  const balancePaise = Math.max(grandPaise - paidPaise, 0);

  return {
    ...(includeDiscountAddons ? { total_amount: (feePaise + additionalTaxablePaise) / 100 } : {}),
    subtotal: basePaise / 100,
    tax_amount: gstPaise / 100,
    grand_total: grandPaise / 100,
    balance_amount: balancePaise / 100,
    price_snapshot: {
      price_mode: PRICE_MODES.EXCLUSIVE,
      rate_bp: rateBp,
      fee_paise: feePaise,
      discount_paise: discountPaise,
      additional_taxable_paise: additionalTaxablePaise,
      base_paise: basePaise,
      gst_paise: gstPaise,
      payable_paise: taxablePayablePaise,
      pass_through_paise: passThroughPaise,
    },
  };
};

const buildInclusiveSnapshot = (data, includeDiscountAddons = false) => {
  const rateBp = Math.round(Number(data.tax_percent || 0) * 100);
  const feePaise = toPaise(data.total_amount || 0);
  const discountPaise = toPaise(data.discount || 0);
  const priced = priceInclusive({ feePaise, discountPaise, rateBp });
  const invoiceItems = Array.isArray(data.items) ? data.items : [];
  const additionalTaxablePaise = includeDiscountAddons
    ? invoiceItems.slice(1)
      .filter((item) => item && item.taxable !== false)
      .reduce((sum, item) => sum + toPaise(item.amount || 0), 0)
    : 0;
  const additionalPricing = additionalTaxablePaise > 0
    ? priceInclusive({ feePaise: additionalTaxablePaise, rateBp })
    : { base: 0, gst: 0 };
  const passThroughPaise = invoiceItems
    .filter((item) => item && item.taxable === false)
    .reduce((sum, item) => sum + toPaise(item.amount || 0), 0);
  const basePaise = priced.base + additionalPricing.base;
  const gstPaise = priced.gst + additionalPricing.gst;
  const taxablePayablePaise = priced.payable + additionalTaxablePaise;
  const paidPaise = toPaise(data.paid_amount || 0);

  return {
    ...(includeDiscountAddons ? { total_amount: (feePaise + additionalTaxablePaise) / 100 } : {}),
    subtotal: basePaise / 100,
    tax_amount: gstPaise / 100,
    grand_total: (taxablePayablePaise + passThroughPaise) / 100,
    balance_amount: Math.max(taxablePayablePaise + passThroughPaise - paidPaise, 0) / 100,
    price_snapshot: {
      price_mode: PRICE_MODES.INCLUSIVE,
      rate_bp: rateBp,
      fee_paise: feePaise,
      discount_paise: discountPaise,
      additional_taxable_paise: additionalTaxablePaise,
      base_paise: basePaise,
      gst_paise: gstPaise,
      payable_paise: taxablePayablePaise,
      pass_through_paise: passThroughPaise,
    },
  };
};

const parseArray = (value) => {
  if (Array.isArray(value)) return value;
  if (typeof value !== 'string') return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

const paxNames = (value) => parseArray(value)
  .map((traveler) => String(typeof traveler === 'string' ? traveler : traveler?.name || '').trim())
  .filter(Boolean);

const getInvoicePaymentEntries = async (invoiceId) => {
  const query = `SELECT amount, payment_mode, reference, paid_date,
                        refund_policy_acknowledged, refund_policy_acknowledged_at
                   FROM payment_entries
                  WHERE invoice_id = $1
                    AND verification_status = 'Verified'
                    AND legacy = FALSE
                  ORDER BY paid_date, id`;
  try {
    return await pool.query(query, [invoiceId]);
  } catch (err) {
    if (err.code !== '42703' || !String(err.message || '').includes('refund_policy_acknowledged')) {
      throw err;
    }

    console.warn('Payment policy acknowledgment columns are unavailable; apply the invoice policy migration to include them in PDFs.');
    return pool.query(
      `SELECT amount, payment_mode, reference, paid_date
         FROM payment_entries
        WHERE invoice_id = $1
          AND verification_status = 'Verified'
          AND legacy = FALSE
        ORDER BY paid_date, id`,
      [invoiceId]
    );
  }
};

const matchesApprovedDiscountDetails = (request, data) => {
  const invoiceItems = Array.isArray(data.items) ? data.items : [];
  const savedServiceLines = parseArray(request.service_lines);
  const serviceLines = savedServiceLines.length
    ? savedServiceLines
    : [{
      item_id: request.item_id,
      amount_paise: Number(request.fee_paise),
      unit_price_paise: Number(request.fee_paise),
      quantity: 1,
      applicant_type: 'Main Applicant',
    }];
  const additionalServices = parseArray(request.additional_services);
  const passThroughExpenses = parseArray(request.pass_through_expenses);
  const expectedItemCount = serviceLines.length + additionalServices.length + passThroughExpenses.length;
  if (invoiceItems.length !== expectedItemCount) return false;

  const mainItem = invoiceItems[0];
  if (!mainItem || mainItem.taxable === false
    || toPaise(mainItem.amount || 0) !== Number(request.fee_paise)) return false;

  const matchesServiceLines = invoiceItems.slice(0, serviceLines.length).every((line, index) => {
    const expected = serviceLines[index];
    if (!line || line.taxable === false
      || toPaise(line.amount || 0) !== Number(expected.amount_paise)
      || (expected.service_name && String(line.description || '').trim() !== String(expected.service_name).trim())) {
      return false;
    }

    const quantity = Number(expected.quantity || 1);
    const unitPricePaise = Number(expected.unit_price_paise);
    const hasMetadata = line.item_id != null || line.quantity != null
      || line.unit_price != null || line.applicant_type != null;
    if (savedServiceLines.length > 1 && !hasMetadata) return false;
    if (line.item_id != null && Number(line.item_id) !== Number(expected.item_id)) return false;
    if (line.quantity != null && Number(line.quantity) !== quantity) return false;
    if (line.applicant_type != null
      && String(line.applicant_type) !== String(expected.applicant_type || 'Main Applicant')) return false;
    if (line.unit_price != null && toPaise(line.unit_price) !== unitPricePaise) return false;
    return true;
  });
  if (!matchesServiceLines) return false;

  const matchesLines = (actualLines, expectedLines, taxable) => actualLines.every((line, index) => {
    const expected = expectedLines[index];
    return line
      && String(line.description || '').trim() === String(expected.description || '').trim()
      && toPaise(line.amount || 0) === Number(expected.amount_paise)
      && (taxable ? line.taxable !== false : line.taxable === false);
  });
  const additionalStart = serviceLines.length;
  const passThroughStart = additionalStart + additionalServices.length;
  return matchesLines(
    invoiceItems.slice(additionalStart, passThroughStart),
    additionalServices,
    true
  ) && matchesLines(
    invoiceItems.slice(passThroughStart),
    passThroughExpenses,
    false
  ) && JSON.stringify(paxNames(data.pax)) === JSON.stringify(paxNames(request.pax));
};

const buildInvoicePrintPayload = async (invoice, customerDetails = {}) => {
  const items = parseArray(invoice.items);
  const itemIds = [...new Set([
    ...items.map((item) => item?.item_id).filter((id) => id != null),
    invoice.item_id,
  ].filter((id) => id != null).map(Number))];
  const missingSac = items.some((item) => item?.item_id != null && !item.sac)
    || (invoice.item_id != null && !items.some((item) => item?.item_id != null));
  const [catalogResult, paymentResult, discountResult] = await Promise.all([
    missingSac && itemIds.length
      ? pool.query('SELECT id, sac FROM items WHERE id = ANY($1)', [itemIds])
      : Promise.resolve({ rows: [] }),
    getInvoicePaymentEntries(invoice.id),
    invoice.discount_request_id
      ? pool.query('SELECT discount_code FROM discount_requests WHERE id = $1', [invoice.discount_request_id])
      : Promise.resolve({ rows: [] }),
  ]);
  const sacById = new Map(catalogResult.rows.map((item) => [String(item.id), item.sac]));
  const printItems = items.map((item, index) => ({
    ...item,
    sac: item.sac || sacById.get(String(item.item_id))
      || (index === 0 ? sacById.get(String(invoice.item_id)) : null)
      || null,
  }));

  return {
    ...invoice,
    items: printItems,
    payment_entries: paymentResult.rows,
    discount_code: invoice.discount_code || discountResult.rows[0]?.discount_code || null,
    customer_id: customerDetails.customer_id || invoice.customer_id,
    customer_phone: customerDetails.phone || invoice.customer_phone,
    customer_address: customerDetails.address
      ? `${customerDetails.address}${customerDetails.city ? ', ' + customerDetails.city : ''}${customerDetails.state ? ', ' + customerDetails.state : ''}`
      : invoice.customer_address,
    customer_gstin: customerDetails.gstin || invoice.customer_gstin,
    customer_country: customerDetails.country || invoice.customer_country || 'India',
    place_of_supply: customerDetails.state || invoice.place_of_supply || null,
  };
};

const sendApprovedInvoiceToClient = async (approved, pdfBuffer) => {
  let customerDetails = {};
  try {
    const custRes = await pool.query(
      `SELECT customer_id, phone, address, city, state, gstin
       FROM customers WHERE id = $1`,
      [approved.customer_id]
    );
    if (custRes.rows.length > 0) {
      customerDetails = custRes.rows[0];
    }
  } catch (err) {
    console.log('⚠️ Could not fetch customer details for mail:', err.message);
  }

  const invoicePrintDetails = await buildInvoicePrintPayload(approved, customerDetails);
  const mailPayload = {
    ...invoicePrintDetails,
    customer_id: customerDetails.customer_id || approved.customer_id,
    customer_phone: customerDetails.phone || approved.customer_phone,
    customer_address: customerDetails.address
      ? `${customerDetails.address}${customerDetails.city ? ', ' + customerDetails.city : ''}${customerDetails.state ? ', ' + customerDetails.state : ''}`
      : approved.customer_address,
    customer_gstin: customerDetails.gstin || approved.customer_gstin,
    customer_country: customerDetails.country || approved.customer_country || 'India',
    place_of_supply: customerDetails.state || approved.place_of_supply || null,
  };

  await emailService.sendClientInvoiceMail(mailPayload, pdfBuffer);
};

const invoiceService = {

  getAllInvoices: async ({ role, userId }) => {
  const invoices = await invoiceRepository.getAll({ role, userId });
  const stats = await invoiceRepository.getStats();
  return { invoices, stats };
},

  createInvoice: async (data, actor) => {
    // Customer first: an invoice needs a saved customer (and the lead's customer, when from a lead).
    const custRow = data.customer_id
      ? (await pool.query('SELECT id, lead_id, type, gstin FROM customers WHERE id = $1', [data.customer_id])).rows[0]
      : null;
    const custErrors = customerGateErrors({ customer: custRow, leadId: data.lead_id });
    if (custErrors.length) throw new Error(custErrors.join('; '));
    if (custRow?.type === 'Business' && !String(custRow.gstin || '').trim()) {
      throw new Error('Customer GSTIN is required for a B2B invoice');
    }

    const invoice_number = await generateInvoiceNumber(data.created_by);
    const chairman_token = generateToken();

    const allocation = normalizeInvoiceAllocation({
      items: data.items,
      pax: data.pax,
      customerName: data.customer_name,
      customerEmail: data.customer_email,
    });
    if (allocation.problems.length) {
      throw new Error(`Applicant/service allocation is incomplete: ${allocation.problems.join(' ')}`);
    }
    const itemIds = agreementServiceMapping.itemIds(allocation.items);
    const catalogItemIds = [...new Set([...itemIds, data.item_id].filter((id) => id != null).map(Number))];
    const catalogResult = catalogItemIds.length
      ? await pool.query('SELECT id, gst_rate_bp, sac FROM items WHERE id = ANY($1)', [catalogItemIds])
      : { rows: [] };
    const catalogById = new Map(catalogResult.rows.map((item) => [String(item.id), item]));
    const catalogServiceLines = allocation.items.filter((item) => item?.item_id != null);
    if (!catalogServiceLines.length && data.item_id != null) {
      catalogServiceLines.push({ item_id: data.item_id });
    }
    if (catalogServiceLines.some((item) => !catalogById.has(String(item.item_id)))) {
      throw new Error('One or more selected services are no longer available in the service catalog');
    }
    const catalogRateBps = catalogServiceLines.map((line) => {
      const rate = catalogById.get(String(line.item_id)).gst_rate_bp;
      if (rate === null || rate === undefined) {
        throw new Error('A selected service has no GST rate configured');
      }
      const rateBp = Number(rate);
      if (!Number.isInteger(rateBp) || rateBp < 0) {
        throw new Error('A selected service has an invalid GST rate configured');
      }
      return rateBp;
    });
    if (new Set(catalogRateBps).size > 1) {
      throw new Error('All catalog services on one invoice must use the same GST rate');
    }
    const catalogRateBp = catalogRateBps[0];
    const isDiscountInvoice = Boolean(data.discount_request_id);

    data = {
      ...data,
      ...(!isDiscountInvoice && catalogRateBp !== undefined
        ? { tax_percent: catalogRateBp / 100 }
        : {}),
      items: allocation.items.map((item, index) => ({
        ...item,
        sac: item.sac || catalogById.get(String(item.item_id))?.sac
          || (index === 0 ? catalogById.get(String(data.item_id))?.sac : null)
          || null,
      })),
      pax: allocation.applicants,
    };

    // Never accept a snapshot from the request body; only the server sets it.
    let pricing = { price_snapshot: null };
    if (data.invoice_type === 'Excluding Tax') {
      pricing = buildExclusiveSnapshot(data, isDiscountInvoice);
    } else if (data.invoice_type === 'Including Tax') {
      pricing = buildInclusiveSnapshot(data, isDiscountInvoice);
    }

    // Step 4 — an invoice that uses an approved discount must match that approval exactly.
    let discountRequestId = null;
    if (data.discount_request_id) {
      const { rows } = await pool.query('SELECT * FROM discount_requests WHERE id = $1', [data.discount_request_id]);
      if (!rows[0]) throw new Error('Discount approval not found');
      if (!canCreateApprovedDiscountInvoice(rows[0], actor)) {
        throw new Error('Only the requesting consultant or a chairman can create an invoice for this discount');
      }
      if (!matchesApprovedDiscountDetails(rows[0], data)) {
        throw new Error('Invoice travelers and add-on lines must match the approved discount request');
      }
      if (catalogRateBp !== undefined && catalogRateBp !== Number(rows[0].gst_rate_bp)) {
        throw new Error('The service catalog GST rate differs from the approved discount');
      }
      const errors = checkApprovalForInvoice({
        request: rows[0],
        now: new Date(),
        leadId: data.lead_id,
        feePaise: toPaise(data.total_amount || 0),
        discountPaise: toPaise(data.discount || 0),
        rateBp: Math.round(Number(data.tax_percent || 0) * 100),
        invoiceType: data.invoice_type,
      });
      if (errors.length) throw new Error(errors.join('; '));

      discountRequestId = rows[0].id;
      pricing.price_snapshot.discount_request_id = discountRequestId;
      pricing.price_snapshot.approved_expires_at = rows[0].expires_at;
    }

    const mappings = await agreementRepository.getAgreementTemplateMappings(itemIds);
    data = {
      ...data,
      items: agreementServiceMapping.snapshot(data.items, mappings),
    };

    const initialPaidAmount = Number(data.paid_amount || 0);
    if (!Number.isFinite(initialPaidAmount) || initialPaidAmount < 0) {
      throw new Error('Paid amount must be a non-negative number');
    }
    const initialPaidPaise = toPaise(initialPaidAmount);
    if (initialPaidPaise > toPaise(pricing.grand_total || 0)) {
      throw new Error('Initial payment cannot exceed the invoice total');
    }
    if (initialPaidPaise > 0 && data.refund_policy_acknowledged !== true) {
      throw new Error('Confirm that the customer received and accepted the refund policy before recording payment');
    }
    if (initialPaidPaise > 0 && !data.payment_date) {
      throw new Error('Payment date is required when an initial payment is recorded');
    }
    if (initialPaidPaise > 0 && !String(data.payment_mode || '').trim()) {
      throw new Error('Payment mode is required when an initial payment is recorded');
    }
    if (initialPaidPaise > 0 && data.payment_mode !== 'Cash' && !String(data.reference_no || '').trim()) {
      throw new Error('Transaction reference is required for this payment mode');
    }
    data = {
      ...data,
      paid_date: initialPaidPaise > 0 ? data.payment_date : null,
      refund_policy_acknowledged: initialPaidPaise > 0,
      refund_policy_acknowledged_at: initialPaidPaise > 0 ? new Date() : null,
      refund_policy_acknowledged_by: initialPaidPaise > 0 ? (actor?.id || data.created_by || null) : null,
    };

    let invoice;
    try {
      invoice = await invoiceRepository.create({
        ...data,
        ...pricing,
        discount_request_id: discountRequestId,
        invoice_number,
        chairman_token,
      });
    } catch (err) {
      // The unique index allows only one invoice per approval.
      if (err.code === '23505' && String(err.constraint).includes('discount_request')) {
        throw new Error('This discount approval has already been used on another invoice');
      }
      throw err;
    }

    // NEW — fetch sales consultant name for the chairman mail
    let salesConsultantName = '—';
    try {
      const userRes = await pool.query(`SELECT name FROM users WHERE id = $1`, [data.created_by]);
      if (userRes.rows.length > 0) salesConsultantName = userRes.rows[0].name;
    } catch (err) {
      console.log('⚠️ Could not fetch sales consultant name for mail:', err.message);
    }

    const { pdfBuffer: approvalPdfBuffer } = await invoiceService.getInvoicePdfBuffer(invoice.id);
    await emailService.sendChairmanApprovalMail({
      ...invoice,
      sales_consultant: salesConsultantName,
      approvalPdfBuffer,
    });
    return invoice;
  },

  // Chairman APPROVE — outstanding update అవుతుంది
  approveInvoice: async (token) => {
    const invoice = await invoiceRepository.getByToken(token);
    if (!invoice) throw new Error('Invalid token');
    if (invoice.status !== 'Pending') throw new Error('Already processed');

    const pdfBuffer = invoice.is_discount_only
      ? null
      : (await invoiceService.getInvoicePdfBuffer(invoice.id)).pdfBuffer;
    const approved = await invoiceRepository.approve(token);
    if (!approved) throw new Error('Already processed'); // another chairman decided first

    if (approved.is_discount_only) {
      return approved; // discount-only approval — no payment yet, skip customer update / client mail
    }

    // ✅ Customer outstanding update చేయి
      await pool.query(
  `UPDATE customers SET
    outstanding = outstanding + $2,
    total_payments = total_payments + $1,
    last_transaction = $4
   WHERE id = $3`,
 [
   approved.paid_amount || 0,
   approved.balance_amount || 0,
   approved.customer_id,
   approved.invoice_date
 ]
);

    // NEW — generate Agreement PDF once per customer (first approval only)
    await invoiceService._generateAgreementIfNeeded(approved);

    await sendApprovedInvoiceToClient(approved, pdfBuffer);
    return approved;
  },

// Chairman REJECT
  rejectInvoice: async (token) => {
    const invoice = await invoiceRepository.getByToken(token);
    if (!invoice) throw new Error('Invalid token');
    if (invoice.status !== 'Pending') throw new Error('Already processed');
    const rejected = await invoiceRepository.reject(token);
    if (!rejected) throw new Error('Already processed'); // another chairman decided first
    return rejected;
  },

// ✅ NEW: Dashboard-based Approve/Reject (chairman logged in, no token)
  getPendingInvoices: async () => {
    const invoices = await invoiceRepository.getPending();

    // NEW — attach sales consultant name (created_by → users.name)
    const userIds = [...new Set(invoices.map(i => i.created_by).filter(Boolean))];
    let usersMap = {};
    if (userIds.length > 0) {
      const usersRes = await pool.query(
        `SELECT id, name FROM users WHERE id = ANY($1)`,
        [userIds]
      );
      usersRes.rows.forEach(u => { usersMap[u.id] = u.name; });
    }

    return invoices.map(inv => ({
      ...inv,
      sales_consultant: usersMap[inv.created_by] || '—',
    }));
  },

    approveInvoiceById: async (id) => {
    const invoice = await invoiceRepository.getById(id);
    if (!invoice) throw new Error('Invoice not found');
    if (invoice.status !== 'Pending') throw new Error('Already processed');

    const pdfBuffer = invoice.is_discount_only
      ? null
      : (await invoiceService.getInvoicePdfBuffer(invoice.id)).pdfBuffer;
    const approved = await invoiceRepository.approveById(id);
    if (!approved) throw new Error('Already processed'); // another chairman decided first

    if (approved.is_discount_only) {
      return approved; // discount-only approval — no payment yet, skip customer update / client mail
    }

    await pool.query(
      `UPDATE customers SET
        outstanding = outstanding + $2,
        total_payments = total_payments + $1,
        last_transaction = $4
       WHERE id = $3`,
      [
        approved.paid_amount || 0,
        approved.balance_amount || 0,
        approved.customer_id,
        approved.invoice_date
      ]
    );

    // NEW — generate Agreement PDF once per customer (first approval only)
    await invoiceService._generateAgreementIfNeeded(approved);

    await sendApprovedInvoiceToClient(approved, pdfBuffer);
    return approved;
  },

  rejectInvoiceById: async (id) => {
    const invoice = await invoiceRepository.getById(id);
    if (!invoice) throw new Error('Invoice not found');
    if (invoice.status !== 'Pending') throw new Error('Already processed');
    const rejected = await invoiceRepository.rejectById(id);
    if (!rejected) throw new Error('Already processed'); // another chairman decided first
    return rejected;
  },

  // ─── NEW: Dashboard "Download PDF" ───────────────────────
  getInvoicePdfBuffer: async (invoiceId) => {
     const pdfService = require('./pdf.service'); 
    const invoice = await invoiceRepository.getById(invoiceId);
    if (!invoice) throw new Error('Invoice not found');

    let customerDetails = {};
    try {
      const custRes = await pool.query(
        `SELECT customer_id, phone, address, city, state, gstin
         FROM customers WHERE id = $1`,
        [invoice.customer_id]
      );
      if (custRes.rows.length > 0) {
        customerDetails = custRes.rows[0];
      }
    } catch (err) {
      console.log('⚠️ Could not fetch customer details for PDF:', err.message);
    }

    const payload = await buildInvoicePrintPayload(invoice, customerDetails);

    const html = emailService.buildClientInvoiceHtml(payload);
    const pdfBuffer = await pdfService.generateInvoicePdf(html);

    return { pdfBuffer, invoice_number: invoice.invoice_number };
  },

  // ✅ NEW: Chairman mail "View PDF" — token-based (no login), same PDF as client gets after approval
  getInvoicePdfBufferByToken: async (token) => {
    const pdfService = require('./pdf.service');
    const invoice = await invoiceRepository.getByToken(token);
    if (!invoice) throw new Error('Invalid or expired link');

    let customerDetails = {};
    try {
      const custRes = await pool.query(
        `SELECT customer_id, phone, address, city, state, gstin
         FROM customers WHERE id = $1`,
        [invoice.customer_id]
      );
      if (custRes.rows.length > 0) {
        customerDetails = custRes.rows[0];
      }
    } catch (err) {
      console.log('⚠️ Could not fetch customer details for preview PDF:', err.message);
    }

    const payload = await buildInvoicePrintPayload(invoice, customerDetails);

        const html = emailService.buildClientInvoiceHtml(payload);
    const pdfBuffer = await pdfService.generateInvoicePdf(html);

    return { pdfBuffer, invoice_number: invoice.invoice_number };
  },

  // NEW — internal helper: generate + mail Agreement PDF exactly once per customer
  _generateAgreementIfNeeded: async (approved) => {
    try {
      const custRes = await pool.query(
        `SELECT name, email, phone, address, city, state, service_type, agreement_generated
         FROM customers WHERE id = $1`,
        [approved.customer_id]
      );
      const cust = custRes.rows[0];
      if (!cust || cust.agreement_generated) return; // already generated — skip silently

      const agreementService = require('./agreement.service');
      const pdfService = require('./pdf.service');

      const agreementData = {
        customer_name: cust.name,
        customer_email: cust.email,
        customer_phone: cust.phone,
        customer_address: cust.address
          ? `${cust.address}${cust.city ? ', ' + cust.city : ''}${cust.state ? ', ' + cust.state : ''}`
          : '',
        service_type: approved.service_type || cust.service_type,
        total_amount: approved.total_amount,
        paid_amount: approved.paid_amount,
        balance_amount: approved.balance_amount,
        paid_date: approved.invoice_date,
        agreement_number: approved.invoice_number,
      };

      const html = agreementService.buildAgreementHtml(agreementData);
      const pdfBuffer = await pdfService.generatePdfFromHtml(html);

      await emailService.sendAgreementMail(agreementData, pdfBuffer);

      await pool.query(
        `UPDATE customers SET
          agreement_generated = true,
          agreement_total_amount = $1,
          agreement_number = $2,
          agreement_generated_at = NOW()
         WHERE id = $3`,
        [approved.total_amount, approved.invoice_number, approved.customer_id]
      );
    } catch (err) {
      console.log('⚠️ Agreement generation/mail failed (invoice approval NOT affected):', err.message);
    }
  },

  // NEW — Agreement PDF download (uses latest cumulative paid/balance from customers table)
  getAgreementPdfBuffer: async (invoiceId) => {
    const pdfService = require('./pdf.service');
    const agreementService = require('./agreement.service');

    const invoice = await invoiceRepository.getById(invoiceId);
    if (!invoice) throw new Error('Invoice not found');

    const custRes = await pool.query(
      `SELECT name, email, phone, address, city, state, service_type,
              agreement_generated, agreement_total_amount, agreement_number,
              outstanding, last_transaction,
              agreement_signed, agreement_signature, agreement_signed_name, agreement_signed_at
       FROM customers WHERE id = $1`,
      [invoice.customer_id]
    );
    const cust = custRes.rows[0];
    if (!cust || !cust.agreement_generated) {
      throw new Error('Agreement not yet generated for this customer');
    }

    const agreementData = {
      customer_name: cust.name,
      customer_email: cust.email,
      customer_phone: cust.phone,
      customer_address: cust.address
        ? `${cust.address}${cust.city ? ', ' + cust.city : ''}${cust.state ? ', ' + cust.state : ''}`
        : '',
      service_type: cust.service_type,
      total_amount: cust.agreement_total_amount,
      paid_amount: Number(cust.agreement_total_amount || 0) - Number(cust.outstanding || 0),
      balance_amount: cust.outstanding,
      paid_date: cust.last_transaction,
      agreement_number: cust.agreement_number,
      // NEW — includes the client's e-signature (if signed) in the downloaded PDF
      signature: cust.agreement_signature || cust.agreement_signed_name || null,
      signed_at: cust.agreement_signed_at || null,
    };

       const html = agreementService.buildAgreementHtml(agreementData);
    const pdfBuffer = await pdfService.generatePdfFromHtml(html);

    return { pdfBuffer, invoice_number: cust.agreement_number };
  },

  // NEW — Agreement PDF by chairman_token (no login needed). Reuses the same
  // token already generated for the approve/reject email links, so the Ops
  // Portal can show/download the agreement PDF without needing invoice-app
  // credentials.
  getAgreementPdfBufferByToken: async (token) => {
    const pdfService = require('./pdf.service');
    const agreementService = require('./agreement.service');

    const invoice = await invoiceRepository.getByToken(token);
    if (!invoice) throw new Error('Invalid or expired link');

    const custRes = await pool.query(
      `SELECT name, email, phone, address, city, state, service_type,
              agreement_generated, agreement_total_amount, agreement_number,
              outstanding, last_transaction,
              agreement_signed, agreement_signature, agreement_signed_name, agreement_signed_at
       FROM customers WHERE id = $1`,
      [invoice.customer_id]
    );
    const cust = custRes.rows[0];
    if (!cust || !cust.agreement_generated) {
      throw new Error('Agreement not yet generated for this customer');
    }

    const agreementData = {
      customer_name: cust.name,
      customer_email: cust.email,
      customer_phone: cust.phone,
      customer_address: cust.address
        ? `${cust.address}${cust.city ? ', ' + cust.city : ''}${cust.state ? ', ' + cust.state : ''}`
        : '',
      service_type: cust.service_type,
      total_amount: cust.agreement_total_amount,
      paid_amount: Number(cust.agreement_total_amount || 0) - Number(cust.outstanding || 0),
      balance_amount: cust.outstanding,
      paid_date: cust.last_transaction,
      agreement_number: cust.agreement_number,
      // NEW — includes the client's e-signature (if signed) in the downloaded PDF
      signature: cust.agreement_signature || cust.agreement_signed_name || null,
      signed_at: cust.agreement_signed_at || null,
    };

    const html = agreementService.buildAgreementHtml(agreementData);
    const pdfBuffer = await pdfService.generatePdfFromHtml(html);

    return { pdfBuffer, invoice_number: cust.agreement_number };
  },

  // NEW — "Send to Ops": pushes an approved invoice's student + payment
  // details to the Ops Portal so the Counselor can review and confirm it as
  // a real lead. Does NOT touch anything in the invoice app's own data
  // model except marking the invoice as sent (sent_to_ops / sent_to_ops_at)
  // so the button can't be double-clicked into sending twice.
  sendToOps: async (invoiceId, requestingUserId) => {
    const axios = require('axios');

    const invoice = await invoiceRepository.getById(invoiceId);
    if (!invoice) throw new Error('Invoice not found');
    if (!['Approved', 'Paid'].includes(invoice.status)) {
      throw new Error('Only an approved or paid invoice can be sent to Ops');
    }
    if (invoice.sent_to_ops) {
      throw new Error('This invoice has already been sent to Ops');
    }

    let invoiceItems = invoice.items || [];
    if (typeof invoiceItems === 'string') {
      try {
        invoiceItems = JSON.parse(invoiceItems);
      } catch {
        throw new Error('Invoice service lines are invalid; cannot verify its agreement mapping');
      }
    }
    if (!Array.isArray(invoiceItems)) {
      throw new Error('Invoice service lines are invalid; cannot verify its agreement mapping');
    }
    const hasItemLines = invoiceItems.some((item) => item?.item_id != null);
    const mappingLines = !hasItemLines && invoice.item_id != null
      ? [...invoiceItems, { item_id: invoice.item_id }]
      : invoiceItems;
    const mappingRows = await agreementRepository.getAgreementTemplateMappings(
      agreementServiceMapping.itemIds(mappingLines),
    );
    const mappedItems = agreementServiceMapping.hydrateLegacy(mappingLines, mappingRows);
    const mappedServiceKeys = new Set(
      mappedItems.map((item) => String(item?.agreement_service_key || '').trim()).filter(Boolean),
    );
    const serviceMappingByLine = new Map(
      mappedItems
        .filter((item) => item?.line_key)
        .map((item) => [String(item.line_key), String(item.agreement_service_key || '').trim() || null]),
    );

    const custRes = await pool.query(
      `SELECT phone, service_type FROM customers WHERE id = $1`,
      [invoice.customer_id]
    );
    const cust = custRes.rows[0];
    if (!cust) throw new Error('Customer not found');

    const signedAgreements = await agreementRepository.signedForInvoice(invoiceId);
    if (!signedAgreements.length) {
      throw new Error('Agreement not signed by the client yet — cannot send to Ops');
    }
    const agreementMatchesInvoice = (agreement) => {
      const lineKey = String(agreement.service_line_key || '');
      if (serviceMappingByLine.has(lineKey)) {
        const mappedKey = serviceMappingByLine.get(lineKey);
        return mappedKey ? mappedKey === agreement.service_key : Boolean(agreement.service_key);
      }
      return mappedServiceKeys.has(agreement.service_key);
    };
    if (signedAgreements.some((agreement) => !agreementMatchesInvoice(agreement))) {
      throw new Error('This invoice has signed agreements for services that do not match its mapped invoice lines. Review them before sending to Ops');
    }
    const matchingAgreements = signedAgreements.filter(agreementMatchesInvoice);
    if (!matchingAgreements.length) {
      throw new Error('A signed agreement matching this invoice’s mapped service lines is required before sending to Ops');
    }

    const opsBaseUrl = String(process.env.OPS_PORTAL_API_URL || '').trim().replace(/\/+$/, '');
    const opsKey = String(process.env.OPS_INTERNAL_API_KEY || '').trim();
    if (!opsBaseUrl || !opsKey) {
      throw new Error('Ops Portal integration is not configured. Set OPS_PORTAL_API_URL and OPS_INTERNAL_API_KEY.');
    }
    try {
      new URL(opsBaseUrl);
    } catch {
      throw new Error('OPS_PORTAL_API_URL must be an absolute URL');
    }

    // The counselor who created this invoice — Ops Portal matches this
    // email against its own employees table to decide whose "My Leads" list
    // this shows up in.
    let creatorEmail = null;
    if (requestingUserId) {
      const userRes = await pool.query(`SELECT email FROM users WHERE id = $1`, [requestingUserId]);
      creatorEmail = userRes.rows[0]?.email || null;
    }

    const outstanding = Number(invoice.balance_amount || 0);
    const paymentStatus = outstanding <= 0 ? 'Paid' : (Number(invoice.paid_amount || 0) > 0 ? 'Partial' : 'Pending');
    const publicBaseUrl = String(process.env.INVOICE_APP_PUBLIC_URL || 'https://invoice.vjcoverseas.com')
      .trim().replace(/\/+$/, '').replace(/\/api$/, '');
    const agreementToken = matchingAgreements[0].sign_token;

    const payload = {
      student_name: invoice.customer_name,
      phone: cust.phone || '',
      email: invoice.customer_email,
      service_type: cust.service_type || invoice.service_type || '',
      invoice_number: invoice.invoice_number,
      total_amount: invoice.total_amount,
      paid_amount: invoice.paid_amount,
      outstanding_amount: outstanding,
      payment_status: paymentStatus,
      agreement_pdf_url: `${publicBaseUrl}/api/agreements/public/${agreementToken}/signed-file`,
      created_by_email: creatorEmail,
    };

    try {
      await axios.post(
        `${opsBaseUrl}/api/leads/from-invoice`,
        payload,
        { headers: { 'x-internal-key': opsKey }, timeout: 15000 }
      );
    } catch (error) {
      if (error.response) {
        const detail = typeof error.response.data?.message === 'string' ? `: ${error.response.data.message}` : '';
        throw new Error(`Ops Portal rejected the invoice (HTTP ${error.response.status})${detail}`);
      }
      if (error.code === 'ECONNREFUSED' || error.code === 'ENOTFOUND' || error.code === 'ETIMEDOUT') {
        throw new Error(`Could not connect to Ops Portal (${error.code}). Check OPS_PORTAL_API_URL and network access.`);
      }
      throw new Error(`Failed to send invoice to Ops Portal: ${error.message}`);
    }

    await pool.query(
      `UPDATE invoices SET sent_to_ops = true, sent_to_ops_at = NOW() WHERE id = $1`,
      [invoiceId]
    );

    return { ok: true };
  },

  // ════════════════════════════════════════════════════════════════
  // NEW — Agreement e-signature feature (added below, nothing above
  // this line in this file was changed except 5 small marked edits:
  // getAgreementPdfBuffer, getAgreementPdfBufferByToken, sendToOps,
  // and _generateAgreementIfNeeded — each tagged with "NEW —" comments).
  // ════════════════════════════════════════════════════════════════

  // NEW — builds the public, no-login agreement signing page (raw HTML
  // string, same pattern as approve()/reject() above). Reuses
  // agreementService.buildAgreementHtml so the EXACT same agreement text
  // used in the PDF is shown here — nothing added, nothing left out.
  // If the customer already signed, returns a locked "already signed"
  // page instead of the signing form (no edit / no re-sign possible).
  getAgreementSignPageHtml: async (token) => {
    const agreementService = require('./agreement.service');

    const invoice = await invoiceRepository.getByToken(token);
    if (!invoice) throw new Error('Invalid or expired link');

    const custRes = await pool.query(
      `SELECT name, email, phone, address, city, state, service_type,
              agreement_generated, agreement_total_amount, agreement_number,
              outstanding, last_transaction,
              agreement_signed, agreement_signature, agreement_signed_name, agreement_signed_at
       FROM customers WHERE id = $1`,
      [invoice.customer_id]
    );
    const cust = custRes.rows[0];
    if (!cust || !cust.agreement_generated) {
      throw new Error('Agreement not yet generated for this customer');
    }

    const agreementData = {
      customer_name: cust.name,
      customer_email: cust.email,
      customer_phone: cust.phone,
      customer_address: cust.address
        ? `${cust.address}${cust.city ? ', ' + cust.city : ''}${cust.state ? ', ' + cust.state : ''}`
        : '',
      service_type: cust.service_type,
      total_amount: cust.agreement_total_amount,
      paid_amount: Number(cust.agreement_total_amount || 0) - Number(cust.outstanding || 0),
      balance_amount: cust.outstanding,
      paid_date: cust.last_transaction,
      agreement_number: cust.agreement_number,
      signature: cust.agreement_signature || cust.agreement_signed_name || null,
      signed_at: cust.agreement_signed_at || null,
    };

    const agreementBodyHtml = agreementService.buildAgreementHtml(agreementData);

    if (cust.agreement_signed) {
      // ── Locked view — already signed. No form, no edit, no re-sign. ──
      return `<!doctype html>
<html><head><meta name="viewport" content="width=device-width, initial-scale=1" /><title>Agreement Signed</title></head>
<body style="font-family:Arial,sans-serif;background:#f4f6f9;margin:0;padding:20px;">
<div style="max-width:800px;margin:0 auto;">
<div style="background:#e8f5e9;border:1px solid #a5d6a7;border-radius:8px;padding:16px 20px;margin-bottom:16px;text-align:center;">
<h2 style="color:#2e7d32;margin:6px 0;">Agreement already signed</h2>
<p style="color:#444;margin:4px 0;">Signed by <strong>${cust.agreement_signed_name || cust.name}</strong> on ${new Date(cust.agreement_signed_at).toLocaleString('en-GB')}</p>
<p style="color:#777;font-size:13px;">This agreement is locked and cannot be edited or signed again.</p>
<a href="${process.env.INVOICE_APP_PUBLIC_URL || 'https://invoice.vjcoverseas.com'}/api/invoices/agreement-pdf-by-token/${token}"
style="display:inline-block;margin-top:10px;background:#0f9d94;color:#fff;text-decoration:none;padding:10px 20px;border-radius:6px;">Download signed agreement PDF</a>
</div>
<div style="background:#fff;border:1px solid #ddd;border-radius:8px;">${agreementBodyHtml}</div>
</div>
</body></html>`;
    }

    // ── Not signed yet — full agreement + checkbox + signature pad ──
    return `<!doctype html>
<html><head><meta name="viewport" content="width=device-width, initial-scale=1" /><title>Sign Service Agreement</title></head>
<body style="font-family:Arial,sans-serif;background:#f4f6f9;margin:0;padding:20px;">
<div style="max-width:800px;margin:0 auto;">
<h2 style="text-align:center;color:#0f9d94;">Please review and sign your Service Agreement</h2>
<div style="background:#fff;border:1px solid #ddd;border-radius:8px;max-height:480px;overflow-y:auto;padding:0 10px;">${agreementBodyHtml}</div>
<div style="background:#fff;border:1px solid #ddd;border-radius:8px;padding:20px;margin-top:16px;">
<label style="display:flex;gap:10px;align-items:flex-start;font-size:14px;color:#333;">
<input type="checkbox" id="agreeCheck" style="margin-top:3px;" />
<span>I have read and agree to the terms of this Service Agreement.</span>
</label>
<div style="margin-top:18px;">
<label style="font-size:14px;font-weight:bold;color:#333;">Full legal name (required)</label><br/>
<input type="text" id="signedName" placeholder="Type your full name" style="width:100%;box-sizing:border-box;padding:10px;margin-top:6px;border:1px solid #ccc;border-radius:6px;font-size:14px;" />
</div>
<div style="margin-top:18px;">
<label style="font-size:14px;font-weight:bold;color:#333;">Draw your signature (optional)</label>
<div style="border:1px dashed #999;border-radius:6px;margin-top:6px;">
<canvas id="sigPad" style="width:100%;height:150px;touch-action:none;"></canvas>
</div>
<button type="button" id="clearSig" style="margin-top:8px;background:#eee;border:1px solid #ccc;border-radius:6px;padding:6px 14px;cursor:pointer;">Clear</button>
</div>
<p id="errMsg" style="color:#d32f2f;font-size:13px;display:none;margin-top:14px;"></p>
<button type="button" id="submitBtn" style="width:100%;margin-top:18px;background:#0f9d94;color:#fff;border:none;padding:14px;border-radius:6px;font-size:16px;cursor:pointer;">Confirm &amp; Sign Agreement</button>
</div>
</div>
<script>
var canvas = document.getElementById('sigPad');
canvas.width = canvas.offsetWidth;
canvas.height = 150;
var ctx = canvas.getContext('2d');
ctx.lineWidth = 2; ctx.lineCap = 'round'; ctx.strokeStyle = '#222';
var drawing = false, hasDrawn = false;
function pos(e){ var r = canvas.getBoundingClientRect(); var t = e.touches ? e.touches[0] : e; return { x: t.clientX - r.left, y: t.clientY - r.top }; }
function start(e){ drawing = true; hasDrawn = true; var p = pos(e); ctx.beginPath(); ctx.moveTo(p.x, p.y); e.preventDefault(); }
function move(e){ if (!drawing) return; var p = pos(e); ctx.lineTo(p.x, p.y); ctx.stroke(); e.preventDefault(); }
function end(){ drawing = false; }
canvas.addEventListener('mousedown', start);
canvas.addEventListener('mousemove', move);
window.addEventListener('mouseup', end);
canvas.addEventListener('touchstart', start);
canvas.addEventListener('touchmove', move);
canvas.addEventListener('touchend', end);
document.getElementById('clearSig').addEventListener('click', function(){ ctx.clearRect(0,0,canvas.width,canvas.height); hasDrawn = false; });
document.getElementById('submitBtn').addEventListener('click', function(){
  var btn = this;
  var errEl = document.getElementById('errMsg');
  errEl.style.display = 'none';
  var agree = document.getElementById('agreeCheck').checked;
  var name = document.getElementById('signedName').value.trim();
  if (!agree) { errEl.textContent = 'Please tick the checkbox to confirm you agree.'; errEl.style.display = 'block'; return; }
  if (!name) { errEl.textContent = 'Please type your full legal name.'; errEl.style.display = 'block'; return; }
  var signature = hasDrawn ? canvas.toDataURL('image/png') : null;
  btn.disabled = true; btn.textContent = 'Submitting...';
  fetch(window.location.href, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ signature: signature, signedName: name })
  }).then(function(res){ return res.json().then(function(data){ return { ok: res.ok, data: data }; }); })
  .then(function(r){
    if (!r.ok || !r.data.success) {
      errEl.textContent = (r.data && r.data.message) || 'Something went wrong. Please try again.';
      errEl.style.display = 'block';
      btn.disabled = false; btn.textContent = 'Confirm & Sign Agreement';
      return;
    }
    window.location.reload();
  }).catch(function(){
    errEl.textContent = 'Network error. Please try again.';
    errEl.style.display = 'block';
    btn.disabled = false; btn.textContent = 'Confirm & Sign Agreement';
  });
});
</script>
</body></html>`;
  },

  signAgreementByToken: async () => {
    throw new Error('Legacy signing is disabled. Use the OTP-protected agreement portal.');
  },

  getSecureAgreementLinkForLegacyToken: async (token) => {
    const invoice = await invoiceRepository.getByToken(token);
    if (!invoice) throw new Error('Invalid or expired link');
    const result = await pool.query(
      `SELECT sign_token, status FROM agreements
        WHERE invoice_id=$1 AND status IN ('Generated','Signed')
        ORDER BY id DESC LIMIT 1`,
      [invoice.id]
    );
    const agreement = result.rows[0];
    if (!agreement?.sign_token) throw new Error('The secure customer agreement has not been generated yet');
    const base = String(process.env.INVOICE_APP_PUBLIC_URL || 'https://invoice.vjcoverseas.com')
      .trim().replace(/\/+$/, '').replace(/\/api$/, '');
    return `${base}/api/agreements/public/${encodeURIComponent(agreement.sign_token)}`;
  },

  // Dashboard link uses the customer-verified signing portal, never the legacy token.
  getAgreementLinkInfo: async (invoiceId) => {
    const invoice = await invoiceRepository.getById(invoiceId);
    if (!invoice) throw new Error('Invoice not found');
    const result = await pool.query(
      `SELECT sign_token, status, signed_at FROM agreements
        WHERE invoice_id=$1 AND status IN ('Generated','Signed')
        ORDER BY id DESC LIMIT 1`,
      [invoice.id]
    );
    const agreement = result.rows[0];
    if (!agreement?.sign_token) throw new Error('Secure agreement not generated yet');
    const base = String(process.env.INVOICE_APP_PUBLIC_URL || 'https://invoice.vjcoverseas.com')
      .trim().replace(/\/+$/, '').replace(/\/api$/, '');

    return {
      link: `${base}/api/agreements/public/${encodeURIComponent(agreement.sign_token)}`,
      signed: agreement.status === 'Signed',
      signed_at: agreement.signed_at || null,
    };
  },
};

module.exports = invoiceService;