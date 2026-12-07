const express = require('express');
const router = express.Router();
const invoiceController = require('../controllers/invoice.controller');
const paymentControls = require('../controllers/paymentControls.controller');

const { verifyToken, chairmanOnly } = require('../middlewares/auth.middleware');  // CHANGED: added chairmanOnly

router.get('/pending', verifyToken, chairmanOnly, invoiceController.getPending);       // NEW
router.get('/rejected', verifyToken, invoiceController.getRejected);                   // NEW
router.put('/:id/approve', verifyToken, chairmanOnly, invoiceController.approveById);  // NEW
router.put('/:id/reject',  verifyToken, chairmanOnly, invoiceController.rejectById);   // NEW

router.get('/',    verifyToken, invoiceController.getAll);
router.get('/:id/ledger', verifyToken, paymentControls.ledger);                 // Step 6
router.post('/:id/adjustments', verifyToken, chairmanOnly, paymentControls.addAdjustment); // Step 6: credit/debit notes           // ← ADD

// CSV Export Routes - must be before /:id routes
router.get('/export/csv', verifyToken, invoiceController.exportCSV);

router.get('/:id/download-pdf', verifyToken, invoiceController.downloadPdf);
router.get('/:id/download-agreement-pdf', verifyToken, invoiceController.downloadAgreementPdf);   // NEW
router.get('/:id/view-pdf', verifyToken, invoiceController.viewPdfById);   // NEW
router.post('/:id/send-to-ops', verifyToken, invoiceController.sendToOps);   // NEW
router.post('/',   verifyToken, invoiceController.create);           // ← ADD
router.get('/approve/:token', invoiceController.approve);            // no auth — email link
router.get('/reject/:token',  invoiceController.reject);             // no auth — email link
router.get('/preview-pdf/:token', invoiceController.previewPdf);     // NEW — no auth, email link, view before approve
router.get('/agreement-pdf-by-token/:token', invoiceController.agreementPdfByToken); // NEW — no auth, Ops Portal link
router.get('/agreement-sign/:token',  invoiceController.agreementSignPage);
router.post('/agreement-sign/:token', invoiceController.agreementSignSubmit);
router.get('/:id/agreement-link', verifyToken, invoiceController.getAgreementLink);

module.exports = router;