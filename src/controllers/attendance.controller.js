const mongoose = require('mongoose');
const Attendance = require('../models/attendance.model');
const Player = require('../models/player.model');
const Subscription = require('../models/subscription.model');
const AppError = require('../utils/AppError');
const { sendSuccess, sendPaginated } = require('../utils/apiResponse');
const logger = require('../utils/logger');
const { logActivity } = require('../utils/activityLogger');
const { notify } = require('../utils/notificationService');
const escapeRegex = require('../utils/escapeRegex');
const { activeFreeze, planResume, frozenDayRanges } = require('../utils/subscriptionFreeze');
const Group = require('../models/group.model');
const { buildRosterRows } = require('../utils/attendanceRoster');
const { scopeFilter, canSeeRecordBranch, assertRecordBranch } = require('../utils/branchScope');
const Branch = require('../models/branch.model');

// أسماء أيام الأسبوع العربية مرتبطة بـ Date.getDay() (0 = الأحد ... 6 = السبت)
// مطابقة تماماً للقيم المخزّنة في player.attendanceDays و SportsConstants.weekDays.
const WEEKDAY_AR = ['الأحد', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];

// تطبيع كود اللاعب القادم من الـ QR: يقبل 'PLAYER:Y-0001' أو 'Y-0001'.
// نُزيل المسافات أولاً ثم بادئة PLAYER: (غير حسّاسة لحالة الأحرف) ثم المسافات مجدداً.
const normalizeCode = (raw) => {
  if (!raw) return '';
  let v = String(raw).trim();
  v = v.replace(/^PLAYER:/i, '').trim();
  // إدخال يدوي بالرقم فقط ('1' أو '0001') → 'Y-0001' (نفس صيغة generatePlayerCode).
  if (/^\d+$/.test(v)) return 'Y-' + v.padStart(4, '0');
  // 'y-0001' → 'Y-0001'
  if (/^y-\d+$/i.test(v)) return v.toUpperCase();
  return v;
};

const pad2 = (n) => String(n).padStart(2, '0');
const serverDateStr = () => {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
};
const serverTimeStr = () => {
  const d = new Date();
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
};

const playerSummary = (p) => ({
  id: p._id.toString(),
  fullName: p.fullName,
  playerCode: p.playerCode,
  sport: p.sport,
  image_url: p.image_url,
});

// ملاحظة تُلحق بنص إشعار اللاعب حسب نوع الحضور.
const KIND_NOTE = {
  pay_later: ' (الدفع لاحقاً)',
  makeup: ' (تعويض غياب سابق)',
  free: ' (حصة مجانية)',
};

