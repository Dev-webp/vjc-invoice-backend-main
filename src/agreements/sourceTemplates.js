const sources = require('./sourceTemplates.json');
const { esc, dotDate, longDate: formatLongDate, slashDate } = require('./html');
const { formatIndian, rupeesInWords } = require('../utils/amountWords');
const { getBranch } = require('./branches');
const { renderWitnessBlock } = require('./witnesses');

const amount = (value) => {
  const number = Number(value);
  return Number.isFinite(number) ? formatIndian(number) : '';
};

const amountWords = (value) => {
  try { return rupeesInWords(value); } catch { return ''; }
};

const longDate = (value) => formatLongDate(value).replace(/<[^>]+>/g, '');

const FIELD_LABELS = [
  'W/O / S/O:', 'S/O or W/O:', 'S/O or D/O:', 'S/O, D/O or W/O:', 'S/O:',
  'Name:', 'Present address:', 'D.O.B:', 'Occupation:', 'Mail ID:', 'Passport:',
  'Phone:', 'R/O:', 'Authorised signatory:', 'Country', 'Service type', 'Service opted', 'Services opted',
  'Total amount', 'Payment mode', 'Paid amount and date', 'Due amount and date',
  'Due amount and due date',
];
const SOURCE_HEADINGS = new Set([
  'ASSESSMENT', 'COMMUNICATIONS', 'COMPLAINTS', 'DETAILS OF SERVICE', 'DETAILS OF SERVICES',
  'FEES PAYABLE', 'GUARANTEE OF VISA', 'PAYMENT SCHEDULE AND SERVICE DURATION', 'REFUND POLICY',
  'SCOPE OF SERVICES', 'SERVICES TO BE PROVIDED', 'TERMS AND CONDITIONS OF SERVICES',
  'VALIDITY AND TRANSFER OF SERVICES', 'WITNESSES', '3 OTHER TERMS AND CONDITIONS',
  'PR DEPENDENT VISA SERVICES: TERMS AND CONDITIONS',
]);
const matchFieldLabel = (line) => FIELD_LABELS.find((label) => label.toLowerCase() === line.toLowerCase());

