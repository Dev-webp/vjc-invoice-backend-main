const reportRepo = require('../repositories/report.repository');
const csvService = require('../services/csv.service');
const pool = require('../config/db');

const wrap = (fn) => async (req, res) => {
  try {
    const role      = req.user?.role;
    const userId    = req.user?.id;
    const dateRange = req.query.dateRange || "thisMonth";
    const year      = req.query.year  || null;
    const month     = req.query.month || null;
    const day       = req.query.day   || null;
    const paymentMode = req.query.paymentMode || null;
    const data = await fn({ role, userId, dateRange, year, month, day, paymentMode });
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// CSV Export
const exportCSV = async (req, res) => {
  try {
    const { reportType, filterType, startDate, endDate, month, employeeId, assignedTo, status } = req.query;

    let data = [];
    let csv = '';
    let filename = '';

    // Build query conditions
    let whereClause = 'WHERE 1=1';
    const params = [];

    if (filterType === 'date' && startDate && endDate) {
      whereClause += ' AND created_at >= $1 AND created_at <= $2';
      params.push(startDate, endDate);
    } else if (filterType === 'month' && month) {
      whereClause += " AND to_char(created_at, 'YYYY-MM') = $1";
      params.push(month);
    } else if (filterType === 'status' && status) {
      whereClause += ' AND status = $1';
      params.push(status);
    }

    // Employee filter
    if (filterType === 'employee' && (employeeId || assignedTo)) {
      const empId = employeeId || assignedTo;
      if (reportType === 'invoices') {
        whereClause += ' AND created_by = $' + (params.length + 1);
      } else if (reportType === 'leads') {
        whereClause += ' AND assigned_to = $' + (params.length + 1);
      }
      params.push(empId);
    }

    // Fetch data based on report type
    if (reportType === 'invoices') {
      const query = `
        SELECT i.invoice_no, c.name as customer_name, i.date, i.due_date,
               i.amount, i.paid, i.balance, i.status
        FROM invoices i
        JOIN customers c ON i.customer_id = c.id
        ${whereClause}
        ORDER BY i.created_at DESC
      `;
      const result = await pool.query(query, params);
      data = result.rows;
      csv = csvService.invoicesToCSV(data);
      filename = filterType === 'date' ? `invoices_${startDate}_to_${endDate}.csv` :
                filterType === 'month' ? `invoices_${month}.csv` :
                filterType === 'employee' ? `invoices_employee_${employeeId}.csv` :
                filterType === 'status' ? `invoices_${status}.csv` :
                'invoices.csv';

    } else if (reportType === 'leads') {
      const query = `
        SELECT lead_name, contact_number, email, source, interested_countries,
               service_type, branch, status, assigned_to, created_at, updated_at
        FROM leads
        ${whereClause}
        ORDER BY created_at DESC
      `;
      const result = await pool.query(query, params);
      data = result.rows;
      csv = csvService.leadsToCSV(data);
      filename = filterType === 'date' ? `leads_${startDate}_to_${endDate}.csv` :
                filterType === 'month' ? `leads_${month}.csv` :
                filterType === 'employee' ? `leads_employee_${assignedTo}.csv` :
                filterType === 'status' ? `leads_${status}.csv` :
                'leads.csv';

    } else if (reportType === 'customers') {
      const query = `
        SELECT name, email, phone, address, city, state, service_type, status, created_at
        FROM customers
        ${whereClause}
        ORDER BY created_at DESC
      `;
      const result = await pool.query(query, params);
      data = result.rows;
      csv = csvService.customersToCSV(data);
      filename = filterType === 'status' ? `customers_${status}.csv` : 'customers.csv';

    } else if (reportType === 'payments') {
      const query = `
        SELECT p.date, c.name as customer_name, i.invoice_no, p.payment_method,
               p.amount, p.txn_ref, p.status
        FROM payments p
        JOIN customers c ON p.customer_id = c.id
        LEFT JOIN invoices i ON p.invoice_id = i.id
        ${whereClause}
        ORDER BY p.date DESC
      `;
      const result = await pool.query(query, params);
      data = result.rows;
      csv = csvService.paymentsToCSV(data);
      filename = filterType === 'date' ? `payments_${startDate}_to_${endDate}.csv` :
                filterType === 'month' ? `payments_${month}.csv` :
                'payments.csv';
    }

    if (!csv) {
      return res.status(400).json({ success: false, message: 'No data found' });
    }

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(csv);

  } catch (err) {
    console.error('CSV Export Error:', err);
    res.status(500).json({ success: false, message: err.message });
  }
};

module.exports = {
  salesByCustomer:        wrap(reportRepo.salesByCustomer),
  salesByItem:            wrap(reportRepo.salesByItem),
  invoiceDetails:         wrap(reportRepo.invoiceDetails),
  quoteDetails:           wrap(reportRepo.quoteDetails),
  paymentsReceived:       wrap(reportRepo.paymentsReceived),
  arAgingSummary:         wrap(reportRepo.arAgingSummary),
  customerBalanceSummary: wrap(reportRepo.customerBalanceSummary),
  salesBySalesPerson:     wrap(reportRepo.salesBySalesPerson),
  leadSourceReport:       wrap(reportRepo.leadSourceReport),        // NEW
  agentPerformanceReport: wrap(reportRepo.agentPerformanceReport),  // NEW
  discountAnalytics:      wrap(reportRepo.discountAnalytics),
  exportCSV,  // CSV Export
};