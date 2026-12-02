// أوامر المساعد الذكي (المرحلة 2): اقتراح ← كارت تأكيد ← تنفيذ.
//
//  - أدوات propose_* لا تنفّذ شيئاً: تتحقق وتحفظ كارتاً معلّقاً فقط.
//  - التنفيذ بعد ضغط المدير "تأكيد"، عبر نفس controllers شاشات التطبيق
//    (نفس التحقق والإيصال والإشعار وسجل النشاط).
//  - لا يوجد أي أمر حذف.
const mongoose = require('mongoose');
const Player = require('../../models/player.model');
const Subscription = require('../../models/subscription.model');
const Attendance = require('../../models/attendance.model');
const Group = require('../../models/group.model');
const AiPendingAction = require('../../models/aiPendingAction.model');
const { paymentState, round2, PAYMENT_METHODS, EPSILON } = require('../subscriptionPayments');
const { suggestAmount } = require('../subscriptionDiscount');
const { subscriptionStateOf } = require('../attendanceRoster');
const { addPayment, createSubscription } = require('../../controllers/subscription.controller');
const { recordAttendance } = require('../../controllers/attendance.controller');
const { callController, cairoDateStr } = require('./tools');

const ACTION_TTL_MS = 10 * 60 * 1000;
const MAX_ACTIONS_PER_MESSAGE = 5;

const METHOD_LABEL = {
  cash: 'كاش', vodafone_cash: 'فودافون كاش', instapay: 'إنستاباي',
  bank_transfer: 'تحويل بنكي', card: 'بطاقة', other: 'أخرى',
};
const day = (d) => new Date(d).toISOString().slice(0, 10);

const cairoTimeStr = (d = new Date()) => new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Africa/Cairo', hour: '2-digit', minute: '2-digit', hour12: false,
}).format(d);

// ─── التخطيط (دوال نقية) ─────────────────────────────────────────────────────

/** كارت تسجيل دفعة: على أقدم اشتراك عليه متبقٍ. */
function planPayment({ player, subscriptions, amount, method, currency = 'جنيه' }) {
  const due = subscriptions
    .map((s) => ({ s, remaining: paymentState(s).remainingAmount }))
    .filter((x) => x.remaining > EPSILON)
    .sort((a, b) => new Date(a.s.startDate) - new Date(b.s.startDate));
  if (!due.length) return { error: `${player.fullName} ليس عليه أي مبلغ متبقٍ` };

  const { s, remaining } = due[0];
  const value = amount === undefined || amount === null ? remaining : round2(amount);
  if (!(value > 0)) return { error: 'مبلغ الدفعة يجب أن يكون أكبر من صفر' };
  if (value - remaining > EPSILON) {
    return { error: `المبلغ أكبر من المتبقي على أقدم اشتراك عليه مديونية (${remaining} ${currency})، اسأل المدير عن المبلغ` };
  }
  return {
    type: 'payment',
    title: 'تسجيل دفعة',
    payload: { subscriptionId: String(s._id), playerId: String(player._id) },
    lines: [
      { label: 'اللاعب', value: `${player.fullName} (${player.playerCode})` },
      { label: 'الاشتراك', value: `${day(s.startDate)} ← ${day(s.endDate)}` },
      { label: 'المتبقي قبل الدفعة', value: `${remaining} ${currency}` },
    ],
    fields: [
      { key: 'amount', label: `المبلغ (${currency})`, kind: 'number', value, min: 0.01, max: remaining },
      {
        key: 'method', label: 'طريقة الدفع', kind: 'select',
        value: PAYMENT_METHODS.includes(method) ? method : 'cash',
        options: PAYMENT_METHODS.map((m) => ({ value: m, label: METHOD_LABEL[m] || m })),
      },
    ],
    warnings: due.length > 1
      ? [`عليه متبقٍ في ${due.length} اشتراكات — الدفعة هتتسجل على الأقدم`] : [],
  };
}

