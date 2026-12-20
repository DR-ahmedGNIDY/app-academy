const Notification = require('../models/notification.model');
const AppError = require('../utils/AppError');
const { sendSuccess } = require('../utils/apiResponse');
const { scopeFilter, canSeeRecordBranch } = require('../utils/branchScope');

// الفروع (جهة الأكاديمية): موظف الفرع بيشوف إشعارات فروعه + الإشعارات العامة (من غير فرع).
const academyBranchFilter = (req) => scopeFilter(req, { includeGeneral: true });

// أنواع إشعارات لا تُعرض في مركز الإشعارات، حسب المستلم.
// - اللاعب: رسائل الأكاديمية تظهر في شاشة المحادثة وعدّادها، لا هنا.
// - الأكاديمية: رسائل اللاعبين تظهر هنا (إشعار واحد مجمّع لكل محادثة).
const HIDDEN_FROM_CENTER = { player: ['NEW_MESSAGE'], academy: [] };
const hiddenTypesFor = (recipientType) => HIDDEN_FROM_CENTER[recipientType] || [];
const centerFilter = (recipientType, recipientId) => {
  const hidden = hiddenTypesFor(recipientType);
  return hidden.length
    ? { recipientType, recipientId, type: { $nin: hidden } }
    : { recipientType, recipientId };
};

// جلب قائمة إشعارات + عدد غير المقروء لمستلم مُحدَّد.
const listFor = async (recipientType, recipientId, res, extra = {}) => {
  const base = { ...centerFilter(recipientType, recipientId), ...extra };
  const [items, unread] = await Promise.all([
    Notification.find(base).sort({ createdAt: -1 }).limit(50),
    Notification.countDocuments({ ...base, isRead: false }),
  ]);
  return sendSuccess(res, {
    data: { items, unread },
    message: 'تم جلب الإشعارات بنجاح',
  });
};

const markOneRead = async (recipientType, recipientId, id, res, next, user = null) => {
  const notif = await Notification.findById(id);
  if (!notif) return next(new AppError('الإشعار غير موجود', 404));
  if (notif.recipientType !== recipientType || notif.recipientId.toString() !== recipientId.toString()) {
    return next(new AppError('ليس لديك صلاحية لهذا الإشعار', 403));
  }
  if (user && !canSeeRecordBranch(user, notif.branchId, { includeGeneral: true })) {
    return next(new AppError('ليس لديك صلاحية لهذا الإشعار', 403));
  }
  if (!notif.isRead) {
    notif.isRead = true;
    await notif.save();
  }
  return sendSuccess(res, { data: notif, message: 'تم تعليم الإشعار كمقروء' });
};

const markAllRead = async (recipientType, recipientId, res, extra = {}) => {
  // نقتصر على الإشعارات المعروضة في المركز حتى لا نُعلّم إشعارات الرسائل
  // المخفيّة (NEW_MESSAGE) كمقروءة عبر هذا الزر.
  await Notification.updateMany(
    { ...centerFilter(recipientType, recipientId), ...extra, isRead: false },
    { $set: { isRead: true } }
  );
  return sendSuccess(res, { message: 'تم تعليم كل الإشعارات كمقروءة' });
};

// ─────────────── جهة الأكاديمية (recipientId = academyId) ───────────────
const getAcademyNotifications = async (req, res, next) => {
  const academyId = req.user.academyId;
  if (!academyId) return next(new AppError('معرّف الأكاديمية مطلوب', 400));
  return listFor('academy', academyId, res, academyBranchFilter(req));
};

const markAcademyNotificationRead = async (req, res, next) => {
  if (!req.user.academyId) return next(new AppError('معرّف الأكاديمية مطلوب', 400));
  return markOneRead('academy', req.user.academyId, req.params.id, res, next, req.user);
};

const markAllAcademyRead = async (req, res, next) => {
  if (!req.user.academyId) return next(new AppError('معرّف الأكاديمية مطلوب', 400));
  return markAllRead('academy', req.user.academyId, res, academyBranchFilter(req));
};

// ─────────────── جهة اللاعب (recipientId = playerId) ───────────────
const getPlayerNotifications = async (req, res) => {
  return listFor('player', req.player._id, res);
};

const markPlayerNotificationRead = async (req, res, next) => {
  return markOneRead('player', req.player._id, req.params.id, res, next);
};

const markAllPlayerRead = async (req, res) => {
  return markAllRead('player', req.player._id, res);
};

module.exports = {
  hiddenTypesFor,
  centerFilter,
  getAcademyNotifications,
  markAcademyNotificationRead,
  markAllAcademyRead,
  getPlayerNotifications,
  markPlayerNotificationRead,
  markAllPlayerRead,
};
