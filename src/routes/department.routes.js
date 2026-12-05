
const express = require('express');
const router = express.Router();

const departmentController = require('../controllers/department.controller');
const { verifyToken } = require('../middlewares/auth.middleware');

router.get('/', verifyToken, departmentController.getAll);

// Client Meeting Mode
router.get('/meeting-mode', verifyToken, departmentController.getMyMeetingMode);
router.put('/meeting-mode', verifyToken, departmentController.setMyMeetingMode);

// Department Staff
router.post('/:id/staff', verifyToken, departmentController.addStaff);
router.delete('/:id/staff/:staffId', verifyToken, departmentController.removeStaff);

// Allow either a logged-in user or the shared integration key (used by HRMS)
const allowIntegrationOrLogin = (req, res, next) => {
  const key = req.headers['x-unified-integration-key'];
  if (process.env.UNIFIED_INTEGRATION_SECRET && key === process.env.UNIFIED_INTEGRATION_SECRET) {
    return next();
  }
  return verifyToken(req, res, next);
};

// Staff Online / Offline
router.post('/staff/online', allowIntegrationOrLogin, departmentController.setOnline);
router.post('/staff/offline', allowIntegrationOrLogin, departmentController.setOffline);

// External Cron
router.get('/daily-reset', departmentController.dailyReset);
router.get('/hrms-sync', departmentController.syncOnlineFromHrms);

module.exports = router;
