const express = require('express');
const cors = require('cors');
const path = require('path');
require('dotenv').config();

const routes = require('./routes/index');
const authRoutes = require('./routes/auth');
const pool = require('./config/db');
const leadController = require('./controllers/lead.controller');
const { verifyToken } = require('./middlewares/auth.middleware');

const { createPaymentTable } = require('./models/payment.model');
const { createRecurringInvoiceTable } = require('./models/recurringInvoice.model');
const { createExpenseTable } = require('./models/expense.model');
const { ensureAgreementSignColumns } = require('./models/agreementSign.model');
const { ensureAgreementTemplateContent } = require('./models/agreementTemplate.model');
const { ensureTables } = require('./models/department.model');
const app = express();

app.use(cors());
app.use(express.json({ limit: '25mb' }));

app.get('/api/csv/leads', verifyToken, leadController.exportCSV);

// Serve static files
app.use('/public', express.static(path.join(__dirname, '..', 'public')));

app.use('/api', routes);
app.use('/api/auth', authRoutes(pool)); // ← pass pool here ✅

app.get('/', (req, res) => {
  res.json({ message: 'VJC Invoice API Running!' });
});

// Auto-create tables
Promise.all([
  createPaymentTable(),
  createRecurringInvoiceTable(),
  createExpenseTable(),
  ensureAgreementSignColumns(), // NEW
  ensureAgreementTemplateContent(),
  ensureTables(), // NEW - ensures department tables and is_online column
])
  .then(() => console.log('✅ All tables ready'))
  .catch((err) => console.error('❌ Table error:', err));

module.exports = app;