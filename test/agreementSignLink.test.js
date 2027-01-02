const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const Module = require('node:module');
const vm = require('node:vm');

process.env.AGREEMENT_OTP_SECRET = 'test-only-agreement-otp-secret';

const dbPath = require.resolve('../src/config/db');
const dbStub = new Module(dbPath, module);
dbStub.filename = dbPath;
dbStub.loaded = true;
dbStub.exports = { query: async () => ({ rows: [] }), connect: async () => { throw new Error('Unexpected database connection'); } };
require.cache[dbPath] = dbStub;

const agreementRepository = require('../src/repositories/agreement.repository');
const emailService = require('../src/services/email.service');
const agreementService = require('../src/services/agreementDoc.service');
const agreementDocController = require('../src/controllers/agreementDoc.controller');
const { signPage } = require('../src/agreements/signPage');

test('customer signing controls have accessible labels', () => {
  const html = signPage({
    token: 'test-token',
    agreementNo: 'VJC-AGR-2026-00012',
    serviceName: 'Visa Service Agreement',
    clientName: 'Test Client',
    status: 'Generated',
    hasScan: true,
    zones: [],
  });

  assert.match(html, /<label for="otpCode"/);
  assert.match(html, /<label for="signerName"/);
  assert.match(html, /role="group" aria-labelledby="signatureLabel"/);
  assert.match(html, /<label for="typeName"/);
  assert.match(html, /<label for="signedFile"/);
});

