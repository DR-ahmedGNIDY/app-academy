/**
 * بنود التقييم المخصّصة لكل أكاديمية (دوال نقية).
 *
 * - الأكاديمية بلا إعداد = البنود الخمسة القديمة بمفاتيحها (لا migration).
 * - إعادة تسمية بند تحافظ على مفتاحه؛ البند الجديد يأخذ مفتاحاً مولّداً؛ البند
 *   المحذوف يبقى isActive:false حتى لا يضيع معنى التقييمات القديمة.
 * - كل تقييم يحفظ scores [{ key, label, value }] باسم البند وقت التقييم، فالتقييم
 *   القديم يفضل باسمه حتى لو اتغيّر اسم البند (قرار المستخدم 2026-11-29).
 * - التقييم القديم بلا scores يُقرأ من الحقول الخمسة بأسمائها الافتراضية.
 */
const crypto = require('crypto');

const MAX_CRITERIA = 8;
const MIN_SCORE = 1;
const MAX_SCORE = 10;

const LEGACY_CRITERIA = [
  { key: 'fitness', label: 'اللياقة' },
  { key: 'basicSkills', label: 'المهارات الأساسية' },
  { key: 'attack', label: 'الهجوم' },
  { key: 'defense', label: 'الدفاع' },
  { key: 'commitment', label: 'الالتزام' },
];
const LEGACY_KEYS = LEGACY_CRITERIA.map((c) => c.key);
const LEGACY_LABEL = Object.fromEntries(LEGACY_CRITERIA.map((c) => [c.key, c.label]));

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

/** كل بنود الأكاديمية المخزّنة (نشطة وغير نشطة)، أو الافتراضية. */
function storedCriteria(raw) {
  if (!Array.isArray(raw) || raw.length === 0) {
    return LEGACY_CRITERIA.map((c, i) => ({ ...c, order: i, isActive: true }));
  }
  return raw.map((c, i) => ({
    key: String(c.key),
    label: String(c.label),
    order: Number.isFinite(Number(c.order)) ? Number(c.order) : i,
    isActive: c.isActive !== false,
  }));
}

/** البنود النشطة مرتّبة — هي اللي تظهر في شاشة إضافة تقييم. */
function activeCriteria(raw) {
  return storedCriteria(raw)
    .filter((c) => c.isActive)
    .sort((a, b) => a.order - b.order)
    .map(({ key, label }) => ({ key, label }));
}

const newKey = () => `c_${crypto.randomBytes(4).toString('hex')}`;

/**
 * يطبّق تعديل قائمة البنود من شاشة الإعدادات.
 * incoming: [{ key?, label }] بالترتيب المطلوب (النشطة فقط).
 * يرجّع { value: storedList } أو { error }.
 */
function updateCriteria(existingRaw, incoming, makeKey = newKey) {
  if (!Array.isArray(incoming)) return { error: 'قائمة البنود مطلوبة' };
  if (incoming.length < 1) return { error: 'لازم بند واحد على الأقل' };
  if (incoming.length > MAX_CRITERIA) return { error: `أقصى عدد ${MAX_CRITERIA} بنود` };

  const existing = storedCriteria(existingRaw);
  const byKey = new Map(existing.map((c) => [c.key, c]));
  const seenLabels = new Set();
  const usedKeys = new Set();
  const active = [];

  for (const [i, item] of incoming.entries()) {
    const label = String(item?.label ?? '').trim().replace(/\s+/g, ' ');
    if (label.length < 2 || label.length > 40) return { error: 'اسم البند من 2 إلى 40 حرف' };
    if (seenLabels.has(label)) return { error: `البند "${label}" مكرر` };
    seenLabels.add(label);

    let key = item?.key ? String(item.key) : null;
    if (key && (!byKey.has(key) || usedKeys.has(key))) key = null; // مفتاح غير معروف ⇒ بند جديد
    if (!key) {
      do { key = makeKey(); } while (byKey.has(key) || usedKeys.has(key));
    }
    usedKeys.add(key);
    active.push({ key, label, order: i, isActive: true });
  }

  // البنود اللي اتشالت تفضل محفوظة غير نشطة (تاريخ التقييمات).
  const removed = existing
    .filter((c) => !usedKeys.has(c.key))
    .map((c, j) => ({ ...c, order: active.length + j, isActive: false }));

  return { value: [...active, ...removed] };
}

