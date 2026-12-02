const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const {
  planPayment, planAttendance, applyOverrides, actionJson, ACTION_TOOL_DEFINITIONS, runActionTool,
} = require('../src/utils/assistant/actions');
const AiPendingAction = require('../src/models/aiPendingAction.model');
const Academy = require('../src/models/academy.model');
const AcademySubscription = require('../src/models/academySubscription.model');
const Subscription = require('../src/models/subscription.model');
const Player = require('../src/models/player.model');
const Counter = require('../src/models/counter.model');
const Activity = require('../src/models/activity.model');
const { confirmAction, cancelAction } = require('../src/controllers/assistant.controller');

const oid = () => new mongoose.Types.ObjectId();
const player = { _id: oid(), fullName: 'أحمد علي', playerCode: 'Y-0012' };
const sub = (amount, paidAmount, start, end = '2027-01-01') =>
  ({ _id: oid(), amount, paidAmount, startDate: new Date(start), endDate: new Date(end) });

// ─── التخطيط ────────────────────────────────────────────────────────────────

test('payment card: oldest debt first, default = full remaining', () => {
  const newer = sub(500, 100, '2026-11-01');
  const older = sub(500, 300, '2026-10-01');
  const p = planPayment({ player, subscriptions: [newer, older, sub(400, undefined, '2026-01-01')] });
  assert.equal(p.payload.subscriptionId, String(older._id));
  assert.equal(p.fields[0].value, 200);
  assert.equal(p.warnings.length, 1);
});

test('payment card: refuses no debt, too much, zero', () => {
  assert.ok(planPayment({ player, subscriptions: [sub(500, 500, '2026-10-01')] }).error);
  assert.ok(planPayment({ player, subscriptions: [sub(500, 300, '2026-10-01')], amount: 201 }).error);
  assert.ok(planPayment({ player, subscriptions: [sub(500, 300, '2026-10-01')], amount: 0 }).error);
});

test('attendance card: active needs nothing, expired must choose, frozen unfreezes', () => {
  const now = new Date('2026-12-02T12:00:00Z');
  const base = { player, date: '2026-12-02', now };
  assert.equal(planAttendance({ ...base, latestSub: sub(1, 1, '2026-11-01') }).fields.length, 0);
  const expired = planAttendance({ ...base, latestSub: sub(1, 1, '2026-10-01', '2026-11-01') });
  assert.equal(expired.fields[0].value, null);
  assert.ok(applyOverrides(expired.fields, {}).error);
  assert.deepEqual(applyOverrides(expired.fields, { mode: 'free' }).values, { mode: 'free' });
  const none = planAttendance({ ...base, latestSub: null });
  assert.ok(!none.fields[0].options.some((o) => o.value === 'makeup'));
  const frozen = planAttendance({
    ...base,
    latestSub: { ...sub(1, 1, '2026-11-01'), freezes: [{ startDate: new Date('2026-11-30'), endDate: new Date('2026-12-10'), days: 10 }] },
  });
  assert.equal(frozen.payload.unfreeze, true);
  assert.ok(planAttendance({ ...base, latestSub: null, alreadyPresent: true }).error);
});

test('overrides: only card fields, within limits', () => {
  const { fields } = planPayment({ player, subscriptions: [sub(500, 300, '2026-10-01')] });
  assert.deepEqual(applyOverrides(fields, { amount: 50, playerId: 'x' }).values, { amount: 50, method: 'cash' });
  assert.ok(applyOverrides(fields, { amount: 201 }).error);
  assert.ok(applyOverrides(fields, { amount: -5 }).error);
  assert.ok(applyOverrides(fields, { amount: 'abc' }).error);
  assert.ok(applyOverrides(fields, { method: 'bitcoin' }).error);
});

test('card expires on read; tools say they do not execute; no delete tool', () => {
  assert.equal(actionJson({ _id: 1, status: 'pending', expiresAt: new Date(0) }).status, 'expired');
  for (const t of ACTION_TOOL_DEFINITIONS) {
    assert.match(t.function.name, /^propose_/);
    assert.match(t.function.description, /NOT execute/);
  }
});

// ─── التأكيد (موديلات وهمية في الذاكرة) ─────────────────────────────────────

