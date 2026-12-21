// Office branches that can appear on an agreement. To add a branch later, add one entry here.
// jurisdiction_city is the city named in the "All disputes will be in the jurisdictions of ..." clause.
// It is kept as Hyderabad for every branch until the lawyer says otherwise.
const BRANCHES = {
  HYD: {
    key: 'HYD',
    label: 'Hyderabad',
    city: 'Hyderabad',
    company_line: 'M/s VJC Immigration and Visa Consultants Pvt. Ltd. (VJC Overseas)',
    address_lines: [
      'Office located at #62/A, Ground Floor,',
      'Sundari Reddy Bhavan, Vengal Rao Nagar,',
      'S.R Nagar, Hyderabad - 500038, Telangana, India.',
    ],
    jurisdiction_city: 'Hyderabad',
  },
  BLR: {
    key: 'BLR',
    label: 'Bengaluru',
    city: 'Bengaluru',
    company_line: 'M/s VJC Immigration and Visa Consultants Pvt. Ltd. (VJC Overseas)',
    address_lines: [
      'Office located at Raheja Arcade, 16 & 17, 5th Block,',
      'Opp. Nexus Mall, Koramangala,',
      'Bengaluru, Karnataka - 560095, India.',
    ],
    jurisdiction_city: 'Hyderabad',
  },
};
const DEFAULT_BRANCH = 'HYD';

// Turn whatever the lead has in its branch field into a branch key.
const branchKeyFrom = (value) => {
  const s = String(value || '').trim().toLowerCase();
  if (BRANCHES[String(value || '').toUpperCase()]) return String(value).toUpperCase();
  if (/hyd/.test(s)) return 'HYD';
  if (/bang|beng|blr|koramangala/.test(s)) return 'BLR';
  return DEFAULT_BRANCH;
};
const getBranch = (key) => BRANCHES[key] || BRANCHES[DEFAULT_BRANCH];
const listBranches = () => Object.values(BRANCHES).map(({ key, label }) => ({ key, label }));

module.exports = { BRANCHES, DEFAULT_BRANCH, branchKeyFrom, getBranch, listBranches };
