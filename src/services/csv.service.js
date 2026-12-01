// CSV Export Service
const formatExportDateTime = (value) => {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata', day: '2-digit', month: '2-digit', year: 'numeric',
    hour: '2-digit', minute: '2-digit', hour12: true,
  }).format(date).replace(',', '');
};

const csvService = {
  // Convert array of objects to CSV string
  arrayToCSV: (data, headers) => {
    if (!data || data.length === 0) return '';

    // Get headers from the first object if not provided
    const csvHeaders = headers || Object.keys(data[0]);

    // CSV quoting keeps commas, quotes, and complete multi-line histories in one column.
    const escapeCell = (value) => {
      if (value === null || value === undefined) return '';
      const text = typeof value === 'object' ? JSON.stringify(value) : String(value);
      return `"${text.replace(/"/g, '""')}"`;
    };

    const headerRow = csvHeaders.map(escapeCell).join(',');

    // Create data rows
    const dataRows = data.map(row => {
      return csvHeaders.map(header => {
        return escapeCell(row[header]);
      }).join(',');
    });

    // Add BOM for Excel compatibility
    return '\uFEFF' + [headerRow, ...dataRows].join('\n');
  },

  // Convert invoices to CSV
  invoicesToCSV: (invoices) => {
    if (!invoices || invoices.length === 0) return '';

    const headers = [
      'Invoice No',
      'Customer',
      'Date',
      'Due Date',
      'Amount',
      'Paid',
      'Balance',
      'Status'
    ];

    const data = invoices.map(inv => ({
      'Invoice No': inv.invoice_no || inv.invoiceNumber || '',
      'Customer': inv.customer_name || inv.customer || '',
      'Date': inv.date || inv.invoice_date || '',
      'Due Date': inv.due_date || '',
      'Amount': inv.amount || inv.total_amount || 0,
      'Paid': inv.paid || inv.amount_paid || 0,
      'Balance': inv.balance || inv.outstanding || 0,
      'Status': inv.status || ''
    }));

    return csvService.arrayToCSV(data, headers);
  },

  // Convert leads to CSV
  leadsToCSV: (leads) => {
    const headers = [
      'id', 'lead_name', 'contact_number', 'alternate_contact_number', 'email',
      'gender', 'source', 'education_qualification', 'work_experience',
      'work_description', 'interested_countries', 'service_type', 'status',
      'branch', 'created_at', 'updated_at', 'assigned_at',
      'last_remark', 'latest_feedback', 'notes_history',
      'scheduled_followup_history',
      'created_by_name',
      'assigned_by_name', 'assigned_to_name'
    ];
    const data = (leads || []).map((lead) => ({
      ...lead,
      created_at: formatExportDateTime(lead.created_at),
      updated_at: formatExportDateTime(lead.updated_at),
      assigned_at: formatExportDateTime(lead.assigned_at),
      notes_history: lead.followup_history || '',
    }));
    return csvService.arrayToCSV(data, headers);
  },

  // Convert customers to CSV
  customersToCSV: (customers) => {
    if (!customers || customers.length === 0) return '';

    const headers = [
      'Customer Name',
      'Email',
      'Phone',
      'Address',
      'City',
      'State',
      'Service Type',
      'Status',
      'Created At'
    ];

    const data = customers.map(cust => ({
      'Customer Name': cust.name || '',
      'Email': cust.email || '',
      'Phone': cust.phone || '',
      'Address': cust.address || '',
      'City': cust.city || '',
      'State': cust.state || '',
      'Service Type': cust.service_type || '',
      'Status': cust.status || '',
      'Created At': cust.created_at || ''
    }));

    return csvService.arrayToCSV(data, headers);
  },

  // Convert payments to CSV
  paymentsToCSV: (payments) => {
    if (!payments || payments.length === 0) return '';

    const headers = [
      'Date',
      'Customer',
      'Invoice No',
      'Payment Mode',
      'Amount',
      'Reference',
      'Status'
    ];

    const data = payments.map(pay => ({
      'Date': pay.date || pay.paid_date || '',
      'Customer': pay.customer_name || pay.customer || '',
      'Invoice No': pay.invoice_no || pay.invoiceNumber || '',
      'Payment Mode': pay.payment_method || pay.mode || '',
      'Amount': pay.amount || pay.amount_received || 0,
      'Reference': pay.txn_ref || pay.reference || '',
      'Status': pay.status || 'Completed'
    }));

    return csvService.arrayToCSV(data, headers);
  }
};

module.exports = csvService;
