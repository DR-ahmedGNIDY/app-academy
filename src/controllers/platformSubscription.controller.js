const AcademySubscription = require('../models/academySubscription.model');
const Academy = require('../models/academy.model');
const Player = require('../models/player.model');
const PlatformSubscriptionRecord = require('../models/platformSubscriptionRecord.model');
const AppError = require('../utils/AppError');
const { sendSuccess, sendPaginated } = require('../utils/apiResponse');
const { logActivity } = require('../utils/activityLogger');
const logger = require('../utils/logger');
const { cairoDateStr, normalizeArabic } = require('../utils/assistant/tools');
const {
  asBool, isPaidPlan, currencyOf, packageSizeOf, everSubscribed, classifySubscription,
  activationStart, parsePayment, revenueRange, buildRevenue,
} = require('../utils/platformSubscriptions');

// عدد الأشهر المسموح بها للباقات (يطابق واجهة اختيار الباقة في التطبيق).
const ALLOWED_DURATION_MONTHS = [1, 3, 6, 12];

// تطبيع مدة الاشتراك بالأشهر القادمة من الطلب (اختيارية وغير كاسرة).
const normalizeDurationMonths = (value) => {
  const n = Number(value);
  return ALLOWED_DURATION_MONTHS.includes(n) ? n : null;
};

// حساب تاريخ النهاية من تاريخ بداية معطى.
// - إذا مُرّرت مدة صريحة بالأشهر (durationMonths) تُستخدم مباشرة (1/3/6/12).
// - وإلا يُرجَع للسلوك القديم حسب الباقة (شهر/سنة) للحفاظ على التوافق.
const computeEndDate = (startDate, plan, durationMonths) => {
  const end = new Date(startDate);
  const months = normalizeDurationMonths(durationMonths);
  if (months != null) {
    end.setMonth(end.getMonth() + months);
    return end;
  }
  if (plan === 'month') end.setMonth(end.getMonth() + 1);
  else if (plan === 'year') end.setFullYear(end.getFullYear() + 1);
  else end.setDate(end.getDate() + 7); // احتياطي (trial)
  return end;
};

// يبني تمثيل صف موحّد للأكاديمية + اشتراكها.
const buildRow = (academy, sub, playerCount) => {
  const s = sub || null;
  return {
    academyId: academy._id.toString(),
    academyName: academy.name,
    isActive: academy.isActive,
    playerCount,
    currency: currencyOf(academy.currency),
    ...classifySubscription(s),
    subscription: s
      ? {
          _id: s._id.toString(),
          status: s.effectiveStatus(),
          rawStatus: s.status,
          plan: s.plan,
          maxPlayers: s.maxPlayers,
          durationMonths: s.durationMonths ?? null,
          packageSize: packageSizeOf(s.packageSize, s.maxPlayers),
          startDate: s.startDate,
          endDate: s.endDate,
          daysRemaining: s.daysRemaining,
          playerPortalEnabled: s.playerPortalEnabled === true,
          aiAssistantEnabled: s.aiAssistantEnabled === true,
          aiDailyLimit: s.aiDailyLimit ?? 15,
        }
      : null,
  };
};

// GET /api/v1/platform/subscriptions — كل الأكاديميات وحالات اشتراكاتها.
const listAcademiesSubscriptions = async (req, res, next) => {
  const [academies, subs, counts] = await Promise.all([
    Academy.find({}).sort({ created_at: -1 }),
    AcademySubscription.find({}),
    Player.aggregate([
      { $match: { isActive: true } },
      { $group: { _id: '$academyId', count: { $sum: 1 } } },
    ]),
  ]);

  const subByAcademy = new Map(subs.map((s) => [s.academyId.toString(), s]));
  const countByAcademy = new Map(counts.map((c) => [c._id.toString(), c.count]));

  const rows = academies.map((a) =>
    buildRow(a, subByAcademy.get(a._id.toString()), countByAcademy.get(a._id.toString()) || 0)
  );

  return sendSuccess(res, { data: rows, message: 'تم جلب الاشتراكات بنجاح' });
};

