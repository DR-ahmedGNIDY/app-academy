const express = require('express');
const { body, param, query } = require('express-validator');
const { getBranches, createBranch, updateBranch } = require('../controllers/branch.controller');
const { protect, restrictTo } = require('../middleware/auth.middleware');
const { blockIfNotWritable } = require('../middleware/subscriptionGuard');
const validate = require('../middleware/validate');

const router = express.Router();

router.use(protect);

const infoValidators = (required) => [
  (required ? body('name').notEmpty().withMessage('اسم الفرع مطلوب') : body('name').optional())
    .bail()
    .isString().withMessage('اسم الفرع غير صحيح')
    .trim()
    .isLength({ min: 2, max: 100 }).withMessage('اسم الفرع يجب أن يكون بين 2 و 100 حرف'),
  body('address').optional({ nullable: true })
    .isString().withMessage('العنوان غير صحيح')
    .isLength({ max: 300 }).withMessage('العنوان طويل جداً'),
  body('phone').optional({ nullable: true })
    .isString().withMessage('رقم التليفون غير صحيح')
    .isLength({ max: 30 }).withMessage('رقم التليفون طويل جداً'),
  body('whatsapp').optional({ nullable: true })
    .isString().withMessage('رقم الواتساب غير صحيح')
    .isLength({ max: 30 }).withMessage('رقم الواتساب طويل جداً'),
];

// GET /api/v1/branches — فروع الأكاديمية (الموظف المقصور يشوف فروعه بس)
router.get(
  '/',
  [
    query('academyId').optional().isMongoId().withMessage('معرّف الأكاديمية غير صحيح'),
    query('includeInactive').optional().isIn(['true', 'false']),
    query('withCounts').optional().isIn(['true', 'false']),
  ],
  validate,
  getBranches
);

// POST /api/v1/branches — إضافة فرع (مدير الأكاديمية / السوبر أدمن)
router.post(
  '/',
  restrictTo('super_admin', 'academy_admin'),
  blockIfNotWritable,
  [
    body('academyId').optional().isMongoId().withMessage('معرّف الأكاديمية غير صحيح'),
    ...infoValidators(true),
  ],
  validate,
  createBranch
);

// PATCH /api/v1/branches/:id — تعديل/ترتيب/إيقاف/تفعيل/جعله الرئيسي
router.patch(
  '/:id',
  restrictTo('super_admin', 'academy_admin'),
  blockIfNotWritable,
  [
    param('id').isMongoId().withMessage('معرّف الفرع غير صحيح'),
    ...infoValidators(false),
    body('order').optional().isInt({ min: 0, max: 10000 }).withMessage('الترتيب غير صحيح'),
    body('isActive').optional().isBoolean().withMessage('قيمة التفعيل غير صحيحة'),
    body('isMain').optional().isBoolean().withMessage('قيمة الفرع الرئيسي غير صحيحة'),
  ],
  validate,
  updateBranch
);

module.exports = router;
