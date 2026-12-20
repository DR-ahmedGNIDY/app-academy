const crypto = require('crypto');
const User = require('../models/user.model');
const DeviceToken = require('../models/deviceToken.model');
const AcademySubscription = require('../models/academySubscription.model');
const Branch = require('../models/branch.model');
const { getUserBranchAccess } = require('../utils/branchScope');
const AppError = require('../utils/AppError');
const { generateToken, generateRefreshToken, verifyRefreshToken } = require('../utils/jwt');
const { sendSuccess } = require('../utils/apiResponse');
const logger = require('../utils/logger');

// اشتراك المنصة على مستوى الأكاديمية (Academy-level) — لا يوجد اشتراك شخصي
// للمدير أو الإداري. نستخرجه دائماً من user.academyId (وليس من أي قيمة يرسلها
// العميل). يُرجع null لـ super_admin (بلا أكاديمية) وللأكاديميات التي لا تملك
// وثيقة اشتراك بعد (قبل الهجرة).
//
// إضافة بحتة: لا تغيّر أي حقل قائم في الردود ولا تكسر أي عميل قديم.
const buildSubscriptionPayload = async (user) => {
  if (!user || user.role === 'super_admin') return null;

  // academyId قد يكون مُحمَّلاً (populate) أو ObjectId خاماً.
  const academyId = user.academyId ? user.academyId._id || user.academyId : null;
  if (!academyId) return null;

  const sub = await AcademySubscription.findOne({ academyId });
  if (!sub) return null;

  return {
    // الحالة الفعلية وليست sub.status الخام — قد يبقى active في DB بعد مرور endDate.
    status: sub.effectiveStatus(),
    plan: sub.plan,
    endDate: sub.endDate,
    daysRemaining: sub.daysRemaining,
  };
};

// فروع المستخدم النشطة (كلها، أو فروعه بس لو موظف مقصور) — التطبيق بيبني منها
// قائمة اختيار الفرع. إضافة بحتة: التطبيقات القديمة بتتجاهلها.
const buildBranchesPayload = async (user) => {
  if (!user || user.role === 'super_admin') return [];
  const academyId = user.academyId ? user.academyId._id || user.academyId : null;
  if (!academyId) return [];
  const access = getUserBranchAccess(user);
  const filter = { academyId, isActive: true };
  if (!access.all) filter._id = { $in: access.branchIds };
  const branches = await Branch.find(filter)
    .sort({ order: 1, created_at: 1 })
    .select('name isMain address phone whatsapp')
    .lean();
  return branches.map((b) => ({
    _id: String(b._id),
    name: b.name,
    is_main: !!b.isMain,
    address: b.address || '',
    phone: b.phone || '',
    whatsapp: b.whatsapp || '',
  }));
};

const loadUserExtras = (user) =>
  Promise.all([buildSubscriptionPayload(user), buildBranchesPayload(user)]);

// بيانات المستخدم في ردود login و GET/PATCH /auth/me — مصدر واحد حتى لا يسقط
// حقل من رد دون الآخر. permissions تخص دور admin فقط (الفرونت يفتح له الشاشات
// حسبها)؛ super_admin و academy_admin غير مقيَّدين بها فتُرسل فارغة.
const buildUserData = (user, subscription, branches = []) => ({
  _id: user._id,
  name: user.name,
  email: user.email,
  role: user.role,
  permissions: user.role === 'admin' ? (user.permissions || []) : [],
  academy_id: user.academyId ? user.academyId._id : null,
  academy_name: user.academyId ? user.academyId.name : null,
  created_at: user.created_at,
  // اشتراك الأكاديمية (Academy-level) — null لـ super_admin أو بلا وثيقة اشتراك.
  subscription,
  // الفروع: all لمدير الأكاديمية ولموظف "كل الفروع"؛ selected + branch_ids للمقصور.
  branch_access: user.role === 'admin' && user.branchAccess === 'selected' ? 'selected' : 'all',
  branch_ids: user.role === 'admin' && user.branchAccess === 'selected'
    ? (user.branchIds || []).map(String)
    : [],
  branches,
});

const login = async (req, res, next) => {
  const { email, password } = req.body;

  const user = await User.findOne({ email }).select('+password').populate('academyId', 'name');

  if (!user || !(await user.comparePassword(password))) {
    return next(new AppError('البريد الإلكتروني أو كلمة المرور غير صحيحة', 401));
  }

  if (!user.isActive) {
    return next(new AppError('تم تعطيل هذا الحساب', 403));
  }

  const token = generateToken(user._id, user.tokenVersion || 0);
  const refreshToken = generateRefreshToken(user._id, user.tokenVersion || 0);

  const [subscription, branches] = await loadUserExtras(user);

  logger.info(`User logged in: ${user.email} [${user.role}]`);

  return res.status(200).json({
    success: true,
    message: 'تم تسجيل الدخول بنجاح',
    token,
    refreshToken,
    data: buildUserData(user, subscription, branches),
  });
};