/** كارت تحضير لاعب النهارده — نفس حالات شاشة المسح. */
function planAttendance({ player, latestSub, date, alreadyPresent, now = new Date() }) {
  if (alreadyPresent) return { error: `${player.fullName} متسجّل حضوره بالفعل يوم ${date}` };
  const state = subscriptionStateOf(latestSub, now);
  const label = { active: 'نشط', frozen: 'مجمّد', expired: 'منتهي', none: 'لا يوجد' }[state];
  const fields = [];
  const warnings = [];
  if (state === 'expired' || state === 'none') {
    // بلا قيمة افتراضية: المدير يختار بنفسه قبل التأكيد.
    fields.push({
      key: 'mode', label: 'نوع الحضور', kind: 'select', value: null,
      options: [
        { value: 'pay_later', label: 'حضور والدفع لاحقاً' },
        ...(latestSub ? [{ value: 'makeup', label: 'تعويض غياب سابق' }] : []),
        { value: 'free', label: 'حصة مجانية' },
      ],
    });
    warnings.push(state === 'none' ? 'اللاعب بدون اشتراك — اختر نوع الحضور' : 'اشتراك اللاعب منتهي — اختر نوع الحضور');
  }
  if (state === 'frozen') warnings.push('الاشتراك مجمّد — التأكيد هيفك التجميد ويسجّل الحضور');
  return {
    type: 'attendance',
    title: 'تسجيل حضور',
    payload: { playerId: String(player._id), date, unfreeze: state === 'frozen' },
    lines: [
      { label: 'اللاعب', value: `${player.fullName} (${player.playerCode})` },
      { label: 'التاريخ', value: date },
      { label: 'الاشتراك', value: label },
    ],
    fields,
    warnings,
  };
}

/** تاريخ + عدد شهور تقويمية (31 يناير + شهر = 28/29 فبراير). */
function addMonths(dateStr, months) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const last = new Date(Date.UTC(y, m - 1 + months + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + months, Math.min(d, last))).toISOString().slice(0, 10);
}

const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v))
  && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v;

/**
 * كارت اشتراك جديد/تجديد. السعر: ما قاله المدير، وإلا سعر المجموعة ثم آخر سعر
 * (نفس شاشة الاشتراك)، وإلا فارغ ويكتبه المدير.
 */
function planSubscription({ player, subscriptions, group, today, args = {}, currency = 'جنيه', now = new Date() }) {
  const byCreated = [...subscriptions].sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
  const latest = [...subscriptions].sort((a, b) => new Date(b.endDate) - new Date(a.endDate))[0];
  const renewal = subscriptions.length > 0;
  const suggested = suggestAmount({ group, lastSubscription: byCreated[0] });
  const start = isDate(args.startDate) ? args.startDate : today;
  const months = Number.isInteger(args.months) && args.months >= 1 && args.months <= 12 ? args.months : 1;

  const warnings = [];
  const state = subscriptionStateOf(latest, now);
  if (state === 'active' || state === 'frozen') {
    warnings.push(`عنده اشتراك ${state === 'frozen' ? 'مجمّد' : 'ساري'} لحد ${day(latest.endDate)} — راجع تاريخ البداية`);
  }
  if (byCreated[0] && cairoDateStr(new Date(byCreated[0].created_at)) === today) {
    warnings.push('متسجّل له اشتراك النهارده بالفعل — اتأكد إنه مش مكرر');
  }
  const owed = round2(subscriptions.reduce((s, x) => s + paymentState(x).remainingAmount, 0));
  if (owed > EPSILON) warnings.push(`عليه مديونية سابقة ${owed} ${currency}`);

  const said = args.price !== undefined && args.price !== null;
  const price = said ? round2(args.price) : suggested.suggestedAmount;
  const source = said ? null : { group: `سعر مجموعة ${suggested.groupName}`, last: 'آخر سعر دفعه' }[suggested.source];
  const money = (key, label, value, extra = {}) => ({ key, label, kind: 'number', value, min: 0, max: 1000000, ...extra });
  return {
    type: 'subscription',
    title: renewal ? 'تجديد اشتراك' : 'اشتراك جديد',
    payload: {
      playerId: String(player._id),
      type: renewal ? 'RENEWAL' : 'NEW_SUBSCRIPTION',
      discountReason: String(args.discountReason || '').trim().slice(0, 100),
    },
    lines: [
      { label: 'اللاعب', value: `${player.fullName} (${player.playerCode})` },
      ...(source ? [{ label: 'السعر المقترح', value: source }] : []),
      ...(player.sessionsLimit ? [{ label: 'عدد الحصص', value: String(player.sessionsLimit) }] : []),
    ],
    fields: [
      money('price', `السعر (${currency})`, price ?? null, { min: 0.01 }),
      money('discount', 'الخصم', round2(args.discount)),
      money('paid', 'المدفوع الآن (فاضي = المبلغ كامل)', args.paid === undefined || args.paid === null ? null : round2(args.paid), { optional: true }),
      {
        key: 'method', label: 'طريقة الدفع', kind: 'select',
        value: PAYMENT_METHODS.includes(args.method) ? args.method : 'cash',
        options: PAYMENT_METHODS.map((m) => ({ value: m, label: METHOD_LABEL[m] || m })),
      },
      { key: 'startDate', label: 'من', kind: 'date', value: start },
      { key: 'endDate', label: 'إلى', kind: 'date', value: isDate(args.endDate) ? args.endDate : addMonths(start, months) },
    ],
    warnings,
  };
}