// ─── POST /attendance ─────────────────────────────────────────────────────────
// مسح واحد = طلب واحد: بحث عن اللاعب + منع التكرار + إنشاء السجل + إرجاع بيانات اللاعب.
const recordAttendance = async (req, res, next) => {
  const { code, playerId, localDate, localTime, allowExpired } = req.body;
  // خيارات الاشتراك المنتهي: pay_later (حضور والدفع لاحقاً) | makeup (تعويض غياب سابق)
  // | free (حصة مجانية). allowExpired=true القديم ≡ pay_later.
  const EXPIRED_MODES = ['pay_later', 'makeup', 'free'];
  let mode = EXPIRED_MODES.includes(req.body.mode) ? req.body.mode : null;
  if (!mode && allowExpired === true) mode = 'pay_later';
  logger.info(`[ATTENDANCE] record request: code="${code ?? ''}" playerId="${playerId ?? ''}"`);

  // 1) العثور على اللاعب (بالكود من الـ QR أو بالمعرّف)
  let player;
  let searchKey = playerId;
  if (playerId) {
    player = await Player.findById(playerId);
  } else {
    const normalized = normalizeCode(code);
    searchKey = normalized;
    logger.info(`[ATTENDANCE] normalized playerCode for search: "${normalized}"`);
    if (!normalized) return next(new AppError('كود اللاعب مطلوب', 400));
    player = await Player.findOne({ playerCode: normalized });
  }

  if (!player || player.isActive === false) {
    logger.warn(`[ATTENDANCE] player NOT FOUND for "${searchKey}"`);
    return next(new AppError('اللاعب غير موجود', 404));
  }
  logger.info(`[ATTENDANCE] player found: ${player.playerCode} - ${player.fullName}`);

  // 2) فحص صلاحية النطاق
  if (
    req.user.role !== 'super_admin' &&
    player.academyId.toString() !== req.user.academyId?.toString()
  ) {
    return next(new AppError('ليس لديك صلاحية لتسجيل حضور هذا اللاعب', 403));
  }
  // موظف فرع بيمسح كارت لاعب من فرع تاني: مرفوض برسالة واضحة فيها فرع اللاعب.
  if (!canSeeRecordBranch(req.user, player.branchId)) {
    const branch = player.branchId
      ? await Branch.findById(player.branchId).select('name').lean()
      : null;
    logger.warn(`[ATTENDANCE] ${player.playerCode} belongs to another branch — refused for user ${req.user._id}`);
    return next(new AppError(
      branch
        ? `اللاعب ${player.fullName} مسجّل في "${branch.name}" — لا يمكنك تسجيل حضوره لأنه ليس من فروعك`
        : `اللاعب ${player.fullName} تابع لفرع ليس لديك صلاحية عليه`,
      403
    ));
  }

  const date = (localDate && /^\d{4}-\d{2}-\d{2}$/.test(localDate)) ? localDate : serverDateStr();
  const time = (localTime && /^\d{2}:\d{2}$/.test(localTime)) ? localTime : serverTimeStr();

  // 3) فحص حالة الاشتراك — آخر اشتراك للاعب (الأحدث تاريخ انتهاء).
  const latestSubscription = await latestSubscriptionOf(player._id);
  const subscriptionExpired = !latestSubscription || !isSubActive(latestSubscription);

  if (subscriptionExpired && !mode) {
    return sendSuccess(res, {
      data: {
        recorded: false,
        alreadyToday: false,
        subscriptionExpired: true,
        player: playerSummary(player),
        // حضور/غياب اللاعب في اشتراكه السابق (آخر اشتراك كان نشطاً).
        stats: await subscriptionStats(player, latestSubscription),
      },
      message: 'اشتراك اللاعب منتهي',
    });
  }

  // 3ب) اشتراك مجمّد الآن: اللاعب رجع للتمرين.
  //  - الواجهة الجديدة (freezeAware) تعرض تنبيهاً أولاً؛ unfreeze=true ⇒ فك ثم تسجيل.
  //  - النسخ القديمة لا تعرف التجميد ⇒ فك تلقائي ثم تسجيل (لا ترى رداً غير مفهوم).
  if (!subscriptionExpired && activeFreeze(latestSubscription)) {
    if (req.body.freezeAware === true && req.body.unfreeze !== true) {
      return sendSuccess(res, {
        data: {
          recorded: false,
          alreadyToday: false,
          subscriptionExpired: false,
          frozen: true,
          frozenUntil: activeFreeze(latestSubscription).endDate,
          player: playerSummary(player),
        },
        message: 'اشتراك اللاعب مجمّد',
      });
    }
    await require('./subscription.controller').applyResume(latestSubscription);
    logger.info(`[ATTENDANCE] auto-unfroze subscription ${latestSubscription._id} on check-in`);
  }

  // الخيارات الخاصة تُقبل فقط لاشتراك منتهي؛ مع اشتراك نشط يكون الحضور عادياً.
  const kind = subscriptionExpired ? mode : 'regular';
  if (kind === 'makeup' && !latestSubscription) {
    return next(new AppError('لا يوجد اشتراك سابق لتعويض الغياب فيه', 400));
  }

  // 4) محاولة الإنشاء — الفهرس الفريد (playerId, date) هو حارس منع التكرار.
  try {
    const attendance = await Attendance.create({
      playerId: player._id,
      academyId: player.academyId,
      sport: player.sport,
      date,
      time,
      status: 'present',
      subscriptionExpiredAtCheckin: subscriptionExpired,
      kind,
      subscriptionId: kind === 'makeup' ? latestSubscription._id : null,
    });

    logger.info(`Attendance recorded: ${player.playerCode} @ ${date} ${time} [${kind}]`);
    // العادي يُحتسب على الاشتراك النشط، والتعويض على الاشتراك السابق — كلاهما = latestSubscription.
    if (latestSubscription && (kind === 'regular' || kind === 'makeup')) {
      await refreshExhaustion(latestSubscription, player);
    }
    logActivity(req, {
      actionType: 'RECORD_ATTENDANCE', entityType: 'ATTENDANCE',
      entityId: player._id, entityName: player.fullName, academyId: player.academyId,
    });
    // إشعار اللاعب بتسجيل حضوره (fire-and-forget).
    notify({
      recipientType: 'player', recipientId: player._id, academyId: player.academyId,
      type: 'ATTENDANCE_PRESENT', title: 'تم تسجيل حضورك',
      body: `تم تسجيل حضورك بتاريخ ${date} الساعة ${time}${KIND_NOTE[kind] || ''}`,
      meta: { date, time, kind },
    });
    return sendSuccess(res, {
      data: {
        recorded: true,
        alreadyToday: false,
        player: playerSummary(player),
        attendance,
        kind,
        stats: await subscriptionStats(player, latestSubscription),
      },
      message: 'تم تسجيل الحضور بنجاح',
      statusCode: 201,
    });
  } catch (err) {
    // مفتاح مكرّر ⇒ اللاعب سُجّل مسبقاً في نفس اليوم
    if (err && err.code === 11000) {
      return sendSuccess(res, {
        data: {
          recorded: false,
          alreadyToday: true,
          player: playerSummary(player),
          stats: await subscriptionStats(player, latestSubscription),
        },
        message: 'تم تسجيل حضور هذا اللاعب مسبقاً اليوم',
      });
    }
    return next(err);
  }
};