const isHeading = (line) => (
  /^[0-9]+(?:\.[0-9]+)?\.\s+[A-Z][A-Z0-9 &'()/:-]*$/.test(line)
  || SOURCE_HEADINGS.has(line.replace(/:$/, '').toUpperCase())
  || /(?:AGREEMENT OF SERVICE|AGREEMENT|SERVICES?: TERMS AND CONDITIONS)$/i.test(line)
);
const isBodyStart = (line) => /^(?:whereas\b|this agreement\b|this deed\b|the first party\b|the second party\b|here(?:\s+in\s+after|inafter)\b)/i.test(line);
const isListMarker = (line) => /^(?:-|\d+\.|[a-z]\.|[A-Z]\.)$/.test(line);

const formatSourcePage = (source, pageIndex, fields, serviceKey) => {
  const lines = source.split(/\r?\n/).map((line) => line.trim());
  const blocks = [];
  let paragraph = [];
  let inServiceDetails = false;
  const flush = () => {
    if (!paragraph.length) return;
    blocks.push({ type: 'paragraph', text: paragraph.join(' ') });
    paragraph = [];
  };
  const readListItem = (index, marker) => {
    const itemLines = [];
    let next = index + 1;
    while (next < lines.length) {
      const candidate = lines[next];
      if (!candidate || isHeading(candidate) || isListMarker(candidate) || matchFieldLabel(candidate) || candidate.toUpperCase() === 'AND') break;
      itemLines.push(candidate);
      next += 1;
      if (/[.!?]$/.test(candidate)) break;
    }
    return { marker, text: itemLines.join(' '), next };
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line) { flush(); continue; }

    if (/^DETAILS OF SERVICES?$/i.test(line)) {
      flush();
      inServiceDetails = true;
      blocks.push({ type: 'heading', text: line });
      continue;
    }

    if (/(?:following reasons|following cases|not liable for):$/i.test(line)) {
      flush();
      blocks.push({ type: 'paragraph', text: line });
      const itemLines = [];
      let next = i + 1;
      while (next < lines.length) {
        const candidate = lines[next];
        if (
          !candidate || isHeading(candidate) || isListMarker(candidate) || matchFieldLabel(candidate)
          || /^(?:all (?:the )?refund cases|to claim a refund)\b/i.test(candidate)
        ) break;
        itemLines.push(candidate);
        next += 1;
      }
      const items = itemLines.join(' ').split(/;\s*/).map((item) => item.trim()).filter(Boolean);
      if (items.length > 1) {
        items.forEach((text, itemIndex) => {
          const separator = itemIndex < items.length - 1 || itemLines.join(' ').trim().endsWith(';') ? ';' : '';
          blocks.push({ type: 'listItem', marker: '•', text: `${text}${separator}` });
        });
        i = next - 1;
        continue;
      }
      if (itemLines.length) blocks.push({ type: 'paragraph', text: itemLines.join(' ') });
      i = next - 1;
      continue;
    }

    if (/^FIRST PARTY$/i.test(line)) {
      flush();
      let next = i + 1;
      while (next < lines.length && !/^SECOND PARTY(?:\s+\(CLIENT\))?$/i.test(lines[next])) {
        next += 1;
      }
      if (next < lines.length) {
        next += 1;
        while (next < lines.length && !/^WITNESSES?:?$/i.test(lines[next])) {
          next += 1;
        }
      }
      i = next - 1;
      continue;
    }

    if (line.toUpperCase() === 'AND') {
      flush();
      blocks.push({ type: 'and' });
      continue;
    }

    if (/^WITNESSES?:?$/i.test(line)) {
      flush();
      blocks.push({ type: 'witnesses' });
      i = lines.length - 1;
      continue;
    }

    if (/^(?:M\/s\s+)?VJC Immigration and Visa Consultants Pvt\. Ltd\./i.test(line)) {
      flush();
      const company = [line];
      let next = i + 1;
      while (next < lines.length) {
        const candidate = lines[next];
        if (!candidate || candidate.toUpperCase() === 'AND' || matchFieldLabel(candidate) || isHeading(candidate) || isBodyStart(candidate)) break;
        company.push(candidate);
        next += 1;
      }
      blocks.push({ type: 'company', text: company.join('\n') });
      i = next - 1;
      continue;
    }

    const label = matchFieldLabel(line);
    if (label) {
      flush();
      const value = [];
      let next = i + 1;
      while (next < lines.length) {
        const candidate = lines[next];
        if (!candidate || matchFieldLabel(candidate) || isHeading(candidate) || isBodyStart(candidate) || isListMarker(candidate)) break;
        value.push(candidate);
        next += 1;
      }
      const field = { label: label.replace(/:$/, ''), value: value.join(' ') };
      const isWidePartyField = /^(?:present address|residential address|registered post address|r\/o)$/i.test(field.label);
      blocks.push({
        type: inServiceDetails ? 'serviceField' : 'partyField',
        ...field,
        wide: !inServiceDetails && isWidePartyField,
      });
      i = next - 1;
      continue;
    }

    if (isHeading(line)) {
      flush();
      blocks.push({ type: 'heading', text: line });
      continue;
    }
    if (line === '-') {
      flush();
      const item = readListItem(i, '•');
      if (item.text) blocks.push({ type: 'listItem', ...item });
      else blocks.push({ type: 'paragraph', text: line });
      i = item.next - 1;
      continue;
    }
    if (isListMarker(line)) {
      flush();
      const item = readListItem(i, line);
      if (item.text) blocks.push({ type: 'listItem', ...item });
      else blocks.push({ type: 'paragraph', text: line });
      i = item.next - 1;
      continue;
    }

    paragraph.push(line);
    if (/[.!?]$/.test(line)) flush();
  }
  flush();

  if (pageIndex === 0) {
    const detailsIndex = blocks.findIndex((block) => (
      block.type === 'heading' && /^DETAILS OF SERVICES?$/i.test(block.text)
    ));
    if (detailsIndex >= 0) {
      let insertAt = detailsIndex + 1;
      while (blocks[insertAt]?.type === 'serviceField') insertAt += 1;
      const money = (value) => `₹${amount(value)}`;
      const existingRows = blocks.slice(detailsIndex + 1, insertAt).filter((block) => (
        !/^(?:total amount|paid amount and date|due amount and date|due amount and due date)$/i.test(block.label)
      ));
      const sourceService = existingRows.find((row) => /^(?:service|service opted|service type)$/i.test(row.label));
      const sourcePaymentMode = existingRows.find((row) => /^payment mode$/i.test(row.label));
      const serviceLabels = {
        GOC_PDF: 'Germany Opportunity Card',
        VISA_GENERAL: [fields.country, fields.visa_type].filter(Boolean).join(' '),
        RESUME_MARKETING: `${fields.country} Resume Marketing Service`,
        CANADA_DEPENDENT: 'Canada PR Dependent Visa',
        AUSTRALIA_PR: 'Australia PR',
        CANADA_PR: 'Canada PR',
      };
      const serviceLabel = serviceLabels[serviceKey] || sourceService?.value || fields.service_label;
      const paymentMode = sourcePaymentMode?.value || fields.payment_mode || 'Online / Cash';
      const paidDate = dotDate(fields.paid_date);
      const paymentsReceived = Number(fields.payments_received ?? fields.paid_amount);
      const outstandingBalance = Number(fields.outstanding_balance ?? fields.due_amount);
      const dueDate = outstandingBalance > 0 ? dotDate(fields.due_date) : '';
      const invoiceRows = [
        ['Service', serviceLabel],
        ['Payment mode', paymentMode],
        ['Service charges', money(fields.service_charges)],
      ];
      if (Number(fields.approved_discount) > 0) {
        invoiceRows.push(['Approved discount (if any)', money(fields.approved_discount)]);
      }
      invoiceRows.push(
        ['GST', `${money(fields.gst_amount)}${fields.gst_percent ? ` (${fields.gst_percent}%)` : ''}`],
        ['Total amount', money(fields.total_amount)],
        ['Payments received', `${money(paymentsReceived)}${paymentsReceived > 0 ? ` on ${paidDate}` : ' (no payments received)'}`],
        ['Outstanding balance', `${money(outstandingBalance)}${outstandingBalance > 0 ? ` due on ${dueDate}` : ' (no balance due)'}`],
      );
      const serviceRows = invoiceRows.map(([label, value]) => ({ type: 'serviceField', label, value }));
      blocks.splice(detailsIndex + 1, insertAt - detailsIndex - 1, {
        type: 'serviceDetailsTable',
        rows: serviceRows,
        note: 'Service charges, approved discounts, GST, payments received, outstanding balance and due dates are automatically fetched from the approved invoice.',
      });

      const currentDetailsIndex = blocks.findIndex((block) => (
        block.type === 'heading' && /^DETAILS OF SERVICES?$/i.test(block.text)
      ));
      const andIndex = blocks.findIndex((block, index) => index < currentDetailsIndex && block.type === 'and');
      if (andIndex >= 0) {
        const partyFields = blocks.slice(andIndex + 1, currentDetailsIndex)
          .filter((block) => block.type === 'partyField');
        const relationship = partyFields.find((block) => /^(?:w\/o|s\/o|d\/o)/i.test(block.label));
        const addPartyRow = (label, value) => {
          if (value) partyRows.push({ label, value });
        };
        const partyRows = [
          { label: 'Customer ID', value: fields.customer_id || '' },
          { label: 'Invoice reference', value: fields.invoice_reference || '' },
          { label: 'Name', value: fields.client_name || '' },
        ];
        addPartyRow(
          relationship?.label || fields.father_relationship || 'S/O',
          relationship?.value || fields.other_party_name || fields.father_name,
        );
        addPartyRow('D.O.B', slashDate(fields.date_of_birth));
        addPartyRow('Occupation', fields.occupation);
        addPartyRow('Mail ID', fields.email);
        addPartyRow('Phone Number', fields.phone);
        if (partyRows.length % 2) partyRows.push({ empty: true });
        partyRows.push({ label: 'Residential address', value: fields.address || '' });
        partyRows.push({ label: 'Passport', value: fields.passport_number || '' });
        blocks.splice(andIndex + 1, currentDetailsIndex - andIndex - 1, {
          type: 'partyInfoGrid',
          rows: partyRows,
        });
      }
    }
  }

  let titleAssigned = false;
  const renderedBlocks = blocks.map((block) => {
    if (block.type === 'heading') {
      if (/^DETAILS OF SERVICES?$/i.test(block.text)) return '';
      const className = pageIndex === 0 && !titleAssigned ? 'sourceTitle' : 'sourceHeading';
      titleAssigned = true;
      return `<h2 class="${className}">${esc(block.text)}</h2>`;
    }
    if (block.type === 'serviceField') {
      return `<div class="serviceDetailsRow"><b>${esc(block.label)}</b><span>${esc(block.value)}</span></div>`;
    }
    if (block.type === 'serviceDetailsTable') {
      return `<div class="serviceDetailsTitle">Details of service</div><div class="serviceDetailsTable">${block.rows.map((row) => (
        `<div class="serviceDetailsRow"><b>${esc(row.label)}</b><span>${esc(row.value)}</span></div>`
      )).join('')}</div><p class="invoiceSourceNote">${esc(block.note)}</p>`;
    }
    if (block.type === 'partyInfoGrid') {
      return `<div class="sourcePartyGrid">${block.rows.map((row) => (
        row.empty
          ? '<div class="sourcePartyItem empty"></div>'
          : `<div class="sourcePartyItem"><b>${esc(row.label)}:</b><span>${esc(row.value)}</span></div>`
      )).join('')}</div>`;
    }
    if (block.type === 'partyField') {
      return `<p class="sourcePartyField${block.wide ? ' wide' : ''}"><b>${esc(block.label)}:</b> <span>${esc(block.value)}</span></p>`;
    }
    if (block.type === 'listItem') {
      return `<div class="sourceListItem"><span class="sourceListMarker">${esc(block.marker)}</span><span>${esc(block.text)}</span></div>`;
    }
    if (block.type === 'witnesses') return renderWitnessBlock(fields);
    if (block.type === 'company') {
      const company = block.text.replace(/\n,/g, ', ').replace(/\n/g, ' ').trim();
      const addressIndex = company.search(/\s(?:Office located at|#?62\/A|62\/A)/i);
      const companyMarkup = addressIndex >= 0
        ? `<b>${esc(company.slice(0, addressIndex).replace(/,\s*$/, '').trim())}</b>, ${esc(company.slice(addressIndex).trim())}`
        : `<b>${esc(company)}</b>`;
      return `<p class="sourceCompany">${companyMarkup}</p>`;
    }
    if (block.type === 'and') return '<p class="sourceAnd">AND</p>';
    return `<p>${esc(block.text)}</p>`;
  }).join('');

  return renderedBlocks;
};

const replacePageFields = (source, fields, serviceKey, pageIndex) => {
  let witnessIndex = 0;
  let text = source;
  const branchAddress = getBranch(fields.branch_key).address_lines.join(' ').replace(/\.$/, '');
  text = text.replace(
    /(Office located at\s+)?#?62\/A,\s*Ground Floor,\s*Sundari Reddy Bhavan,\s*Vengal\s*Rao Nagar,\s*S\.R\.?\s*Nagar,\s*Hyderabad\s*-\s*500038,\s*Telangana,\s*India/gi,
    branchAddress,
  );

  if (serviceKey === 'CANADA_DEPENDENT' && pageIndex === 0) {
    text = text.replace(/S\/O or W\/O:\s*\[name\]/, `${fields.father_relationship || 'S/O or W/O'}:\n${fields.other_party_name || fields.father_name || ''}`);
  }
  const relationshipLabels = {
    VISA_GENERAL: 'W/O / S/O',
    RESUME_MARKETING: 'S/O',
    AUSTRALIA_PR: 'S/O or D/O',
    CANADA_PR: 'S/O, D/O or W/O',
  };
  if (relationshipLabels[serviceKey]) {
    const original = serviceKey === 'VISA_GENERAL' ? 'W/O / S/O' : relationshipLabels[serviceKey];
    text = text.replace(`${original}:`, `${fields.father_relationship || original}:`);
  }

  if (serviceKey === 'GOC_PDF') {
    const optionalSourceFields = [
      ['show_father_name', 'S/O:', '[father name]'],
      ['show_date_of_birth', 'D.O.B:', '[date of birth]'],
      ['show_occupation', 'Occupation:', '[occupation]'],
      ['show_email', 'Mail ID:', '[email]'],
      ['show_passport', 'Passport:', '[passport number]'],
      ['show_phone', 'Phone:', '[phone]'],
    ];
    const hiddenLines = new Set(
      optionalSourceFields
        .filter(([showField]) => fields[showField] === false)
        .flatMap(([, label, placeholder]) => [label, placeholder]),
    );
    text = text.split(/\r?\n/).filter((line) => !hiddenLines.has(line.trim())).join('\n');
  }

  return text.replace(/\[([^\]]+)\]/g, (placeholder, rawLabel) => {
    const label = rawLabel.trim().toLowerCase();
    const values = {
      'country': fields.country,
      'visa type': fields.visa_type,
      'client full name': fields.client_name,
      'service opted': fields.service_label,
      'spouse or father name': fields.other_party_name || fields.father_name,
      'father name': fields.father_name,
      'father, spouse or name': fields.other_party_name || fields.father_name,
      'present address': fields.address,
      'residential address': fields.address,
      'registered post address': fields.registered_post_address || fields.address,
      'date': longDate(fields.agreement_date),
      'date of birth': slashDate(fields.date_of_birth),
      'occupation': fields.occupation,
      'email': fields.email,
      'passport number': fields.passport_number,
      'phone': fields.phone,
      'customer id': fields.customer_id,
      'branch': fields.branch_name || getBranch(fields.branch_key).label,
      'invoice reference': fields.invoice_reference,
      'total': amount(fields.total_amount),
      'amount': amount(fields.total_amount),
      'paid': amount(fields.paid_amount),
      'due': Number(fields.due_amount) > 0 ? amount(fields.due_amount) : 'Nil',
      'due or nil': Number(fields.due_amount) > 0 ? amount(fields.due_amount) : 'Nil',
      'paid date': dotDate(fields.paid_date),
      'due date': dotDate(fields.due_date) || 'Nil',
      'due date or nil': dotDate(fields.due_date) || 'Nil',
      'due date, e.g. post skilled assessment': dotDate(fields.due_date) || 'Nil',
      'online / cash': fields.payment_mode || 'Online / Cash',
      'countries': fields.company_countries,
      'blocked account amount': fields.blocked_account_text,
      'refund clearing time': fields.refund_days_text,
      '4': String(fields.service_duration_months || 4),
      'start date': dotDate(fields.service_start_date),
      'end date': dotDate(fields.service_end_date),
      'including taxes / gst as per management fee rules': fields.payment_terms,
      'name, designation': fields.authorized_signatory || '________________',
    };

    if (label === 'total in words') return amountWords(fields.total_amount);
    if (label === 'paid in words') return amountWords(fields.paid_amount);
    if (label === 'due in words') return amountWords(fields.due_amount);
    if (label === 'name') {
      const name = witnessIndex++ === 0 ? fields.witness_one : fields.witness_two;
      return name || '________________';
    }
    if (Object.prototype.hasOwnProperty.call(values, label)) return values[label] || '';
    return placeholder;
  });
};

const rebalancePages = (serviceKey, sourcePages) => {
  const pages = [...sourcePages];
  const moveTailToNext = (pageIndex, marker) => {
    const start = pages[pageIndex].indexOf(marker);
    if (start < 0) throw new Error(`Unable to rebalance ${serviceKey}: missing page-break marker "${marker}"`);
    const moved = pages[pageIndex].slice(start).trim();
    pages[pageIndex] = pages[pageIndex].slice(0, start).trimEnd();
    pages[pageIndex + 1] = `${moved}\n${pages[pageIndex + 1]}`;
  };
  if (serviceKey === 'VISA_GENERAL') moveTailToNext(1, '7. CONFIDENTIALITY\n');
  if (serviceKey === 'CANADA_DEPENDENT') moveTailToNext(1, '7. CONFIDENTIALITY\n');
  if (serviceKey === 'RESUME_MARKETING') {
    moveTailToNext(1, '11.\nVJC is a private limited company providing advice');
    pages[2] = `3. OTHER TERMS AND CONDITIONS (CONTINUED)\n${pages[2]}`;
  }

  return pages;
};

module.exports = Object.fromEntries(Object.entries(sources).map(([serviceKey, source]) => [
  serviceKey,
  {
    SERVICE_KEY: serviceKey,
    VERSION: 1,
    pages: (fields) => {
      const pages = rebalancePages(serviceKey, source.pages).map((page, index) =>
        `<div class="sourceText${serviceKey === 'GOC_PDF' ? ' gocSource' : ''}${serviceKey === 'RESUME_MARKETING' ? ' resumeMarketing' : ''}">${formatSourcePage(replacePageFields(page, fields, serviceKey, index), index, fields, serviceKey)}</div>`);
      const lastPage = pages.length - 1;
      if (!pages[lastPage].includes('class="witnessBlock"')) {
        pages[lastPage] = pages[lastPage].replace(/<\/div>$/, `${renderWitnessBlock(fields)}</div>`);
      }
      const unresolved = [...new Set(pages.join('\n').match(/\[[^\]]+\]/g) || [])];
      if (unresolved.length) {
        throw new Error(`Agreement ${serviceKey} has unresolved placeholders: ${unresolved.join(', ')}`);
      }
      return pages;
    },
  },
]));
