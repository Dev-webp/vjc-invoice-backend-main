const pool = require('../config/db');

// Helper: Date range filter
const getDateFilter = (dateRange) => {
  const filters = {
    today: `AND DATE(invoice_date) = CURRENT_DATE`,
    thisWeek: `AND invoice_date >= DATE_TRUNC('week', CURRENT_DATE)`,
    thisMonth: `AND invoice_date >= DATE_TRUNC('month', CURRENT_DATE)`,
    lastMonth: `AND invoice_date >= DATE_TRUNC('month', CURRENT_DATE - INTERVAL '1 month') AND invoice_date < DATE_TRUNC('month', CURRENT_DATE)`,
    thisQuarter: `AND invoice_date >= DATE_TRUNC('quarter', CURRENT_DATE)`,
    thisYear: `AND invoice_date >= DATE_TRUNC('year', CURRENT_DATE)`,
    custom: ''
  };
  return filters[dateRange] || filters.thisMonth;
};

// 1. Sales by Customer
const salesByCustomer = async ({ role, userId, dateRange } = {}) => {
  const dateFilter = getDateFilter(dateRange);
  const userFilter = (role !== 'chairman' && role !== 'mis-executive' && userId)
    ? `AND i.created_by = ${userId}`
    : '';

  const result = await pool.query(`
  SELECT
    c.name AS customer,
    COUNT(i.id) AS invoices,
    COALESCE(SUM(i.total_amount), 0) AS amount,
    COALESCE(SUM(i.paid_amount), 0) AS paid,
    COALESCE(SUM(i.balance_amount), 0) AS outstanding
  FROM customers c
  LEFT JOIN invoices i ON c.id::text = i.customer_id
  WHERE 1=1
    ${dateFilter}
    ${userFilter}
  GROUP BY c.id, c.name
  ORDER BY amount DESC
`);

  return result.rows.map(r => ({
    customer: r.customer,
    invoices: Number(r.invoices),
    amount: Number(r.amount),
    paid: Number(r.paid),
    outstanding: Number(r.outstanding),
  }));
};

// 2. Sales by Item
const salesByItem = async ({ role, userId, dateRange } = {}) => {
  const dateFilter = getDateFilter(dateRange);
  const userFilter = (role !== 'chairman' && role !== 'mis-executive' && userId)
    ? `AND i.created_by = ${userId}`
    : '';

  const result = await pool.query(`
    SELECT
      COALESCE(NULLIF(TRIM(i.service_type), ''), 'Other') AS item,
      COUNT(*) AS qty,
      COALESCE(SUM(i.total_amount), 0) AS amount,
      COALESCE(SUM(i.paid_amount), 0) AS paid,
      COALESCE(SUM(i.balance_amount), 0) AS pending
    FROM invoices i
    WHERE 1=1
      ${dateFilter}
      ${userFilter}
    GROUP BY item
    ORDER BY amount DESC
  `);
  return result.rows.map(r => ({
    item: r.item,
    qty: Number(r.qty),
    amount: Number(r.amount),
    paid: Number(r.paid),
    pending: Number(r.pending),
    avgPrice:
      Number(r.qty) > 0
        ? Math.round(Number(r.amount) / Number(r.qty))
        : 0,
  }));
};

// 3. Invoice Details
const invoiceDetails = async ({ role, userId, dateRange } = {}) => {
  const dateFilter = getDateFilter(dateRange);
  const userFilter = (role !== 'chairman' && role !== 'mis-executive' && userId)
    ? `AND created_by = ${userId}`
    : '';

  const result = await pool.query(`
    SELECT
      invoice_number,
      customer_name,
      invoice_date,
      due_date,
      total_amount,
      paid_amount,
      balance_amount,
      status
    FROM invoices
    WHERE 1=1
      ${dateFilter}
      ${userFilter}
    ORDER BY created_at DESC
  `);

  return result.rows.map(r => ({
    invoiceNo: r.invoice_number,
    customer: r.customer_name,
    date: r.invoice_date ? new Date(r.invoice_date).toISOString().slice(0, 10) : '',
    dueDate: r.due_date ? new Date(r.due_date).toISOString().slice(0, 10) : '',
    amount: Number(r.total_amount || 0),
    paid: Number(r.paid_amount || 0),
    balance: Number(r.balance_amount || 0),
    status: r.status || '',
  }));
};

