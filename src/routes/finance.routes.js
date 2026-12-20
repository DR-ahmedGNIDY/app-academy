const express = require('express');
const { getProfitLoss } = require('../controllers/finance.controller');
const { protect, restrictTo, requirePermission } = require('../middleware/auth.middleware');

const router = express.Router();

// التقارير المالية تكشف المصروفات والرواتب ⇒ مدير الأكاديمية والسوبر أدمن فقط
// (نفس صلاحية المصروفات).
router.use(protect);
// مدير الفرع معاه view_profit_loss بيشوف أرباح فروعه بس.
router.use(restrictTo('super_admin', 'academy_admin', 'admin'));
router.use(requirePermission('view_profit_loss'));

// GET /api/v1/finance/profit-loss?from=YYYY-MM-DD&to=YYYY-MM-DD[&academyId=]
router.get('/profit-loss', getProfitLoss);

module.exports = router;