// ─── GET /attendance ──────────────────────────────────────────────────────────
// سجل الحضور — مُصفحَّن مع فلاتر (التاريخ، الرياضة، اللاعب). استعلام واحد + populate.
const getAttendance = async (req, res, next) => {
  const page = Math.max(1, parseInt(req.query.page) || 1);
  const limit = Math.min(200, Math.max(1, parseInt(req.query.limit) || 30));
  const skip = (page - 1) * limit;

  const filter = {};

  // نطاق الأكاديمية إلزامي — super_admin يمرّر academyId، وغيره مُقيَّد بأكاديميته.
  if (req.user.role === 'super_admin') {
    if (!req.query.academyId) {
      return next(new AppError('معرّف الأكاديمية مطلوب', 400));
    }
    filter.academyId = req.query.academyId;
  } else {
    filter.academyId = req.user.academyId;
  }

  // فلتر يوم محدّد، أو نطاق تاريخي (مقارنة نصية صالحة لصيغة YYYY-MM-DD)
  if (req.query.date && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date)) {
    filter.date = req.query.date;
  } else if (req.query.startDate || req.query.endDate) {
    filter.date = {};
    if (req.query.startDate) filter.date.$gte = req.query.startDate;
    if (req.query.endDate) filter.date.$lte = req.query.endDate;
  }

  if (req.query.sport && req.query.sport.trim().length > 0) {
    filter.sport = req.query.sport.trim();
  }
  if (req.query.playerId) {
    filter.playerId = req.query.playerId;
  }
  // الحضور المسجّل على الفرع المختار / فروع الموظف.
  Object.assign(filter, scopeFilter(req));

  const [records, total] = await Promise.all([
    Attendance.find(filter)
      .populate('playerId', 'fullName playerCode image_url')
      .sort({ timestamp: -1 })
      .skip(skip)
      .limit(limit),
    Attendance.countDocuments(filter),
  ]);

  return sendPaginated(res, {
    data: records,
    total,
    page,
    limit,
    message: 'تم جلب سجل الحضور بنجاح',
  });
};

// عدد كل يوم من أيام الأسبوع ضمن نطاق [start, end] شامل الطرفين.
const weekdayCountsInRange = (startStr, endStr) => {
  const counts = {};
  for (const d of WEEKDAY_AR) counts[d] = 0;
  const [sy, sm, sd] = startStr.split('-').map(Number);
  const [ey, em, ed] = endStr.split('-').map(Number);
  const cur = new Date(sy, sm - 1, sd);
  const end = new Date(ey, em - 1, ed);
  // حدّ أمان: لا نتجاوز ~370 تكرار (سنة واحدة)
  let guard = 0;
  while (cur <= end && guard < 400) {
    counts[WEEKDAY_AR[cur.getDay()]] += 1;
    cur.setDate(cur.getDate() + 1);
    guard += 1;
  }
  return counts;
};

// Date → YYYY-MM-DD بتوقيت السيرفر المحلي (نفس صيغة Attendance.date).
const dateToStr = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;

