const express = require('express');
const multer = require('multer');
const router = express.Router();
const c = require('../controllers/agreementDoc.controller');
const { verifyToken, chairmanOnly } = require('../middlewares/auth.middleware');

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024, files: 1 } });
const uploadOne = (req, res, next) => upload.single('file')(req, res, (err) => {
  if (!err) return next();
  res.status(400).json({ success: false, message: err.code === 'LIMIT_FILE_SIZE' ? 'The signed file is larger than 15 MB' : 'Upload failed' });
});

// Public customer signing — no login; email OTP is required before viewing/signing.
router.get('/public/:token', c.publicPage);
router.get('/public/:token/pdf', c.publicPdf);
router.get('/public/:token/scan', c.publicScan);
router.get('/public/:token/signed-file', c.publicSignedFile);
router.post('/public/:token/otp/request', c.requestOtp);
router.post('/public/:token/otp/verify', c.verifyOtp);
router.post('/public/:token/sign', c.clientSign);
router.post('/public/:token/upload', uploadOne, c.clientUpload);

router.use(verifyToken);
router.get('/services', c.services);
router.get('/templates/editor', chairmanOnly, c.editableTemplates);
router.put('/templates/:key/content', chairmanOnly, c.updateTemplateContent);
router.get('/prefill', c.prefill);
router.get('/eligible', c.eligible);
router.get('/', c.list);
router.get('/signed-check', c.signedCheck);
router.get('/services/:key/calibration', chairmanOnly, c.calibration);
router.put('/services/:key/defaults', chairmanOnly, c.updateDefaults);
router.post('/', c.create);
router.get('/:id', c.get);
router.put('/:id', c.update);
router.get('/:id/preview', c.preview);
router.post('/:id/generate', c.generate);
router.post('/:id/resend-signing-link', c.resendSigningLink);
router.post('/:id/resend-signed-copy', chairmanOnly, c.resendSignedCopy);
router.get('/:id/pdf', c.pdf);
router.post('/:id/scan', uploadOne, c.scan);
router.get('/:id/signed-file', c.signedFile);
router.post('/:id/signed-file', uploadOne, c.uploadSignedFile);
router.post('/:id/cancel', chairmanOnly, c.cancel);
router.post('/:id/recreate', c.recreate);
router.get('/:id/history', c.history);

module.exports = router;