// يضمن وجود وثيقة اشتراك للأكاديمية (ينشئ واحدة إن غابت — احتياط للأكاديميات القديمة).
const ensureSubscription = async (academyId) => {
  let sub = await AcademySubscription.findOne({ academyId });
  if (!sub) {
    const now = new Date();
    sub = await AcademySubscription.create({
      academyId,
      status: 'expired',
      plan: 'trial',
      maxPlayers: 0,
      startDate: now,
      endDate: now,
      history: [],
    });
  }
  return sub;
};

// POST /api/v1/platform/subscriptions/:academyId/activate
// body: { plan: 'month'|'year', maxPlayers, durationMonths?, packageSize?, startFrom?,
//         amount?, paid?, paidOn?, note?, requestId? }
// يسجّل سطراً في سجل الاشتراكات؛ يدخل الإيرادات فقط إذا كان paid.
const activateSubscription = async (req, res, next) => {
  const { academyId } = req.params;
  const { plan, durationMonths, playerPortalEnabled, startFrom, requestId } = req.body;
  const maxPlayers = Number(req.body.maxPlayers);

  const academy = await Academy.findById(academyId).select('name currency');
  if (!academy) return next(new AppError('الأكاديمية غير موجودة', 404));

  const payment = parsePayment(req.body);
  if (payment.error) return next(new AppError(payment.error, 400));

  const sub = await ensureSubscription(academyId);

  const now = new Date();
  const months = normalizeDurationMonths(durationMonths);
  const startDate = activationStart(sub, startFrom, now);
  const endDate = computeEndDate(startDate, plan, months);
  const packageSize = packageSizeOf(req.body.packageSize, maxPlayers);
  const portal = playerPortalEnabled !== undefined ? asBool(playerPortalEnabled) : sub.playerPortalEnabled === true;

  // السطر أولاً: الفهرس الفريد على requestId يمنع تفعيلين من ضغطة مكررة.
  let record;
  try {
    record = await PlatformSubscriptionRecord.create({
      academyId,
      academyName: academy.name,
      kind: everSubscribed(sub) ? 'renewal' : 'new',
      packageSize,
      maxPlayers,
      durationMonths: months ?? (plan === 'year' ? 12 : 1),
      startDate,
      endDate,
      portalIncluded: portal,
      currency: currencyOf(academy.currency),
      ...payment,
      date: cairoDateStr(now),
      note: req.body.note || '',
      historyAt: now,
      ...(requestId ? { requestId } : {}),
      createdBy: req.user._id,
      createdByName: req.user.name || '',
    });
  } catch (err) {
    if (err.code !== 11000) throw err;
    return sendSuccess(res, {
      data: buildRow(academy, sub, undefined).subscription,
      message: 'الاشتراك مسجّل بالفعل',
    });
  }

  sub.status = 'active';
  sub.plan = plan;
  sub.maxPlayers = maxPlayers;
  sub.packageSize = packageSize;
  if (months != null) sub.durationMonths = months;
  sub.startDate = startDate;
  sub.endDate = endDate;
  // خيار "Enable Player Portal" داخل نافذة التفعيل — اختياري وغير كاسر:
  // إن لم يُرسَل تبقى القيمة الحالية كما هي.
  if (playerPortalEnabled !== undefined) {
    sub.playerPortalEnabled = playerPortalEnabled === true || playerPortalEnabled === 'true';
  }
  sub.history.push({
    action: 'ACTIVATED',
    plan,
    maxPlayers,
    startDate,
    endDate,
    changedBy: req.user._id,
    changedByName: req.user.name || '',
    note: 'تفعيل اشتراك من الإدارة',
    changedAt: now,
  });
  try {
    await sub.save();
  } catch (err) {
    // لا نترك إيراداً لاشتراك لم يُفعَّل.
    await PlatformSubscriptionRecord.deleteOne({ _id: record._id }).catch(() => {});
    throw err;
  }

  logger.info(`Subscription activated for academy ${academyId}: ${plan}, max ${maxPlayers}`);
  logActivity(req, {
    actionType: 'ACTIVATE_SUBSCRIPTION',
    entityType: 'PLATFORM_SUBSCRIPTION',
    entityId: sub._id,
    entityName: academy.name,
    academyId,
  });

  return sendSuccess(res, {
    data: buildRow(academy, sub, undefined).subscription,
    message: 'تم تفعيل الاشتراك بنجاح',
  });
};

