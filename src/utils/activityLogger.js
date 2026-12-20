const Activity = require('../models/activity.model');
const logger = require('./logger');

// تسجيل نشاط بشكل "fire-and-forget": لا يكسر العملية الأساسية ولا يؤخّرها.
// يُقرأ المستخدم من req.user (id, name, academyId). إن غاب academyId
// (نادراً، مثل super_admin) نستخدم academyId المُمرّر صراحةً.

// ─── فرع النشاط (المرحلة 2) ─────────────────────────────────────────────────
// موظف الفرع بيشوف نشاط فروعه بس، فكل نشاط بيتكتب بفرع السجل اللي اتعمل عليه.
// branchId المبعوت صراحةً بيتاخد زي ما هو (null = نشاط عام للأكاديمية كلها).
// غير كده بنجيبه من السجل نفسه (entityType + entityId) في الخلفية.
const ENTITY_MODELS = {
  PLAYER: 'player',
  SUBSCRIPTION: 'subscription',
  EVALUATION: 'evaluation',
  ATTENDANCE: 'attendance',
  STAFF: 'staff',
  STAFF_ATTENDANCE: 'staff_attendance',
  PAYROLL: 'payroll',
  EXPENSE: 'expense',
  PLAYER_ACCOUNT: 'playerAccount',
  GROUP: 'group',
  STORE_ORDER: 'storeOrder',
  MATCH: 'match',
};

const loadModel = (name) => require(`../models/${name}.model`);

async function resolveActivityBranch(entityType, entityId, academyId) {
  if (entityType === 'BRANCH') return entityId || null;
  const modelName = ENTITY_MODELS[entityType];
  if (!modelName || !entityId) return null; // نشاط عام: أكاديمية، مستخدمين، ألبوم، منتجات…

  const { getAcademyBranchInfo } = require('./branchCache');
  const info = await getAcademyBranchInfo(academyId);
  if (info && info.count === 1) return info.mainBranchId;

  const Player = loadModel('player');
  const Staff = loadModel('staff');
  const doc = await loadModel(modelName).findById(entityId).select('branchId playerId staffId').lean();
  if (doc) {
    if (doc.branchId !== undefined && modelName !== 'playerAccount') return doc.branchId || null;
    if (doc.playerId) return (await Player.findById(doc.playerId).select('branchId').lean())?.branchId || null;
    if (doc.staffId) return (await Staff.findById(doc.staffId).select('branchId').lean())?.branchId || null;
  }
  // بعض الأنشطة (الحضور مثلاً) بتبعت معرّف اللاعب نفسه.
  const player = await Player.findById(entityId).select('branchId').lean();
  return player?.branchId || null;
}

const logActivity = (req, { actionType, entityType, entityId, entityName, academyId, branchId }) => {
  try {
    const user = req && req.user;
    if (!user) return;
    const acadId = academyId || user.academyId;
    if (!acadId) return; // لا نسجّل بلا أكاديمية

    const base = {
      userId: user._id,
      // أمر أكّده المدير من كارت المساعد الذكي.
      userName: `${user.name || ''}${req.viaAssistant ? ' (بواسطة المساعد)' : ''}`,
      academyId: acadId,
      actionType,
      entityType,
      entityId: entityId ? String(entityId) : null,
      entityName: entityName || '',
    };

    // لا ننتظر النتيجة — أي خطأ يُبتلع حتى لا يؤثر على الاستجابة.
    (async () => {
      let resolved = null;
      try {
        resolved = branchId !== undefined
          ? branchId
          : await resolveActivityBranch(entityType, entityId, acadId);
      } catch (err) {
        logger.warn(`[ACTIVITY] branch lookup failed for ${actionType}: ${err.message}`);
      }
      await Activity.create({ ...base, branchId: resolved || null });
    })().catch((err) => {
      logger.warn(`[ACTIVITY] failed to log ${actionType}: ${err.message}`);
    });
  } catch (err) {
    logger.warn(`[ACTIVITY] logActivity error: ${err.message}`);
  }
};

module.exports = { logActivity, resolveActivityBranch };