/** قواعد تربط أكثر من خانة — تُفحص قبل حجز الكارت حتى يقدر المدير يصحّح. */
function crossCheck(type, v) {
  if (type !== 'subscription') return null;
  const net = round2(v.price - v.discount);
  if (net < 0) return 'الخصم أكبر من السعر';
  if (v.paid !== null && v.paid - net > EPSILON) return `المدفوع أكبر من المطلوب (${net})`;
  if (v.endDate <= v.startDate) return 'تاريخ النهاية لازم يكون بعد البداية';
  return null;
}

/** القيم النهائية للكارت: { values } أو { error }. */
function resolveValues(action, overrides) {
  const r = applyOverrides(action.fields || [], overrides);
  if (r.error) return r;
  const error = crossCheck(action.type, r.values);
  return error ? { error } : r;
}

/**
 * قيم الخانات بعد تعديل المدير. تُقبل مفاتيح الكارت فقط وضمن حدودها —
 * أي مفتاح آخر (مثل playerId) يُتجاهل. يرجّع { values } أو { error }.
 */
function applyOverrides(fields, overrides) {
  const given = overrides && typeof overrides === 'object' ? overrides : {};
  const values = {};
  for (const f of fields) {
    const raw = Object.prototype.hasOwnProperty.call(given, f.key) ? given[f.key] : f.value;
    if (raw === null || raw === undefined || raw === '') {
      if (f.optional) { values[f.key] = null; continue; }
      return { error: `اختر ${f.label}` };
    }
    if (f.kind === 'number') {
      const n = round2(raw);
      if (!Number.isFinite(Number(raw)) || n < f.min || n - f.max > EPSILON) {
        return { error: `${f.label}: القيمة يجب أن تكون بين ${f.min} و ${f.max}` };
      }
      values[f.key] = n;
    } else if (f.kind === 'date') {
      if (!isDate(raw)) return { error: `${f.label}: تاريخ غير صحيح` };
      values[f.key] = raw;
    } else {
      if (!f.options.some((o) => o.value === raw)) return { error: `${f.label}: اختيار غير صحيح` };
      values[f.key] = raw;
    }
  }
  return { values };
}

