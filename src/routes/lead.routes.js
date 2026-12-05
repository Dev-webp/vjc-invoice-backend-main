const express = require('express');
const router = express.Router();
const leadController = require('../controllers/lead.controller');
const { verifyToken } = require('../middlewares/auth.middleware');
let followupController = null; // NEW
try { followupController = require('../controllers/followup.controller'); } catch (e) { console.error('Followups disabled:', e.message); } // NEW
let teamMonitorController = null; // NEW
try { teamMonitorController = require('../controllers/teamMonitor.controller'); } catch (e) { console.error('Team monitor disabled:', e.message); } // NEW

// CSV Export - must be before /:id routes
router.get('/export/csv', verifyToken, leadController.exportCSV);

// Test routes - no auth
router.get('/no-auth-test', (req, res) => res.json({ success: true, message: 'No auth test works' }));

router.get('/facebook/webhook',  leadController.verifyWebhook);
router.post('/facebook/webhook', leadController.receiveWebhookLead);
router.get('/calendar', verifyToken, leadController.getFollowupCalendar);
router.put('/followups/:id/done', verifyToken, leadController.completeFollowup);
router.get('/:id/followups', verifyToken, leadController.getFollowups);
router.post('/:id/followups', verifyToken, leadController.createFollowup);

router.get('/',              verifyToken, leadController.getAll);
if (teamMonitorController) {
  router.get('/team-monitor', verifyToken, teamMonitorController.getTeamMonitor);
  router.get('/team-monitor/:agentId/red-flags', verifyToken, teamMonitorController.getAgentRedFlags);
}

if (followupController) { // NEW (must stay above '/:id')
  router.get('/calendar', verifyToken, followupController.getCalendar);
  router.get('/:id/followups', verifyToken, followupController.getFollowups);
  router.post('/:id/followups', verifyToken, followupController.addFollowup);
  router.put('/followups/:noteId/done', verifyToken, followupController.markDone);
}
router.get('/followup-activity',        verifyToken, leadController.getFollowupActivity);
router.get('/pending-assignment',       verifyToken, leadController.getPendingAssignments);
router.get('/check-duplicate',          verifyToken, leadController.checkDuplicate);
router.get('/assignments/today',        verifyToken, leadController.getAllAssignmentsToday);
router.get('/assignments/new',          verifyToken, leadController.getNewAssignments);
router.get('/reminders/due',            verifyToken, leadController.getDueReminders);
router.post('/',             verifyToken, leadController.create);
router.post('/assign',       verifyToken, leadController.assign);

router.get('/:id', verifyToken, leadController.getById);
router.put('/:id/status',    verifyToken, leadController.updateStatus);
router.put('/:id/details',   verifyToken, leadController.updateLeadDetails);
router.put('/:id/classify',             verifyToken, leadController.classifyPendingLead);
router.get('/:id/notes',            verifyToken, leadController.getNotes);
router.post('/:id/notes',           verifyToken, leadController.addNote);
router.get('/:id/profile-history',  verifyToken, leadController.getProfileHistory);
router.put('/reminders/:noteId/dismiss', verifyToken, leadController.dismissReminder);
router.put('/assignments/:historyId/notified',  verifyToken, leadController.markAssignmentNotified);
router.put('/:id/reopen',               verifyToken, leadController.reopenLead);   // NEW
module.exports = router;