// عدد الأيام المتوقعة للاعب ضمن [start, end] حسب أيام حضوره (attendanceDays).
const expectedInRange = (days, startStr, endStr) => {
  if (!Array.isArray(days) || days.length === 0 || startStr > endStr) return 0;
  const counts = weekdayCountsInRange(startStr, endStr);
  return days.reduce((sum, d) => sum + (counts[d] || 0), 0);
};

// نفس السابق مع استبعاد أيام التجميد (أيام التجميد لا تُحسب غياباً).
const expectedExcludingFreezes = (days, startStr, endStr, sub) => {
  let total = expectedInRange(days, startStr, endStr);
  for (const r of frozenDayRanges(sub || {})) {
    const from = r.fromStr > startStr ? r.fromStr : startStr;
    const to = r.toStr < endStr ? r.toStr : endStr;
    if (from <= to) total -= expectedInRange(days, from, to);
  }
  return Math.max(total, 0);
};

// آخر اشتراك للاعب (الأحدث تاريخ انتهاء). "نشط" ⇔ endDate >= الآن.
// لو منتهي فهو "الاشتراك السابق" = آخر اشتراك كان نشطاً للاعب.
const latestSubscriptionOf = (playerId) =>
  Subscription.findOne({ playerId }).sort({ endDate: -1 });

// نشط ⇔ لم تُستهلك حصصه ولم ينتهِ تاريخه.
const isSubActive = (sub) => !sub.exhaustedAt && sub.endDate >= new Date();

// النهاية الفعلية للاشتراك ('YYYY-MM-DD'): يوم استهلاك آخر حصة إن سبق تاريخ النهاية.
const effectiveEndStr = (sub) => {
  const end = dateToStr(new Date(sub.endDate));
  if (!sub.exhaustedAt) return end;
  const ex = dateToStr(new Date(sub.exhaustedAt));
  return ex < end ? ex : end;
};

// بحث عربي مرن: أ/إ/آ/ا، ة/ه، ى/ي، ؤ/و، ئ/ي متكافئة، والتشكيل والتطويل مُتجاهَلان.
const AR_GROUPS = [['ا', 'أ', 'إ', 'آ', 'ٱ'], ['ه', 'ة'], ['ي', 'ى', 'ئ'], ['و', 'ؤ']];
const arabicLooseRegex = (q) => {
  const cleaned = String(q).replace(/[ً-ْـ]/g, '');
  const ignore = '[ً-ْـ]*';
  return Array.from(cleaned).map((ch) => {
    const g = AR_GROUPS.find((grp) => grp.includes(ch));
    return (g ? `[${g.join('')}]` : escapeRegex(ch)) + ignore;
  }).join('');
};

// يعيد حساب استهلاك حصص اشتراك sub: يضبط exhaustedAt عند بلوغ الحد (ويُلغيه لو نقص
// العدد بعد حذف سجل)، ويرسل إشعار "انتهت الحصص" للإدارة واللاعب مرة واحدة عند الاستهلاك.
const refreshExhaustion = async (sub, player) => {
  const limit = sub.sessionsLimit;
  if (!limit) {
    if (sub.exhaustedAt) { sub.exhaustedAt = null; await sub.save(); }
    return null;
  }
  const S = {
    id: sub._id.toString(),
    start: dateToStr(new Date(sub.startDate)),
    end: effectiveEndStr(sub),
    prevEnd: await prevEndOf(sub),
  };
  const records = await Attendance.find({
    playerId: sub.playerId,
    $or: [{ date: { $gte: lowerBoundOf(S), $lte: S.end } }, { subscriptionId: sub._id }],
  }).select(COUNT_FIELDS + ' timestamp').sort({ date: 1 }).lean();
  const counted = records.filter((r) => countsFor(r, S));
  const used = counted.length;
  if (used >= limit && !sub.exhaustedAt) {
    sub.exhaustedAt = counted[limit - 1].timestamp || new Date();
    await sub.save();
    const p = player || await Player.findById(sub.playerId).select('fullName academyId');
    const body = `${p.fullName} أنهى حصص اشتراكه (${limit} من ${limit}) — الاشتراك انتهى ويحتاج تجديد`;
    const meta = { subscriptionId: S.id, playerId: sub.playerId.toString(), sessionsLimit: limit };
    notify({
      recipientType: 'academy', recipientId: sub.academyId, academyId: sub.academyId,
      type: 'SESSIONS_EXHAUSTED', title: 'لاعب أنهى حصصه', body, meta,
    });
    notify({
      recipientType: 'player', recipientId: sub.playerId, academyId: sub.academyId,
      type: 'SESSIONS_EXHAUSTED', title: 'انتهت حصص اشتراكك',
      body: `لقد حضرت ${limit} من ${limit} حصة — برجاء تجديد الاشتراك`, meta,
    });
  } else if (used < limit && sub.exhaustedAt) {
    sub.exhaustedAt = null;
    await sub.save();
  }
  return { used, limit };
};