/** شكل الكارت للواجهة (المنتهي يُحسب وقت القراءة). */
function actionJson(a, now = new Date()) {
  const expired = a.status === 'pending' && new Date(a.expiresAt) <= now;
  return {
    _id: String(a._id),
    type: a.type,
    title: a.title,
    lines: a.lines || [],
    fields: a.fields || [],
    warnings: a.warnings || [],
    status: expired ? 'expired' : a.status,
    message: a.message || '',
    result: a.result || null,
    expiresAt: a.expiresAt,
  };
}

// ─── أدوات الموديل ───────────────────────────────────────────────────────────

const fn = (name, description, properties, required) => ({
  type: 'function',
  function: { name, description, parameters: { type: 'object', properties, required, additionalProperties: false } },
});
const PLAYER_ID = { type: 'string', description: 'playerId from search_players' };

const ACTION_TOOL_DEFINITIONS = [
  fn('propose_payment', 'Prepare a confirmation card to record a debt payment (installment) for ONE player. Does NOT execute: the manager must press confirm on the card.', {
    playerId: PLAYER_ID,
    amount: { type: 'number', description: 'amount paid; omit to use the full remaining' },
    method: { type: 'string', enum: PAYMENT_METHODS, description: 'only if the manager said it' },
  }, ['playerId']),
  fn('propose_attendance', 'Prepare a confirmation card to check in ONE player for TODAY only. Does NOT execute: the manager must press confirm on the card.', {
    playerId: PLAYER_ID,
  }, ['playerId']),
  fn('propose_subscription', 'Prepare a confirmation card for a NEW subscription or RENEWAL of ONE player (the server picks which). Pass only what the manager explicitly said; the server fills price (group/last price), today and one month. Does NOT execute: the manager must press confirm on the card.', {
    playerId: PLAYER_ID,
    price: { type: 'number', description: 'price BEFORE discount, only if said' },
    discount: { type: 'number', description: 'discount amount in money (not percent)' },
    discountReason: { type: 'string' },
    paid: { type: 'number', description: 'amount paid now; omit = paid in full; 0 = nothing paid' },
    method: { type: 'string', enum: PAYMENT_METHODS, description: 'only if said' },
    months: { type: 'integer', description: 'duration in months 1-12, default 1' },
    startDate: { type: 'string', description: 'YYYY-MM-DD, default today' },
    endDate: { type: 'string', description: 'YYYY-MM-DD, only if said or the duration is not whole months' },
  }, ['playerId']),
];

async function buildPlan(name, args, ctx) {
  if (!mongoose.Types.ObjectId.isValid(args.playerId)) {
    return { error: 'معرّف لاعب غير صحيح — استخدم search_players أولاً' };
  }
  const player = await Player.findOne({ _id: args.playerId, academyId: ctx.academyId })
    .select('fullName playerCode isActive groupId sessionsLimit').lean();
  if (!player || player.isActive === false) return { error: 'اللاعب غير موجود في هذه الأكاديمية' };

  if (name === 'propose_payment') {
    const subscriptions = await Subscription.find({ playerId: player._id, academyId: ctx.academyId })
      .select('amount paidAmount startDate endDate').lean();
    return planPayment({ player, subscriptions, amount: args.amount, method: args.method, currency: ctx.currency });
  }
  if (name === 'propose_subscription') {
    const [subscriptions, group] = await Promise.all([
      Subscription.find({ playerId: player._id, academyId: ctx.academyId })
        .select('amount baseAmount paidAmount startDate endDate exhaustedAt freezes created_at').lean(),
      player.groupId
        ? Group.findOne({ _id: player.groupId, academyId: ctx.academyId }).select('name customPriceEnabled customPrice').lean()
        : null,
    ]);
    return planSubscription({ player, subscriptions, group, today: cairoDateStr(), args, currency: ctx.currency });
  }
  const date = cairoDateStr();
  const [latestSub, existing] = await Promise.all([
    Subscription.findOne({ playerId: player._id }).sort({ endDate: -1 }).lean(),
    Attendance.exists({ playerId: player._id, date }),
  ]);
  return planAttendance({ player, latestSub, date, alreadyPresent: Boolean(existing) });
}