// 4. Quote Details
const quoteDetails = async ({ role, userId, dateRange } = {}) => {
  const dateFilter = getDateFilter(dateRange);
  const userFilter = (role !== 'chairman' && role !== 'mis-executive' && userId)
    ? `AND created_by = ${userId}`
    : '';

  const result = await pool.query(`
    SELECT quote_id, customer_name, quote_date, expiry_date, total_amount, status
    FROM quotes
    WHERE 1=1
      ${dateFilter}
      ${userFilter}
    ORDER BY quote_date DESC
  `);
  return result.rows.map(r => ({
    quoteNo: r.quote_id,
    customer: r.customer_name,
    date: r.quote_date ? (r.quote_date instanceof Date ? r.quote_date.toISOString().slice(0, 10) : String(r.quote_date).slice(0, 10)) : '',
    expiryDate: r.expiry_date ? (r.expiry_date instanceof Date ? r.expiry_date.toISOString().slice(0, 10) : String(r.expiry_date).slice(0, 10)) : '',
    amount: Number(r.total_amount),
    status: r.status,
  }));
};

// 5. Payments Received
const paymentsReceived = async ({ role, userId, dateRange } = {}) => {
  const dateFilter = getDateFilter(dateRange);
  const userFilter = (role !== 'chairman' && role !== 'mis-executive' && userId)
    ? `AND p.created_by = ${userId}`
    : '';

  const result = await pool.query(`
    SELECT p.paid_date, c.name AS customer_name, p.invoice_id, p.payment_method, p.amount_received
    FROM payments p
    LEFT JOIN customers c ON c.customer_id = p.customer_id
    WHERE p.amount_received IS NOT NULL AND p.amount_received > 0
      ${dateFilter}
      ${userFilter}
    ORDER BY p.paid_date DESC
  `);
  return result.rows.map(r => ({
    date: r.paid_date ? new Date(r.paid_date).toISOString().slice(0, 10) : '',
    customer: r.customer_name || '—',
    invoiceNo: r.invoice_id || '—',
    mode: r.payment_method || '—',
    amount: Number(r.amount_received || 0),
  }));
};

// 6. AR Aging Summary
const arAgingSummary = async ({ role, userId, dateRange } = {}) => {
  const dateFilter = getDateFilter(dateRange);
  const userFilter = (role !== 'chairman' && role !== 'mis-executive' && userId)
    ? `AND i.created_by = ${userId}`
    : '';

  const result = await pool.query(`
    SELECT
      c.name AS customer,
      COALESCE(SUM(CASE WHEN i.due_date >= CURRENT_DATE THEN i.balance_amount ELSE 0 END), 0) AS current,
      COALESCE(SUM(CASE WHEN i.due_date < CURRENT_DATE AND (CURRENT_DATE - i.due_date) <= 30 THEN i.balance_amount ELSE 0 END), 0) AS days30,
      COALESCE(SUM(CASE WHEN (CURRENT_DATE - i.due_date) > 30 AND (CURRENT_DATE - i.due_date) <= 60 THEN i.balance_amount ELSE 0 END), 0) AS days60,
      COALESCE(SUM(CASE WHEN (CURRENT_DATE - i.due_date) > 60 THEN i.balance_amount ELSE 0 END), 0) AS days90,
      COALESCE(SUM(i.balance_amount), 0) AS total
    FROM invoices i
    LEFT JOIN customers c ON c.id::text = i.customer_id
    WHERE i.status NOT IN ('Paid','Cancelled','Draft')
      ${dateFilter}
      ${userFilter}
    GROUP BY c.id, c.name
    ORDER BY total DESC
  `);
  return result.rows.map(r => ({
    customer: r.customer,
    current: Number(r.current),
    days30: Number(r.days30),
    days60: Number(r.days60),
    days90: Number(r.days90),
    total: Number(r.total),
  }));
};