const logout = async (req, res, next) => {
  return sendSuccess(res, { message: 'تم تسجيل الخروج بنجاح' });
};

const getMe = async (req, res, next) => {
  const user = await User.findById(req.user._id).populate('academyId', 'name');
  if (!user) return next(new AppError('المستخدم غير موجود', 404));

  const [subscription, branches] = await loadUserExtras(user);

  return sendSuccess(res, { data: buildUserData(user, subscription, branches) });
};

// PATCH /api/v1/auth/me — current user updates own profile (name only)
const updateMe = async (req, res, next) => {
  const { name } = req.body;
  const user = await User.findById(req.user._id).populate('academyId', 'name');
  if (!user) return next(new AppError('المستخدم غير موجود', 404));

  if (name) user.name = name;
  await user.save();

  const [subscription, branches] = await loadUserExtras(user);

  logger.info(`Profile updated for user: ${user.email}`);

  return sendSuccess(res, {
    message: 'تم تحديث البيانات بنجاح',
    data: buildUserData(user, subscription, branches),
  });
};

const changePassword = async (req, res, next) => {
  const { currentPassword, newPassword } = req.body;
  const user = await User.findById(req.user._id).select('+password');

  if (!(await user.comparePassword(currentPassword))) {
    return next(new AppError('كلمة المرور الحالية غير صحيحة', 400));
  }

  user.password = newPassword;
  await user.save();

  logger.info(`Password changed for user: ${user.email}`);
  // تغيير كلمة المرور يرفع tokenVersion فتسقط كل الجلسات القديمة (ومنها المحفوظة
  // على أجهزة أخرى). نرجّع توكنات جديدة حتى يبقى الجهاز الحالي مسجّلاً.
  return res.status(200).json({
    success: true,
    message: 'تم تغيير كلمة المرور بنجاح',
    token: generateToken(user._id, user.tokenVersion || 0),
    refreshToken: generateRefreshToken(user._id, user.tokenVersion || 0),
  });
};

// POST /api/v1/auth/delete-account — حذف المستخدم لحسابه بنفسه (متطلب App Store 5.1.1(v)).
// يُعطَّل الحساب ويُجهَّل (بريد/اسم/كلمة مرور) وتُرفع tokenVersion فتسقط كل
// الجلسات، وتُحذف توكنات الإشعارات. بيانات الأكاديمية التشغيلية لا تُمسّ.
const deleteAccount = async (req, res, next) => {
  const { password } = req.body;
  const user = await User.findById(req.user._id).select('+password');
  if (!user) return next(new AppError('المستخدم غير موجود', 404));
  if (user.role === 'super_admin') {
    return next(new AppError('لا يمكن حذف حساب مدير المنصة من التطبيق', 403));
  }
  if (!(await user.comparePassword(password))) {
    return next(new AppError('كلمة المرور غير صحيحة', 400));
  }

  const oldEmail = user.email;
  user.email = `deleted_${user._id}@deleted.nosait.com`;
  user.name = 'حساب محذوف';
  user.permissions = [];
  user.isActive = false;
  user.password = crypto.randomBytes(24).toString('hex'); // يرفع tokenVersion تلقائياً
  await user.save();
  await DeviceToken.deleteMany({ ownerType: 'user', ownerId: user._id });

  logger.info(`Account self-deleted: ${oldEmail} (${user._id})`);
  return sendSuccess(res, { message: 'تم حذف الحساب' });
};

module.exports = { login, logout, getMe, updateMe, changePassword, deleteAccount };

// ─── POST /auth/refresh ───────────────────────────────────────────────────────
// يبدّل refresh token صالحاً بتوكن دخول جديد + refresh token جديد (تدوير)،
// فتبقى الجلسة المحفوظة حيّة طالما استُخدمت خلال مدة صلاحية الـ refresh (30 يوماً).
// يُرفض إذا تغيّرت كلمة المرور بعد إصداره (tokenVersion) أو عُطّل الحساب.
const refresh = async (req, res, next) => {
  const { refreshToken } = req.body;
  let decoded;
  try {
    decoded = verifyRefreshToken(refreshToken);
  } catch (_) {
    return next(new AppError('انتهت الجلسة — سجّل الدخول مرة أخرى', 401));
  }
  if (decoded.type && decoded.type !== 'refresh') {
    return next(new AppError('رمز التجديد غير صحيح', 401));
  }
  const user = await User.findById(decoded.id);
  if (!user) return next(new AppError('المستخدم غير موجود', 401));
  if (!user.isActive) return next(new AppError('تم تعطيل هذا الحساب', 401));
  if ((decoded.tv ?? 0) !== (user.tokenVersion ?? 0)) {
    return next(new AppError('انتهت الجلسة — سجّل الدخول مرة أخرى', 401));
  }
  return res.status(200).json({
    success: true,
    message: 'تم تجديد الجلسة',
    token: generateToken(user._id, user.tokenVersion || 0),
    refreshToken: generateRefreshToken(user._id, user.tokenVersion || 0),
  });
};

module.exports.refresh = refresh;
module.exports.buildUserData = buildUserData;
