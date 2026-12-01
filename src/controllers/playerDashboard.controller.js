const Subscription = require('../models/subscription.model');
const Attendance = require('../models/attendance.model');
const Evaluation = require('../models/evaluation.model');
const Notification = require('../models/notification.model');
const Conversation = require('../models/conversation.model');
const Academy = require('../models/academy.model');
const { sendSuccess } = require('../utils/apiResponse');
const { paymentState, REMAINING_EXPR, round2 } = require('../utils/subscriptionPayments');
const { freezeState } = require('../utils/subscriptionFreeze');
const { scoresOf } = require('../utils/evaluationCriteria');

const daysBetween = (future) => {
  if (!future) return 0;
  const ms = new Date(future).getTime() - Date.now();
  return ms <= 0 ? 0 : Math.ceil(ms / (1000 * 60 * 60 * 24));
};

// GET /api/v1/player/dashboard  (protectPlayer) — تجميع كل ما يحتاجه اللاعب.
const getPlayerDashboard = async (req, res, next) => {
  const player = req.player; // وثيقة اللاعب (من protectPlayer)
  const playerId = player._id;
  const academyId = player.academyId;

  const [
    latestSub,
    attendanceRecords,
    evaluations,
    unreadNotifications,
    conversation,
    academy,
  ] =
    await Promise.all([
      Subscription.findOne({ playerId }).sort({ endDate: -1 }),
      Attendance.find({ playerId }).sort({ timestamp: -1 }).limit(60),
      Evaluation.find({ playerId }).sort({ evaluationDate: -1 }).limit(10),
      Notification.countDocuments({
        recipientType: 'player',
        recipientId: playerId,
        isRead: false,
      }),
      Conversation.findOne({ academyId, playerId }),
      // روابط التواصل الاجتماعي للأكاديمية. كانت الواجهة تجلبها من
      // GET /academies/:id وهو مسار محمي بـ protect (مدراء فقط) — فيردّ 401
      // لتوكن اللاعب. نعيدها هنا ضمن حمولة اللاعب بدل ذلك.
      Academy.findById(academyId).select(
        'name websiteUrl facebookUrl tiktokUrl instagramUrl currency'
      ),
    ]);

  // الدفع الجزئي: إجمالي المتبقي على اللاعب من كل اشتراكاته (القديم = مدفوع).
  const [due] = await Subscription.aggregate([
    { $match: { playerId, paidAmount: { $ne: null } } },
    { $group: { _id: null, total: { $sum: REMAINING_EXPR } } },
  ]);
  const balance = { totalDue: round2(due?.total ?? 0) };

  const subscription = latestSub
    ? {
        _id: latestSub._id.toString(),
        startDate: latestSub.startDate,
        endDate: latestSub.endDate,
        amount: latestSub.amount,
        // الخصم (إضافي): يظهر للاعب في البوابة. القديم/بلا خصم ⇒ 0.
        discountAmount: latestSub.discount?.amount ?? 0,
        baseAmount: latestSub.baseAmount ?? latestSub.amount,
        ...paymentState(latestSub),
        // التجميد: frozen | scheduled | null + currentFreeze { startDate, endDate, days }.
        ...freezeState(latestSub),
        isActive: !latestSub.exhaustedAt && new Date() <= latestSub.endDate,
        sessionsLimit: latestSub.sessionsLimit || null,
        exhaustedAt: latestSub.exhaustedAt || null,
        daysRemaining: daysBetween(latestSub.endDate),
      }
    : null;

  const latestEvaluation = evaluations[0]
    ? {
        average: evaluations[0].average,
        evaluationDate: evaluations[0].evaluationDate,
      }
    : null;

  return sendSuccess(res, {
    message: 'تم جلب لوحة اللاعب بنجاح',
    data: {
      // سياق الأكاديمية (روابط التواصل) — إضافة بحتة، لا تغيّر أي حقل قائم.
      academy: {
        name: academy?.name || '',
        websiteUrl: academy?.websiteUrl || '',
        facebookUrl: academy?.facebookUrl || '',
        tiktokUrl: academy?.tiktokUrl || '',
        instagramUrl: academy?.instagramUrl || '',
        currency: academy?.currency || 'EGP',
      },
      player: {
        _id: playerId.toString(),
        fullName: player.fullName,
        playerCode: player.playerCode,
        image_url: player.image_url || null,
        sport: player.sport || null,
      },
      schedule: {
        attendanceDays: player.attendanceDays || [],
        // موعد بداية التمرين لكل يوم (فارغ لو لم تُحدَّد مواعيد).
        trainingTimes: player.trainingTimes ? Object.fromEntries(player.trainingTimes) : {},
        sport: player.sport || null,
      },
      attendance: {
        presentCount: attendanceRecords.length,
        recent: attendanceRecords.slice(0, 30).map((a) => ({
          date: a.date,
          time: a.time,
          status: a.status,
          kind: a.kind || 'regular',
        })),
      },
      subscription,
      // المتبقي على اللاعب (الدفع الجزئي) — إضافة بحتة.
      balance,
      evaluations: evaluations.map((e) => ({
        _id: e._id.toString(),
        evaluationDate: e.evaluationDate,
        fitness: e.fitness,
        basicSkills: e.basicSkills,
        attack: e.attack,
        defense: e.defense,
        commitment: e.commitment,
        average: e.average,
        // بنود التقييم باسمها وقت التقييم (مخصّصة لكل أكاديمية).
        scores: scoresOf(e),
        notes: e.notes || '',
      })),
      latestEvaluation,
      notifications: { unread: unreadNotifications },
      chat: {
        conversationId: conversation ? conversation._id.toString() : null,
        unread: conversation ? conversation.unreadForPlayer : 0,
      },
    },
  });
};

module.exports = { getPlayerDashboard };