// التعديل يُحدّث سطر الفترة نفسها (العدد/المدة/التواريخ) دون المبلغ أو الدفع.
// وإن حوّل أكاديمية لم تشترك قط إلى باقة يُنشأ لها سطر غير مدفوع.
const syncRecordAfterEdit = async ({ req, academy, sub, wasSubscribed, oldEndDate, now }) => {
  if (!isPaidPlan(sub.plan)) return;
  const period = {
    packageSize: sub.packageSize,
    maxPlayers: sub.maxPlayers,
    durationMonths: sub.durationMonths ?? (sub.plan === 'year' ? 12 : 1),
    startDate: sub.startDate,
    endDate: sub.endDate,
  };
  try {
    if (wasSubscribed) {
      await PlatformSubscriptionRecord.findOneAndUpdate(
        { academyId: sub.academyId, endDate: oldEndDate, voided: false },
        { $set: period },
        { sort: { historyAt: -1 } }
      );
      return;
    }
    await PlatformSubscriptionRecord.create({
      ...period,
      academyId: sub.academyId,
      academyName: academy.name,
      portalIncluded: sub.playerPortalEnabled === true,
      currency: currencyOf(academy.currency),
      date: cairoDateStr(now),
      historyAt: now,
      createdBy: req.user._id,
      createdByName: req.user.name || '',
    });
  } catch (err) {
    // الاشتراك نفسه اتحفظ؛ لا نُفشل التعديل بسبب السجل.
    logger.error(`[PLATFORM-SUB] record sync failed for academy ${sub.academyId}: ${err.message}`);
  }
};

// PATCH /api/v1/platform/subscriptions/:academyId
// body: { plan?, maxPlayers?, status? } — تعديل بدون إنشاء اشتراك جديد + تسجيل في History.
const updateSubscription = async (req, res, next) => {
  const { academyId } = req.params;
  const { plan, maxPlayers, durationMonths, playerPortalEnabled } = req.body;
  let { status } = req.body;

  const academy = await Academy.findById(academyId).select('name currency');
  if (!academy) return next(new AppError('الأكاديمية غير موجودة', 404));

  const sub = await ensureSubscription(academyId);
  const now = new Date();
  let action = 'UPDATED';
  const months = normalizeDurationMonths(durationMonths);
  const wasSubscribed = everSubscribed(sub);
  const oldEndDate = sub.endDate;

  // أكاديمية لم تشترك قط: "نشط" بلا باقة تعني التجربة (نوافذ التعديل القديمة
  // ترسل active مع أي حفظ فكانت تحوّل التجريبي إلى نشط).
  if (status === 'active' && !wasSubscribed && sub.plan === 'trial' && plan === undefined) status = 'trial';

  if (plan !== undefined) sub.plan = plan;

  // إعادة حساب تاريخ النهاية عند تمرير مدة صريحة (1/3/6/12) أو تغيير الباقة.
  if (months != null) {
    sub.durationMonths = months;
    sub.endDate = computeEndDate(sub.startDate || now, sub.plan, months);
    if (sub.effectiveStatus() !== 'active' && new Date() <= sub.endDate) sub.status = 'active';
  } else if (plan === 'month' || plan === 'year') {
    sub.endDate = computeEndDate(sub.startDate || now, plan);
    if (sub.effectiveStatus() !== 'active' && new Date() <= sub.endDate) sub.status = 'active';
  }

  if (maxPlayers !== undefined) {
    sub.maxPlayers = Number(maxPlayers);
    sub.packageSize = packageSizeOf(req.body.packageSize, maxPlayers);
  }

  if (status !== undefined && status !== sub.status) {
    sub.status = status;
    if (status === 'suspended') action = 'SUSPENDED';
    else if (status === 'active' || status === 'trial') action = 'REACTIVATED';
  }

  // تعديل ميزة بوابة اللاعب بشكل مستقل عن حالة الاشتراك.
  if (playerPortalEnabled !== undefined) {
    sub.playerPortalEnabled = playerPortalEnabled === true || playerPortalEnabled === 'true';
  }

  sub.history.push({
    action,
    plan: sub.plan,
    maxPlayers: sub.maxPlayers,
    startDate: sub.startDate,
    endDate: sub.endDate,
    changedBy: req.user._id,
    changedByName: req.user.name || '',
    note: 'تعديل اشتراك من الإدارة',
    changedAt: now,
  });
  await sub.save();
  await syncRecordAfterEdit({ req, academy, sub, wasSubscribed, oldEndDate, now });

  logger.info(`Subscription updated for academy ${academyId}`);
  logActivity(req, {
    actionType: 'UPDATE_SUBSCRIPTION',
    entityType: 'PLATFORM_SUBSCRIPTION',
    entityId: sub._id,
    entityName: academy.name,
    academyId,
  });

  return sendSuccess(res, {
    data: buildRow(academy, sub, undefined).subscription,
    message: 'تم تعديل الاشتراك بنجاح',
  });
};

