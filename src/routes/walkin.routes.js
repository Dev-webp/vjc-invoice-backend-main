const express = require('express');
const router = express.Router();
const { verifyToken } = require('../middlewares/auth.middleware');
const controller = require('../controllers/walkin.controller');

router.use(verifyToken);
router.get('/consultants', controller.getConsultants);
router.get('/lookup', controller.lookupCustomer);
router.get('/visits', controller.listVisits);
router.get('/visits/:id', controller.getVisitDetails);
router.post('/visits/:id/assign', controller.assignVisit);
router.get('/assignments/new', controller.getNewAssignments);
router.put('/assignments/:id/notified', controller.markAssignmentNotified);
router.post('/visits', controller.registerVisit);
router.post('/visits/:id/action', controller.updateVisit);

module.exports = router;