// إعادة حساب كل اشتراكات اللاعب ذات الحد (بعد حذف سجل أو إنشاء اشتراك).
const refreshPlayerQuotas = async (playerId) => {
  const subs = await Subscription.find({ playerId, sessionsLimit: { $gt: 0 } });
  for (const sub of subs) await refreshExhaustion(sub);
};

// نوع سجل الحضور — السجلات القديمة بلا kind تُشتق من subscriptionExpiredAtCheckin.
const kindOf = (r) => r.kind || (r.subscriptionExpiredAtCheckin ? 'pay_later' : 'regular');

// الحقول اللازمة لقاعدة الاحتساب.
const COUNT_FIELDS = 'playerId date kind subscriptionId subscriptionExpiredAtCheckin countsAsSession';

// هل يُحتسب سجل الحضور للاشتراك S؟
// S = { id, start, end, prevEnd } (تواريخ 'YYYY-MM-DD'؛ prevEnd = نهاية الاشتراك السابق له أو null)
//  regular   → تاريخه داخل [start, end]
//  pay_later → سُجّل بعد انتهاء الاشتراك السابق ⇒ يُحتسب للاشتراك التالي (التجديد):
//              تاريخه ≤ end وبعد prevEnd (أو ≥ start لو لا يوجد سابق)
//  makeup    → subscriptionId === S.id (تعويض غياب في الاشتراك السابق)
//  free      → لا يُحتسب أبداً
//  match     → حضور يوم مباراة: يُحتسب كالعادي فقط لو اختارت الإدارة countsAsSession
const countsFor = (r, S) => {
  switch (kindOf(r)) {
    case 'free':
      return false;
    case 'match':
      return r.countsAsSession === true && r.date >= S.start && r.date <= S.end;
    case 'makeup':
      return !!r.subscriptionId && r.subscriptionId.toString() === S.id;
    case 'pay_later':
      return r.date <= S.end && (S.prevEnd ? r.date > S.prevEnd : r.date >= S.start);
    default:
      return r.date >= S.start && r.date <= S.end;
  }
};

// أقدم تاريخ قد يحتاجه countsFor لاشتراك S (لتضييق استعلام السجلات).
const lowerBoundOf = (S) => (S.prevEnd && S.prevEnd < S.start ? S.prevEnd : S.start);

// نهاية الاشتراك السابق للاشتراك sub (أحدث endDate قبل endDate الخاص به).
const prevEndOf = async (sub) => {
  const prev = await Subscription.findOne({
    playerId: sub.playerId,
    _id: { $ne: sub._id },
    endDate: { $lt: sub.endDate },
  }).sort({ endDate: -1 }).select('endDate exhaustedAt');
  return prev ? effectiveEndStr(prev) : null;
};

// إحصائيات حضور اللاعب داخل اشتراك معيّن.
// نشط  → الحضور من بداية الاشتراك، والغياب حتى اليوم.
// منتهي → الحضور والغياب على كامل فترة الاشتراك السابق.
const subscriptionStats = async (player, sub) => {
  if (!sub) {
    return { status: 'none', subscription: null, present: 0, absent: 0, expected: 0, expectedTotal: 0 };
  }
  const today = serverDateStr();
  const active = isSubActive(sub);
  const startStr = dateToStr(sub.startDate);
  const endStr = effectiveEndStr(sub);
  const countUntil = active && today < endStr ? today : endStr;
  const days = player.attendanceDays;
  const S = { id: sub._id.toString(), start: startStr, end: endStr, prevEnd: await prevEndOf(sub) };
  const records = await Attendance.find({
    playerId: player._id,
    $or: [
      { date: { $gte: lowerBoundOf(S), $lte: endStr } },
      { subscriptionId: sub._id },
    ],
  }).select(COUNT_FIELDS).lean();
  const present = records.filter((r) => countsFor(r, S)).length;
  const expected = expectedExcludingFreezes(days, startStr, countUntil, sub);
  return {
    status: active ? 'active' : 'expired',
    subscription: { id: sub._id.toString(), type: sub.type, startDate: startStr, endDate: dateToStr(sub.endDate) },
    sessionsLimit: sub.sessionsLimit || null,
    exhausted: !!sub.exhaustedAt,
    present,
    absent: Math.max(expected - present, 0),
    expected,
    expectedTotal: expectedExcludingFreezes(days, startStr, endStr, sub),
  };
};

