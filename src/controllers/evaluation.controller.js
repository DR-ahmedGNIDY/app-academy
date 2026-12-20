const Evaluation = require('../models/evaluation.model');
const Player = require('../models/player.model');
const AppError = require('../utils/AppError');
const { sendSuccess, sendPaginated } = require('../utils/apiResponse');
const logger = require('../utils/logger');
const { logActivity } = require('../utils/activityLogger');
const { notify } = require('../utils/notificationService');
const { MAX_ACADEMY_EVALUATIONS_LIMIT, evaluationDateRange } = require('../utils/evaluationQuery');
const Academy = require('../models/academy.model');
const { scopeFilter, assertRecordBranch, assertRecordOrPlayerBranch } = require('../utils/branchScope');

const PLAYER_OTHER_BRANCH = 'هذا اللاعب تابع لفرع ليس لديك صلاحية عليه';
const {
  activeCriteria, updateCriteria, resolveScores, LEGACY_KEYS, MIN_SCORE, MAX_SCORE,
} = require('../utils/evaluationCriteria');

// ─── Helper: verify player belongs to academy ────────────────────────────────
const verifyPlayerAcademy = async (playerId, academyId, next) => {
  const player = await Player.findById(playerId);
  if (!player) {
    next(new AppError('اللاعب غير موجود', 404));
    return null;
  }
  if (player.academyId.toString() !== academyId.toString()) {
    next(new AppError('هذا اللاعب لا ينتمي إلى أكاديميتك', 403));
    return null;
  }
  return player;
};

// ─── POST / ───────────────────────────────────────────────────────────────────
const createEvaluation = async (req, res, next) => {
  const evaluatorId = req.user._id;

  let academyId;
  if (req.user.role === 'super_admin') {
    academyId = req.body.academyId;
    if (!academyId) return next(new AppError('معرّف الأكاديمية مطلوب', 400));
  } else {
    academyId = req.user.academyId;
  }

  const { playerId, evaluationDate, notes } = req.body;

  // Verify player belongs to this academy
  const player = await verifyPlayerAcademy(playerId, academyId, next);
  if (!player) return;
  assertRecordBranch(req, player, { message: PLAYER_OTHER_BRANCH });

  // الدرجات حسب بنود الأكاديمية (أو الحقول الخمسة من نسخ التطبيق القديمة).
  const academy = await Academy.findById(academyId).select('evaluationCriteria').lean();
  const resolved = resolveScores(academy?.evaluationCriteria, req.body);
  if (resolved.error) return next(new AppError(resolved.error, 400));
  const legacy = Object.fromEntries(
    resolved.scores.filter((x) => LEGACY_KEYS.includes(x.key)).map((x) => [x.key, x.value])
  );

  const evaluation = await Evaluation.create({
    academyId,
    playerId,
    evaluatorId,
    evaluationDate: evaluationDate || Date.now(),
    scores: resolved.scores,
    ...legacy,
    notes,
  });

  logger.info(`Evaluation created for player: ${player.playerCode} by evaluator: ${evaluatorId}`);
  logActivity(req, {
    actionType: 'ADD_EVALUATION', entityType: 'EVALUATION',
    entityId: evaluation._id, entityName: player.fullName, academyId,
  });
  // إشعار اللاعب بإضافة تقييم جديد (fire-and-forget).
  notify({
    recipientType: 'player', recipientId: player._id, academyId,
    type: 'EVALUATION_ADDED', title: 'تم إضافة تقييم جديد',
    body: `متوسط التقييم: ${evaluation.average}`,
    meta: { evaluationId: evaluation._id.toString(), average: evaluation.average },
  });
  return sendSuccess(res, { data: evaluation, message: 'تم إنشاء التقييم بنجاح', statusCode: 201 });
};

// ─── GET /player/:playerId ────────────────────────────────────────────────────
const getEvaluationsByPlayer = async (req, res, next) => {
  const { playerId } = req.params;
  const page = Math.max(1, parseInt(req.query.page) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 10));
  const skip = (page - 1) * limit;

  // Verify player exists and get its academyId for scoping
  const player = await Player.findById(playerId);
  if (!player) return next(new AppError('اللاعب غير موجود', 404));

  if (req.user.role !== 'super_admin' &&
      player.academyId.toString() !== req.user.academyId?.toString()) {
    return next(new AppError('هذا اللاعب لا ينتمي إلى أكاديميتك', 403));
  }
  assertRecordBranch(req, player, { message: PLAYER_OTHER_BRANCH });

  // Scope filter by both playerId and academyId for strict isolation
  const filter = { playerId, academyId: player.academyId };

  const [evaluations, total] = await Promise.all([
    Evaluation.find(filter)
      .sort({ evaluationDate: -1 })
      .skip(skip)
      .limit(limit)
      .populate('evaluatorId', 'name role'),
    Evaluation.countDocuments(filter),
  ]);

  return sendPaginated(res, {
    data: evaluations,
    total,
    page,
    limit,
    message: 'تم جلب تقييمات اللاعب بنجاح',
  });
};

