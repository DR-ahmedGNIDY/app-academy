const Branch = require('../models/branch.model');
const logger = require('./logger');

// كاش في الذاكرة لكل أكاديمية: الفرع الرئيسي + عدد الفروع.
// الهدف: تعبئة branchId تلقائياً من غير ما نضيف query لكل عملية كتابة
// (قاعدة البيانات بعيدة، والـ query الواحدة ~200ms). الأكاديمية اللي فيها فرع
// واحد — وده أغلب الأكاديميات — ما بتحتاجش أي query تانية.
// السيرفر شغّال process واحدة (PM2 fork)، فمسح الكاش عند تعديل فرع كفاية؛
// والـ TTL أمان إضافي لو حد عدّل الفروع من سكربت.
const TTL_MS = 60 * 1000;
const cache = new Map(); // academyId → { at, info }

const MAIN_BRANCH_NAME = 'الفرع الرئيسي';

function invalidateAcademyBranches(academyId) {
  if (academyId) cache.delete(String(academyId));
}

function clearBranchCache() {
  cache.clear();
}

/**
 * يضمن إن الأكاديمية ليها فرع رئيسي ويرجّعه.
 * - فيه فرع رئيسي → يرجّعه.
 * - فيه فروع من غير رئيسي (مثلاً تبديل اتقطع في النص) → أول فرع نشط يبقى الرئيسي.
 * - مفيش فروع خالص → يعمل "الفرع الرئيسي" بعنوان وتليفون الأكاديمية.
 * آمنة مع الطلبات المتزامنة (الـ unique index بيمنع فرعين رئيسيين).
 */
async function ensureMainBranch(academyId, defaults = {}) {
  if (!academyId) return null;
  let main = await Branch.findOne({ academyId, isMain: true });
  if (main) return main;

  const first = await Branch.findOne({ academyId, isActive: true }).sort({ order: 1, created_at: 1 });
  try {
    if (first) {
      first.isMain = true;
      await first.save();
      main = first;
    } else {
      let address = defaults.address;
      let phone = defaults.phone;
      if (address === undefined || phone === undefined) {
        const Academy = require('../models/academy.model');
        const academy = await Academy.findById(academyId).select('address phone').lean();
        if (!academy) return null;
        address = address ?? academy.address ?? '';
        phone = phone ?? academy.phone ?? '';
      }
      main = await Branch.create({
        academyId,
        name: defaults.name || MAIN_BRANCH_NAME,
        address: address || '',
        phone: phone || '',
        isMain: true,
        order: 0,
      });
      logger.info(`Main branch created for academy ${academyId}`);
    }
  } catch (err) {
    // طلب تاني سبقنا وعمل/حدّد الفرع الرئيسي.
    if (err && err.code === 11000) {
      main = await Branch.findOne({ academyId, isMain: true });
    } else {
      throw err;
    }
  }
  invalidateAcademyBranches(academyId);
  return main;
}

/**
 * { mainBranchId, count } للأكاديمية (count = كل الفروع، نشطة وموقوفة).
 * لو الأكاديمية ملهاش فروع خالص (قبل التهجير مثلاً) بيعمل الفرع الرئيسي.
 * بيرجّع null لو الأكاديمية مش موجودة.
 */
async function getAcademyBranchInfo(academyId) {
  if (!academyId) return null;
  const key = String(academyId);
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.info;

  let [main, count] = await Promise.all([
    Branch.findOne({ academyId, isMain: true }).select('_id').lean(),
    Branch.countDocuments({ academyId }),
  ]);
  if (!main) {
    const created = await ensureMainBranch(academyId);
    if (!created) return null;
    main = created;
    count = Math.max(count, 1);
  }
  const info = { mainBranchId: main._id, count };
  cache.set(key, { at: Date.now(), info });
  return info;
}

module.exports = {
  MAIN_BRANCH_NAME,
  ensureMainBranch,
  getAcademyBranchInfo,
  invalidateAcademyBranches,
  clearBranchCache,
};