test('OTP cooldown keeps the code field available for a recently sent code', async () => {
  const html = signPage({
    token: 'test-token',
    agreementNo: 'VJC-AGR-2026-00012',
    serviceName: 'Visa Service Agreement',
    clientName: 'Test Client',
    status: 'Generated',
    hasScan: true,
    zones: [],
  });
  const requestOtp = html.match(/async function requestOtp\(\)\s*\{[\s\S]*?(?=\n\s*async function verifyOtp\()/)?.[0];
  assert.ok(requestOtp, 'requestOtp handler should be present');

  const button = { disabled: false };
  const otpEntry = { style: { display: 'none' } };
  const otpCode = { focusCalled: false, focus() { this.focusCalled = true; } };
  let statusMessage = '';
  const context = {
    BASE: '/public/test-token',
    fetch: async () => ({
      ok: false,
      status: 429,
      json: async () => ({ success: false, message: 'Please wait before requesting another verification code' }),
    }),
    document: {
      getElementById(id) {
        return {
          sendOtpBtn: button,
          otpEntry,
          otpCode,
        }[id];
      },
    },
    otpMsg(message) { statusMessage = message; },
  };

  await vm.runInNewContext(`${requestOtp}\nrequestOtp()`, context);

  assert.equal(otpEntry.style.display, 'block');
  assert.equal(otpCode.focusCalled, true);
  assert.match(statusMessage, /enter the latest one below/i);
  assert.equal(button.disabled, false);
});

test('OTP input normalizes pasted formatting and clears stale validation text', () => {
  const html = signPage({
    token: 'test-token',
    agreementNo: 'VJC-AGR-2026-00012',
    serviceName: 'Visa Service Agreement',
    clientName: 'Test Client',
    status: 'Generated',
    hasScan: true,
    zones: [],
  });
  const handleOtpInput = html.match(/function handleOtpInput\(input\)\s*\{[\s\S]*?(?=\n\s*async function requestOtp\()/)?.[0];
  assert.ok(handleOtpInput, 'handleOtpInput handler should be present');

  const input = { value: '123 456' };
  const message = { textContent: 'Enter exactly six digits using numbers only.', style: { display: 'block' } };
  const context = {
    input,
    document: { getElementById: (id) => id === 'otpMsg' ? message : null },
  };

  vm.runInNewContext(`${handleOtpInput}\nhandleOtpInput(input)`, context);

  assert.equal(input.value, '123456');
  assert.equal(message.textContent, '');
  assert.equal(message.style.display, 'none');
});

test('a six-digit verification code reaches the server instead of failing local validation', async () => {
  const html = signPage({
    token: 'test-token',
    agreementNo: 'VJC-AGR-2026-00012',
    serviceName: 'Visa Service Agreement',
    clientName: 'Test Client',
    status: 'Generated',
    hasScan: true,
    zones: [],
  });
  const verifyOtp = html.match(/async function verifyOtp\(\)\s*\{[\s\S]*?(?=\n\s*async function downloadAgreement\()/)?.[0];
  assert.ok(verifyOtp, 'verifyOtp handler should be present');

  const otpCode = { value: '236034' };
  const verifyButton = { disabled: false };
  let requestUrl = '';
  let requestBody;
  let statusMessage = '';
  const context = {
    BASE: '/public/test-token',
    document: {
      getElementById(id) {
        return {
          otpCode,
          verifyOtpBtn: verifyButton,
        }[id];
      },
    },
    fetch: async (url, options) => {
      requestUrl = url;
      requestBody = JSON.parse(options.body);
      return {
        ok: false,
        json: async () => ({ success: false, message: 'Test server rejection' }),
      };
    },
    otpMsg(message) { statusMessage = message; },
  };

  await vm.runInNewContext(`${verifyOtp}\nverifyOtp()`, context);

  assert.equal(requestUrl, '/public/test-token/otp/verify');
  assert.deepEqual(requestBody, { otp: '236034' });
  assert.equal(statusMessage, 'Test server rejection');
  assert.equal(verifyButton.disabled, false);
});

test('OTP controller logs verification errors without exposing the code or signing token', async () => {
  const originalVerify = agreementService.verifySigningOtp;
  const originalConsoleError = console.error;
  const logged = [];
  const response = {
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
  agreementService.verifySigningOtp = async () => {
    throw new agreementService.AgreementError('The verification code is incorrect', 400);
  };
  console.error = (...args) => logged.push(args.join(' '));

  try {
    await agreementDocController.verifyOtp({
      params: { token: 'test-signing-token' },
      body: { otp: '123456' },
      ip: '127.0.0.1',
    }, response);
  } finally {
    agreementService.verifySigningOtp = originalVerify;
    console.error = originalConsoleError;
  }

  assert.equal(response.statusCode, 400);
  assert.equal(response.body.message, 'The verification code is incorrect');
  assert.match(logged.join('\n'), /Verification failed \(HTTP 400\): The verification code is incorrect/);
  assert.doesNotMatch(logged.join('\n'), /test-signing-token|123456/);
});

test('customer must verify the registered email before viewing or signing; signed copies remain available to the Ops workflow', async () => {
  const originalRepo = {};
  const repoMethods = [
    'getByToken', 'getSigningRecipient', 'createSigningOtp', 'getActiveSigningOtp',
    'saveSigningOtpSession', 'recordSigningOtpAttempt', 'getValidSigningSession',
    'getScanByToken', 'getPdfByToken', 'getCustomer', 'markVerifiedSigned',
    'getSignedFile', 'addEvent',
  ];
  repoMethods.forEach((name) => { originalRepo[name] = agreementRepository[name]; });
  const originalSendOtp = emailService.sendAgreementOtp;
  const originalSendSigned = emailService.sendSignedAgreementCopy;

  const token = 'test-token';
  const originalPdf = Buffer.from('%PDF-1.4 original agreement');
  const originalHash = crypto.createHash('sha256').update(originalPdf).digest('hex');
  let signedFile = null;
  let currentChallenge = null;
  let challengeId = 0;
  let emailedOtp = '';
  let signedCopyEmailed = false;
  const agreement = () => ({
    id: 12,
    status: signedFile ? 'Signed' : 'Generated',
    agreement_no: 'VJC-AGR-2026-00012',
    customer_id: 4,
    pdf_sha256: originalHash,
    template_version: 'v1',
    fields: {},
  });

  Object.assign(agreementRepository, {
    getByToken: async () => agreement(),
    getSigningRecipient: async () => ({
      customer_name: 'Test Client',
      customer_email: 'client@example.com',
    }),
    createSigningOtp: async ({ email, otpHash }) => {
      currentChallenge = { id: ++challengeId, customer_email: email, otp_hash: otpHash, attempt_count: 0, sessionHash: null, used: false };
      return { id: currentChallenge.id, expires_at: new Date(Date.now() + 600000) };
    },
    getActiveSigningOtp: async () => currentChallenge && !currentChallenge.used ? currentChallenge : null,
    saveSigningOtpSession: async ({ id, otpHash, sessionHash }) => {
      if (!currentChallenge || currentChallenge.id !== id || currentChallenge.otp_hash !== otpHash) return null;
      currentChallenge.sessionHash = sessionHash;
      return { id };
    },
    recordSigningOtpAttempt: async () => ({ attempt_count: ++currentChallenge.attempt_count }),
    getValidSigningSession: async (id, sessionHash) =>
      id === 12 && currentChallenge?.sessionHash === sessionHash && !currentChallenge.used
        ? { customer_email: currentChallenge.customer_email }
        : null,
    getScanByToken: async () => null,
    getPdfByToken: async () => ({ id: 12, agreement_no: agreement().agreement_no, status: agreement().status, pdf_data: originalPdf }),
    getCustomer: async () => ({ name: 'Test Client', email: 'client@example.com' }),
    markVerifiedSigned: async ({ pdf, sessionHash }) => {
      if (currentChallenge?.sessionHash !== sessionHash || currentChallenge.used) return null;
      currentChallenge.used = true;
      signedFile = {
        signed_file_data: pdf,
        signed_file_name: 'VJC-AGR-2026-00012-signed.pdf',
        signed_file_mime: 'application/pdf',
      };
      return { id: 12 };
    },
    getSignedFile: async () => signedFile,
    addEvent: async () => {},
  });
  emailService.sendAgreementOtp = async ({ otp }) => { emailedOtp = otp; };
  emailService.sendSignedAgreementCopy = async () => { signedCopyEmailed = true; };

  try {
    await assert.rejects(agreementService.publicScan(token), (error) => error.status === 401);
    await assert.rejects(agreementService.publicSignedFile(token), (error) => error.status === 404);

    await agreementService.requestSigningOtp({ token, ip: '127.0.0.1' });
    const verified = await agreementService.verifySigningOtp({ token, otp: emailedOtp, ip: '127.0.0.1' });
    const scan = await agreementService.publicScan(token, verified.session_token);
    assert.equal(scan.buffer, originalPdf);

    await assert.rejects(agreementService.clientSign({
      token,
      signedPdf: `data:application/pdf;base64,${Buffer.from('%PDF-1.4 signed agreement').toString('base64')}`,
      signerName: 'Test Client',
      otpSession: verified.session_token,
      consent: false,
      consentText: 'I have reviewed this agreement and consent to sign it electronically.',
      ip: '127.0.0.1',
    }), (error) => error.status === 400);

    const result = await agreementService.clientSign({
      token,
      signedPdf: `data:application/pdf;base64,${Buffer.from('%PDF-1.4 signed agreement').toString('base64')}`,
      signerName: 'Test Client',
      otpSession: verified.session_token,
      consent: true,
      consentText: 'I have reviewed this agreement and consent to sign it electronically.',
      ip: '127.0.0.1',
    });
    assert.equal(result.status, 'Signed');
    assert.equal(signedCopyEmailed, true);
    const signedCopy = await agreementService.publicSignedFile(token);
    assert.equal(signedCopy.name, 'VJC-AGR-2026-00012-signed.pdf');
    assert.equal(signedCopy.mime, 'application/pdf');
  } finally {
    repoMethods.forEach((name) => { agreementRepository[name] = originalRepo[name]; });
    emailService.sendAgreementOtp = originalSendOtp;
    emailService.sendSignedAgreementCopy = originalSendSigned;
  }
});