// 7. Customer Balance Summary
const customerBalanceSummary = async ({ role, userId, dateRange } = {}) => {
  const dateFilter = getDateFilter(dateRange);
  const userFilter = (role !== 'chairman' && role !== 'mis-executive' && userId)
    ? `AND i.created_by = ${userId}`
    : '';

  const result = await pool.query(`
    SELECT
      c.customer_id,
      c.name,
      COALESCE(SUM(i.balance_amount), 0) AS outstanding,
      COALESCE(SUM(i.paid_amount), 0) AS total_payments
    FROM customers c
    LEFT JOIN invoices i ON c.id::text = i.customer_id
    WHERE 1=1
      ${dateFilter}
      ${userFilter}
    GROUP BY c.id, c.customer_id, c.name
    ORDER BY outstanding DESC
  `);
  return result.rows.map(r => ({
    customerId: r.customer_id,
    customer: r.name,
    outstanding: Number(r.outstanding || 0),
    totalPayments: Number(r.total_payments || 0),
  }));
};

// 8. Sales by Sales Person
const salesBySalesPerson = async ({ role, userId, year, month, day, paymentMode } = {}) => {
  let dateFilter = '';
  if (year)  dateFilter += ` AND EXTRACT(YEAR FROM i.invoice_date) = ${Number(year)}`;
  if (month) dateFilter += ` AND EXTRACT(MONTH FROM i.invoice_date) = ${Number(month)}`;
  if (day)   dateFilter += ` AND EXTRACT(DAY FROM i.invoice_date) = ${Number(day)}`;

  const values = [paymentMode || null];
  const userFilter = (role !== 'chairman' && role !== 'mis-executive' && userId)
    ? `AND u.id = ${userId}`
    : '';

  const result = await pool.query(`
    WITH invoice_modes AS (
      SELECT pe.invoice_id,
             COALESCE(
               NULLIF(BTRIM(pe.payment_mode), ''),
               NULLIF(BTRIM(p.payment_method), ''),
               NULLIF(BTRIM(i.payment_mode), '')
             ) AS mode
      FROM payment_entries pe
      JOIN invoices i ON i.id = pe.invoice_id
      LEFT JOIN payments p ON p.id = pe.payment_id
      WHERE COALESCE(
              NULLIF(BTRIM(pe.payment_mode), ''),
              NULLIF(BTRIM(p.payment_method), ''),
              NULLIF(BTRIM(i.payment_mode), '')
            ) IS NOT NULL

      UNION

      SELECT i.id,
             COALESCE(NULLIF(BTRIM(p.payment_method), ''), NULLIF(BTRIM(i.payment_mode), '')) AS mode
      FROM payments p
      JOIN invoices i ON p.invoice_id = i.id::text OR p.invoice_id = i.invoice_number
      WHERE COALESCE(p.amount_received, 0) > 0
        AND NOT EXISTS (
          SELECT 1 FROM payment_entries pe WHERE pe.payment_id = p.id
        )
        AND COALESCE(NULLIF(BTRIM(p.payment_method), ''), NULLIF(BTRIM(i.payment_mode), '')) IS NOT NULL

      UNION

      SELECT i.id, NULLIF(BTRIM(i.payment_mode), '') AS mode
      FROM invoices i
      WHERE NULLIF(BTRIM(i.payment_mode), '') IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM payment_entries pe WHERE pe.invoice_id = i.id
        )
        AND NOT EXISTS (
          SELECT 1
          FROM payments p
          WHERE (p.invoice_id = i.id::text OR p.invoice_id = i.invoice_number)
            AND COALESCE(p.amount_received, 0) > 0
        )
    ),
    filtered_invoices AS (
      SELECT i.*
      FROM invoices i
      WHERE i.status = 'Approved'
        ${dateFilter}
        AND ($1::text IS NULL OR EXISTS (
          SELECT 1
          FROM invoice_modes ipm
          WHERE ipm.invoice_id = i.id
            AND LOWER(BTRIM(ipm.mode)) = LOWER($1::text)
        ))
    )
    SELECT
      u.id AS user_id,
      u.name AS person,
      u.email AS email,
      COUNT(i.id) AS invoices,
      COALESCE((
        SELECT STRING_AGG(DISTINCT ipm.mode, ', ' ORDER BY ipm.mode)
        FROM filtered_invoices fi
        JOIN invoice_modes ipm ON ipm.invoice_id = fi.id
        WHERE fi.created_by = u.id
      ), '—') AS payment_modes,
      COALESCE(SUM(i.total_amount), 0) AS amount,
      COALESCE(SUM(i.paid_amount), 0) AS paid,
      COALESCE(SUM(i.balance_amount), 0) AS pending
    FROM users u
    LEFT JOIN filtered_invoices i ON i.created_by = u.id
    WHERE u.role != 'chairman'
    ${userFilter}
    GROUP BY u.id, u.name, u.email
    ORDER BY amount DESC
  `, values);

  const paymentBreakdown = await pool.query(`
    WITH mode_receipts AS (
      SELECT
        i.created_by AS user_id,
        COALESCE(
          NULLIF(BTRIM(pe.payment_mode), ''),
          NULLIF(BTRIM(p.payment_method), ''),
          NULLIF(BTRIM(i.payment_mode), '')
        ) AS payment_mode,
        pe.amount AS amount
      FROM payment_entries pe
      JOIN invoices i ON i.id = pe.invoice_id
      LEFT JOIN payments p ON p.id = pe.payment_id
      WHERE pe.verification_status = 'Verified'
        AND i.status = 'Approved'
        ${dateFilter}

      UNION ALL

      SELECT
        i.created_by AS user_id,
        COALESCE(NULLIF(BTRIM(p.payment_method), ''), NULLIF(BTRIM(i.payment_mode), '')) AS payment_mode,
        p.amount_received AS amount
      FROM payments p
      JOIN invoices i ON p.invoice_id = i.id::text OR p.invoice_id = i.invoice_number
      WHERE COALESCE(p.amount_received, 0) > 0
        AND i.status = 'Approved'
        AND NOT EXISTS (
          SELECT 1 FROM payment_entries pe WHERE pe.payment_id = p.id
        )
        ${dateFilter}

      UNION ALL

      SELECT
        i.created_by AS user_id,
        NULLIF(BTRIM(i.payment_mode), '') AS payment_mode,
        i.paid_amount AS amount
      FROM invoices i
      WHERE COALESCE(i.paid_amount, 0) > 0
        AND i.status = 'Approved'
        AND NOT EXISTS (
          SELECT 1 FROM payment_entries pe WHERE pe.invoice_id = i.id
        )
        AND NOT EXISTS (
          SELECT 1
          FROM payments p
          WHERE (p.invoice_id = i.id::text OR p.invoice_id = i.invoice_number)
            AND COALESCE(p.amount_received, 0) > 0
        )
        ${dateFilter}
    )
    SELECT user_id, payment_mode, SUM(amount) AS amount
    FROM mode_receipts
    WHERE payment_mode IS NOT NULL
      AND ($1::text IS NULL OR LOWER(BTRIM(payment_mode)) = LOWER($1::text))
    GROUP BY user_id, payment_mode
    ORDER BY user_id, payment_mode
  `, values);
  const paymentModeBreakdowns = new Map();
  for (const row of paymentBreakdown.rows) {
    const userId = Number(row.user_id);
    if (!paymentModeBreakdowns.has(userId)) paymentModeBreakdowns.set(userId, []);
    paymentModeBreakdowns.get(userId).push({
      mode: row.payment_mode,
      amount: Number(row.amount || 0),
    });
  }

  return result.rows.map(r => ({
    userId: Number(r.user_id),
    person: r.person,
    email: r.email,
    invoices: Number(r.invoices),
    paymentModes: r.payment_modes || '—',
    paymentModeBreakdown: paymentModeBreakdowns.get(Number(r.user_id)) || [],
    amount: Number(r.amount),
    paid: Number(r.paid),
    pending: Number(r.pending),
  }));
};