// ─── GET /player/:playerId/latest ─────────────────────────────────────────────
const getLatestEvaluation = async (req, res, next) => {
  const { playerId } = req.params;

  const player = await Player.findById(playerId);
  if (!player) return next(new AppError('اللاعب غير موجود', 404));

  if (req.user.role !== 'super_admin' &&
      player.academyId.toString() !== req.user.academyId?.toString()) {
    return next(new AppError('هذا اللاعب لا ينتمي إلى أكاديميتك', 403));
  }
  assertRecordBranch(req, player, { message: PLAYER_OTHER_BRANCH });

  const evaluation = await Evaluation.findOne({ playerId, academyId: player.academyId })
    .sort({ evaluationDate: -1 })
    .limit(1)
    .populate('evaluatorId', 'name');

  // Return null data (not 404) when no evaluation exists
  return sendSuccess(res, {
    data: evaluation || null,
    message: evaluation ? 'تم جلب آخر تقييم بنجاح' : 'لا يوجد تقييم لهذا اللاعب',
  });
};

// ─── GET /:id ─────────────────────────────────────────────────────────────────
const getEvaluationById = async (req, res, next) => {
  const evaluation = await Evaluation.findById(req.params.id)
    .populate('evaluatorId', 'name')
    .populate('playerId', 'fullName playerCode');

  if (!evaluation) return next(new AppError('التقييم غير موجود', 404));

  // Access check for academy_admin
  if (req.user.role !== 'super_admin' &&
      evaluation.academyId.toString() !== req.user.academyId?.toString()) {
    return next(new AppError('ليس لديك صلاحية للوصول إلى هذا التقييم', 403));
  }
  await assertRecordOrPlayerBranch(req, evaluation);

  return sendSuccess(res, { data: evaluation, message: 'تم جلب التقييم بنجاح' });
};

// ─── PUT /:id ─────────────────────────────────────────────────────────────────
const updateEvaluation = async (req, res, next) => {
  const evaluation = await Evaluation.findById(req.params.id);
  if (!evaluation) return next(new AppError('التقييم غير موجود', 404));

  // Access check
  if (req.user.role !== 'super_admin' &&
      evaluation.academyId.toString() !== req.user.academyId?.toString()) {
    return next(new AppError('ليس لديك صلاحية لتعديل هذا التقييم', 403));
  }
  await assertRecordOrPlayerBranch(req, evaluation);

  for (const field of ['notes', 'evaluationDate']) {
    if (req.body[field] !== undefined) evaluation[field] = req.body[field];
  }
  // تعديل الدرجات: scores [{key,value}] أو الحقول الخمسة القديمة — على بنود التقييم
  // نفسه فقط (البنود وأسماؤها تبقى كما كانت وقت التقييم).
  const updates = new Map();
  if (Array.isArray(req.body.scores)) {
    for (const x of req.body.scores) updates.set(String(x?.key), x?.value);
  }
  for (const k of LEGACY_KEYS) if (req.body[k] !== undefined) updates.set(k, req.body[k]);
  if (updates.size) {
    const hasScores = Array.isArray(evaluation.scores) && evaluation.scores.length > 0;
    for (const [key, raw] of updates) {
      const v = Number(raw);
      if (!Number.isFinite(v) || v < MIN_SCORE || v > MAX_SCORE) {
        return next(new AppError(`الدرجة يجب أن تكون بين ${MIN_SCORE} و ${MAX_SCORE}`, 400));
      }
      if (hasScores) {
        const item = evaluation.scores.find((x) => x.key === key);
        if (item) item.value = v;
      }
      if (LEGACY_KEYS.includes(key)) evaluation[key] = v;
    }
  }

  // average is recalculated by the pre('save') hook
  await evaluation.save();

  logger.info(`Evaluation updated: ${evaluation._id}`);
  const evPlayer = await Player.findById(evaluation.playerId).select('fullName');
  logActivity(req, {
    actionType: 'UPDATE_EVALUATION', entityType: 'EVALUATION',
    entityId: evaluation._id, entityName: evPlayer ? evPlayer.fullName : '',
    academyId: evaluation.academyId,
  });
  return sendSuccess(res, { data: evaluation, message: 'تم تحديث التقييم بنجاح' });
};

