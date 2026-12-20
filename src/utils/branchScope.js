const mongoose = require('mongoose');
const AppError = require('./AppError');

// ─── المصدر الوحيد لقرار "المستخدم ده يشوف أنهي فروع" ───────────────────────
// كل الكنترولرات (المرحلة 2) بتعدّي من هنا عشان أي مكان يفوتنا ما يسرّبش
// بيانات فرع لموظف فرع تاني. الفلترة على الأكاديمية (academyId) بتفضل زي ما هي،
// والفرع طبقة جوّاها.
//
// الفرع المختار بيتبعت كـ ?branchId= (أو في الـ body للكتابة)، مش header،
// عشان CORS على الويب بيسمح بـ Content-Type و Authorization بس.

const toId = (v) => (v && v._id ? String(v._id) : String(v));

/**
 * فروع المستخدم داخل أكاديميته (من غير قراءة من القاعدة — req.user فيه الحقول).
 * { all: true }  → كل الفروع (مدير الأكاديمية، السوبر أدمن، موظف "كل الفروع")
 * { all: false, branchIds: [...] } → موظف مقصور على فروع معيّنة
 */
function getUserBranchAccess(user) {
  if (!user) return { all: false, branchIds: [] };
  if (user.role === 'super_admin' || user.role === 'academy_admin') {
    return { all: true, branchIds: [] };
  }
  // 'all' أو حساب قديم من غير الحقل = كل الفروع (زي ما كان قبل الفروع).
  if (user.branchAccess !== 'selected') return { all: true, branchIds: [] };
  const ids = [...new Set((user.branchIds || []).filter(Boolean).map(toId))];
  return { all: false, branchIds: ids };
}

function canAccessBranch(user, branchId) {
  if (!branchId) return false;
  const access = getUserBranchAccess(user);
  return access.all || access.branchIds.includes(toId(branchId));
}

/**
 * الفروع اللي الطلب ده هيشتغل عليها.
 * - ?branchId=X (أو body.branchId): لازم يكون من فروع المستخدم → [X]
 * - من غير فرع: null (من غير فلتر) لمستخدم كل الفروع، أو فروعه هو لو مقصور.
 * بيرمي AppError: 400 لمعرّف غلط، 403 لفرع مش من فروعه، 403 لموظف مقصور من غير فروع.
 * ملحوظة: انتماء الفرع للأكاديمية بيتضمن بفلتر academyId في كل query؛ وللكتابة
 * استخدم assertBranchInAcademy.
 */
function resolveRequestBranches(req, { source = 'query', param = 'branchId' } = {}) {
  const raw = source === 'body' ? req.body?.[param] : req.query?.[param];
  const access = getUserBranchAccess(req.user);

  if (raw !== undefined && raw !== null && raw !== '' && raw !== 'all') {
    const id = String(raw);
    if (!mongoose.isValidObjectId(id)) throw new AppError('معرّف الفرع غير صحيح', 400);
    if (!access.all && !access.branchIds.includes(id)) {
      throw new AppError('ليس لديك صلاحية على هذا الفرع', 403);
    }
    return { branchIds: [id], requested: id };
  }

  if (access.all) return { branchIds: null, requested: null };
  if (access.branchIds.length === 0) {
    throw new AppError('حسابك غير مرتبط بأي فرع — تواصل مع مدير الأكاديمية', 403);
  }
  return { branchIds: access.branchIds, requested: null };
}

/**
 * يحوّل نتيجة resolveRequestBranches لفلتر Mongo.
 * null → {} (كل الفروع، شامل البيانات العامة اللي من غير فرع).
 */
function branchFilter(branchIds, field = 'branchId') {
  if (!branchIds) return {};
  const ids = branchIds.map((id) => new mongoose.Types.ObjectId(toId(id)));
  return { [field]: ids.length === 1 ? ids[0] : { $in: ids } };
}

/**
 * للكتابة: يتأكد إن الفرع تبع الأكاديمية (ونشط لو activeOnly) ويرجّعه.
 */
