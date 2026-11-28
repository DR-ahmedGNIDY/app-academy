/**
 * أدوات نقية لاستعلام تقييمات الأكاديمية (تقارير PDF/Excel).
 */

// التقارير تطلب حتى 500 تقييم دفعة واحدة؛ نسمح بـ 1000 كحد أعلى.
const MAX_ACADEMY_EVALUATIONS_LIMIT = 1000;

const parseDate = (raw) => {
  if (raw === undefined || raw === null || raw === '') return null;
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? null : d;
};

/**
 * فلتر Mongo لنطاق evaluationDate، أو null لو لا يوجد نطاق صالح.
 * نهاية النطاق القادمة كمنتصف ليل (اختيار يوم من التقويم) تُمدّ لآخر اليوم
 * حتى تدخل تقييمات ذلك اليوم المسجّلة بوقت (DateTime.now()).
 * التواريخ غير الصالحة تُتجاهل بدل أن تُنتج Invalid Date في الاستعلام.
 */
function evaluationDateRange(startRaw, endRaw) {
  const start = parseDate(startRaw);
  const end = parseDate(endRaw);
  const range = {};
  if (start) range.$gte = start;
  if (end) {
    const isMidnight = end.getHours() === 0 && end.getMinutes() === 0 &&
      end.getSeconds() === 0 && end.getMilliseconds() === 0;
    if (isMidnight) end.setHours(23, 59, 59, 999);
    range.$lte = end;
  }
  return Object.keys(range).length ? range : null;
}

module.exports = { MAX_ACADEMY_EVALUATIONS_LIMIT, evaluationDateRange };