// نطاق الأكاديمية — super_admin يمرّر academyId، وغيره مُقيَّد بأكاديميته.
const resolveAcademyId = (req) => {
  if (req.user.role === 'super_admin') return req.query.academyId || null;
  return req.user.academyId;
};

// ─── GET /attendance/report ───────────────────────────────────────────────────
// تقرير الحضور/الغياب — كل لاعب يُحسب على فترة اشتراكه النشط (بدايته → نهايته)
// وليس على الشهر. اللاعب المنتهي اشتراكه يُعرض بحالة "منتهي" فقط بلا أرقام.
// 3 استعلامات: اشتراكات نشطة + لاعبون + سجلات الحضور (playerId/date فقط).
const getAttendanceReport = async (req, res, next) => {
  const academyId = resolveAcademyId(req);
  if (!academyId) return next(new AppError('معرّف الأكاديمية مطلوب', 400));

  const sport = (req.query.sport && req.query.sport.trim().length > 0)
    ? req.query.sport.trim() : null;

  // 'active' = اللاعبون ذوو الاشتراك النشط الآن، 'all' = كل اللاعبين النشطين.
  const subscriptionFilter = req.query.subscription === 'active' ? 'active' : 'all';

  const now = new Date();
  const today = serverDateStr();

  // (أ) الاشتراك النشط لكل لاعب = أحدث اشتراك (أبعد endDate) لم ينتهِ بعد.
  // نفس تعريف شاشة المسح (latestSubscriptionOf): آخر اشتراك endDate >= الآن.
  const activeSubs = await Subscription.find({ academyId, endDate: { $gte: now }, exhaustedAt: null })
    .select('playerId type startDate endDate sessionsLimit freezes')
    .sort({ endDate: -1 })
    .lean();
  const activeSubMap = {};
  for (const s of activeSubs) {
    const key = s.playerId.toString();
    if (!activeSubMap[key]) activeSubMap[key] = s;
  }

  // (ب) اللاعبون
  const playerFilter = { academyId, isActive: true, ...scopeFilter(req) };
  if (sport) playerFilter.sport = sport;
  if (subscriptionFilter === 'active') {
    playerFilter._id = {
      $in: Object.keys(activeSubMap).map((id) => new mongoose.Types.ObjectId(id)),
    };
  }
  const players = await Player.find(playerFilter)
    .select('fullName playerCode sport attendanceDays')
    .sort({ fullName: 1 })
    .lean();

  // (ج) نهاية الاشتراك السابق لكل لاعب نشط (لاحتساب "حضور والدفع لاحقاً" للتجديد).
  const activeIds = players
    .filter((p) => activeSubMap[p._id.toString()])
    .map((p) => p._id);
  const allSubs = activeIds.length
    ? await Subscription.find({ academyId, playerId: { $in: activeIds } })
      .select('playerId endDate exhaustedAt').lean()
    : [];
  const subsByPlayer = {};
  for (const s of allSubs) {
    const key = s.playerId.toString();
    const active = activeSubMap[key];
    if (s._id.toString() === active._id.toString() || s.endDate >= active.endDate) continue;
    const eff = effectiveEndStr(s);
    if (!subsByPlayer[key] || eff > subsByPlayer[key]) subsByPlayer[key] = eff;
  }
  const periodOf = {};
  let minStart = null;
  for (const id of activeIds) {
    const key = id.toString();
    const s = activeSubMap[key];
    const S = {
      id: s._id.toString(),
      start: dateToStr(new Date(s.startDate)),
      end: dateToStr(new Date(s.endDate)),
      prevEnd: subsByPlayer[key] || null,
    };
    periodOf[key] = S;
    const lb = lowerBoundOf(S);
    if (!minStart || lb < minStart) minStart = lb;
  }

  // (د) سجلات الحضور من أقدم حدّ — ثم عدّ كل لاعب حسب قاعدة countsFor في الذاكرة.
  const recordsByPlayer = {};
  if (minStart) {
    const records = await Attendance.find({
      academyId,
      playerId: { $in: activeIds },
      date: { $gte: minStart },
    }).select(COUNT_FIELDS).lean();
    for (const r of records) {
      const key = r.playerId.toString();
      (recordsByPlayer[key] = recordsByPlayer[key] || []).push(r);
    }
  }

  let totalPresent = 0;
  let totalAbsent = 0;
  let activeCount = 0;

  const rows = players.map((p) => {
    const id = p._id.toString();
    const days = Array.isArray(p.attendanceDays) ? p.attendanceDays : [];
    const base = {
      playerId: id,
      playerCode: p.playerCode,
      fullName: p.fullName,
      sport: p.sport,
      attendanceDays: days,
    };
    const sub = activeSubMap[id];
    if (!sub) {
      return {
        ...base,
        subscriptionStatus: 'expired',
        subscriptionStart: null,
        subscriptionEnd: null,
        expected: 0,
        expectedTotal: 0,
        expectedThisMonth: 0,
        present: 0,
        absent: 0,
        rate: 0,
      };
    }
    const S = periodOf[id];
    const startStr = S.start;
    const endStr = S.end;
    const countUntil = today < endStr ? today : endStr;
    const present = (recordsByPlayer[id] || []).filter((r) => countsFor(r, S)).length;
    const expected = expectedExcludingFreezes(days, startStr, countUntil, sub);
    const expectedTotal = expectedExcludingFreezes(days, startStr, endStr, sub);
    const absent = Math.max(expected - present, 0);
    const rate = expected > 0
      ? Math.min(100, Math.round((present / expected) * 100))
      : (present > 0 ? 100 : 0);
    totalPresent += present;
    totalAbsent += absent;
    activeCount += 1;
    return {
      ...base,
      subscriptionStatus: 'active',
      subscriptionStart: startStr,
      subscriptionEnd: endStr,
      sessionsLimit: sub.sessionsLimit || null,
      expected,
      expectedTotal,
      // توافق رجعي مع نسخ الواجهة القديمة (الدوائر).
      expectedThisMonth: expectedTotal,
      present,
      absent,
      rate,
    };
  });

  return sendSuccess(res, {
    data: {
      basis: 'subscription',
      startDate: minStart || today,
      endDate: today,
      sport,
      subscription: subscriptionFilter,
      playersCount: rows.length,
      activeCount,
      totalPresent,
      totalAbsent,
      rows,
    },
    message: 'تم جلب تقرير الحضور بنجاح',
  });
};