const academyId = oid();
const user = { _id: oid(), role: 'academy_admin', academyId, name: 'المدير' };
let card; let subscription; let activities; let active;

const match = (f) => String(f._id) === String(card._id) && String(f.userId ?? card.userId) === String(card.userId)
  && String(f.academyId ?? card.academyId) === String(card.academyId)
  && (!f.status || f.status === card.status)
  && (!f.expiresAt || card.expiresAt > f.expiresAt.$gt);
const lean = (v) => ({ lean: async () => v });

beforeEach(() => {
  active = true;
  activities = [];
  subscription = new Subscription({
    academyId, playerId: player._id, type: 'RENEWAL', amount: 500, paidAmount: 300, payments: [{ amount: 300 }],
    startDate: new Date('2026-10-01'), endDate: new Date('2027-01-01'),
  });
  subscription.save = async () => subscription;
  const plan = planPayment({ player, subscriptions: [subscription] });
  card = { _id: oid(), userId: user._id, academyId, status: 'pending', expiresAt: new Date(Date.now() + 60000), ...plan };
  AiPendingAction.findOne = (f) => lean(match(f) ? { ...card } : null);
  AiPendingAction.findOneAndUpdate = (f, u) => lean(match(f) ? { ...Object.assign(card, u.$set) } : null);
  AiPendingAction.findByIdAndUpdate = (id, u) => lean({ ...Object.assign(card, u.$set) });
  Academy.findById = () => ({ select: () => lean({ name: 'x' }) });
  AcademySubscription.findOne = async () => ({ isAiAssistantActive: () => active });
  Subscription.findById = async () => subscription;
  Player.findById = () => ({ select: async () => player });
  Counter.next = async () => 7;
  Activity.create = async (a) => { activities.push(a); };
});

const call = async (handler, { as = user, values } = {}) => {
  let out;
  const res = { status(c) { this.code = c; return this; }, json(b) { out = { body: b }; return this; } };
  await handler({ user: as, params: { actionId: String(card._id) }, body: { values } }, res, (err) => { out = { err }; });
  return out;
};

test('confirm executes through the real payment controller, once', async () => {
  const [a, b] = await Promise.all([
    call(confirmAction, { values: { amount: 150 } }), call(confirmAction, { values: { amount: 150 } }),
  ]);
  const ok = [a, b].filter((x) => x.body);
  assert.equal(ok.length, 1);
  assert.equal([a, b].find((x) => x.err).err.statusCode, 409);
  assert.equal(ok[0].body.data.action.status, 'confirmed');
  assert.equal(ok[0].body.data.action.fields[0].value, 150);
  assert.equal(subscription.paidAmount, 450);
  assert.equal(subscription.payments.length, 2);
  assert.equal(activities[0].userName, 'المدير (بواسطة المساعد)');
});

test('confirm refused: expired, cancelled, other user, other academy, feature off', async () => {
  assert.equal((await call(confirmAction, { as: { ...user, _id: oid() } })).err.statusCode, 404);
  assert.equal((await call(confirmAction, { as: { ...user, academyId: oid() } })).err.statusCode, 404);
  card.expiresAt = new Date(Date.now() - 1);
  assert.equal((await call(confirmAction)).err.statusCode, 409);
  card.expiresAt = new Date(Date.now() + 60000);
  active = false;
  assert.equal((await call(confirmAction)).err.statusCode, 403);
  active = true;
  assert.equal((await call(cancelAction)).body.data.action.status, 'cancelled');
  assert.equal((await call(confirmAction)).err.statusCode, 409);
  assert.equal(subscription.paidAmount, 300);
});

test('invalid edit keeps the card pending; debt paid meanwhile ⇒ failed, nothing written', async () => {
  assert.equal((await call(confirmAction, { values: { amount: 999 } })).err.statusCode, 400);
  assert.equal(card.status, 'pending');
  subscription.paidAmount = 500;
  const r = await call(confirmAction);
  assert.equal(r.body.data.action.status, 'failed');
  assert.equal(r.body.data.action.message, 'هذا الاشتراك مدفوع بالكامل');
  assert.equal(subscription.payments.length, 1);
});

