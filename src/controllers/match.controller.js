const Match = require('../models/match.model');
const Player = require('../models/player.model');
const AppError = require('../utils/AppError');
const { sendSuccess, sendPaginated } = require('../utils/apiResponse');
const logger = require('../utils/logger');
const { logActivity } = require('../utils/activityLogger');
const { notify } = require('../utils/notificationService');
const { matchRevenueTotal } = require('../utils/matchRevenue');
const {
  scopeFilter, assertRecordBranch, resolveWriteBranch, applyWriteBranch, accessFilter, canSeeRecordBranch,
} = require('../utils/branchScope');

// الفروع: المباراة ممكن تبقى لفرع أو عامة (branchId = null، مباراة للأكاديمية كلها).
// المباراة العامة بتظهر لكل الفروع، وموظف الفرع بيضيف/يدير لاعبين فروعه بس فيها،
// لكن تعديلها أو حذفها لمدير الأكاديمية أو موظف كل الفروع.
const MATCH_OTHER_BRANCH = 'هذه المباراة تابعة لفرع ليس لديك صلاحية عليه';

// إعدادات المباراة القابلة للتعديل من فورم الإنشاء/التعديل.
const applyFeeSettings = (match, body) => {
  if (body.countsAsSession !== undefined) match.countsAsSession = body.countsAsSession === true || body.countsAsSession === 'true';
  if (body.hasFee !== undefined) match.hasFee = body.hasFee === true || body.hasFee === 'true';
  if (body.feeAmount !== undefined) {
    const n = Number(body.feeAmount);
    match.feeAmount = body.feeAmount === null || body.feeAmount === '' || !Number.isFinite(n) ? null : n;
  }
  if (body.addToRevenue !== undefined) match.addToRevenue = body.addToRevenue === true || body.addToRevenue === 'true';
  // بلا اشتراك ⇒ لا قيمة ولا إيرادات.
  if (!match.hasFee) {
    match.feeAmount = null;
    match.addToRevenue = false;
  }
};

// نفس نمط الألبوم/المتجر/المجموعات: super_admin وحده يمرّر academyId صراحةً،
// وكل من عداه مُقيَّد حتمياً بأكاديميته.
const resolveAcademyFilter = (req) => {
  if (req.user.role === 'super_admin') {
    if (!req.query.academyId) {
      throw new AppError('معرّف الأكاديمية مطلوب', 400);
    }
    return req.query.academyId;
  }
  return req.user.academyId;
};

const assertAccess = (req, match, { write = false } = {}) => {
  if (
    req.user.role !== 'super_admin' &&
    match.academyId.toString() !== req.user.academyId?.toString()
  ) {
    throw new AppError('ليس لديك صلاحية للوصول إلى هذه المباراة', 403);
  }
  assertRecordBranch(req, match, { message: MATCH_OTHER_BRANCH, includeGeneral: !write });
};

/**
 * JSON المباريات للمستخدم: في المباراة العامة موظف الفرع المقصور بيشوف لاعبين فروعه
 * بس (الـ ids والمدفوعات والتذكيرات) — مدير الأكاديمية/كل الفروع بيشوف كله.
 */
const visibleMatches = async (req, matches) => {
  const json = matches.map((m) => m.toJSON());
  const access = accessFilter(req.user);
  if (!Object.keys(access).length) return json;
  const allIds = [...new Set(json.flatMap((m) => m.playerIds || []))];
  const visible = new Set((await Player.find({ _id: { $in: allIds }, ...access }).select('_id').lean())
    .map((pl) => String(pl._id)));
  return json.map((m) => ({
    ...m,
    playerIds: (m.playerIds || []).filter((id) => visible.has(id)),
    payments: (m.payments || []).filter((pay) => visible.has(pay.playerId)),
    reminderLog: (m.reminderLog || []).filter((r) => visible.has(r.playerId)),
  }));
};
const visibleMatch = async (req, match) => (await visibleMatches(req, [match]))[0];

