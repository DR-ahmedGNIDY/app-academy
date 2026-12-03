/**
 * اشتراكات الأكاديميات في المنصة (Super Admin) — دوال نقية بلا قاعدة بيانات:
 * التصنيف، تواريخ التفعيل، بيانات الدفع، الإيرادات، وتحويل السجل القديم.
 *
 * الإيراد = السطور "المدفوعة" غير الملغاة بتاريخ الدفع. التواريخ نصوص
 * YYYY-MM-DD بتوقيت القاهرة (السيرفر UTC) حتى لا ينتقل يوم لشهر آخر.
 * الجنيه والدولار لا يُجمعان أبداً.
 */

const { round2 } = require('./subscriptionPayments');
const { parseRange, previousRange, monthKeys, changePct } = require('./profitLoss');
const { cairoDateStr } = require('./assistant/tools');

const PACKAGE_SIZES = [100, 200, 300];
const DURATIONS = [1, 3, 6, 12];
const CURRENCIES = ['EGP', 'USD'];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const isPaidPlan = (plan) => plan === 'month' || plan === 'year';
const asBool = (v) => v === true || v === 'true';
const currencyOf = (academyCurrency) => {
  const c = String(academyCurrency || '').trim().toUpperCase();
  return !c || c === 'EGP' ? 'EGP' : 'USD';
};
const packageSizeOf = (value, maxPlayers) => {
  if (PACKAGE_SIZES.includes(Number(value))) return Number(value);
  return PACKAGE_SIZES.includes(Number(maxPlayers)) ? Number(maxPlayers) : null;
};

/** هل سجّلت الأكاديمية اشتراكاً (باقة) في أي وقت؟ */
const everSubscribed = (sub) =>
  !!sub && (isPaidPlan(sub.plan) || (sub.history || []).some((h) => h.action === 'ACTIVATED' || isPaidPlan(h.plan)));

/**
 * نشط = باقة سارية، منتهٍ = كان مشتركاً وانتهى، تجريبي = لم يسجّل اشتراكاً قط
 * (حتى لو انتهت التجربة)، معلّق، قديمة = اشتراك مفتوح من الترحيل.
 */
function classifySubscription(sub, now = new Date()) {
  if (!sub) return { category: 'trial', trialEnded: true };
  const live = (sub.status === 'trial' || sub.status === 'active') && !(sub.endDate && now > sub.endDate);
  if (sub.status === 'suspended') return { category: 'suspended', trialEnded: false };
  if (sub.plan === 'legacy') return { category: live ? 'legacy' : 'expired', trialEnded: false };
  if (!everSubscribed(sub)) return { category: 'trial', trialEnded: !live };
  return { category: live ? 'active' : 'expired', trialEnded: false };
}

/** بداية الاشتراك الجديد: الآن، أو بعد نهاية الاشتراك المدفوع الساري. */
function activationStart(sub, startFrom, now = new Date()) {
  const canExtend = startFrom === 'currentEnd' && !!sub && isPaidPlan(sub.plan)
    && classifySubscription(sub, now).category === 'active';
  return canExtend ? new Date(sub.endDate) : now;
}

/** يقرأ بيانات الدفع من الطلب. [current] = السطر الحالي عند التعديل. */
function parsePayment(body, { current = {}, today = cairoDateStr() } = {}) {
  let amount = current.amount ?? null;
  if (body.amount !== undefined) {
    if (body.amount === null || body.amount === '') amount = null;
    else {
      const n = Number(body.amount); // round2 يحوّل NaN إلى 0
      if (!Number.isFinite(n) || n < 0 || n > 10000000) return { error: 'المبلغ غير صحيح' };
      amount = round2(n);
    }
  }
  const paid = body.paid !== undefined ? asBool(body.paid) : current.paid === true;
  if (!paid) return { amount, paid: false, paidOn: null };
  if (!(amount > 0)) return { error: 'اكتب المبلغ المدفوع' };
  const paidOn = body.paidOn || current.paidOn || today;
  const valid = DATE_RE.test(paidOn) && new Date(`${paidOn}T00:00:00Z`).getTime() > 0
    && new Date(`${paidOn}T00:00:00Z`).toISOString().slice(0, 10) === paidOn;
  if (!valid) return { error: 'تاريخ الدفع غير صحيح' };
  if (paidOn > today) return { error: 'تاريخ الدفع لا يمكن أن يكون في المستقبل' };
  return { amount, paid: true, paidOn };
}

