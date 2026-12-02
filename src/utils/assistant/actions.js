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
const Match = require('../../models/match.model');
const AiPendingAction = require('../../models/aiPendingAction.model');
const { paymentState, round2, PAYMENT_METHODS, EPSILON } = require('../subscriptionPayments');
const { planFreeze, FREEZE_REASONS, MAX_FREEZE_DAYS } = require('../subscriptionFreeze');
const { suggestAmount } = require('../subscriptionDiscount');
const { subscriptionStateOf } = require('../attendanceRoster');
const { createMatch, addPlayers } = require('../../controllers/match.controller');
const { addPayment, createSubscription, freezeSubscription } = require('../../controllers/subscription.controller');
const { recordAttendance } = require('../../controllers/attendance.controller');
const { callController, cairoDateStr, normalizeArabic } = require('./tools');

const MAX_MATCH_PLAYERS = 100;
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

const REASON_LABEL = { injury: 'إصابة', travel: 'سفر', exams: 'امتحانات', illness: 'مرض', other: 'أخرى' };

/** كارت تجميد: على الاشتراك الساري، بنفس قواعد planFreeze. */
function planFreezeCard({ player, latestSub, today, args = {}, now = new Date() }) {
  if (!latestSub) return { error: `${player.fullName} ليس له اشتراك لتجميده` };
  const startDate = isDate(args.startDate) ? args.startDate : today;
  const reason = FREEZE_REASONS.includes(args.reason) ? args.reason : 'other';
  const check = planFreeze(latestSub, { days: args.days, startDate, reason }, now);
  if (check.error) return { error: check.error };
  return {
    type: 'freeze',
    title: 'تجميد اشتراك',
    payload: { playerId: String(player._id), subscriptionId: String(latestSub._id) },
    lines: [
      { label: 'اللاعب', value: `${player.fullName} (${player.playerCode})` },
      { label: 'نهاية الاشتراك الحالية', value: day(latestSub.endDate) },
    ],
    fields: [
      { key: 'days', label: 'عدد الأيام', kind: 'number', integer: true, value: args.days, min: 1, max: MAX_FREEZE_DAYS },
      { key: 'startDate', label: 'بداية التجميد', kind: 'date', value: startDate },
      {
        key: 'reason', label: 'السبب', kind: 'select', value: reason,
        options: FREEZE_REASONS.map((r) => ({ value: r, label: REASON_LABEL[r] || r })),
      },
    ],
    warnings: ['نهاية الاشتراك هتتمد بنفس عدد أيام التجميد'],
  };
}

const isTime = (v) => /^([01]\d|2[0-3]):[0-5]\d$/.test(String(v));
const yesNo = (key, label, value) => ({
  key, label, kind: 'select', value: value === true ? 'yes' : 'no',
  options: [{ value: 'no', label: 'لا' }, { value: 'yes', label: 'أيوه' }],
});

/** كارت مباراة جديدة — نفس خانات شاشة المباريات. الناقص يفضل فارغاً للمدير. */
function planMatch({ args = {}, today, sports = [], currency = 'جنيه' }) {
  const text = (key, label, value, max) => ({
    key, label, kind: 'text', value: String(value || '').trim().slice(0, max) || null, min: 2, max,
  });
  const date = isDate(args.date) ? args.date : null;
  const sport = sports.includes(args.sport) ? args.sport : (sports.length === 1 ? sports[0] : null);
  return {
    type: 'match',
    title: 'إضافة مباراة',
    payload: { notes: String(args.notes || '').trim().slice(0, 500) },
    lines: args.notes ? [{ label: 'ملاحظات', value: String(args.notes).trim().slice(0, 500) }] : [],
    fields: [
      text('name', 'اسم المباراة', args.name, 150),
      text('location', 'المكان', args.location, 200),
      { key: 'date', label: 'التاريخ', kind: 'date', value: date },
      { key: 'time', label: 'الساعة', kind: 'time', value: isTime(args.time) ? args.time : null },
      ...(sports.length
        ? [{ key: 'sport', label: 'الرياضة', kind: 'select', value: sport, options: sports.map((x) => ({ value: x, label: x })) }]
        : []),
      {
        key: 'fee', label: `اشتراك المباراة على اللاعب (${currency}) (فاضي = مجاناً)`, kind: 'number',
        value: args.fee > 0 ? round2(args.fee) : null, min: 0, max: 1000000, optional: true,
      },
      yesNo('addToRevenue', 'تُضاف للإيرادات؟', args.addToRevenue),
      yesNo('countsAsSession', 'تتحسب من حصص الاشتراك؟', args.countsAsSession),
    ],
    warnings: date && date < today ? ['التاريخ ده فات — راجعه'] : [],
  };
}

