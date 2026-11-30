// NEW FILE (v8) — mounted at /api/recycle (the 2 lines in routes/index.js are already there)
const express = require('express');
const router = express.Router();
const { verifyToken } = require('../middlewares/auth.middleware');
const c = require('../controllers/recycle.controller');

router.get('/run', c.run);                                    // cron (secret protected, no login)
router.get('/me', verifyToken, c.me);
router.get('/queue', verifyToken, c.queue);
router.get('/suppressed', verifyToken, c.suppressed);
router.get('/analytics', verifyToken, c.analytics);
router.get('/health', verifyToken, c.health);
router.get('/uat', verifyToken, c.uat);
router.get('/control', verifyToken, c.control);
router.get('/control/:card', verifyToken, c.controlList);
router.get('/reports', verifyToken, c.report);
router.get('/reports/export', verifyToken, c.reportExport);
router.get('/my-leads', verifyToken, c.myLeads);
router.get('/dead-submissions', verifyToken, c.deadSubmissions);
router.get('/contact-allowed', verifyToken, c.contactAllowed);
router.get('/notifications', verifyToken, c.notifications);
router.post('/notifications/read', verifyToken, c.readNotifications);
router.get('/rules', verifyToken, c.getRules);
router.put('/rules', verifyToken, c.saveRule);
router.post('/rules/reset', verifyToken, c.resetRule);
router.put('/settings/business-hours', verifyToken, c.saveBusinessHours);
router.put('/eligibility', verifyToken, c.saveEligibility);
router.put('/managers', verifyToken, c.saveManager);
router.get('/lead/:id/lifecycle', verifyToken, c.lifecycle);
router.get('/:id/attempts', verifyToken, c.attempts);
router.get('/:id/brief', verifyToken, c.brief);
router.get('/:id/dead-preview', verifyToken, c.deadPreview);
router.post('/:id/mark-dead', verifyToken, c.markDead);
router.get('/:id/timeline', verifyToken, c.timeline);
router.get('/:id/timeline/export', verifyToken, c.timelineExport);
router.get('/:id/events', verifyToken, c.leadEvents);
router.post('/:id/events/correct', verifyToken, c.correctEvent);
router.post('/:id/attempt', verifyToken, c.logAttempt);
router.put('/:id/hold', verifyToken, c.setHold);
router.put('/:id/dead-reason', verifyToken, c.deadReason);
router.put('/:id/department', verifyToken, c.setDepartment);
router.put('/:id/suppress', verifyToken, c.suppress);
router.put('/:id/release', verifyToken, c.release);
router.post('/:id/recycle', verifyToken, c.recycleNow);

module.exports = router;