// PATCH /api/v1/platform/subscriptions/:academyId/player-portal
// body: { enabled: boolean } — تفعيل/تعطيل بوابة اللاعب في أي وقت
// دون المساس بحالة الاشتراك أو باقته أو تواريخه.
const setPlayerPortal = async (req, res, next) => {
  const { academyId } = req.params;
  const enabled = req.body.enabled === true || req.body.enabled === 'true';

  const academy = await Academy.findById(academyId).select('name');
  if (!academy) return next(new AppError('الأكاديمية غير موجودة', 404));

  const sub = await ensureSubscription(academyId);
  const now = new Date();

  sub.playerPortalEnabled = enabled;
  sub.history.push({
    action: enabled ? 'PORTAL_ENABLED' : 'PORTAL_DISABLED',
    plan: sub.plan,
    maxPlayers: sub.maxPlayers,
    startDate: sub.startDate,
    endDate: sub.endDate,
    changedBy: req.user._id,
    changedByName: req.user.name || '',
    note: enabled ? 'تفعيل بوابة اللاعب من الإدارة' : 'تعطيل بوابة اللاعب من الإدارة',
    changedAt: now,
  });
  await sub.save();

  logger.info(`Player portal ${enabled ? 'enabled' : 'disabled'} for academy ${academyId}`);
  logActivity(req, {
    actionType: 'UPDATE_SUBSCRIPTION',
    entityType: 'PLATFORM_SUBSCRIPTION',
    entityId: sub._id,
    entityName: academy.name,
    academyId,
  });

  return sendSuccess(res, {
    data: buildRow(academy, sub, undefined).subscription,
    message: enabled ? 'تم تفعيل بوابة اللاعب' : 'تم تعطيل بوابة اللاعب',
  });
};

// PATCH /api/v1/platform/subscriptions/:academyId/ai-assistant
// body: { enabled?: boolean, dailyLimit?: number } — المساعد الذكي (ميزة مدفوعة)
const setAiAssistant = async (req, res, next) => {
  const { academyId } = req.params;
  const academy = await Academy.findById(academyId).select('name');
  if (!academy) return next(new AppError('الأكاديمية غير موجودة', 404));

  const sub = await ensureSubscription(academyId);
  const now = new Date();
  const base = {
    plan: sub.plan, maxPlayers: sub.maxPlayers, startDate: sub.startDate, endDate: sub.endDate,
    changedBy: req.user._id, changedByName: req.user.name || '', changedAt: now,
  };
  const messages = [];

  if (req.body.enabled !== undefined) {
    const enabled = req.body.enabled === true || req.body.enabled === 'true';
    if (enabled !== (sub.aiAssistantEnabled === true)) {
      sub.aiAssistantEnabled = enabled;
      sub.history.push({
        ...base,
        action: enabled ? 'AI_ENABLED' : 'AI_DISABLED',
        note: enabled ? 'تفعيل المساعد الذكي' : 'تعطيل المساعد الذكي',
      });
    }
    messages.push(enabled ? 'تم تفعيل المساعد الذكي' : 'تم تعطيل المساعد الذكي');
  }
  if (req.body.dailyLimit !== undefined) {
    const limit = parseInt(req.body.dailyLimit, 10);
    if (limit !== sub.aiDailyLimit) {
      sub.history.push({ ...base, action: 'AI_LIMIT_CHANGED', note: `الحد اليومي ${sub.aiDailyLimit ?? 15} ← ${limit}` });
      sub.aiDailyLimit = limit;
    }
    messages.push(`الحد اليومي ${limit} رسالة`);
  }
  await sub.save();

  logger.info(`AI assistant updated for academy ${academyId}: enabled=${sub.aiAssistantEnabled} limit=${sub.aiDailyLimit}`);
  logActivity(req, {
    actionType: 'UPDATE_SUBSCRIPTION',
    entityType: 'PLATFORM_SUBSCRIPTION',
    entityId: sub._id,
    entityName: academy.name,
    academyId,
  });

  return sendSuccess(res, {
    data: buildRow(academy, sub, undefined).subscription,
    message: messages.join(' — ') || 'لا توجد تغييرات',
  });
};

