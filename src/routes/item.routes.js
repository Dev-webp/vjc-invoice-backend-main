const express = require('express');
const router = express.Router();
const itemController = require('../controllers/item.controller');
const { verifyToken, servicesAccess, servicesCreateAccess } = require('../middlewares/auth.middleware');

router.get('/',     verifyToken, itemController.getAll);
router.get('/:id/price', verifyToken, itemController.getPrice);
router.get('/:id',  verifyToken, itemController.getById);
router.post('/',    verifyToken, servicesCreateAccess, itemController.create);
router.put('/:id',  verifyToken, servicesAccess, itemController.update);
router.delete('/:id', verifyToken, servicesAccess, itemController.delete);

module.exports = router;