// 9. Lead Source Report — leads received per source
const leadSourceReport = async ({ role, userId, year, month, day } = {}) => {
  let dateFilter = '';
  if (year)  dateFilter += ` AND EXTRACT(YEAR FROM l.created_at) = ${Number(year)}`;
  if (month) dateFilter += ` AND EXTRACT(MONTH FROM l.created_at) = ${Number(month)}`;
  if (day)   dateFilter += ` AND EXTRACT(DAY FROM l.created_at) = ${Number(day)}`;

  const userFilter = (role !== 'chairman' && role !== 'mis-executive' && userId)
    ? ` AND (l.created_by = ${Number(userId)} OR l.assigned_to = ${Number(userId)})`
    : '';

  const result = await pool.query(`
    SELECT
      l.source AS source,
      COUNT(*) AS count,
      COUNT(*) FILTER (WHERE l.status = 'Closed') AS closed
    FROM leads l
    WHERE 1=1
    ${dateFilter}
    ${userFilter}
    GROUP BY l.source
    ORDER BY count DESC
  `);
  return result.rows.map(r => ({
    source: r.source || 'Unknown',
    count: Number(r.count),
    closed: Number(r.closed),
    conversionRate: Number(r.count) > 0
      ? `${Math.round((Number(r.closed) / Number(r.count)) * 100)}%`
      : '0%',
  }));
};

