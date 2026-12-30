const svc = require('../services/agreementDoc.service');

const wrap = (fn) => async (req, res) => {
  try { await fn(req, res); }
  catch (e) {
    if (e instanceof svc.AgreementError) return res.status(e.status).json({ success: false, message: e.message, problems: e.problems });
    if (e.code === '23000') return res.status(409).json({ success: false, message: e.message });
    console.error('agreement error:', e);
    res.status(500).json({ success: false, message: 'Something went wrong with the agreement' });
  }
};
const uid = (req) => req.user?.id || req.user?.userId || null;
const ok = (res, data) => res.json({ success: true, ...data });
const sendFile = (res, buffer, name, mime) => {
  res.setHeader('Content-Type', mime);
  res.setHeader('Content-Disposition', `attachment; filename="${String(name).replace(/[^\w.\-]/g, '_')}"`);
  res.setHeader('Cache-Control', 'private, no-store');
  res.send(buffer);
};

// Public client signing endpoints — the sign_token is the only credential (no login).
const publicWrap = (fn) => async (req, res) => {
  try { await fn(req, res); }
  catch (e) {
    const msg = e instanceof svc.AgreementError ? e.message : 'Something went wrong';
    res.status(e instanceof svc.AgreementError ? e.status : 500).send(`<!doctype html><html><body style="font-family:Arial;text-align:center;padding:50px"><h2>Unable to open this agreement</h2><p>${String(msg).replace(/[<>&]/g, '')}</p></body></html>`);
  }
};

module.exports = {
  publicPage: publicWrap(async (req, res) => res.type('html').set('Cache-Control', 'no-store').send(await svc.signPageHtml(req.params.token))),
  publicPdf: publicWrap(async (req, res) => {
    const f = await svc.publicPdf(req.params.token);
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="${f.name}"`, 'Cache-Control': 'no-store' });
    res.send(f.buffer);
  }),
  publicScan: publicWrap(async (req, res) => {
    const f = await svc.publicScan(req.params.token);
    res.set({ 'Content-Type': f.mime, 'Content-Disposition': `inline; filename="${String(f.name).replace(/[^\w.\-]/g, '_')}"`, 'Cache-Control': 'no-store' });
    res.send(f.buffer);
  }),
  publicSignedFile: publicWrap(async (req, res) => {
    const f = await svc.publicSignedFile(req.params.token);
    res.set({ 'Content-Type': f.mime, 'Content-Disposition': `attachment; filename="${String(f.name).replace(/[^\w.\-]/g, '_')}"`, 'Cache-Control': 'no-store' });
    res.send(f.buffer);
  }),
  clientSign: wrap(async (req, res) => ok(res, await svc.clientSign({ token: req.params.token, signedPdf: req.body?.signed_pdf, signerName: req.body?.signer_name, signature: req.body?.signature }))),
  clientUpload: wrap(async (req, res) => ok(res, await svc.clientUpload({ token: req.params.token, file: req.file }))),
  services: wrap(async (req, res) => {
    if (req.query.invoice_id) {
      return ok(res, await svc.invoiceServiceOptions(Number(req.query.invoice_id)));
    }
    return ok(res, { services: await svc.listServices() });
  }),
  prefill: wrap(async (req, res) => ok(res, await svc.prefill(
    Number(req.query.invoice_id),
    String(req.query.service_key || ''),
    req.query.applicant_index === undefined ? null : Number(req.query.applicant_index),
    req.query.service_line_key === undefined ? null : String(req.query.service_line_key),
    req.query.list_only === 'true',
    req.query.allow_unmapped_template === 'true',
  ))),
  create: wrap(async (req, res) => ok(res, await svc.createDraft({
    invoiceId: Number(req.body.invoice_id),
    serviceKey: String(req.body.service_key || ''),
    applicantIndex: Number(req.body.applicant_index ?? 0),
    serviceLineKey: String(req.body.service_line_key || 'primary'),
    allowUnmappedTemplate: req.body.allow_unmapped_template === true,
    edits: req.body.fields || {},
    userId: uid(req),
  }))),
  get: wrap(async (req, res) => ok(res, await svc.view(Number(req.params.id)))),
  update: wrap(async (req, res) => ok(res, await svc.updateDraft({ id: Number(req.params.id), edits: req.body.fields || {}, userId: uid(req) }))),
  preview: wrap(async (req, res) => sendFile(res, await svc.previewPdf(Number(req.params.id)), 'preview.pdf', 'application/pdf')),
  generate: wrap(async (req, res) => ok(res, await svc.generate({ id: Number(req.params.id), userId: uid(req) }))),
  pdf: wrap(async (req, res) => { const f = await svc.downloadPdf({ id: Number(req.params.id), userId: uid(req) }); sendFile(res, f.buffer, f.name, 'application/pdf'); }),
  upload: wrap(async (req, res) => ok(res, await svc.uploadSigned({ id: Number(req.params.id), method: req.body.method, file: req.file, userId: uid(req) }))),
  scan: wrap(async (req, res) => ok(res, await svc.uploadScan({ id: Number(req.params.id), file: req.file, userId: uid(req) }))),
  signedFile: wrap(async (req, res) => { const f = await svc.downloadSigned({ id: Number(req.params.id), userId: uid(req) }); sendFile(res, f.buffer, f.name, f.mime); }),
  cancel: wrap(async (req, res) => ok(res, await svc.cancel({ id: Number(req.params.id), reason: req.body.reason, role: req.user?.role, userId: uid(req) }))),
  recreate: wrap(async (req, res) => ok(res, await svc.recreateFromCancelled({ id: Number(req.params.id), userId: uid(req) }))),
  eligible: wrap(async (req, res) => ok(res, await svc.eligible(Number(req.query.lead_id)))),
  list: wrap(async (req, res) => ok(res, { agreements: await svc.listFor({ leadId: Number(req.query.lead_id) || null, customerId: Number(req.query.customer_id) || null, invoiceId: Number(req.query.invoice_id) || null }) })),
  history: wrap(async (req, res) => ok(res, { events: await svc.history(Number(req.params.id)) })),
  signedCheck: wrap(async (req, res) => ok(res, await svc.signedCheck({ customerId: Number(req.query.customer_id), serviceKey: String(req.query.service_key || '') }))),
  calibration: wrap(async (req, res) => sendFile(res, await svc.calibrationPdf(req.params.key), 'calibration.pdf', 'application/pdf')),
  updateDefaults: wrap(async (req, res) => ok(res, { defaults: await svc.updateDefaults({ serviceKey: req.params.key, defaults: req.body || {}, userId: uid(req) }) })),
};
