const XLSX = require('xlsx');
const path = require('path');

const inr = (n) => n.toLocaleString('en-IN');
const row = (service, country, base) => [service, country, inr(base), inr(Math.round(base * 0.18)), inr(Math.round(base * 1.18))];

const sections = [
  {
    heading: 'VISIT VISA SERVICES',
    rows: [
      row('AUSTRALIA Visit Visa', 'Australia', 20000),
      row('Canada Super Visa', 'Canada', 25000),
      row('Canada TRV (Visitor Visa)', 'Canada', 10000),
      row('Canada Visit Visa Reapplication', 'Canada', 10000),
      row('Ireland Visit Visa', 'Ireland', 18000),
      row('Japan Visit Visa', 'Japan', 7000),
      row('South Korea Visit Visa', 'South Korea', 13000),
      row('UK Visitor Visa', 'UK', 11017),
      row('USA B1/B2 Business & Tourist Visa', 'USA', 20339),
      row('USA B1/B2 Visa Renewal', 'USA', 10000),
    ],
  },
  {
    heading: 'TOURISM VISA SERVICES',
    rows: [
      row('Belgium Tourist Visa', 'Belgium', 12712),
      row('Canada Tourist Visa', 'Canada', 15000),
      row('China Tourist Visa', 'China', 5000),
      row('Colombia Tourist Visa', 'Colombia', 10000),
      row('Dubai Tourist Renewal', 'Dubai', 22881),
      row('Italy Tourist Visa', 'Italy', 25424),
      row('New Zealand Tourist Visa', 'New Zealand', 10000),
      row('Singapore Tourist Visa', 'Singapore', 5000),
      row('Schengen Tourist Visa', 'Europe', 6356),
      row('Schengen Tourist Visa (Portugal)', 'Portugal', 10000),
      row('Spain Tourist Visa', 'Spain', 10000),
    ],
  },
  {
    heading: 'STUDY VISA SERVICES',
    rows: [
      row('Germany Study Visa', 'Germany', 22500),
      row('Italy Study Visa', 'Italy', 15000),
      row('New Zealand Study Visa', 'New Zealand', 15000),
      row('USA F1 Student Visa & Slot', 'USA', 15000),
      row('USA F2 Visa & Slot Booking', 'USA', 15000),
      row('USA J1 Visa', 'USA', 10000),
      row('USA J2 Visa', 'USA', 6000),
      row('USA Student Visa (with admission)', 'USA', 25000),
      row('United States of America Student Visa', 'USA', 15000),
    ],
  },
  {
    heading: 'PR & IMMIGRATION SERVICES',
    rows: [
      row('Australia PR', 'Australia', 110000),
      row('Australia PR MARA Agent', 'Australia', 240000),
      row('Canada PR', 'Canada', 75000),
      row('Canada PR ICCRC Agent', 'Canada', 118000),
      row('South Africa Critical Skills Visa', 'South Africa', 40000),
    ],
  },
  {
    heading: 'JOB SEARCH SERVICES',
    rows: [
      row('Germany Opportunity Card', 'Germany', 75000),
      row('Germany Job Search Services', 'Germany', 42373),
      row('Any Country Job Search Services (3 months)', 'Any Country', 35000),
      row('New Zealand Job Search Service', 'New Zealand', 35000),
    ],
  },
  {
    heading: 'DEPENDENT / FAMILY VISA SERVICES',
    rows: [
      row('Germany Dependent Visa (Kids)', 'Germany', 35000),
      row('Germany Spouse Dependent Visa', 'Germany', 35000),
      row('USA L2 Dependent Visa', 'USA', 10169),
      row('Visa Process (UK Dependent)', 'UK', 30000),
    ],
  },
  {
    heading: 'BUSINESS VISA SERVICES',
    rows: [
      row('China Business Visa (1st Stage)', 'China', 4492),
      row('France Business Visa', 'France', 12000),
      row('Italy Business Visa', 'Italy', 10000),
      row('Schengen Visa Service', 'France', 16949),
      row('Serbia Business Visa', 'Serbia', 44000),
      row('Singapore Business Visa', 'Singapore', 6000),
      row('USA L1 Employment Visa', 'USA', 20000),
      row('Germany Visa Service', 'Germany', 84746),
    ],
  },
  {
    heading: 'EVALUATION & VERIFICATION SERVICES',
    rows: [
      row('Australia PR Evaluation', 'Australia', 1500),
      row('Canada PR Evaluation', 'Canada', 1500),
      row('Canada Technical Evaluation', 'Canada', 1271),
      row('Technical Evaluation (Canada & Australia)', 'Canada & Australia', 1695),
      row('Germany CSP Verification', 'Germany', 15000),
      row('Germany Opportunity Card Evaluation', 'Germany', 1500),
      row('Initial Evaluation Report (NZ PR)', 'New Zealand', 1695),
    ],
  },
  {
    heading: 'SLOT BOOKING SERVICES',
    rows: [
      row('USA B1/B2 Slot Booking', 'USA', 10000),
      row('USA H1B Slot Booking', 'USA', 15000),
      row('F1 ONLY SLOT BOOKING', 'USA', 10000),
      row('ONLY SLOT BOOKING B1', 'USA', 12000),
      row('ONLY SLOT BOOKING F2', 'USA', 10000),
      row('Latvia Slot Booking', 'Latvia', 20000),
    ],
  },
  {
    heading: 'OTHER SERVICES',
    rows: [
      row('Resume Marketing', 'All countries', 30000),
      row('AUSTRALIA (General)', 'Australia', 20000),
    ],
  },
];

const aoa = [['#', 'Service', 'Country', 'Price (INR)', 'GST @18% (INR)', 'Total incl. GST (INR)']];
let serial = 0;
for (const s of sections) {
  aoa.push([s.heading]);
  for (const r of s.rows) {
    serial += 1;
    aoa.push([serial, ...r]);
  }
  aoa.push([]);
}

const ws = XLSX.utils.aoa_to_sheet(aoa);
ws['!cols'] = [{ wch: 6 }, { wch: 55 }, { wch: 22 }, { wch: 16 }, { wch: 16 }, { wch: 24 }];
const wb = XLSX.utils.book_new();
XLSX.utils.book_append_sheet(wb, ws, 'Services');
const out = path.join('C:/Users/pc/Desktop/VJC_Services_Complete.xlsx');
XLSX.writeFile(wb, out);
console.log('written:', out, '| rows:', serial);