async function assertBranchInAcademy(branchId, academyId, { activeOnly = true } = {}) {
  if (!mongoose.isValidObjectId(String(branchId))) {
    throw new AppError('معرّف الفرع غير صحيح', 400);
  }
  const Branch = require('../models/branch.model');
  const filter = { _id: branchId, academyId };
  if (activeOnly) filter.isActive = true;
  const branch = await Branch.findOne(filter);
  if (!branch) throw new AppError('الفرع غير موجود في هذه الأكاديمية أو موقوف', 400);
  return branch;
}

// ─── المرحلة 2: مساعدات الكنترولرات ─────────────────────────────────────────

const NO_VALUE = (v) => v === undefined || v === null || v === '' || v === 'all' || v === 'null';

/**
 * فلتر الفرع للقراءة حسب الطلب (?branchId=) وفروع المستخدم — يتدمج مع فلتر الأكاديمية.
 * {} = من غير فلتر (مستخدم كل الفروع من غير ما يختار فرع).
 * includeGeneral: السجلات العامة (من غير فرع) تظهر برضه — للمباريات والإشعارات.
 */
function scopeFilter(req, { field = 'branchId', includeGeneral = false } = {}) {
  const { branchIds } = resolveRequestBranches(req);
  if (!branchIds) return {};
  if (!includeGeneral) return branchFilter(branchIds, field);
  const ids = branchIds.map((id) => new mongoose.Types.ObjectId(toId(id)));
  return { [field]: { $in: [...ids, null] } };
}

/**
 * فلتر حسب صلاحية المستخدم بس (من غير الفرع المختار في الشاشة) — للكتابة الجماعية
 * زي نقل لاعبين: الموظف المقصور ما يلمسش سجلات فرع مش من فروعه.
 */
function accessFilter(user, field = 'branchId') {
  const access = getUserBranchAccess(user);
  if (access.all) return {};
  return branchFilter(access.branchIds, field);
}

/** نفس scopeFilter بس بيرجّع قائمة الفروع (null = كل الفروع) لما الكنترولر يبني الفلتر بنفسه. */
function scopeBranchIds(req) {
  return resolveRequestBranches(req).branchIds;
}

/**
 * هل المستخدم يقدر يوصل لسجل تابع للفرع ده؟ (بغض النظر عن الفرع المختار في الشاشة)
 * السجل العام (من غير فرع) لمستخدم كل الفروع بس، إلا لو includeGeneral.
 */
function canSeeRecordBranch(user, branchId, { includeGeneral = false } = {}) {
  const access = getUserBranchAccess(user);
  if (access.all) return true;
  if (!branchId) return includeGeneral;
  return access.branchIds.includes(toId(branchId));
}

const OTHER_BRANCH_MESSAGE = 'هذا السجل تابع لفرع ليس لديك صلاحية عليه';

/** يرمي 403 لو السجل في فرع مش من فروع المستخدم. */
function assertRecordBranch(req, record, { message = OTHER_BRANCH_MESSAGE, includeGeneral = false, field = 'branchId' } = {}) {
  if (!record) return;
  if (!canSeeRecordBranch(req.user, record[field], { includeGeneral })) {
    throw new AppError(message, 403);
  }
}

/**
 * سجل تابع للاعب (تقييم، اشتراك، حضور…): يتشاف لو فرعه من فروع المستخدم، أو اللاعب
 * نفسه دلوقتي في فرع من فروعه (لاعب اتنقل: صفحته بتعرض تاريخه كله لمسؤول فرعه الحالي).
 */
async function assertRecordOrPlayerBranch(req, record, { message = OTHER_BRANCH_MESSAGE } = {}) {
  if (!record) return;
  if (canSeeRecordBranch(req.user, record.branchId)) return;
  const playerId = record.playerId?._id || record.playerId;
  if (playerId) {
    const Player = require('../models/player.model');
    const player = await Player.findById(playerId).select('branchId').lean();
    if (player && canSeeRecordBranch(req.user, player.branchId)) return;
  }
  throw new AppError(message, 403);
}

