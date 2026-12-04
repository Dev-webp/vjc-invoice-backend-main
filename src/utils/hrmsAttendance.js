const axios = require('axios');

// Fetches employees currently checked in via HRMS (not checked out).
// Returns an array of employee objects, or null when HRMS is unreachable /
// not configured — callers should treat null as "unknown, fall back".
let cache = { at: 0, employees: null };
const CACHE_TTL_MS = 60 * 1000;

async function checkedInHrmsEmployees() {
  if (cache.employees && Date.now() - cache.at < CACHE_TTL_MS) return cache.employees;
  const baseUrl = process.env.HRMS_API_URL;
  const secret = process.env.UNIFIED_INTEGRATION_SECRET;
  if (!baseUrl || !secret) return null;
  try {
    const response = await axios.get(`${baseUrl.replace(/\/$/, '')}/api/integration/walk-in/checked-in`, {
      headers: { 'x-unified-integration-key': secret }, timeout: 10000,
    });
    const employees = response.data?.employees || [];
    cache = { at: Date.now(), employees };
    return employees;
  } catch (error) {
    console.error('HRMS checked-in lookup failed:', error.message);
    return null;
  }
}

// Set of lowercase emails currently checked in, or null when unknown.
async function getCheckedInHrmsEmails() {
  const employees = await checkedInHrmsEmployees();
  if (!employees) return null;
  return new Set(employees.map((e) => String(e.email || '').toLowerCase()).filter(Boolean));
}

module.exports = { checkedInHrmsEmployees, getCheckedInHrmsEmails };