/** اللاعب ده من فروع المستخدم؟ (للإضافة/الإزالة/الدفع في مباراة) */
const assertPlayerInUserBranches = async (req, playerId) => {
  const player = await Player.findById(playerId).select('branchId').lean();
  if (player && !canSeeRecordBranch(req.user, player.branchId)) {
    throw new AppError('هذا اللاعب تابع لفرع ليس لديك صلاحية عليه', 403);
  }
};

// ─── GET /matches ─────────────────────────────────────────────────────────────
const getMatches = async (req, res, next) => {
  const academyId = resolveAcademyFilter(req);
  const page = Math.max(1, parseInt(req.query.page) || 1);
  const limit = Math.min(60, Math.max(1, parseInt(req.query.limit) || 20));
  const skip = (page - 1) * limit;

  const filter = { academyId, ...scopeFilter(req, { includeGeneral: true }) };
  if (req.query.sport) filter.sport = req.query.sport;

  const [items, total] = await Promise.all([
    Match.find(filter)
      .sort({ date: -1, time: -1 })
      .skip(skip)
      .limit(limit),
    Match.countDocuments(filter),
  ]);

  return sendPaginated(res, {
    data: await visibleMatches(req, items),
    total,
    page,
    limit,
    message: 'تم جلب المباريات بنجاح',
  });
};

// ─── GET /matches/:id ──────────────────────────────────────────────────────────
const getMatch = async (req, res, next) => {
  const match = await Match.findById(req.params.id);
  if (!match) return next(new AppError('المباراة غير موجودة', 404));
  assertAccess(req, match);

  // في المباراة العامة موظف الفرع بيشوف لاعبين فروعه بس.
  const players = await Player.find({ _id: { $in: match.playerIds }, ...accessFilter(req.user) }).select(
    'fullName playerCode image_url parentPhone parentName'
  );

  return sendSuccess(res, {
    data: { match: await visibleMatch(req, match), players: players.map((p) => p.toJSON()) },
    message: 'تم جلب تفاصيل المباراة بنجاح',
  });
};

// ─── POST /matches ─────────────────────────────────────────────────────────────
const createMatch = async (req, res, next) => {
  const academyId =
    req.user.role === 'super_admin' && req.body.academyId
      ? req.body.academyId
      : req.user.academyId;

  // الفرع: المبعوت/المختار، أو null صريح = مباراة عامة، أو فرع الموظف المقصور، أو الرئيسي.
  const branch = applyWriteBranch({}, await resolveWriteBranch(req, academyId, { allowGeneral: true }));
  const match = await Match.create({
    academyId,
    ...branch,
    sport: req.body.sport || null,
    name: String(req.body.name || '').trim(),
    location: String(req.body.location || '').trim(),
    date: req.body.date,
    time: req.body.time,
    notes: String(req.body.notes || '').trim(),
  });
  applyFeeSettings(match, req.body);
  await match.save();

  logger.info(`Match created: ${match._id} (academy ${academyId})`);
  logActivity(req, {
    actionType: 'CREATE_MATCH', entityType: 'MATCH',
    entityId: match._id, entityName: match.name, academyId,
  });
  return sendSuccess(res, {
    data: await visibleMatch(req, match),
    message: 'تم إنشاء المباراة بنجاح',
    statusCode: 201,
  });
};

// ─── PUT /matches/:id ──────────────────────────────────────────────────────────
const updateMatch = async (req, res, next) => {
  const match = await Match.findById(req.params.id);
  if (!match) return next(new AppError('المباراة غير موجودة', 404));
  assertAccess(req, match, { write: true });

  const allowed = ['name', 'location', 'date', 'time', 'notes', 'sport'];
  allowed.forEach((field) => {
    if (req.body[field] !== undefined) {
      match[field] = typeof req.body[field] === 'string' ? req.body[field].trim() : req.body[field];
    }
  });
  applyFeeSettings(match, req.body);
  await match.save();

  logActivity(req, {
    actionType: 'UPDATE_MATCH', entityType: 'MATCH',
    entityId: match._id, entityName: match.name, academyId: match.academyId,
  });
  return sendSuccess(res, { data: await visibleMatch(req, match), message: 'تم تحديث المباراة بنجاح' });
};