/** أول فرع نشط من فروع موظف مقصور (حسب ترتيب الفروع). */
async function firstUserBranch(user, academyId) {
  const Branch = require('../models/branch.model');
  const { branchIds } = getUserBranchAccess(user);
  const branch = await Branch.findOne({ _id: { $in: branchIds }, academyId, isActive: true })
    .sort({ order: 1, created_at: 1 })
    .select('_id');
  if (!branch) throw new AppError('حسابك غير مرتبط بأي فرع نشط — تواصل مع مدير الأكاديمية', 403);
  return String(branch._id);
}

/**
 * الفرع اللي سجل جديد هيتكتب عليه (لاعب، مجموعة، موظف، مصروف، مباراة…).
 *   requested: الفرع المبعوت (body.branchId ثم ?branchId=) — لازم في الأكاديمية ونشط ومن فروع المستخدم.
 *   inherit:   فرع المصدر (مثلاً فرع المجموعة) — لازم من فروع المستخدم، ولو فيه requested لازم يساويه.
 *   allowGeneral: body.branchId = null صريح → سجل عام (لمستخدم كل الفروع بس).
 *   fromQuery: ياخد ?branchId= لو الـ body مفيهوش فرع (للإضافة). في التعديل false عشان
 *              الفرع المختار في الشاشة ما ينقلش السجل لوحده.
 * بيرجّع { branchId } (نص) أو { general: true } أو {} (سيبه للـ plugin: الرئيسي/فرع المصدر).
 */
async function resolveWriteBranch(req, academyId, { inherit = null, allowGeneral = false, inheritMessage, fromQuery = true } = {}) {
  const access = getUserBranchAccess(req.user);
  const bodyHas = req.body && Object.prototype.hasOwnProperty.call(req.body, 'branchId');

  if (allowGeneral && bodyHas && req.body.branchId === null) {
    if (!access.all) throw new AppError('السجل العام لكل الفروع متاح لمدير الأكاديمية أو موظف كل الفروع فقط', 403);
    return { general: true };
  }

  const raw = bodyHas ? req.body.branchId : (fromQuery ? req.query?.branchId : undefined);
  let requested = null;
  if (!NO_VALUE(raw)) {
    requested = String(raw);
    if (!mongoose.isValidObjectId(requested)) throw new AppError('معرّف الفرع غير صحيح', 400);
    if (!access.all && !access.branchIds.includes(requested)) {
      throw new AppError('ليس لديك صلاحية على هذا الفرع', 403);
    }
    await assertBranchInAcademy(requested, academyId);
  }

  if (inherit) {
    const inherited = toId(inherit);
    if (!access.all && !access.branchIds.includes(inherited)) {
      throw new AppError(inheritMessage || 'المجموعة المختارة تابعة لفرع ليس لديك صلاحية عليه', 403);
    }
    if (requested && requested !== inherited) {
      throw new AppError('المجموعة المختارة ليست في الفرع المختار', 400);
    }
    return { branchId: inherited };
  }

  if (requested) return { branchId: requested };
  if (!access.all) return { branchId: await firstUserBranch(req.user, academyId) };
  return {};
}

/** يطبّق نتيجة resolveWriteBranch على بيانات السجل الجديد. */
function applyWriteBranch(data, resolved) {
  if (resolved.general) data.branchId = null;
  else if (resolved.branchId) data.branchId = resolved.branchId;
  return data;
}

/**
 * Middleware: يحط req.branchScope = { branchIds, requested } أو يرجّع الخطأ.
 */
function attachBranchScope(options) {
  return (req, res, next) => {
    try {
      req.branchScope = resolveRequestBranches(req, options);
      return next();
    } catch (err) {
      return next(err);
    }
  };
}

module.exports = {
  getUserBranchAccess,
  canAccessBranch,
  resolveRequestBranches,
  branchFilter,
  assertBranchInAcademy,
  attachBranchScope,
  scopeFilter,
  scopeBranchIds,
  accessFilter,
  canSeeRecordBranch,
  assertRecordBranch,
  assertRecordOrPlayerBranch,
  firstUserBranch,
  resolveWriteBranch,
  applyWriteBranch,
  OTHER_BRANCH_MESSAGE,
};