// ─── GET /attendance/players?search= ───────────────────────────────────────────
// بحث لاعبي الأكاديمية بالاسم/الكود لسجل الحضور (كارت لكل لاعب).
const searchAttendancePlayers = async (req, res, next) => {
  const academyId = resolveAcademyId(req);
  if (!academyId) return next(new AppError('معرّف الأكاديمية مطلوب', 400));
  const q = String(req.query.search || '').trim();
  if (!q) return sendSuccess(res, { data: [], message: 'لا توجد نتائج' });

  const rx = new RegExp(arabicLooseRegex(q), 'i');
  const filter = { academyId, isActive: true, $or: [{ fullName: rx }, { playerCode: rx }], ...scopeFilter(req) };
  if (req.query.sport && req.query.sport.trim()) filter.sport = req.query.sport.trim();
  const players = await Player.find(filter)
    .select('fullName playerCode sport image_url')
    .sort({ fullName: 1 })
    .limit(30);
  return sendSuccess(res, {
    data: players.map(playerSummary),
    message: 'تم جلب اللاعبين بنجاح',
  });
};

// ─── GET /attendance/roster?groupId=&date= ─────────────────────────────────────
// قائمة لاعبي الأكاديمية للتحضير من الشاشة (زر "قائمة اللاعبين" تحت البحث بالاسم).
// طلب واحد: لاعبون + حضور اليوم + آخر اشتراك لكل لاعب + أسماء المجموعات.
// groupId=none ⇒ اللاعبون بلا مجموعة. التحضير نفسه عبر POST /attendance كالمسح.
const getAttendanceRoster = async (req, res, next) => {
  const academyId = resolveAcademyId(req);
  if (!academyId) return next(new AppError('معرّف الأكاديمية مطلوب', 400));
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.date || ''))
    ? String(req.query.date) : serverDateStr();

  const branchScope = scopeFilter(req);
  const playerFilter = { academyId, isActive: true, ...branchScope };
  const groupId = String(req.query.groupId || '').trim();
  if (groupId === 'none') playerFilter.groupId = null;
  else if (groupId) {
    if (!mongoose.Types.ObjectId.isValid(groupId)) return next(new AppError('معرّف المجموعة غير صحيح', 400));
    playerFilter.groupId = groupId;
  }

  const players = await Player.find(playerFilter)
    .select('fullName playerCode image_url sport groupId attendanceDays')
    .sort({ fullName: 1 })
    .lean();
  const ids = players.map((p) => p._id);
  const academyOid = new mongoose.Types.ObjectId(String(academyId));

  const [records, latest, groups] = await Promise.all([
    ids.length
      ? Attendance.find({ academyId, date, playerId: { $in: ids } }).select('playerId kind time').lean()
      : [],
    ids.length
      ? Subscription.aggregate([
        { $match: { academyId: academyOid, playerId: { $in: ids } } },
        { $sort: { endDate: -1 } },
        { $group: { _id: '$playerId', sub: { $first: '$$ROOT' } } },
        { $project: { 'sub.endDate': 1, 'sub.exhaustedAt': 1, 'sub.freezes': 1 } },
      ])
      : [],
    Group.find({ academyId, ...branchScope }).select('name order').sort({ order: 1, name: 1 }).lean(),
  ]);

  const latestSubs = {};
  for (const row of latest) latestSubs[String(row._id)] = row.sub;
  const groupNames = {};
  for (const g of groups) groupNames[String(g._id)] = g.name;

  return sendSuccess(res, {
    data: {
      ...buildRosterRows({ players, records, latestSubs, groups: groupNames, date }),
      groups: groups.map((g) => ({ _id: String(g._id), name: g.name })),
    },
    message: 'تم جلب قائمة اللاعبين بنجاح',
  });
};

