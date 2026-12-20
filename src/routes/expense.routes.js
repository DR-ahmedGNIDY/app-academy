const express = require('express');
const AppError = require('../utils/AppError');
const { body, query } = require('express-validator');
const {
  getExpenses,
  getExpenseById,
  createExpense,
  updateExpense,
  deleteExpense,
  getExpenseReport,
} = require('../controllers/expense.controller');
const { protect, restrictTo, requirePermission } = require('../middleware/auth.middleware');
const { blockIfNotWritable } = require('../middleware/subscriptionGuard');
const validate = require('../middleware/validate');
const Expense = require('../models/expense.model');

const router = express.Router();

router.use(protect);

// GET /expenses (قراءة فقط) — للمشرف الذي يملك التقارير + الإيرادات معاً (تقرير
// المصروفات). الـ controller يقيّد بأكاديمية المستخدم. باقي المسارات للمدير فقط.
// أو لمدير الفرع اللي معاه manage_expenses (بيشوف مصروفات فروعه بس).
const canReadExpenseList = (req, res, next) => {
  const perms = req.user.permissions || [];
  if (req.user.role === 'academy_admin' || perms.includes('manage_expenses') ||
      (perms.includes('view_reports') && perms.includes('view_dashboard_revenue'))) {
    return next();
  }
  return next(new AppError('ليس لديك صلاحية لتنفيذ هذا الإجراء', 403));
};
router.get(
  '/',
  restrictTo('academy_admin', 'admin'),
  canReadExpenseList,
  (req, res, next) => getExpenses(req, res, next)
);

router.use(restrictTo('academy_admin', 'admin'));
router.use(requirePermission('manage_expenses'));
// حارس اشتراك المنصة: يمنع الكتابة عند انتهاء/تعليق الاشتراك (لا يمسّ GET).
router.use(blockIfNotWritable);

const createValidators = [
  body('name').notEmpty().withMessage('اسم المصروف مطلوب').isLength({ max: 150 }).withMessage('اسم المصروف طويل جداً'),
  body('description').optional({ checkFalsy: true }).isLength({ max: 500 }).withMessage('الوصف طويل جداً'),
  body('amount').notEmpty().withMessage('المبلغ مطلوب').isFloat({ min: 0 }).withMessage('المبلغ غير صحيح'),
  body('date').notEmpty().withMessage('التاريخ مطلوب').matches(/^\d{4}-\d{2}-\d{2}$/).withMessage('صيغة التاريخ غير صحيحة'),
  body('category').notEmpty().withMessage('التصنيف مطلوب').isIn(Expense.CATEGORIES).withMessage('التصنيف غير صحيح'),
];

const updateValidators = [
  body('name').optional().isLength({ max: 150 }).withMessage('اسم المصروف طويل جداً'),
  body('description').optional({ checkFalsy: true }).isLength({ max: 500 }).withMessage('الوصف طويل جداً'),
  body('amount').optional().isFloat({ min: 0 }).withMessage('المبلغ غير صحيح'),
  body('date').optional().matches(/^\d{4}-\d{2}-\d{2}$/).withMessage('صيغة التاريخ غير صحيحة'),
  body('category').optional().isIn(Expense.CATEGORIES).withMessage('التصنيف غير صحيح'),
];

const reportValidators = [
  query('startDate').notEmpty().withMessage('تاريخ البداية مطلوب').matches(/^\d{4}-\d{2}-\d{2}$/).withMessage('صيغة التاريخ غير صحيحة'),
  query('endDate').notEmpty().withMessage('تاريخ النهاية مطلوب').matches(/^\d{4}-\d{2}-\d{2}$/).withMessage('صيغة التاريخ غير صحيحة'),
];

// GET /expenses/report — must be before /:id
router.get('/report', reportValidators, validate, getExpenseReport);

router.get('/', getExpenses);
router.get('/:id', getExpenseById);
router.post('/', createValidators, validate, createExpense);
router.put('/:id', updateValidators, validate, updateExpense);
router.delete('/:id', deleteExpense);

module.exports = router;
