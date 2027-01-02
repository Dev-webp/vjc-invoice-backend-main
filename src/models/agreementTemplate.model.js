const pool = require('../config/db');

const ensureAgreementTemplateContent = async () => {
  await pool.query('ALTER TABLE agreement_templates ADD COLUMN IF NOT EXISTS source_content JSONB');
};

module.exports = { ensureAgreementTemplateContent };
