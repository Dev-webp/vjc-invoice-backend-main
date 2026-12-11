const express = require('express');
const router = express.Router();
const ctrl = require('../controllers/discount.controller');
const { verifyToken, chairmanOnly } = require('../middlewares/auth.middleware');

// Consultants request; everyone signed in can see their own; only chairmen decide.
router.post('/',                verifyToken, ctrl.create);
router.get('/',                 verifyToken, ctrl.list);
router.get('/:id',              verifyToken, ctrl.details);
router.get('/email-action/:token', ctrl.emailActionDetails);
router.post('/email-action/:token', ctrl.emailAction);
router.post('/resend-missing-emails', verifyToken, chairmanOnly, ctrl.resendMissingApprovalLinks);
router.post('/:id/approve',     verifyToken, chairmanOnly, ctrl.approve);
router.post('/:id/reject',      verifyToken, chairmanOnly, ctrl.reject);
router.post('/:id/create-invoice', verifyToken, chairmanOnly, ctrl.createInvoice);
// Marks expired approvals and retries failed emails. Run on a schedule.
router.post('/maintenance/run', verifyToken, chairmanOnly, ctrl.maintenance);

module.exports = router;
