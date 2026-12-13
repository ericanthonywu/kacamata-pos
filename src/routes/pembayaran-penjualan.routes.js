const router = require('express').Router();
const auth = require('../middleware/auth');
const c = require('../controllers/pembayaran-penjualan.controller');

const { requireSuperAdmin } = require('../middleware/rbac');

router.get('/', auth, c.index);
router.get('/bayar/:id', auth, c.bayarForm);
router.post('/', auth, c.store);
router.delete('/:id', auth, requireSuperAdmin, c.destroy);

module.exports = router;
