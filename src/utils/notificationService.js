const Notification = require('../models/notification.model');
const logger = require('./logger');
const { pushForNotification } = require('./pushService');

// إنشاء إشعار بشكل "fire-and-forget": لا يكسر العملية الأساسية ولا يؤخّرها.
// recipientType: 'player' → recipientId = playerId
// recipientType: 'academy' → recipientId = academyId (يُعرض لكل مدراء الأكاديمية)
// groupKey (اختياري): بدل إشعار جديد لكل حدث نحدّث الإشعار غير المقروء بنفس
// المفتاح (مثلاً رسائل متتالية من نفس اللاعب) فلا يمتلئ المركز؛ meta.count يزيد.
const groupedUpsert = ({ recipientType, recipientId, academyId, type, title, body, meta, groupKey, branchId }) => {
  const $set = { academyId, title, body, createdAt: new Date(), 'meta.groupKey': groupKey };
  if (branchId !== undefined) $set.branchId = branchId;
  for (const [k, v] of Object.entries(meta || {})) {
    if (k !== 'count' && k !== 'groupKey') $set[`meta.${k}`] = v;
  }
  return {
    filter: { recipientType, recipientId, type, isRead: false, 'meta.groupKey': groupKey },
    update: { $set, $inc: { 'meta.count': 1 } },
  };
};

// فرع الإشعار (المرحلة 2): موظف الفرع بيشوف إشعارات فروعه + الإشعارات العامة.
// branchId المبعوت صراحةً بيتاخد زي ما هو؛ غير كده فرع اللاعب (المستلم أو meta.playerId)؛
// غير كده عام (null).
async function resolveNotificationBranch({ recipientType, recipientId, meta, branchId }) {
  if (branchId !== undefined) return branchId || null;
  const playerId = recipientType === 'player' ? recipientId : meta && meta.playerId;
  if (!playerId) return null;
  const Player = require('../models/player.model');
  const player = await Player.findById(playerId).select('branchId').lean();
  return player?.branchId || null;
}

const notify = ({ recipientType, recipientId, academyId, type, title, body = '', meta = {}, groupKey, branchId }) => {
  try {
    if (!recipientType || !recipientId || !academyId || !type || !title) return;
    (async () => {
      let resolved = null;
      try {
        resolved = await resolveNotificationBranch({ recipientType, recipientId, meta, branchId });
      } catch (err) {
        logger.warn(`[NOTIFY] branch lookup failed for ${type}: ${err.message}`);
      }
      if (groupKey) {
        const { filter, update } = groupedUpsert({
          recipientType, recipientId, academyId, type, title, body, meta, groupKey, branchId: resolved,
        });
        await Notification.findOneAndUpdate(filter, update, { upsert: true, timestamps: false });
      } else {
        await Notification.create({ recipientType, recipientId, academyId, type, title, body, meta, branchId: resolved });
      }
    })().catch((err) => {
      logger.warn(`[NOTIFY] failed to create ${type}: ${err.message}`);
    });
    pushForNotification({ recipientType, recipientId, type, title, body, meta });
  } catch (err) {
    logger.warn(`[NOTIFY] notify error: ${err.message}`);
  }
};

module.exports = { notify, groupedUpsert };
