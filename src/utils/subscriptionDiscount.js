/**
 * خصم الاشتراك + السعر المقترح عند الإضافة/التجديد (دوال نقية).
 *
 * القاعدة: `amount` في الاشتراك هو المطلوب النهائي بعد الخصم — فالدفعات
 * والمديونيات والإيرادات والإيصالات لا تتغيّر. السعر الأصلي يُحفظ في
 * `baseAmount` وتفاصيل الخصم في `discount`. الاشتراك القديم = بلا خصم.
 * الخصم ليس مصروفاً: الإيراد = المُحصَّل فعلاً، والخصم مبلغ لم يُحصَّل أصلاً.
 */

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

const MAX_REASON_LENGTH = 100;

/**
 * يحلّل خصماً مُرسلاً مع إنشاء اشتراك.
 * amount = المطلوب بعد الخصم. يرجّع { discount: null } أو
 * { discount: { amount, reason }, baseAmount } أو { error }.
 */
function resolveDiscount(amount, rawDiscount, rawReason) {
  if (rawDiscount === undefined || rawDiscount === null || rawDiscount === '') {
    return { discount: null };
  }
  const value = Number(rawDiscount);
  if (!Number.isFinite(value) || value < 0) return { error: 'مبلغ الخصم غير صحيح' };
  const d = round2(value);
  if (d === 0) return { discount: null };
  const final = round2(amount);
  if (!Number.isFinite(final) || final < 0) return { error: 'مبلغ الاشتراك غير صحيح' };
  const reason = String(rawReason ?? '').trim();
  if (reason.length > MAX_REASON_LENGTH) return { error: 'سبب الخصم طويل جداً' };
  return { discount: { amount: d, reason }, baseAmount: round2(final + d) };
}

/** مبلغ الخصم في اشتراك (القديم = 0). */
const discountOf = (sub) => round2(sub?.discount?.amount ?? 0);

/** السعر الأصلي لاشتراك (القديم = amount). */
const baseAmountOf = (sub) =>
  sub?.baseAmount === undefined || sub?.baseAmount === null ? round2(sub?.amount) : round2(sub.baseAmount);

/**
 * السعر المقترح لاشتراك جديد/تجديد:
 *  1) سعر مجموعة اللاعب الخاص (لو مُفعّل)،
 *  2) وإلا آخر سعر أصلي دفعه اللاعب (قبل الخصم)،
 *  3) وإلا لا شيء.
 */
function suggestAmount({ group, lastSubscription }) {
  if (group && group.customPriceEnabled === true &&
      group.customPrice !== null && group.customPrice !== undefined &&
      Number.isFinite(Number(group.customPrice))) {
    return { suggestedAmount: round2(group.customPrice), source: 'group', groupName: group.name || '' };
  }
  if (lastSubscription) {
    return { suggestedAmount: baseAmountOf(lastSubscription), source: 'last', groupName: group?.name || null };
  }
  return { suggestedAmount: null, source: null, groupName: group?.name || null };
}

module.exports = { MAX_REASON_LENGTH, resolveDiscount, discountOf, baseAmountOf, suggestAmount };
