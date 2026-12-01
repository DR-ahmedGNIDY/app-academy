const express = require('express');
const { body, param } = require('express-validator');
const {
  createEvaluation,
  getEvaluationsByPlayer,
  getLatestEvaluation,
  getEvaluationById,
  updateEvaluation,
  deleteEvaluation,
  getEvaluationsByAcademy,
  getCriteria,
  updateCriteriaHandler,
} = require('../controllers/evaluation.controller');
const { protect, requirePermission, restrictTo } = require('../middleware/auth.middleware');
const { blockIfNotWritable } = require('../middleware/subscriptionGuard');
const validate = require('../middleware/validate');

const router = express.Router();

// All routes require authentication
router.use(protect);
// حارس اشتراك المنصة: يمنع الكتابة عند انتهاء/تعليق الاشتراك (لا يمسّ GET).
router.use(blockIfNotWritable);

// ─── Validators ──────────────────────────────────────────────────────────────

const createValidators = [
  // التطبيق الجديد يرسل scores [{key,value}] حسب بنود الأكاديمية؛ القديم يرسل
  // الحقول الخمسة. التحقق الكامل (وجود كل البنود) في الـ controller.
  body('scores').optional().isArray({ max: 8 }).withMessage('درجات التقييم غير صحيحة'),
  body('scores.*.value').optional().isFloat({ min: 1, max: 10 }).withMessage('الدرجة يجب أن تكون بين 1 و 10'),
  body('playerId')
    .notEmpty().withMessage('معرّف اللاعب مطلوب')
    .isMongoId().withMessage('معرّف اللاعب غير صحيح'),
  body('evaluationDate')
    .optional()
    .isISO8601().withMessage('تاريخ التقييم غير صحيح'),
  body('fitness')
    .optional({ nullable: true })
    .isFloat({ min: 1, max: 10 }).withMessage('تقييم اللياقة يجب أن يكون بين 1 و 10'),
  body('basicSkills')
    .optional({ nullable: true })
    .isFloat({ min: 1, max: 10 }).withMessage('تقييم المهارات الأساسية يجب أن يكون بين 1 و 10'),
  body('attack')
    .optional({ nullable: true })
    .isFloat({ min: 1, max: 10 }).withMessage('تقييم الهجوم يجب أن يكون بين 1 و 10'),
  body('defense')
    .optional({ nullable: true })
    .isFloat({ min: 1, max: 10 }).withMessage('تقييم الدفاع يجب أن يكون بين 1 و 10'),
  body('commitment')
    .optional({ nullable: true })
    .isFloat({ min: 1, max: 10 }).withMessage('تقييم الالتزام يجب أن يكون بين 1 و 10'),
];

const updateValidators = [
  body('evaluationDate')
    .optional()
    .isISO8601().withMessage('تاريخ التقييم غير صحيح'),
  body('fitness')
    .optional()
    .isFloat({ min: 1, max: 10 }).withMessage('تقييم اللياقة يجب أن يكون بين 1 و 10'),
  body('basicSkills')
    .optional()
    .isFloat({ min: 1, max: 10 }).withMessage('تقييم المهارات الأساسية يجب أن يكون بين 1 و 10'),
  body('attack')
    .optional()
    .isFloat({ min: 1, max: 10 }).withMessage('تقييم الهجوم يجب أن يكون بين 1 و 10'),
  body('defense')
    .optional()
    .isFloat({ min: 1, max: 10 }).withMessage('تقييم الدفاع يجب أن يكون بين 1 و 10'),
  body('commitment')
    .optional()
    .isFloat({ min: 1, max: 10 }).withMessage('تقييم الالتزام يجب أن يكون بين 1 و 10'),
];

// ─── Routes ──────────────────────────────────────────────────────────────────

// GET  /evaluations/player/:playerId            — paginated list
router.get('/player/:playerId', getEvaluationsByPlayer);

// GET  /evaluations/player/:playerId/latest     — MUST be before /:id
router.get('/player/:playerId/latest', getLatestEvaluation);

// GET  /evaluations/academy/:academyId     — MUST be before /:id
router.get('/academy/:academyId', getEvaluationsByAcademy);

// GET/PUT /evaluations/criteria — بنود التقييم المخصّصة (قبل /:id)
router.get('/criteria', getCriteria);
router.put(
  '/criteria',
  restrictTo('super_admin', 'academy_admin'),
  [body('criteria').isArray({ min: 1, max: 8 }).withMessage('من 1 إلى 8 بنود')],
  validate,
  updateCriteriaHandler
);

// GET  /evaluations/:id
router.get('/:id', getEvaluationById);

// POST /evaluations
router.post('/', requirePermission('record_evaluations'), createValidators, validate, createEvaluation);

// PUT  /evaluations/:id — نفس صلاحية الإضافة (كان التعديل مفتوحاً لأي admin).
router.put('/:id', requirePermission('record_evaluations'), updateValidators, validate, updateEvaluation);

// DELETE /evaluations/:id — نفس صلاحية الإضافة (كان الحذف مفتوحاً لأي admin).
router.delete('/:id', requirePermission('record_evaluations'), deleteEvaluation);

module.exports = router;