/** كارت إضافة لاعبين لمباراة. players: لاعبو الأكاديمية المطلوبون (تحقّق السيرفر منهم). */
function planMatchPlayers({ match, players, today }) {
  const already = new Set((match.playerIds || []).map(String));
  const fresh = players.filter((p) => !already.has(String(p._id)));
  if (!fresh.length) return { error: 'كل اللاعبين دول مضافين للمباراة بالفعل' };
  if (fresh.length > MAX_MATCH_PLAYERS) return { error: `أقصى عدد ${MAX_MATCH_PLAYERS} لاعب في المرة` };
  const warnings = ['كل لاعب هيوصله إشعار بالمباراة'];
  if (fresh.length < players.length) warnings.unshift(`${players.length - fresh.length} مضافين من قبل ومش هيتكرروا`);
  if (match.date < today) warnings.unshift('المباراة دي تاريخها فات');
  return {
    type: 'match_players',
    title: 'إضافة لاعبين لمباراة',
    payload: { matchId: String(match._id), playerIds: fresh.map((p) => String(p._id)) },
    lines: [
      { label: 'المباراة', value: `${match.name} — ${match.date} ${match.time}` },
      { label: `اللاعبين (${fresh.length})`, value: fresh.map((p) => p.fullName).join('، ') },
    ],
    fields: [],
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
      if (f.integer && !Number.isInteger(Number(raw))) return { error: `${f.label}: اكتب رقم صحيح` };
      values[f.key] = n;
    } else if (f.kind === 'text') {
      const t = String(raw).trim();
      if (t.length < f.min || t.length > f.max) return { error: `${f.label}: من ${f.min} إلى ${f.max} حرف` };
      values[f.key] = t;
    } else if (f.kind === 'time') {
      if (!isTime(raw)) return { error: `${f.label}: وقت غير صحيح` };
      values[f.key] = raw;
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
  fn('propose_freeze', 'Prepare a confirmation card to freeze the current subscription of ONE player. Does NOT execute: the manager must press confirm on the card.', {
    playerId: PLAYER_ID,
    days: { type: 'integer', description: 'freeze length in days 1-365; ask if the manager did not say it' },
    startDate: { type: 'string', description: 'YYYY-MM-DD, default today, not in the past' },
    reason: { type: 'string', enum: FREEZE_REASONS },
  }, ['playerId', 'days']),
  fn('propose_match', 'Prepare a confirmation card for a NEW match. Pass only what the manager said; missing fields are filled on the card. Does NOT execute: the manager must press confirm on the card.', {
    name: { type: 'string', description: 'e.g. "ودية ضد نادي X"' },
    location: { type: 'string' },
    date: { type: 'string', description: 'YYYY-MM-DD' },
    time: { type: 'string', description: 'HH:MM 24h' },
    sport: { type: 'string' },
    fee: { type: 'number', description: 'fee per player, only if said' },
    addToRevenue: { type: 'boolean' },
    countsAsSession: { type: 'boolean' },
    notes: { type: 'string' },
  }, []),
  fn('propose_match_players', 'Prepare a confirmation card to add players to an EXISTING match, by playerIds and/or a whole group by name. Does NOT execute: the manager must press confirm on the card.', {
    matchId: { type: 'string', description: 'matchId from the matches tool' },
    playerIds: { type: 'array', items: { type: 'string' }, description: 'playerId values from search_players' },
    groupName: { type: 'string', description: 'group name as the manager said it' },
  }, ['matchId']),
];

async function buildMatchPlayersPlan(args, ctx) {
  if (!mongoose.Types.ObjectId.isValid(args.matchId)) return { error: 'معرّف مباراة غير صحيح — استخدم أداة matches أولاً' };
  const match = await Match.findOne({ _id: args.matchId, academyId: ctx.academyId }).select('name date time playerIds').lean();
  if (!match) return { error: 'المباراة غير موجودة في هذه الأكاديمية' };

  const ids = Array.isArray(args.playerIds) ? [...new Set(args.playerIds.map(String))] : [];
  if (ids.some((id) => !mongoose.Types.ObjectId.isValid(id))) return { error: 'معرّف لاعب غير صحيح — استخدم search_players أولاً' };
  const or = ids.length ? [{ _id: { $in: ids } }] : [];
  if (args.groupName) {
    const q = normalizeArabic(args.groupName);
    const groups = await Group.find({ academyId: ctx.academyId }).select('name').lean();
    const exact = groups.filter((g) => normalizeArabic(g.name) === q);
    const hits = exact.length ? exact : groups.filter((g) => q && normalizeArabic(g.name).includes(q));
    if (hits.length !== 1) {
      return {
        error: hits.length ? 'أكثر من مجموعة بنفس الاسم — اسأل المدير' : 'لا توجد مجموعة بهذا الاسم',
        groups: (hits.length ? hits : groups).slice(0, 20).map((g) => g.name),
      };
    }
    or.push({ groupId: hits[0]._id });
  }
  if (!or.length) return { error: 'حدد اللاعبين أو المجموعة' };
  const players = await Player.find({ academyId: ctx.academyId, isActive: true, $or: or })
    .select('fullName').sort({ fullName: 1 }).lean();
  const got = new Set(players.map((p) => String(p._id)));
  if (ids.some((id) => !got.has(id))) return { error: 'لاعب من المطلوبين غير موجود في هذه الأكاديمية' };
  if (!players.length) return { error: 'المجموعة ليس بها لاعبون' };
  return planMatchPlayers({ match, players, today: cairoDateStr() });
}

async function buildPlan(name, args, ctx) {
  if (name === 'propose_match') {
    return planMatch({ args, today: cairoDateStr(), sports: ctx.sports || [], currency: ctx.currency });
  }
  if (name === 'propose_match_players') return buildMatchPlayersPlan(args, ctx);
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
  if (name === 'propose_freeze') {
    const latestSub = await Subscription.findOne({ playerId: player._id, academyId: ctx.academyId }).sort({ endDate: -1 }).lean();
    return planFreezeCard({ player, latestSub, today: cairoDateStr(), args });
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
    if (plan.error) return JSON.stringify(plan);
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
  async freeze(payload, v, ctx) {
    const body = await callController(freezeSubscription, ctx, {
      params: { id: payload.subscriptionId },
      body: { days: v.days, startDate: v.startDate, reason: v.reason },
    });
    return {
      message: `تم التجميد، والاشتراك بقى لحد ${day(body.data.endDate)}`,
      result: { playerId: payload.playerId, subscriptionId: payload.subscriptionId },
    };
  },
  async match(payload, v, ctx) {
    const body = await callController(createMatch, ctx, {
      body: {
        name: v.name,
        location: v.location,
        date: v.date,
        time: v.time,
        sport: v.sport,
        notes: payload.notes,
        hasFee: v.fee > 0,
        feeAmount: v.fee,
        addToRevenue: v.addToRevenue === 'yes',
        countsAsSession: v.countsAsSession === 'yes',
      },
    });
    return { message: 'تمت إضافة المباراة', result: { matchId: String(body.data._id) } };
  },
  async match_players(payload, v, ctx) {
    await callController(addPlayers, ctx, { params: { id: payload.matchId }, body: { playerIds: payload.playerIds } });
    return { message: `تمت إضافة ${payload.playerIds.length} لاعب`, result: { matchId: payload.matchId } };
  },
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
  planFreezeCard,
  planMatch,
  planMatchPlayers,
  addMonths,
  resolveValues,
  applyOverrides,
  actionJson,
  isActionTool,
  runActionTool,
  executeAction,
};
