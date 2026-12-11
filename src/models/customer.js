const pool = require('../config/db');

// Auto-generate customer ID like CUS001, CUS002...
const generateCustomerId = async () => {
  const result = await pool.query(
    `SELECT COALESCE(MAX(SUBSTRING(customer_id FROM '^CUS([0-9]+)$')::BIGINT), 0) + 1 AS next_number
     FROM customers
     WHERE customer_id ~ '^CUS[0-9]+$'`
  );
  return `CUS${String(result.rows[0].next_number).padStart(3, '0')}`;
};
module.exports = { generateCustomerId };