// GET /api/v1/platform/subscriptions/:academyId/history
const getSubscriptionHistory = async (req, res, next) => {
  const { academyId } = req.params;
  const sub = await AcademySubscription.findOne({ academyId });
  if (!sub) return next(new AppError('لا يوجد اشتراك لهذه الأكاديمية', 404));
  return sendSuccess(res, { data: sub.history || [], message: 'تم جلب سجل الاشتراك بنجاح' });
};

// GET /platform/subscriptions/records?search&state=paid|unpaid|voided&academyId&from&to&page&limit
const listRecords = async (req, res) => {
  const { state, academyId, from, to, search } = req.query;
  const filter = {};
  if (academyId) filter.academyId = academyId;
  if (state === 'voided') filter.voided = true;
  else if (state === 'paid' || state === 'unpaid') Object.assign(filter, { voided: false, paid: state === 'paid' });
  if (from || to) filter.date = { ...(from ? { $gte: from } : {}), ...(to ? { $lte: to } : {}) };

  const q = normalizeArabic(search);
  const all = await PlatformSubscriptionRecord.find(filter).sort({ historyAt: -1 }).lean();
  const rows = q ? all.filter((r) => normalizeArabic(r.academyName).includes(q)) : all;

  const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 30, 1), 100);
  return sendPaginated(res, {
    data: rows.slice((page - 1) * limit, page * limit),
    total: rows.length,
    page,
    limit,
    message: 'تم جلب سجل الاشتراكات بنجاح',
  });
};

// PATCH /platform/subscriptions/records/:id — body: { paid?, paidOn?, amount?, note?, voided? }
const updateRecord = async (req, res, next) => {
  const record = await PlatformSubscriptionRecord.findById(req.params.id);
  if (!record) return next(new AppError('السطر غير موجود', 404));

  const { voided, note } = req.body;
  if (voided !== undefined) record.voided = asBool(voided);
  const editsPayment = ['paid', 'paidOn', 'amount'].some((k) => req.body[k] !== undefined);
  if (editsPayment) {
    if (record.voided) return next(new AppError('السطر ملغي — رجّعه الأول', 400));
    const payment = parsePayment(req.body, { current: record });
    if (payment.error) return next(new AppError(payment.error, 400));
    record.set(payment);
  }
  if (note !== undefined) record.note = note;
  await record.save();

  logger.info(`Platform record ${record._id}: paid=${record.paid} amount=${record.amount} voided=${record.voided} by ${req.user._id}`);
  // لا logActivity هنا: سجل النشاط يراه مدير الأكاديمية، ومدفوعات المنصة لا تخصّه.
  return sendSuccess(res, { data: record, message: 'تم حفظ التعديل' });
};

// GET /platform/subscriptions/revenue?from&to — لكل عملة على حدة.
const getRevenue = async (req, res, next) => {
  const range = revenueRange(req.query.from, req.query.to);
  if (range.error) return next(new AppError(range.error, 400));
  const records = await PlatformSubscriptionRecord.find({ voided: false })
    .select('academyId academyName packageSize currency amount paid paidOn date voided')
    .lean();
  return sendSuccess(res, {
    data: { from: range.fromStr, to: range.toStr, currencies: buildRevenue(records, range) },
    message: 'تم جلب الإيرادات بنجاح',
  });
};

module.exports = {
  listRecords,
  updateRecord,
  getRevenue,
  listAcademiesSubscriptions,
  activateSubscription,
  updateSubscription,
  setPlayerPortal,
  setAiAssistant,
  getSubscriptionHistory,
};