const validScore = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n >= MIN_SCORE && n <= MAX_SCORE;
};

/**
 * درجات تقييم جديد: من body.scores [{key,value}] (التطبيق الجديد) أو الحقول
 * الخمسة القديمة (نسخ التطبيق القديمة). الاسم يُحفظ من بنود الأكاديمية وقتها.
 * يرجّع { scores } أو { error }.
 */
function resolveScores(criteriaRaw, body) {
  const active = activeCriteria(criteriaRaw);
  if (Array.isArray(body?.scores)) {
    const given = new Map(body.scores.map((s) => [String(s?.key), s?.value]));
    const scores = [];
    for (const c of active) {
      if (!given.has(c.key)) return { error: `درجة "${c.label}" مطلوبة` };
      const v = given.get(c.key);
      if (!validScore(v)) return { error: `درجة "${c.label}" يجب أن تكون بين ${MIN_SCORE} و ${MAX_SCORE}` };
      scores.push({ key: c.key, label: c.label, value: Number(v) });
    }
    return { scores };
  }

  // تطبيق قديم: يرسل الحقول الخمسة دائماً.
  const scores = [];
  for (const key of LEGACY_KEYS) {
    if (body?.[key] === undefined || body?.[key] === null || body?.[key] === '') {
      return { error: `درجة "${LEGACY_LABEL[key]}" مطلوبة` };
    }
    if (!validScore(body[key])) return { error: `درجة "${LEGACY_LABEL[key]}" يجب أن تكون بين ${MIN_SCORE} و ${MAX_SCORE}` };
    // اسم البند الحالي لو المفتاح لسه موجود في الأكاديمية، وإلا الاسم الافتراضي.
    const current = storedCriteria(criteriaRaw).find((c) => c.key === key);
    scores.push({ key, label: current?.label || LEGACY_LABEL[key], value: Number(body[key]) });
  }
  return { scores };
}

/** درجات تقييم مخزّن (القديم بلا scores ⇒ من الحقول الخمسة). */
function scoresOf(evaluation) {
  if (Array.isArray(evaluation?.scores) && evaluation.scores.length) {
    return evaluation.scores.map((s) => ({ key: String(s.key), label: String(s.label), value: Number(s.value) }));
  }
  return LEGACY_CRITERIA
    .filter((c) => evaluation?.[c.key] !== undefined && evaluation?.[c.key] !== null)
    .map((c) => ({ key: c.key, label: c.label, value: Number(evaluation[c.key]) }));
}

/** متوسط البنود الموجودة في التقييم نفسه. */
function averageOf(scores) {
  if (!scores.length) return 0;
  return round2(scores.reduce((s, x) => s + x.value, 0) / scores.length);
}

/**
 * الحقول الخمسة القديمة لأي تقييم — النسخ القديمة من التطبيق تقرأها بلا
 * null-check، فالبند غير الموجود يأخذ متوسط التقييم حتى لا ينهار التطبيق.
 */
function legacyFields(scores, average) {
  const byKey = new Map(scores.map((s) => [s.key, s.value]));
  return Object.fromEntries(LEGACY_KEYS.map((k) => [k, byKey.has(k) ? byKey.get(k) : average]));
}

module.exports = {
  MAX_CRITERIA,
  MIN_SCORE,
  MAX_SCORE,
  LEGACY_CRITERIA,
  LEGACY_KEYS,
  storedCriteria,
  activeCriteria,
  updateCriteria,
  resolveScores,
  scoresOf,
  averageOf,
  legacyFields,
};
