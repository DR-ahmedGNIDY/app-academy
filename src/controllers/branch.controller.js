const mongoose = require('mongoose');
const Branch = require('../models/branch.model');
const Academy = require('../models/academy.model');
const Player = require('../models/player.model');
const Group = require('../models/group.model');
const Staff = require('../models/staff.model');
const User = require('../models/user.model');
const AppError = require('../utils/AppError');
const { sendSuccess } = require('../utils/apiResponse');
const logger = require('../utils/logger');
const { logActivity } = require('../utils/activityLogger');
const { ensureMainBranch, invalidateAcademyBranches } = require('../utils/branchCache');
const { getUserBranchAccess } = require('../utils/branchScope');

const isManager = (user) => user.role === 'super_admin' || user.role === 'academy_admin';

// السوبر أدمن بس هو اللي يبعت academyId؛ أي حد تاني أكاديميته من حسابه
// (نفس نمط باقي الكنترولرات — أي academyId في الطلب بيتجاهل).
function resolveAcademyId(req, requested) {
  if (req.user.role === 'super_admin') {
    if (!requested || !mongoose.isValidObjectId(String(requested))) {
      throw new AppError('حدد الأكاديمية', 400);
    }
    return String(requested);
  }
  if (!req.user.academyId) throw new AppError('الحساب غير مرتبط بأكاديمية', 403);
  return String(req.user.academyId);
}

const clean = (v) => (v === undefined || v === null ? '' : String(v).trim());

// ─── GET /api/v1/branches ─────────────────────────────────────────────────────
// كل الأدوار. الموظف المقصور يشوف فروعه بس. المدير يقدر يطلب الموقوفة
// (?includeInactive=true) وعدد اللاعبين والمجموعات (?withCounts=true).
const getBranches = async (req, res) => {
  const academyId = resolveAcademyId(req, req.query.academyId);

  const filter = { academyId };
  if (!(isManager(req.user) && req.query.includeInactive === 'true')) filter.isActive = true;
  const access = getUserBranchAccess(req.user);
  if (!access.all) filter._id = { $in: access.branchIds };

  const branches = await Branch.find(filter).sort({ order: 1, created_at: 1 });
  let data = branches.map((b) => b.toJSON());

  if (req.query.withCounts === 'true' && data.length) {
    const academyOid = new mongoose.Types.ObjectId(academyId);
    const countBy = (Model) => Model.aggregate([
      { $match: { academyId: academyOid, isActive: true } },
      { $group: { _id: '$branchId', count: { $sum: 1 } } },
    ]);
    const [players, groups, staff] = await Promise.all([countBy(Player), countBy(Group), countBy(Staff)]);
    const toMap = (rows) => new Map(rows.map((r) => [String(r._id), r.count]));
    const pm = toMap(players);
    const gm = toMap(groups);
    const sm = toMap(staff);
    data = data.map((b) => ({
      ...b, playersCount: pm.get(b._id) || 0, groupsCount: gm.get(b._id) || 0, staffCount: sm.get(b._id) || 0,
    }));
  }

  return sendSuccess(res, { data });
};

// ─── POST /api/v1/branches ────────────────────────────────────────────────────
const createBranch = async (req, res, next) => {
  const academyId = resolveAcademyId(req, req.body.academyId);

  const academy = await Academy.findById(academyId).select('isActive');
  if (!academy) return next(new AppError('الأكاديمية غير موجودة', 404));
  if (!academy.isActive) return next(new AppError('لا يمكن إضافة فرع لأكاديمية غير نشطة', 400));

  const name = clean(req.body.name);
  const existing = await Branch.findOne({ academyId, name }).select('isActive');
  if (existing) {
    return next(new AppError(
      existing.isActive
        ? 'يوجد فرع بنفس الاسم'
        : 'يوجد فرع موقوف بنفس الاسم — فعّله بدلاً من إضافته مرة أخرى',
      409
    ));
  }

  // أكاديمية قديمة لسه ملهاش فروع: نعمل "الفرع الرئيسي" الأول (وعليه كل
  // بياناتها القديمة)، والفرع الجديد يبقى فرع إضافي.
  await ensureMainBranch(academyId);
  const last = await Branch.findOne({ academyId }).sort({ order: -1 }).select('order').lean();

  const branch = await Branch.create({
    academyId,
    name,
    address: clean(req.body.address),
    phone: clean(req.body.phone),
    whatsapp: clean(req.body.whatsapp),
    order: (last?.order ?? 0) + 1,
  });

  logger.info(`Branch created: ${branch.name} (academy ${academyId}) by ${req.user.email}`);
  logActivity(req, {
    actionType: 'CREATE_BRANCH', entityType: 'BRANCH',
    entityId: branch._id, entityName: branch.name, academyId,
  });

  return sendSuccess(res, { data: branch, message: 'تم إضافة الفرع بنجاح', statusCode: 201 });
};

