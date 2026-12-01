/**
 * سُلَف الموظفين/المدربين (دوال نقية).
 *
 * السلفة تُصرف يوم `date` (مصروف نقدي في الأرباح والخسائر يومها)، وتُخصم من
 * الراتب على `installments` قسط بدءاً من `startMonth`. مصدر الحقيقة للمخصوم =
 * مستندات الرواتب نفسها (`advanceDeductions`)، فإعادة توليد راتب معلّق تعيد
 * الحساب بلا تكرار، والراتب المدفوع لا يتغيّر.
 * القسط = المبلغ ÷ عدد الأقساط؛ لو الراتب لا يكفي يُخصم المتاح والباقي يترحّل.
 */

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const EPSILON = 0.005;
const MAX_INSTALLMENTS = 12;

const MONTH_RE = /^\d{4}-\d{2}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** 'YYYY-MM' التالي. */
function nextMonth(month) {
  const [y, m] = month.split('-').map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
}

/** قسط شهري واحد. */
const installmentOf = (advance) =>
  round2(Number(advance.amount) / Math.max(1, Number(advance.installments) || 1));

/**
 * يتحقق من بيانات سلفة جديدة ويطبّعها. paidMonths = أشهر رواتب الموظف المدفوعة
 * (لو راتب شهر السلفة اتدفع خلاص ⇒ الخصم يبدأ من الشهر اللي بعده).
 * يرجّع { value } أو { error }.
 */
function normalizeAdvance(input, { paidMonths = [] } = {}) {
  const amount = round2(input.amount);
  if (!Number.isFinite(Number(input.amount)) || amount <= 0) return { error: 'مبلغ السلفة غير صحيح' };
  const date = String(input.date || '');
  if (!DATE_RE.test(date)) return { error: 'تاريخ السلفة غير صحيح' };
  const installments = input.installments === undefined || input.installments === null || input.installments === ''
    ? 1 : Number(input.installments);
  if (!Number.isInteger(installments) || installments < 1 || installments > MAX_INSTALLMENTS) {
    return { error: `عدد الأقساط من 1 إلى ${MAX_INSTALLMENTS}` };
  }
  let startMonth = input.startMonth ? String(input.startMonth) : date.slice(0, 7);
  if (!MONTH_RE.test(startMonth)) return { error: 'شهر بداية الخصم غير صحيح' };
  if (!input.startMonth) {
    while (paidMonths.includes(startMonth)) startMonth = nextMonth(startMonth);
  } else if (paidMonths.includes(startMonth)) {
    return { error: 'راتب هذا الشهر اتدفع بالفعل — اختر شهراً بعده' };
  }
  const note = String(input.note || '').trim();
  if (note.length > 200) return { error: 'الملاحظة طويلة جداً' };
  return { value: { amount, date, installments, startMonth, note } };
}

/**
 * خصومات السلف من راتب شهر `month`.
 * advances: سلف الموظف (أي ترتيب)، deductedElsewhere: { advanceId: المخصوم في
 * رواتب الشهور الأخرى }، available: صافي الراتب قبل السلف.
 * يرجّع { deductions: [{ advanceId, amount }], total }.
 */
function planDeductions({ advances, deductedElsewhere = {}, month, available }) {
  let budget = Math.max(0, round2(available));
  const deductions = [];
  const ordered = [...advances].sort((a, b) =>
    String(a.date).localeCompare(String(b.date)) || String(a._id).localeCompare(String(b._id)));
  for (const adv of ordered) {
    if (budget <= EPSILON) break;
    if (String(adv.startMonth) > month) continue;
    const id = String(adv._id);
    const remaining = round2(Number(adv.amount) - (deductedElsewhere[id] || 0));
    if (remaining <= EPSILON) continue;
    const due = Math.min(remaining, installmentOf(adv), budget);
    // آخر قسط: لو المتبقي بعد الخصم كسور صغيرة نأخذه كله (لو الراتب يسمح).
    const take = remaining - due <= 0.01 && remaining <= budget ? remaining : due;
    const amount = round2(take);
    if (amount <= EPSILON) continue;
    deductions.push({ advanceId: id, amount });
    budget = round2(budget - amount);
  }
  return { deductions, total: round2(deductions.reduce((s, d) => s + d.amount, 0)) };
}

/**
 * حالة سلفة للعرض: مخصوم في رواتب مدفوعة / مجدول في رواتب معلّقة / متبقٍ.
 * paid, pending: مجموع خصومات السلفة في رواتب مدفوعة/معلّقة.
 */
function advanceState(advance, { paid = 0, pending = 0 } = {}) {
  const amount = round2(advance.amount);
  const deductedPaid = round2(paid);
  const scheduled = round2(pending);
  const remaining = Math.max(0, round2(amount - deductedPaid - scheduled));
  const settled = amount - deductedPaid <= EPSILON;
  return {
    deductedPaid,
    scheduled,
    remaining,
    installment: installmentOf(advance),
    status: settled ? 'settled' : (deductedPaid > EPSILON || scheduled > EPSILON ? 'partial' : 'open'),
  };
}

module.exports = {
  MAX_INSTALLMENTS,
  round2,
  nextMonth,
  installmentOf,
  normalizeAdvance,
  planDeductions,
  advanceState,
};