// ─── DELETE /matches/:id ───────────────────────────────────────────────────────
const deleteMatch = async (req, res, next) => {
  const match = await Match.findById(req.params.id);
  if (!match) return next(new AppError('المباراة غير موجودة', 404));
  assertAccess(req, match, { write: true });

  await match.deleteOne();

  logActivity(req, {
    actionType: 'DELETE_MATCH', entityType: 'MATCH',
    entityId: match._id, entityName: match.name, academyId: match.academyId,
  });
  return sendSuccess(res, { message: 'تم حذف المباراة بنجاح' });
};

// ─── POST /matches/:id/players ─────────────────────────────────────────────────
const addPlayers = async (req, res, next) => {
  const match = await Match.findById(req.params.id);
  if (!match) return next(new AppError('المباراة غير موجودة', 404));
  assertAccess(req, match);

  const ids = Array.isArray(req.body.playerIds) ? req.body.playerIds : [];
  if (ids.length === 0) return next(new AppError('قائمة اللاعبين مطلوبة', 400));

  // موظف الفرع يضيف لاعبين من فروعه بس (ومن نفس الأكاديمية).
  const allowedIds = new Set((await Player.find({
    _id: { $in: ids.filter((id) => require('mongoose').isValidObjectId(String(id))) },
    academyId: match.academyId,
    ...accessFilter(req.user),
  }).select('_id').lean()).map((p) => String(p._id)));
  if (ids.some((id) => !allowedIds.has(String(id)))) {
    return next(new AppError('بعض اللاعبين تابعين لفرع ليس لديك صلاحية عليه', 403));
  }
  const existing = new Set(match.playerIds.map((id) => id.toString()));
  const added = ids.map(String).filter((id) => !existing.has(id));
  match.playerIds = Array.from(new Set([...existing, ...added]));
  await match.save();

  // إشعار اللاعبين المضافين حديثاً فقط (لا تكرار لمن كان مسجّلاً).
  const where = match.location ? ` في ${match.location}` : '';
  for (const playerId of added) {
    notify({
      recipientType: 'player', recipientId: playerId, academyId: match.academyId,
      type: 'MATCH_ADDED', title: 'تم تسجيلك في مباراة',
      body: `${match.name} — يوم ${match.date} الساعة ${match.time}${where}`,
      meta: { matchId: match._id.toString(), date: match.date, time: match.time },
    });
  }

  return sendSuccess(res, { data: await visibleMatch(req, match), message: 'تمت إضافة اللاعبين بنجاح' });
};

// ─── DELETE /matches/:id/players/:playerId ─────────────────────────────────────
const removePlayer = async (req, res, next) => {
  const match = await Match.findById(req.params.id);
  if (!match) return next(new AppError('المباراة غير موجودة', 404));
  assertAccess(req, match);

  await assertPlayerInUserBranches(req, req.params.playerId);
  match.playerIds = match.playerIds.filter(
    (id) => id.toString() !== req.params.playerId
  );
  match.payments = match.payments.filter(
    (p) => p.playerId.toString() !== req.params.playerId
  );
  await match.save();

  return sendSuccess(res, { data: await visibleMatch(req, match), message: 'تمت إزالة اللاعب بنجاح' });
};

// ─── POST /matches/:id/reminders/:playerId ─────────────────────────────────────
// يوثّق فقط أنه تم فتح واتساب من جهة العميل — لا يرسل رسالة فعلياً.
const logReminder = async (req, res, next) => {
  const match = await Match.findById(req.params.id);
  if (!match) return next(new AppError('المباراة غير موجودة', 404));
  assertAccess(req, match);

  await assertPlayerInUserBranches(req, req.params.playerId);
  match.reminderLog.push({ playerId: req.params.playerId, sentAt: new Date() });
  await match.save();

  return sendSuccess(res, { data: await visibleMatch(req, match), message: 'تم تسجيل التذكير بنجاح' });
};