// 10. Agent Performance Report — leads closed + red flags per agent
const agentPerformanceReport = async ({ role, userId, year, month, day } = {}) => {
  let dateFilter = '';
  if (year)  dateFilter += ` AND EXTRACT(YEAR FROM l.created_at) = ${Number(year)}`;
  if (month) dateFilter += ` AND EXTRACT(MONTH FROM l.created_at) = ${Number(month)}`;
  if (day)   dateFilter += ` AND EXTRACT(DAY FROM l.created_at) = ${Number(day)}`;

  const userFilter = (role !== 'chairman' && role !== 'mis-executive' && userId)
    ? ` AND u.id = ${Number(userId)}`
    : '';

  const result = await pool.query(`
    SELECT
      u.name AS agent,
      COUNT(l.id) AS total_leads,
      COUNT(l.id) FILTER (WHERE l.status = 'Closed') AS closed,
      COALESCE((
        SELECT COUNT(*) FROM agent_red_flags rf WHERE rf.staff_id = u.id
      ), 0) AS red_flags
    FROM users u
    LEFT JOIN leads l
      ON l.assigned_to = u.id
      ${dateFilter}
    WHERE u.role != 'chairman'
    ${userFilter}
    GROUP BY u.id, u.name
    ORDER BY total_leads DESC
  `);
  return result.rows.map(r => ({
    agent: r.agent,
    totalLeads: Number(r.total_leads),
    closed: Number(r.closed),
    redFlags: Number(r.red_flags),
  }));
};