// ─── PATCH /api/v1/branches/:id ───────────────────────────────────────────────
// تعديل البيانات/الترتيب، الإيقاف والتفعيل، وجعله الفرع الرئيسي.
const updateBranch = async (req, res, next) => {
  const branch = await Branch.findById(req.params.id);
  // فرع أكاديمية تانية = غير موجود (من غير ما نأكد إنه موجود أصلاً).
  if (!branch || (req.user.role !== 'super_admin'
      && String(branch.academyId) !== String(req.user.academyId))) {
    return next(new AppError('الفرع غير موجود', 404));
  }
  const academyId = branch.academyId;
  const { name, address, phone, whatsapp, order, isActive, isMain } = req.body;

  if (name !== undefined) {
    const newName = clean(name);
    if (newName !== branch.name) {
      const dup = await Branch.findOne({ academyId, name: newName, _id: { $ne: branch._id } }).select('_id');
      if (dup) return next(new AppError('يوجد فرع بنفس الاسم', 409));
      branch.name = newName;
    }
  }
  if (address !== undefined) branch.address = clean(address);
  if (phone !== undefined) branch.phone = clean(phone);
  if (whatsapp !== undefined) branch.whatsapp = clean(whatsapp);
  if (order !== undefined) branch.order = Number(order);

  if (isMain === false && branch.isMain) {
    return next(new AppError('اختر فرعاً آخر ليكون الرئيسي بدلاً من إلغاء الصفة من هذا الفرع', 400));
  }

  if (isActive === false && branch.isActive) {
    if (branch.isMain) {
      return next(new AppError('لا يمكن إيقاف الفرع الرئيسي — اجعل فرعاً آخر رئيسياً أولاً', 400));
    }
    const [players, groups, staff, accounts] = await Promise.all([
      Player.countDocuments({ academyId, branchId: branch._id, isActive: true }),
      Group.countDocuments({ academyId, branchId: branch._id, isActive: true }),
      Staff.countDocuments({ academyId, branchId: branch._id, isActive: true }),
      User.countDocuments({ academyId, isActive: true, branchAccess: 'selected', branchIds: branch._id }),
    ]);
    if (players || groups || staff || accounts) {
      const parts = [];
      if (players) parts.push(`${players} لاعب`);
      if (groups) parts.push(`${groups} مجموعة`);
      if (staff) parts.push(`${staff} موظف`);
      if (accounts) parts.push(`${accounts} حساب مستخدم مربوط به`);
      return next(new AppError(
        `لا يمكن إيقاف الفرع — فيه ${parts.join('، ')}. انقلهم لفرع آخر أولاً`,
        400
      ));
    }
    branch.isActive = false;
  } else if (isActive === true) {
    branch.isActive = true;
  }

  if (isMain === true && !branch.isMain) {
    if (!branch.isActive) {
      return next(new AppError('لا يمكن جعل فرع موقوف هو الرئيسي', 400));
    }
    // نشيل الصفة من القديم الأول (الـ unique index بيمنع رئيسيين في نفس اللحظة).
    await Branch.updateMany(
      { academyId, isMain: true, _id: { $ne: branch._id } },
      { $set: { isMain: false } }
    );
    branch.isMain = true;
  }

  try {
    await branch.save();
  } catch (err) {
    if (err && err.code === 11000) return next(new AppError('يوجد فرع بنفس الاسم', 409));
    throw err;
  }
  invalidateAcademyBranches(academyId);

  logger.info(`Branch updated: ${branch.name} (${branch._id}) by ${req.user.email}`);
  logActivity(req, {
    actionType: 'UPDATE_BRANCH', entityType: 'BRANCH',
    entityId: branch._id, entityName: branch.name, academyId,
  });

  return sendSuccess(res, { data: branch, message: 'تم تحديث الفرع بنجاح' });
};

module.exports = { getBranches, createBranch, updateBranch, resolveAcademyId };
