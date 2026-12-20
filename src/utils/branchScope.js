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
};