const discountAnalytics = async ({ year } = {}) => {
  const parsedYear = Number.parseInt(year, 10);
  const reportYear = Number.isInteger(parsedYear) && parsedYear >= 2000 && parsedYear <= 2100
    ? parsedYear
    : new Date().getFullYear();

  const discountFacts = `
    WITH discount_facts AS (
      SELECT
        dr.id,
        dr.status,
        dr.approved_paise,
        dr.created_at,
        dr.decided_at,
        dr.expires_at,
        COALESCE(u.name, 'Unassigned') AS consultant,
        i.id AS invoice_id,
        i.status AS invoice_status,
        i.grand_total,
        i.total_amount,
        i.paid_amount,
        i.balance_amount,
        i.created_at AS invoice_created_at,
        CASE
          WHEN i.id IS NOT NULL
            AND COALESCE(i.status, '') <> 'Rejected'
            AND COALESCE(
              i.balance_amount,
              GREATEST(COALESCE(i.grand_total, i.total_amount, 0) - COALESCE(i.paid_amount, 0), 0)
            ) <= 0
            AND COALESCE(i.grand_total, i.total_amount, 0) > 0
          THEN TRUE ELSE FALSE
        END AS is_paid,
        CASE
          WHEN i.id IS NULL AND (dr.status = 'Expired' OR dr.expires_at <= NOW())
          THEN TRUE ELSE FALSE
        END AS is_expired
      FROM discount_requests dr
      LEFT JOIN invoices i ON i.discount_request_id = dr.id
      LEFT JOIN users u ON u.id = dr.requested_by
    ),
    classified AS (
      SELECT
        *,
        (invoice_id IS NOT NULL AND NOT is_paid) AS is_failed
      FROM discount_facts
    )
  `;

  const [summaryResult, consultantResult, monthlyResult] = await Promise.all([
    pool.query(`
      ${discountFacts}
      SELECT
        COUNT(*) AS total_requests,
        COUNT(*) FILTER (WHERE approved_paise IS NOT NULL) AS approved,
        COUNT(*) FILTER (WHERE status = 'Rejected') AS rejected,
        COUNT(*) FILTER (WHERE status = 'Pending') AS pending,
        COUNT(*) FILTER (WHERE is_paid) AS utilized,
        COUNT(*) FILTER (WHERE is_failed) AS failed,
        COUNT(*) FILTER (WHERE is_expired) AS expired,
        COALESCE(SUM(approved_paise), 0) / 100.0 AS total_approved_discounts,
        COALESCE(SUM(approved_paise) FILTER (WHERE is_paid), 0) / 100.0 AS utilized_discounts,
        COALESCE(SUM(COALESCE(grand_total, total_amount, 0)) FILTER (WHERE is_paid), 0) AS discounted_sales
      FROM classified
    `),
    pool.query(`
      ${discountFacts}
      SELECT
        consultant,
        COUNT(*) AS requests,
        COUNT(*) FILTER (WHERE approved_paise IS NOT NULL) AS approved,
        COUNT(*) FILTER (WHERE is_paid) AS utilized,
        COUNT(*) FILTER (WHERE is_failed) AS failed,
        COUNT(*) FILTER (WHERE is_expired) AS expired,
        CASE
          WHEN COUNT(*) FILTER (WHERE approved_paise IS NOT NULL) = 0 THEN 0
          ELSE ROUND(
            100.0 * COUNT(*) FILTER (WHERE is_paid)
            / COUNT(*) FILTER (WHERE approved_paise IS NOT NULL),
            1
          )
        END AS conversion_rate
      FROM classified
      GROUP BY consultant
      ORDER BY requests DESC, consultant ASC
    `),
    pool.query(`
      ${discountFacts},
      months AS (
        SELECT generate_series(
          make_date($1, 1, 1),
          make_date($1, 12, 1),
          INTERVAL '1 month'
        )::date AS month
      ),
      approvals AS (
        SELECT
          DATE_TRUNC('month', COALESCE(decided_at, created_at))::date AS month,
          COUNT(*) AS count
        FROM classified
        WHERE approved_paise IS NOT NULL
          AND COALESCE(decided_at, created_at) >= make_date($1, 1, 1)
          AND COALESCE(decided_at, created_at) < make_date($1 + 1, 1, 1)
        GROUP BY 1
      ),
      conversions AS (
        SELECT
          DATE_TRUNC('month', COALESCE(
            (
              SELECT MAX(pe.verified_at)
              FROM payment_entries pe
              WHERE pe.invoice_id = classified.invoice_id
                AND pe.verification_status = 'Verified'
            ),
            invoice_created_at,
            decided_at
          ))::date AS month,
          COUNT(*) AS count
        FROM classified
        WHERE is_paid
        GROUP BY 1
      )
      SELECT
        TO_CHAR(months.month, 'Mon') AS month,
        COALESCE(approvals.count, 0) AS approved,
        COALESCE(conversions.count, 0) AS utilized
      FROM months
      LEFT JOIN approvals USING (month)
      LEFT JOIN conversions USING (month)
      ORDER BY months.month
    `, [reportYear]),
  ]);

  const summary = summaryResult.rows[0];
  const approved = Number(summary.approved);
  const utilized = Number(summary.utilized);

  return {
    year: reportYear,
    summary: {
      totalRequests: Number(summary.total_requests),
      approved,
      rejected: Number(summary.rejected),
      pending: Number(summary.pending),
      utilized,
      failed: Number(summary.failed),
      expired: Number(summary.expired),
      totalApprovedDiscounts: Number(summary.total_approved_discounts),
      utilizedDiscounts: Number(summary.utilized_discounts),
      discountedSales: Number(summary.discounted_sales),
      conversionRate: approved > 0 ? Number(((utilized / approved) * 100).toFixed(1)) : 0,
    },
    monthly: monthlyResult.rows.map(row => ({
      month: row.month,
      approved: Number(row.approved),
      utilized: Number(row.utilized),
    })),
    consultants: consultantResult.rows.map(row => ({
      consultant: row.consultant,
      requests: Number(row.requests),
      approved: Number(row.approved),
      utilized: Number(row.utilized),
      failed: Number(row.failed),
      expired: Number(row.expired),
      conversionRate: Number(row.conversion_rate),
    })),
  };
};

module.exports = {
  salesByCustomer,
  salesByItem,
  invoiceDetails,
  quoteDetails,
  paymentsReceived,
  arAgingSummary,
  customerBalanceSummary,
  salesBySalesPerson,
  leadSourceReport,
  agentPerformanceReport,
  discountAnalytics,
};