test('propose tool only saves a card, scoped to the academy', async () => {
  let filter; let created;
  Player.findOne = (f) => { filter = f; return { select: () => lean(player) }; };
  Subscription.find = () => ({ select: () => lean([subscription]) });
  AiPendingAction.create = async (d) => { created = { _id: oid(), ...d }; return created; };
  const ctx = { academyId, user, actions: [] };
  const out = JSON.parse(await runActionTool('propose_payment', JSON.stringify({ playerId: String(player._id), amount: 100 }), ctx));
  assert.equal(out.status, 'card_shown_not_executed');
  assert.equal(filter.academyId, academyId);
  assert.equal(ctx.actions.length, 1);
  assert.ok(created.expiresAt > new Date());
  assert.equal(subscription.payments.length, 1);
});

// ─── الاشتراك الجديد والتجديد ───────────────────────────────────────────────
const {
  planSubscription, addMonths, resolveValues,
} = require('../src/utils/assistant/actions');
const planSub = (o = {}) => planSubscription({
  player, subscriptions: [], group: null, today: '2026-12-02', now: new Date('2026-12-02T10:00:00Z'), ...o,
});
const valueOf = (p, k) => p.fields.find((f) => f.key === k).value;

test('subscription card: price = said > group > last base price > empty', () => {
  const last = { ...sub(400, 400, '2026-10-01', '2026-11-01'), baseAmount: 500, created_at: new Date('2026-10-01') };
  const group = { name: 'أ', customPriceEnabled: true, customPrice: 450 };
  assert.equal(valueOf(planSub({ subscriptions: [last], group, args: { price: 600 } }), 'price'), 600);
  assert.equal(valueOf(planSub({ subscriptions: [last], group }), 'price'), 450);
  assert.equal(valueOf(planSub({ subscriptions: [last] }), 'price'), 500);
  const fresh = planSub();
  assert.equal(valueOf(fresh, 'price'), null);
  assert.equal(fresh.payload.type, 'NEW_SUBSCRIPTION');
  assert.ok(resolveValues(fresh, {}).error);
  assert.equal(planSub({ subscriptions: [last] }).payload.type, 'RENEWAL');
});

test('subscription card: month ends, warnings for active / debt / duplicate today', () => {
  assert.equal(addMonths('2027-01-31', 1), '2027-02-28');
  assert.equal(addMonths('2026-12-02', 1), '2027-01-02');
  assert.equal(valueOf(planSub({ args: { months: 3 } }), 'endDate'), '2027-03-02');
  const cur = { ...sub(500, 300, '2026-12-01', '2027-01-01'), created_at: new Date('2026-12-02T08:00:00Z') };
  assert.equal(planSub({ subscriptions: [cur] }).warnings.length, 3);
});

test('subscription cross rules: discount, paid, dates; empty paid = full', () => {
  const p = planSub({ args: { price: 500, discount: 50 } });
  assert.equal(resolveValues(p, {}).values.paid, null);
  assert.equal(resolveValues(p, { paid: 0 }).values.paid, 0);
  assert.ok(resolveValues(p, { discount: 501 }).error);
  assert.ok(resolveValues(p, { paid: 451 }).error);
  assert.ok(resolveValues(p, { endDate: '2026-12-02' }).error);
  assert.ok(resolveValues(p, { endDate: '2027-02-30' }).error);
});

test('confirming a subscription uses the real controller (discount + partial payment)', async () => {
  Object.assign(card, planSub({ args: { price: 500, discount: 50, discountReason: 'إخوة' } }));
  Player.findById = async () => ({ ...player, academyId });
  Subscription.countDocuments = async () => 0;
  const realCreate = Subscription.create;
  let doc;
  Subscription.create = async (d) => { doc = new Subscription(d); await doc.validate(); return doc; };
  const r = await call(confirmAction, { values: { paid: 200 } });
  Subscription.create = realCreate;
  assert.equal(r.body.data.action.status, 'confirmed', r.body.message);
  assert.deepEqual([doc.amount, doc.baseAmount, doc.discount.amount, doc.discount.reason, doc.paidAmount], [450, 500, 50, 'إخوة', 200]);
  assert.equal(r.body.data.action.result.paymentId, String(doc.payments[0]._id));
  assert.equal(activities[0].actionType, 'ADD_SUBSCRIPTION');
});