// ─── GET /attendance/player/:id/summary ────────────────────────────────────────
// ملخص حضور اللاعب في اشتراكه الأخير: نشط → منذ بدايته، منتهي → الاشتراك السابق.
const getPlayerAttendanceSummary = async (req, res, next) => {
  if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
    return next(new AppError('معرّف اللاعب غير صحيح', 400));
  }
  const player = await Player.findById(req.params.id)
    .select('fullName playerCode sport image_url attendanceDays academyId branchId');
  if (!player) return next(new AppError('اللاعب غير موجود', 404));
  if (
    req.user.role !== 'super_admin' &&
    player.academyId.toString() !== req.user.academyId?.toString()
  ) {
    return next(new AppError('ليس لديك صلاحية لعرض هذا اللاعب', 403));
  }
  assertRecordBranch(req, player, { message: 'هذا اللاعب تابع لفرع ليس لديك صلاحية عليه' });
  const sub = await latestSubscriptionOf(player._id);
  return sendSuccess(res, {
    data: {
      player: playerSummary(player),
      stats: await subscriptionStats(player, sub),
    },
    message: 'تم جلب ملخص حضور اللاعب بنجاح',
  });
};

// ─── DELETE /attendance/:id ────────────────────────────────────────────────────
const deleteAttendance = async (req, res, next) => {
  const record = await Attendance.findById(req.params.id);
  if (!record) return next(new AppError('سجل الحضور غير موجود', 404));

  if (
    req.user.role !== 'super_admin' &&
    record.academyId.toString() !== req.user.academyId?.toString()
  ) {
    return next(new AppError('ليس لديك صلاحية لحذف هذا السجل', 403));
  }
  assertRecordBranch(req, record);

  await record.deleteOne();
  await refreshPlayerQuotas(record.playerId);

  logActivity(req, {
    actionType: 'DELETE_ATTENDANCE', entityType: 'ATTENDANCE',
    entityId: record._id, academyId: record.academyId,
  });
  return sendSuccess(res, { message: 'تم حذف سجل الحضور بنجاح' });
};

module.exports = {
  recordAttendance,
  getAttendance,
  getAttendanceReport,
  searchAttendancePlayers,
  getAttendanceRoster,
  getPlayerAttendanceSummary,
  deleteAttendance,
  refreshPlayerQuotas,
};