const isActionTool = (name) => ACTION_TOOL_DEFINITIONS.some((t) => t.function.name === name);

/** ينفّذ أداة propose_*: يحفظ كارتاً معلّقاً ويضيفه إلى ctx.actions. */
async function runActionTool(name, rawArgs, ctx) {
  try {
    if (ctx.actions.length >= MAX_ACTIONS_PER_MESSAGE) {
      return JSON.stringify({ error: `أقصى عدد ${MAX_ACTIONS_PER_MESSAGE} كروت في الرسالة الواحدة` });
    }
    const plan = await buildPlan(name, rawArgs ? JSON.parse(rawArgs) : {}, ctx);
    if (plan.error) return JSON.stringify({ error: plan.error });
    const action = await AiPendingAction.create({
      ...plan,
      academyId: ctx.academyId,
      userId: ctx.user._id,
      expiresAt: new Date(Date.now() + ACTION_TTL_MS),
    });
    ctx.actions.push(action);
    return JSON.stringify({
      status: 'card_shown_not_executed',
      card: { title: plan.title, lines: plan.lines, fields: plan.fields.map(({ label, value }) => ({ label, value })), warnings: plan.warnings },
    });
  } catch (err) {
    return JSON.stringify({ error: err.message || 'tool failed' });
  }
}

// ─── التنفيذ بعد التأكيد ─────────────────────────────────────────────────────

/** خطأ معروف: لم يُنفَّذ شيء (يختلف عن خطأ غير متوقع بعد احتمال الكتابة). */
class ActionRejected extends Error {}

const EXECUTORS = {
  async subscription(payload, v, ctx) {
    const amount = round2(v.price - v.discount);
    const body = await callController(createSubscription, ctx, {
      body: {
        playerId: payload.playerId,
        type: payload.type,
        amount,
        discountAmount: v.discount || undefined,
        discountReason: payload.discountReason,
        paidAmount: v.paid === null ? amount : v.paid,
        paymentMethod: v.method,
        startDate: v.startDate,
        endDate: v.endDate,
      },
    });
    const sub = body.data.subscription || body.data;
    const first = sub.payments?.[0];
    return {
      message: `تم تسجيل الاشتراك لحد ${v.endDate}`,
      result: {
        playerId: payload.playerId,
        subscriptionId: String(sub._id),
        ...(first ? { paymentId: String(first._id) } : {}),
      },
    };
  },
  async payment(payload, values, ctx) {
    const body = await callController(addPayment, ctx, {
      params: { id: payload.subscriptionId },
      body: { amount: values.amount, method: values.method },
    });
    const sub = body.data;
    const last = sub.payments[sub.payments.length - 1];
    return {
      message: `تم تسجيل دفعة ${values.amount}`,
      result: { playerId: payload.playerId, subscriptionId: String(sub._id), paymentId: String(last._id) },
    };
  },
  async attendance(payload, values, ctx) {
    const body = await callController(recordAttendance, ctx, {
      body: {
        playerId: payload.playerId,
        localDate: payload.date,
        localTime: cairoTimeStr(),
        mode: values.mode,
        freezeAware: true,
        unfreeze: payload.unfreeze === true,
      },
    });
    const d = body.data;
    if (d.alreadyToday) throw new ActionRejected('اللاعب متسجّل حضوره بالفعل في اليوم ده');
    if (!d.recorded) throw new ActionRejected('حالة اشتراك اللاعب اتغيّرت — اطلب الأمر من جديد');
    return { message: 'تم تسجيل الحضور', result: { playerId: payload.playerId } };
  },
};

const executeAction = (action, values, ctx) => EXECUTORS[action.type](action.payload, values, ctx);

module.exports = {
  ACTION_TTL_MS,
  ACTION_TOOL_DEFINITIONS,
  ActionRejected,
  planPayment,
  planAttendance,
  planSubscription,
  addMonths,
  resolveValues,
  applyOverrides,
  actionJson,
  isActionTool,
  runActionTool,
  executeAction,
};
