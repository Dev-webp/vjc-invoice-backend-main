const test = require('node:test');
const assert = require('node:assert');
const Module = require('node:module');

const dbPath = require.resolve('../src/config/db');
const dbStub = new Module(dbPath, module);
dbStub.filename = dbPath;
dbStub.loaded = true;
dbStub.exports = { query: async () => ({ rows: [] }), connect: async () => { throw new Error('Unexpected database connection'); } };
require.cache[dbPath] = dbStub;

const agreementRepository = require('../src/repositories/agreement.repository');
const agreementService = require('../src/services/agreementDoc.service');

test('token signing accepts the generated agreement PDF without an uploaded scan', async () => {
  const original = {
    getByToken: agreementRepository.getByToken,
    getScanByToken: agreementRepository.getScanByToken,
    getPdfByToken: agreementRepository.getPdfByToken,
    getSignedFile: agreementRepository.getSignedFile,
    markESigned: agreementRepository.markESigned,
    addEvent: agreementRepository.addEvent,
    markCustomerAgreementSigned: agreementRepository.markCustomerAgreementSigned,
  };
  let signed = false;
  Object.assign(agreementRepository, {
    getByToken: async () => ({ id: 12, status: signed ? 'Signed' : 'Generated', agreement_no: 'VJC-AGR-2026-00012', customer_id: 4 }),
    getScanByToken: async () => ({ id: 12, status: 'Generated', scan_data: null }),
    getPdfByToken: async () => ({ id: 12, status: 'Generated', pdf_data: Buffer.from('%PDF-1.4') }),
    getSignedFile: async () => ({ id: 12, status: 'Signed', signed_file_data: Buffer.from('%PDF-1.4 signed'), signed_file_name: 'signed.pdf', signed_file_mime: 'application/pdf' }),
    markESigned: async () => { signed = true; return { id: 12 }; },
    addEvent: async () => {},
    markCustomerAgreementSigned: async () => {},
  });
  try {
    const document = await agreementService.publicScan('test-token');
    assert.equal(document.mime, 'application/pdf');
    assert.equal(document.buffer.slice(0, 4).toString(), '%PDF');
    const result = await agreementService.clientSign({
      token: 'test-token',
      signedPdf: `data:application/pdf;base64,${Buffer.from('%PDF-1.4 signed').toString('base64')}`,
      signerName: 'Test Client',
    });
    assert.deepEqual(result, { agreement_no: 'VJC-AGR-2026-00012', status: 'Signed' });
    const shared = await agreementService.publicSignedFile('test-token');
    assert.equal(shared.name, 'signed.pdf');
    assert.equal(shared.mime, 'application/pdf');
    assert.equal(shared.buffer.toString(), '%PDF-1.4 signed');
  } finally {
    Object.assign(agreementRepository, original);
  }
});
