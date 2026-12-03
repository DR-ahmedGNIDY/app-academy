const express = require('express');
const { body, param, query } = require('express-validator');
const {
  listAcademiesSubscriptions,
  activateSubscription,
  updateSubscription,
  setPlayerPortal,
  setAiAssistant,
  getSubscriptionHistory,
  listRecords,
  updateRecord,
  getRevenue,
} = require('../controllers/platformSubscription.controller');
const { protect, restrictTo } = require('../middleware/auth.middleware');
const validate = require('../middleware/validate');

const router = express.Router();

// كل المسارات محصورة على super_admin (مالك المنصة).
router.use(protect);
router.use(restrictTo('super_admin'));

const packageSizeValidator = body('packageSize').optional({ nullable: true })
  .isIn([100, 200, 300, '100', '200', '300']).withMessage('الباقة غير صحيحة');
const paymentValidators = [
  body('paid').optional().isBoolean().withMessage('قيمة مدفوع غير صحيحة'),
  body('paidOn').optional({ nullable: true }).matches(/^\d{4}-\d{2}-\d{2}$/).withMessage('تاريخ الدفع غير صحيح'),
  body('amount').optional({ nullable: true }).isFloat({ min: 0, max: 10000000 }).withMessage('المبلغ غير صحيح'),
  body('note').optional().isString().isLength({ max: 300 }).withMessage('الملاحظة طويلة جداً'),
];

const dateQuery = (name) => query(name).optional().matches(/^\d{4}-\d{2}-\d{2}$/)
  .withMessage('صيغة التاريخ غير صحيحة (YYYY-MM-DD)');

const recordsValidators = [
  query('state').optional().isIn(['paid', 'unpaid', 'voided']).withMessage('الفلتر غير صحيح'),
  query('academyId').optional().isMongoId().withMessage('معرّف الأكاديمية غير صحيح'),
  query('search').optional().isString().withMessage('البحث غير صحيح'),
  dateQuery('from'),
  dateQuery('to'),
];

const recordUpdateValidators = [
  param('id').isMongoId().withMessage('معرّف السطر غير صحيح'),
  body('voided').optional().isBoolean().withMessage('قيمة الإلغاء غير صحيحة'),
  ...paymentValidators,
];

const activateValidators = [
  param('academyId').isMongoId().withMessage('معرّف الأكاديمية غير صحيح'),
  body('plan').isIn(['month', 'year']).withMessage('نوع الاشتراك يجب أن يكون month أو year'),
  body('maxPlayers')
    .isInt({ min: 1, max: 1000000 }).withMessage('الحد الأقصى للاعبين غير صحيح'),
  body('playerPortalEnabled').optional().isBoolean().withMessage('قيمة بوابة اللاعب غير صحيحة'),
  body('startFrom').optional().isIn(['now', 'currentEnd']).withMessage('بداية الاشتراك غير صحيحة'),
  body('requestId').optional().isString().isLength({ min: 8, max: 64 }).withMessage('معرّف الطلب غير صحيح'),
  packageSizeValidator,
  ...paymentValidators,
];

const updateValidators = [
  packageSizeValidator,
  param('academyId').isMongoId().withMessage('معرّف الأكاديمية غير صحيح'),
  body('plan').optional().isIn(['month', 'year']).withMessage('نوع الاشتراك غير صحيح'),
  body('maxPlayers').optional().isInt({ min: 0, max: 1000000 }).withMessage('الحد الأقصى للاعبين غير صحيح'),
  body('status').optional().isIn(['active', 'suspended', 'expired']).withMessage('حالة الاشتراك غير صحيحة'),
  body('playerPortalEnabled').optional().isBoolean().withMessage('قيمة بوابة اللاعب غير صحيحة'),
];

const aiValidators = [
  param('academyId').isMongoId().withMessage('معرّف الأكاديمية غير صحيح'),
  body('enabled').optional().isBoolean().withMessage('قيمة التفعيل غير صحيحة'),
  body('dailyLimit').optional().isInt({ min: 1, max: 1000 }).withMessage('الحد اليومي يجب أن يكون بين 1 و 1000'),
];

const portalValidators = [
  param('academyId').isMongoId().withMessage('معرّف الأكاديمية غير صحيح'),
  body('enabled').isBoolean().withMessage('قيمة التفعيل غير صحيحة'),
];

// GET  /platform/subscriptions
router.get('/', listAcademiesSubscriptions);

// سجل الاشتراكات والإيرادات (قبل مسارات :academyId)
router.get('/records', recordsValidators, validate, listRecords);
router.patch('/records/:id', recordUpdateValidators, validate, updateRecord);
router.get('/revenue', [dateQuery('from'), dateQuery('to')], validate, getRevenue);

// GET  /platform/subscriptions/:academyId/history
router.get('/:academyId/history', getSubscriptionHistory);

// POST /platform/subscriptions/:academyId/activate
router.post('/:academyId/activate', activateValidators, validate, activateSubscription);

// PATCH /platform/subscriptions/:academyId/player-portal — تبديل سريع لبوابة اللاعب
router.patch('/:academyId/player-portal', portalValidators, validate, setPlayerPortal);

// المساعد الذكي: تفعيل/تعطيل + الحد اليومي للرسائل
router.patch('/:academyId/ai-assistant', aiValidators, validate, setAiAssistant);

// PATCH /platform/subscriptions/:academyId
router.patch('/:academyId', updateValidators, validate, updateSubscription);

module.exports = router;