/** الفترة الافتراضية = الشهر الحالي بتوقيت القاهرة. */
function revenueRange(from, to, today = cairoDateStr()) {
  const [y, m, d] = today.split('-').map(Number);
  return parseRange(from, to, new Date(y, m - 1, d));
}

const inRange = (date, r) => !!date && date >= r.fromStr && date <= r.toStr;
const sum = (rows) => round2(rows.reduce((s, r) => s + (Number(r.amount) || 0), 0));

function groupTotals(rows, keyOf) {
  const map = new Map();
  for (const r of rows) {
    const { key, label } = keyOf(r);
    const g = map.get(key) || { key, label, amount: 0, count: 0 };
    g.amount = round2(g.amount + r.amount);
    g.count += 1;
    map.set(key, g);
  }
  return [...map.values()].sort((a, b) => b.amount - a.amount);
}

/** تقرير الإيرادات لكل عملة على حدة. */
function buildRevenue(records, range) {
  const prev = previousRange(range);
  const months = monthKeys(range.toStr, 12);
  const valid = records.filter((r) => !r.voided);
  return CURRENCIES.map((currency) => {
    const mine = valid.filter((r) => r.currency === currency);
    const paid = mine.filter((r) => r.paid && r.amount > 0);
    const now = paid.filter((r) => inRange(r.paidOn, range));
    const unpaid = mine.filter((r) => !r.paid && inRange(r.date, range));
    const collected = sum(now);
    const previous = prev.error ? 0 : sum(paid.filter((r) => inRange(r.paidOn, prev)));
    return {
      currency,
      collected,
      paidCount: now.length,
      previous,
      changePct: changePct(collected, previous),
      unpaidAmount: sum(unpaid),
      unpaidCount: unpaid.length,
      unpaidWithoutAmount: unpaid.filter((r) => r.amount == null).length,
      months: months.map((month) => ({
        month,
        amount: sum(paid.filter((r) => r.paidOn.startsWith(month))),
      })),
      byPackage: groupTotals(now, (r) => ({
        key: String(r.packageSize || 'other'),
        label: r.packageSize ? `باقة ${r.packageSize} لاعب` : 'عدد مخصص',
      })),
      topAcademies: groupTotals(now, (r) => ({ key: String(r.academyId), label: r.academyName })).slice(0, 10),
    };
  });
}

const nearestDuration = (start, end) => {
  const months = (new Date(end) - new Date(start)) / (30.44 * 24 * 3600 * 1000);
  return DURATIONS.reduce((best, d) => (Math.abs(d - months) < Math.abs(best - months) ? d : best), 1);
};

/**
 * يحوّل history القديم إلى سطور سجل (غير مدفوعة وبلا مبلغ): سطر لكل تفعيل،
 * والتعديلات اللاحقة تُحدّث نفس السطر حتى التفعيل التالي.
 */
function recordsFromHistory(sub, academy) {
  const out = [];
  let cur = null;
  for (const h of sub.history || []) {
    if (!isPaidPlan(h.plan) || !h.startDate || !h.endDate) continue;
    if (h.action === 'ACTIVATED' || !cur) {
      cur = {
        academyId: sub.academyId,
        academyName: academy.name,
        kind: out.length ? 'renewal' : 'new',
        currency: currencyOf(academy.currency),
        amount: null,
        paid: false,
        paidOn: null,
        source: 'backfill',
        historyAt: h.changedAt,
        date: cairoDateStr(new Date(h.changedAt)),
        createdBy: h.changedBy || null,
        createdByName: h.changedByName || '',
      };
      out.push(cur);
    }
    cur.maxPlayers = h.maxPlayers ?? 0;
    cur.packageSize = packageSizeOf(null, h.maxPlayers);
    cur.startDate = h.startDate;
    cur.endDate = h.endDate;
    cur.durationMonths = nearestDuration(h.startDate, h.endDate);
  }
  return out;
}

module.exports = {
  PACKAGE_SIZES,
  asBool,
  isPaidPlan,
  currencyOf,
  packageSizeOf,
  everSubscribed,
  classifySubscription,
  activationStart,
  parsePayment,
  revenueRange,
  buildRevenue,
  recordsFromHistory,
};
