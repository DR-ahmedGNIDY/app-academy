const express = require('express');
const { body, query } = require('express-validator');
const {
  generatePayroll,
  getPayrollList,
  getPayrollReport,
  markPaid,
  getAdvances,
  createAdvance,
  deleteAdvance,
} = require('../controllers/payroll.controller');
const { protect, restrictTo, requirePermission } = require('../middleware/auth.middleware');
const { blockIfNotWritable } = require('../middleware/subscriptionGuard');
const validate = require('../middleware/validate');

const router = express.Router();

router.use(protect);
// مدير الأكاديمية، أو مدير فرع معاه manage_staff (على موظفين فروعه بس).
router.use(restrictTo('academy_admin', 'admin'));
router.use(requirePermission('manage_staff'));
// حارس اشتراك المنصة: يمنع الكتابة عند انتهاء/تعليق الاشتراك (لا يمسّ GET).
router.use(blockIfNotWritable);

const generateValidators = [
  body('month').notEmpty().withMessage('الشهر مطلوب').matches(/^\d{4}-\d{2}$/).withMessage('صيغة الشهر غير صحيحة'),
  body('staffId').optional().isMongoId().withMessage('معرّف الموظف غير صحيح'),
];

const reportValidators = [
  query('month').notEmpty().withMessage('الشهر مطلوب').matches(/^\d{4}-\d{2}$/).withMessage('صيغة الشهر غير صحيحة'),
];

// سلف الموظفين/المدربين — تُخصم من الراتب مرة واحدة أو على أقساط.
const advanceValidators = [
  body('staffId').notEmpty().withMessage('اختر الموظف').isMongoId().withMessage('معرّف الموظف غير صحيح'),
  body('amount').notEmpty().withMessage('مبلغ السلفة مطلوب').isFloat({ gt: 0 }).withMessage('مبلغ السلفة غير صحيح'),
  body('date').notEmpty().withMessage('تاريخ السلفة مطلوب').matches(/^\d{4}-\d{2}-\d{2}$/).withMessage('تاريخ السلفة غير صحيح'),
  body('installments').optional({ nullable: true }).isInt({ min: 1, max: 12 }).withMessage('عدد الأقساط من 1 إلى 12'),
  body('startMonth').optional({ nullable: true, checkFalsy: true }).matches(/^\d{4}-\d{2}$/).withMessage('شهر بداية الخصم غير صحيح'),
  body('note').optional({ nullable: true }).isLength({ max: 200 }).withMessage('الملاحظة طويلة جداً'),
];

router.post('/generate', generateValidators, validate, generatePayroll);
router.get('/report', reportValidators, validate, getPayrollReport);
router.get('/advances', getAdvances);
router.post('/advances', advanceValidators, validate, createAdvance);
router.delete('/advances/:id', deleteAdvance);
router.get('/', getPayrollList);
router.patch('/:id/mark-paid', markPaid);

module.exports = router;