// ─── POST /matches/:id/payments/:playerId ──────────────────────────────────────
// تسجيل دفع اللاعب لاشتراك المباراة (بقيمة الاشتراك الحالية).
const markPaid = async (req, res, next) => {
  const match = await Match.findById(req.params.id);
  if (!match) return next(new AppError('المباراة غير موجودة', 404));
  assertAccess(req, match);
  if (!match.hasFee) return next(new AppError('هذه المباراة بلا اشتراك', 400));
  if (match.feeAmount == null) return next(new AppError('اكتب قيمة اشتراك المباراة أولاً', 400));
  const pid = req.params.playerId;
  await assertPlayerInUserBranches(req, pid);
  if (!match.playerIds.some((id) => id.toString() === pid)) {
    return next(new AppError('اللاعب غير مسجّل في هذه المباراة', 400));
  }
  if (!match.payments.some((p) => p.playerId.toString() === pid)) {
    match.payments.push({ playerId: pid, amount: match.feeAmount, paidAt: new Date() });
    await match.save();
  }
  return sendSuccess(res, { data: await visibleMatch(req, match), message: 'تم تسجيل الدفع' });
};

// ─── DELETE /matches/:id/payments/:playerId ────────────────────────────────────
const unmarkPaid = async (req, res, next) => {
  const match = await Match.findById(req.params.id);
  if (!match) return next(new AppError('المباراة غير موجودة', 404));
  assertAccess(req, match);
  await assertPlayerInUserBranches(req, req.params.playerId);
  match.payments = match.payments.filter((p) => p.playerId.toString() !== req.params.playerId);
  await match.save();
  return sendSuccess(res, { data: await visibleMatch(req, match), message: 'تم إلغاء تسجيل الدفع' });
};

// ─── GET /matches/revenue?startDate&endDate&sport ──────────────────────────────
// إيرادات اشتراكات المباريات (للتقارير المالية) — بتاريخ الدفع.
const getMatchRevenue = async (req, res) => {
  const academyId = resolveAcademyFilter(req);
  const mongoose = require('mongoose');
  const from = req.query.startDate ? new Date(req.query.startDate) : null;
  let to = null;
  if (req.query.endDate) {
    to = new Date(req.query.endDate);
    to.setHours(23, 59, 59, 999);
  }
  const total = await matchRevenueTotal({
    academyMatch: { academyId: new mongoose.Types.ObjectId(academyId.toString()), ...scopeFilter(req) },
    from, to,
    sport: req.query.sport || null,
  });
  return sendSuccess(res, { data: { total }, message: 'تم جلب إيرادات المباريات' });
};

// ─── GET /player/matches (بوابة اللاعب) ─────────────────────────────────────────
// مباريات اللاعب المسجّل فيها: القادمة (اليوم فما بعد) تصاعدياً، والسابقة تنازلياً.
// ?today=YYYY-MM-DD من جهاز اللاعب لأن match.date نص محلي.
const getPlayerMatches = async (req, res) => {
  const pad2 = (n) => String(n).padStart(2, '0');
  const d = new Date();
  const today = /^\d{4}-\d{2}-\d{2}$/.test(req.query.today || '')
    ? req.query.today
    : `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  const matches = await Match.find({ academyId: req.player.academyId, playerIds: req.player._id })
    .select('name location date time notes sport')
    .lean();
  const toItem = (m) => ({
    _id: m._id.toString(), name: m.name, location: m.location || '',
    date: m.date, time: m.time, notes: m.notes || '', sport: m.sport || null,
  });
  const upcoming = matches.filter((m) => m.date >= today)
    .sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time)).map(toItem);
  const past = matches.filter((m) => m.date < today)
    .sort((a, b) => (b.date + b.time).localeCompare(a.date + a.time)).slice(0, 30).map(toItem);
  return sendSuccess(res, {
    data: { upcoming, past, upcomingCount: upcoming.length },
    message: 'تم جلب المباريات بنجاح',
  });
};

module.exports = {
  getPlayerMatches,
  markPaid,
  unmarkPaid,
  getMatchRevenue,
  getMatches,
  getMatch,
  createMatch,
  updateMatch,
  deleteMatch,
  addPlayers,
  removePlayer,
  logReminder,
};
