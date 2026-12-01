const test = require('node:test');
const assert = require('node:assert');
const mongoose = require('mongoose');

const { resolveDiscount, discountOf, baseAmountOf, suggestAmount } = require('../src/utils/subscriptionDiscount');
const { buildReceipt } = require('../src/utils/subscriptionPayments');
const Group = require('../src/models/group.model');
const Staff = require('../src/models/staff.model');
const { applyCoachAndPrice, sortCoachOptions } = require('../src/controllers/group.controller');

// ─── الخصم ───────────────────────────────────────────────────────────────────

test('no discount sent ⇒ no discount (old app versions)', () => {
  assert.deepStrictEqual(resolveDiscount(500, undefined), { discount: null });
  assert.deepStrictEqual(resolveDiscount(500, ''), { discount: null });
  assert.deepStrictEqual(resolveDiscount(500, 0), { discount: null });
});

test('discount: amount stays final, base = amount + discount', () => {
  const r = resolveDiscount(400, 100, '  أخوين  ');
  assert.deepStrictEqual(r, { discount: { amount: 100, reason: 'أخوين' }, baseAmount: 500 });
});

test('full discount (scholarship): final 0', () => {
  const r = resolveDiscount(0, 500);
  assert.strictEqual(r.baseAmount, 500);
  assert.strictEqual(r.discount.amount, 500);
});

test('discount validation', () => {
  assert.ok(resolveDiscount(500, -5).error);
  assert.ok(resolveDiscount(500, 'abc').error);
  assert.ok(resolveDiscount(500, 10, 'x'.repeat(101)).error);
});

test('legacy subscription: discountOf 0, baseAmountOf = amount', () => {
  assert.strictEqual(discountOf({ amount: 300 }), 0);
  assert.strictEqual(baseAmountOf({ amount: 300 }), 300);
  assert.strictEqual(baseAmountOf({ amount: 250, baseAmount: 300 }), 300);
});

test('receipt carries base price and discount (legacy ⇒ 0)', () => {
  const payment = { _id: 'p1', amount: 400, date: new Date('2026-11-01') };
  const withDiscount = buildReceipt({
    subscription: { _id: 's1', type: 'RENEWAL', amount: 400, baseAmount: 500, discount: { amount: 100, reason: 'أخوين' }, payments: [payment] },
    payment,
  });
  assert.strictEqual(withDiscount.subscription.baseAmount, 500);
  assert.strictEqual(withDiscount.subscription.discountAmount, 100);
  assert.strictEqual(withDiscount.subscription.discountReason, 'أخوين');
  assert.strictEqual(withDiscount.subscription.remainingAfter, 0);

  const legacy = buildReceipt({ subscription: { _id: 's2', type: 'RENEWAL', amount: 300, payments: [payment] }, payment });
  assert.strictEqual(legacy.subscription.discountAmount, 0);
  assert.strictEqual(legacy.subscription.baseAmount, 300);
});

// ─── السعر المقترح ───────────────────────────────────────────────────────────

test('suggested amount: group price first', () => {
  const r = suggestAmount({
    group: { name: 'تحت 12', customPriceEnabled: true, customPrice: 450 },
    lastSubscription: { amount: 300 },
  });
  assert.deepStrictEqual(r, { suggestedAmount: 450, source: 'group', groupName: 'تحت 12' });
});

test('suggested amount: last base price when the group has no custom price', () => {
  const r = suggestAmount({
    group: { name: 'أ', customPriceEnabled: false, customPrice: 450 },
    lastSubscription: { amount: 400, baseAmount: 500 },
  });
  assert.strictEqual(r.suggestedAmount, 500);
  assert.strictEqual(r.source, 'last');
});

test('suggested amount: nothing for a new player without group price', () => {
  assert.deepStrictEqual(suggestAmount({ group: null, lastSubscription: null }),
    { suggestedAmount: null, source: null, groupName: null });
});

// ─── مدرب وسعر المجموعة ──────────────────────────────────────────────────────

const academyId = new mongoose.Types.ObjectId();
const otherAcademy = new mongoose.Types.ObjectId();
const coachId = new mongoose.Types.ObjectId();
const strangerId = new mongoose.Types.ObjectId();

const realFindById = Staff.findById;
Staff.findById = (id) => ({
  select: async () => {
    if (String(id) === String(coachId)) return { _id: coachId, academyId, isActive: true };
    if (String(id) === String(strangerId)) return { _id: strangerId, academyId: otherAcademy, isActive: true };
    return null;
  },
});
test.after(() => { Staff.findById = realFindById; });

const reqOf = (role, body) => ({ user: { role, academyId }, body });
const newGroup = () => new Group({ academyId, name: 'مجموعة' });

test('coach from the same academy is set; other academy is refused', async () => {
  const g = newGroup();
  assert.strictEqual(await applyCoachAndPrice(reqOf('admin', { coachId: String(coachId) }), g), null);
  assert.strictEqual(String(g.coachId), String(coachId));

  const err = await applyCoachAndPrice(reqOf('admin', { coachId: String(strangerId) }), newGroup());
  assert.strictEqual(err.statusCode, 400);
});

test('coach can be cleared', async () => {
  const g = newGroup();
  g.coachId = coachId;
  assert.strictEqual(await applyCoachAndPrice(reqOf('academy_admin', { coachId: null }), g), null);
  assert.strictEqual(g.coachId, null);
});

test('group price: academy_admin only, required when enabled', async () => {
  const forbidden = await applyCoachAndPrice(reqOf('admin', { customPriceEnabled: true, customPrice: 300 }), newGroup());
  assert.strictEqual(forbidden.statusCode, 403);

  const missing = await applyCoachAndPrice(reqOf('academy_admin', { customPriceEnabled: true }), newGroup());
  assert.strictEqual(missing.statusCode, 400);

  const g = newGroup();
  assert.strictEqual(await applyCoachAndPrice(reqOf('academy_admin', { customPriceEnabled: true, customPrice: '350' }), g), null);
  assert.strictEqual(g.customPriceEnabled, true);
  assert.strictEqual(g.customPrice, 350);
});

test('group JSON: populated coach ⇒ coachId string + coachName; legacy ⇒ nulls', () => {
  const g = newGroup();
  const legacy = JSON.parse(JSON.stringify(g));
  assert.strictEqual(legacy.coachId, null);
  assert.strictEqual(legacy.coachName, null);
  assert.strictEqual(legacy.customPriceEnabled, false);
  assert.strictEqual(legacy.customPrice, null);

  const staff = new Staff({ academyId, fullName: 'كابتن محمد', position: 'مدرب' });
  g.coachId = staff;
  const json = JSON.parse(JSON.stringify(g));
  assert.strictEqual(json.coachId, staff._id.toString());
  assert.strictEqual(json.coachName, 'كابتن محمد');
});

test('coach options: coaches first, order kept', () => {
  const list = sortCoachOptions([
    { fullName: 'أحمد', position: 'محاسب' },
    { fullName: 'باسم', position: 'مدرب سلة' },
    { fullName: 'تامر', position: 'إداري' },
    { fullName: 'ثروت', position: 'Coach' },
  ]);
  assert.deepStrictEqual(list.map((s) => s.fullName), ['باسم', 'ثروت', 'أحمد', 'تامر']);
});
