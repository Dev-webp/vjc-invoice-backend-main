const invoiceService = require('../services/invoice.service');
const cloudinary = require('../config/cloudinary');
const pool = require('../config/db');   // NEW — for getRejected query
const csvService = require('../services/csv.service');
const invoiceController = {

  getAll: async (req, res) => {
    try {
      const role   = req.user?.role;
      const userId = req.user?.id;
      const data = await invoiceService.getAllInvoices({ role, userId });
      res.json({ success: true, ...data });
    } catch (err) {
      res.status(500).json({ success: false, message: err.message });
    }
  },

 create: async (req, res) => {
    try {
      let screenshotUrl = null;
      if (req.body.screenshot_base64) {
        const uploadResult = await cloudinary.uploader.upload(req.body.screenshot_base64, {
          folder: 'vjc-invoice-screenshots',
        });
        screenshotUrl = uploadResult.secure_url;
      }

      const invoice = await invoiceService.createInvoice({
        ...req.body,
        created_by: req.user?.id,        // ← ADD
        screenshot_base64: screenshotUrl,
      }, req.user);
      res.status(201).json({ success: true, invoice });
    } catch (err) {
      res.status(400).json({ success: false, message: err.message });
    }
  },
  approve: async (req, res) => {
    try {
      const invoice = await invoiceService.approveInvoice(req.params.token);
      res.send(`
        <html>
          <body style="font-family:Arial; text-align:center; padding:50px;">
            <h1 style="color:#2e7d32;">✅ Invoice Approved!</h1>
            <p>Invoice <strong>${invoice.invoice_number}</strong> approved.</p>
            <p>Client mail sent to <strong>${invoice.customer_email}</strong></p>
            <p style="color:#666;">You can close this tab.</p>
          </body>
        </html>
      `);
    } catch (err) {
      res.status(400).send(`
        <html>
          <body style="font-family:Arial; text-align:center; padding:50px;">
            <h1 style="color:#d32f2f;">❌ Error</h1>
            <p>${err.message}</p>
          </body>
        </html>
      `);
    }
  },

  reject: async (req, res) => {
    try {
      const invoice = await invoiceService.rejectInvoice(req.params.token);
      res.send(`
        <html>
          <body style="font-family:Arial; text-align:center; padding:50px;">
            <h1 style="color:#d32f2f;">❌ Invoice Rejected</h1>
            <p>Invoice <strong>${invoice.invoice_number}</strong> rejected.</p>
            <p style="color:#666;">You can close this tab.</p>
          </body>
        </html>
      `);
    } catch (err) {
      res.status(400).send(`
        <html>
          <body style="font-family:Arial; text-align:center; padding:50px;">
            <h1 style="color:#d32f2f;">❌ Error</h1>
            <p>${err.message}</p>
          </body>
        </html>
      `);
    }
  },

  // ✅ NEW: Dashboard-based approve/reject (JSON response, for logged-in chairman)
  getPending: async (req, res) => {
    try {
      const invoices = await invoiceService.getPendingInvoices();
      res.json({ success: true, invoices });
    } catch (err) {
      res.status(500).json({ success: false, message: err.message });
    }
  },

   // ✅ NEW: Rejected invoices only — for RejectedInvoices.jsx sidebar page
  getRejected: async (req, res) => {
    try {
      const role   = req.user?.role;     // NEW
      const userId = req.user?.id;       // NEW

      let result;
      if (role === 'chairman') {
        result = await pool.query(
          `SELECT * FROM invoices WHERE status = 'Rejected' ORDER BY rejected_at DESC`
        );
      } else {
        result = await pool.query(
          `SELECT * FROM invoices WHERE status = 'Rejected' AND created_by = $1 ORDER BY rejected_at DESC`,
          [userId]
        );
      }
      const invoices = result.rows;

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

      const withConsultant = invoices.map(inv => ({
        ...inv,
        sales_consultant: usersMap[inv.created_by] || '—',
      }));

      res.json({ success: true, invoices: withConsultant });
    } catch (err) {
      res.status(500).json({ success: false, message: err.message });
    }
  },

  approveById: async (req, res) => {
    try {
      const invoice = await invoiceService.approveInvoiceById(req.params.id);
      res.json({ success: true, invoice });
    } catch (err) {
      res.status(400).json({ success: false, message: err.message });
    }
  },

  rejectById: async (req, res) => {
    try {
      const invoice = await invoiceService.rejectInvoiceById(req.params.id);
      res.json({ success: true, invoice });
    } catch (err) {
      res.status(400).json({ success: false, message: err.message });
    }
  },

    downloadPdf: async (req, res) => {
    try {
      // NEW — PDF download only after approval (chairman/mis-executive can still open pending ones to review)
      const role = req.user?.role;
      if (role !== 'chairman' && role !== 'mis-executive') {
        const chk = await pool.query('SELECT status FROM invoices WHERE id = $1', [req.params.id]);
        if (!chk.rows[0] || !['Approved', 'Paid'].includes(chk.rows[0].status)) {
          return res.status(403).json({ success: false, message: 'Invoice PDF is available only after chairman approval' });
        }
      }
      const { pdfBuffer, invoice_number } = await invoiceService.getInvoicePdfBuffer(req.params.id);
      res.set({
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="Invoice-${invoice_number}.pdf"`,
        'Content-Length': pdfBuffer.length,
      });
      res.send(pdfBuffer);
    } catch (err) {
      res.status(400).json({ success: false, message: err.message });
    }
  },

  // ✅ NEW: View PDF inline in a new tab (logged-in users, not token-based)
  viewPdfById: async (req, res) => {
    try {
      const { pdfBuffer, invoice_number } = await invoiceService.getInvoicePdfBuffer(req.params.id);
      res.set({
        'Content-Type': 'application/pdf',
        'Content-Disposition': `inline; filename="Invoice-${invoice_number}.pdf"`,
        'Content-Length': pdfBuffer.length,
      });
      res.send(pdfBuffer);
    } catch (err) {
      res.status(400).json({ success: false, message: err.message });
    }
  },

    // ✅ NEW: Chairman mail "View PDF" — token-based, no login, inline preview
  previewPdf: async (req, res) => {
    try {
      const { pdfBuffer, invoice_number } = await invoiceService.getInvoicePdfBufferByToken(req.params.token);
      res.set({
        'Content-Type': 'application/pdf',
        'Content-Disposition': `inline; filename="Invoice-${invoice_number}.pdf"`,
        'Content-Length': pdfBuffer.length,
      });
      res.send(pdfBuffer);
    } catch (err) {
      res.status(400).send(`
        <html>
          <body style="font-family:Arial; text-align:center; padding:50px;">
            <h1 style="color:#d32f2f;">❌ Error</h1>
            <p>${err.message}</p>
          </body>
        </html>
      `);
    }
  },

    // NEW — Agreement PDF download (frontend dropdown "Agreement PDF" hits this)
  downloadAgreementPdf: async (req, res) => {
    try {
      const { pdfBuffer, invoice_number } = await invoiceService.getAgreementPdfBuffer(req.params.id);
      res.set({
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="Agreement-${invoice_number}.pdf"`,
        'Content-Length': pdfBuffer.length,
      });
      res.send(pdfBuffer);
    } catch (err) {
      res.status(400).json({ success: false, message: err.message });
    }
  },

  // NEW — Agreement PDF by token, no login required (Ops Portal / counselor
  // opens this link directly).
  agreementPdfByToken: async (req, res) => {
    try {
      const { pdfBuffer, invoice_number } = await invoiceService.getAgreementPdfBufferByToken(req.params.token);
      res.set({
        'Content-Type': 'application/pdf',
        'Content-Disposition': `inline; filename="Agreement-${invoice_number}.pdf"`,
        'Content-Length': pdfBuffer.length,
      });
      res.send(pdfBuffer);
    } catch (err) {
      res.status(400).send(`
        <html>
          <body style="font-family:Arial; text-align:center; padding:50px;">
            <h1 style="color:#d32f2f;">❌ Error</h1>
            <p>${err.message}</p>
          </body>
        </html>
      `);
    }
  },

    // NEW — "Send to Ops" button on Customers.jsx
  sendToOps: async (req, res) => {
    try {
      await invoiceService.sendToOps(req.params.id, req.user?.id);
      res.json({ success: true, message: 'Sent to Ops successfully' });
    } catch (err) {
      res.status(400).json({ success: false, message: err.message });
    }
  },

  // ▼▼▼ NEW — paste this whole block here ▼▼▼
  agreementSignPage: async (req, res) => {
    try {
      const pageHtml = await invoiceService.getAgreementSignPageHtml(req.params.token);
      res.send(pageHtml);
    } catch (err) {
      res.status(400).send(`
        <html>
          <body style="font-family:Arial; text-align:center; padding:50px;">
            <h1 style="color:#d32f2f;">❌ Error</h1>
            <p>${err.message}</p>
          </body>
        </html>
      `);
    }
  },

  agreementSignSubmit: async (req, res) => {
    try {
      const { signature, signedName } = req.body;
      await invoiceService.signAgreementByToken(req.params.token, { signature, signedName });
      res.json({ success: true });
    } catch (err) {
      res.status(400).json({ success: false, message: err.message });
    }
  },

  getAgreementLink: async (req, res) => {
    try {
      const data = await invoiceService.getAgreementLinkInfo(req.params.id);
      res.json({ success: true, ...data });
    } catch (err) {
      res.status(400).json({ success: false, message: err.message });
    }
  },

  // CSV Export
  exportCSV: async (req, res) => {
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

      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.send(csv);

    } catch (err) {
      console.error('CSV Export Error:', err);
      res.status(500).json({ success: false, message: err.message });
    }
  },
  // ▲▲▲ NEW block ends here ▲▲▲
};
module.exports = invoiceController;