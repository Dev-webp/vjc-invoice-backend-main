const pool = require('../config/db');
const crypto = require('crypto');

// Numbers come from a database sequence, so concurrent requests never get the same number.
const generateInvoiceNumber = async () => {
  const r = await pool.query("SELECT nextval('invoice_number_seq') AS n");
  return 'INV' + String(Number(r.rows[0].n)).padStart(3, '0');
};

const generateToken = () => crypto.randomBytes(32).toString('hex');

module.exports = { generateInvoiceNumber, generateToken };