// ─── DELETE /:id ──────────────────────────────────────────────────────────────
const deleteEvaluation = async (req, res, next) => {
  const evaluation = await Evaluation.findById(req.params.id);
  if (!evaluation) return next(new AppError('التقييم غير موجود', 404));

  // Access check
  if (req.user.role !== 'super_admin' &&
      evaluation.academyId.toString() !== req.user.academyId?.toString()) {
    return next(new AppError('ليس لديك صلاحية لحذف هذا التقييم', 403));
  }
  await assertRecordOrPlayerBranch(req, evaluation);

  await Evaluation.findByIdAndDelete(req.params.id);

  logger.info(`Evaluation deleted: ${req.params.id}`);
  const delEvPlayer = await Player.findById(evaluation.playerId).select('fullName');
  logActivity(req, {
    actionType: 'DELETE_EVALUATION', entityType: 'EVALUATION',
    entityId: evaluation._id, entityName: delEvPlayer ? delEvPlayer.fullName : '',
    academyId: evaluation.academyId,
  });
  return sendSuccess(res, { message: 'تم حذف التقييم بنجاح' });
};

// ─── GET /academy/:academyId ──────────────────────────────────────────────────
const getEvaluationsByAcademy = async (req, res, next) => {
  const academyId = req.user.role === 'super_admin'
    ? req.params.academyId
    : req.user.academyId;

  if (!academyId) return next(new AppError('معرّف الأكاديمية مطلوب', 400));

  const page = Math.max(1, parseInt(req.query.page) || 1);
  // التقارير (PDF/Excel) تطلب 500 دفعة واحدة؛ الحد القديم 200 كان يقطعها بصمت.
  const limit = Math.min(MAX_ACADEMY_EVALUATIONS_LIMIT, Math.max(1, parseInt(req.query.limit) || 50));
  const skip = (page - 1) * limit;

  // نطاق التاريخ على تاريخ التقييم نفسه (وليس تاريخ الإدخال) حتى يظهر التقييم
  // المُسجَّل بتاريخ سابق في فترته الصحيحة.
  const dateFilter = evaluationDateRange(req.query.startDate, req.query.endDate);

  const query = { academyId, ...scopeFilter(req) };
  if (dateFilter) query.evaluationDate = dateFilter;

  const [evaluations, total] = await Promise.all([
    Evaluation.find(query)
      .populate('playerId', 'fullName playerCode')
      .sort({ evaluationDate: -1, created_at: -1 })
      .skip(skip)
      .limit(limit),
    Evaluation.countDocuments(query),
  ]);

  return sendPaginated(res, {
    data: evaluations,
    total,
    page,
    limit,
    message: 'تم جلب التقييمات بنجاح',
  });
};

// ─── GET /criteria ────────────────────────────────────────────────────────────
// بنود التقييم الحالية للأكاديمية (الافتراضية = الخمسة القديمة).
const resolveCriteriaAcademy = (req) =>
  req.user.role === 'super_admin' ? (req.query.academyId || req.body?.academyId) : req.user.academyId;

const getCriteria = async (req, res, next) => {
  const academyId = resolveCriteriaAcademy(req);
  if (!academyId) return next(new AppError('معرّف الأكاديمية مطلوب', 400));
  const academy = await Academy.findById(academyId).select('evaluationCriteria').lean();
  if (!academy) return next(new AppError('الأكاديمية غير موجودة', 404));
  return sendSuccess(res, {
    data: { criteria: activeCriteria(academy.evaluationCriteria), isDefault: !academy.evaluationCriteria?.length },
    message: 'تم جلب بنود التقييم',
  });
};

// ─── PUT /criteria ────────────────────────────────────────────────────────────
// تعديل البنود (مدير الأكاديمية). التقييمات القديمة تحتفظ بأسماء بنودها.
const updateCriteriaHandler = async (req, res, next) => {
  const academyId = resolveCriteriaAcademy(req);
  if (!academyId) return next(new AppError('معرّف الأكاديمية مطلوب', 400));
  const academy = await Academy.findById(academyId).select('evaluationCriteria');
  if (!academy) return next(new AppError('الأكاديمية غير موجودة', 404));
  const result = updateCriteria(academy.evaluationCriteria, req.body.criteria);
  if (result.error) return next(new AppError(result.error, 400));
  academy.evaluationCriteria = result.value;
  await academy.save({ validateModifiedOnly: true });
  logActivity(req, {
    actionType: 'UPDATE_EVALUATION_CRITERIA', entityType: 'EVALUATION',
    entityId: academy._id, entityName: 'بنود التقييم', academyId: academy._id,
  });
  return sendSuccess(res, {
    data: { criteria: activeCriteria(result.value), isDefault: false },
    message: 'تم حفظ بنود التقييم',
  });
};

module.exports = {
  getCriteria,
  updateCriteriaHandler,
  createEvaluation,
  getEvaluationsByPlayer,
  getLatestEvaluation,
  getEvaluationById,
  updateEvaluation,
  deleteEvaluation,
  getEvaluationsByAcademy,
};
