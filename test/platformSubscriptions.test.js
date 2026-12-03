const test = require('node:test');
const assert = require('node:assert');
const mongoose = require('mongoose');

const Academy = require('../src/models/academy.model');
const AcademySubscription = require('../src/models/academySubscription.model');
const Record = require('../src/models/platformSubscriptionRecord.model');
const Activity = require('../src/models/activity.model');
const ctrl = require('../src/controllers/platformSubscription.controller');
const { restrictTo } = require('../src/middleware/auth.middleware');
const {
  classifySubscription, activationStart, parsePayment, revenueRange, buildRevenue, recordsFromHistory,
} = require('../src/utils/platformSubscriptions');

const NOW = new Date('2026-12-03T10:00:00Z');
const past = new Date('2026-11-01T00:00:00Z');
const future = new Date('2027-03-01T00:00:00Z');
const cat = (sub) => classifySubscription(sub, NOW);

test('classification follows the super admin definitions', () => {
  assert.deepStrictEqual(cat(null), { category: 'trial', trialEnded: true });
  assert.deepStrictEqual(cat({ status: 'trial', plan: 'trial', endDate: future }), { category: 'trial', trialEnded: false });
  // التجربة المنتهية تبقى "تجريبي" لا "منتهي"
  assert.deepStrictEqual(cat({ status: 'trial', plan: 'trial', endDate: past }), { category: 'trial', trialEnded: true });
  // أثر العيب القديم: active بخطة trial
  assert.strictEqual(cat({ status: 'active', plan: 'trial', endDate: future }).category, 'trial');
  assert.strictEqual(cat({ status: 'active', plan: 'month', endDate: future }).category, 'active');
  assert.strictEqual(cat({ status: 'active', plan: 'year', endDate: past }).category, 'expired');
  assert.strictEqual(cat({ status: 'expired', plan: 'month', endDate: future }).category, 'expired');
  assert.strictEqual(cat({ status: 'suspended', plan: 'month', endDate: future }).category, 'suspended');
  assert.strictEqual(cat({ status: 'active', plan: 'legacy', endDate: future }).category, 'legacy');
});

test('early renewal starts after the running paid subscription only', () => {
  const paid = { status: 'active', plan: 'month', endDate: future };
  assert.strictEqual(+activationStart(paid, 'currentEnd', NOW), +future);
  assert.strictEqual(+activationStart(paid, undefined, NOW), +NOW);
  for (const sub of [
    { status: 'trial', plan: 'trial', endDate: future },
    { status: 'active', plan: 'legacy', endDate: future },
    { status: 'active', plan: 'month', endDate: past },
    null,
  ]) assert.strictEqual(+activationStart(sub, 'currentEnd', NOW), +NOW);
});

test('payment parsing', () => {
  const today = '2026-12-03';
  assert.deepStrictEqual(parsePayment({}, { today }), { amount: null, paid: false, paidOn: null });
  assert.deepStrictEqual(parsePayment({ amount: 400, paid: false, paidOn: today }, { today }), { amount: 400, paid: false, paidOn: null });
  assert.deepStrictEqual(parsePayment({ amount: '400', paid: 'true' }, { today }), { amount: 400, paid: true, paidOn: today });
  assert.ok(parsePayment({ paid: true }, { today }).error);
  assert.ok(parsePayment({ paid: true, amount: 0 }, { today }).error);
  assert.ok(parsePayment({ amount: 'abc' }, { today }).error);
  assert.ok(parsePayment({ amount: -5 }, { today }).error);
  assert.ok(parsePayment({ paid: true, amount: 5, paidOn: '2026-12-04' }, { today }).error);
  assert.ok(parsePayment({ paid: true, amount: 5, paidOn: '2026-02-31' }, { today }).error);
  assert.ok(parsePayment({ paid: true, amount: 5, paidOn: '2026-13-01' }, { today }).error);
  // تعليم سطر موجود كمدفوع يستخدم مبلغه
  assert.deepStrictEqual(parsePayment({ paid: true }, { today, current: { amount: 300 } }), { amount: 300, paid: true, paidOn: today });
});

const rec = (over) => ({
  academyId: 'a1', academyName: 'النجوم', packageSize: 300, currency: 'EGP', amount: 400,
  paid: true, paidOn: '2026-12-01', date: '2026-12-01', voided: false, ...over,
});

test('revenue counts only paid, non-voided rows by payment date, per currency', () => {
  const [egp, usd] = buildRevenue([
    rec(),
    rec({ academyId: 'a2', academyName: 'القمة', amount: 250, packageSize: 100, paidOn: '2026-12-31' }),
    rec({ paid: false, paidOn: null, amount: 1000 }),
    rec({ paid: false, paidOn: null, amount: null }),
    rec({ voided: true, amount: 9999 }),
    rec({ paidOn: '2026-11-30', amount: 100 }),
    rec({ paidOn: '2027-01-01', amount: 7777 }),
    rec({ currency: 'USD', amount: 15 }),
  ], revenueRange('2026-12-01', '2026-12-31'));
  assert.strictEqual(egp.collected, 650);
  assert.strictEqual(egp.paidCount, 2);
  assert.strictEqual(egp.previous, 100);
  assert.strictEqual(egp.changePct, 550);
  assert.deepStrictEqual([egp.unpaidAmount, egp.unpaidCount, egp.unpaidWithoutAmount], [1000, 2, 1]);
  assert.strictEqual(egp.months.length, 12);
  assert.deepStrictEqual(egp.months.slice(-2), [{ month: '2026-11', amount: 100 }, { month: '2026-12', amount: 650 }]);
  assert.deepStrictEqual(egp.byPackage.map((p) => [p.label, p.amount]), [['باقة 300 لاعب', 400], ['باقة 100 لاعب', 250]]);
  assert.strictEqual(egp.topAcademies[0].label, 'النجوم');
  assert.strictEqual(usd.collected, 15);
});

test('default revenue period is the current Cairo month', () => {
  const r = revenueRange(undefined, undefined, '2026-12-03');
  assert.deepStrictEqual([r.fromStr, r.toStr], ['2026-12-01', '2026-12-31']);
});

test('old history becomes unpaid rows; later edits update the same row', () => {
  const d = (s) => new Date(`${s}T22:30:00Z`);
  const rows = recordsFromHistory({
    academyId: 'a1',
    history: [
      { action: 'CREATED_TRIAL', plan: 'trial', maxPlayers: 25, startDate: d('2026-01-01'), endDate: d('2026-01-31'), changedAt: d('2026-01-01') },
      { action: 'ACTIVATED', plan: 'month', maxPlayers: 100, startDate: d('2026-01-31'), endDate: d('2026-02-28'), changedAt: d('2026-01-31') },
      { action: 'UPDATED', plan: 'month', maxPlayers: 300, startDate: d('2026-01-31'), endDate: d('2026-04-30'), changedAt: d('2026-02-02') },
      { action: 'PORTAL_ENABLED', plan: 'month', maxPlayers: 300, startDate: d('2026-01-31'), endDate: d('2026-04-30'), changedAt: d('2026-02-03') },
      { action: 'ACTIVATED', plan: 'year', maxPlayers: 400, startDate: d('2026-05-01'), endDate: d('2027-05-01'), changedAt: d('2026-05-01') },
    ],
  }, { name: 'النجوم', currency: 'SAR' });
  assert.strictEqual(rows.length, 2);
  assert.deepStrictEqual([rows[0].kind, rows[0].maxPlayers, rows[0].packageSize, rows[0].durationMonths], ['new', 300, 300, 3]);
  assert.strictEqual(rows[0].date, '2026-02-01'); // 22:30 UTC = اليوم التالي في القاهرة
  assert.deepStrictEqual([rows[1].kind, rows[1].packageSize, rows[1].durationMonths, rows[1].currency], ['renewal', null, 12, 'USD']);
  assert.ok(rows.every((r) => !r.paid && r.amount === null));
});

// ─── المتحكمات بنماذج وهمية ─────────────────────────────────────────────────
const academyId = new mongoose.Types.ObjectId();
const user = { _id: new mongoose.Types.ObjectId(), name: 'Owner', role: 'super_admin' };

async function run(t, handler, { sub, body = {}, params = { academyId: String(academyId) }, query = {}, onCreate, records = [] }) {
  const created = [];
  const updates = [];
  t.mock.method(Academy, 'findById', () => ({ select: async () => ({ _id: academyId, name: 'النجوم', currency: 'EGP' }) }));
  t.mock.method(AcademySubscription, 'findOne', async () => sub);
  if (sub) t.mock.method(sub, 'save', async () => { await sub.validate(); return sub; });
  t.mock.method(Activity, 'create', async () => ({}));
  t.mock.method(Record, 'create', async (doc) => {
    if (onCreate) onCreate(doc);
    const r = new Record(doc);
    await r.validate();
    created.push(r);
    return r;
  });
  t.mock.method(Record, 'findOneAndUpdate', async (...a) => { updates.push(a); return {}; });
  t.mock.method(Record, 'findById', async () => records[0] || null);
  t.mock.method(Record, 'find', (filter) => ({ sort: () => ({ lean: async () => records.filter((r) => filter.paid === undefined || r.paid === filter.paid) }) }));
  let out; let error;
  const res = { status() { return this; }, json(b) { out = b; return this; } };
  await handler({ user, body, params, query }, res, (e) => { error = e; });
  return { out, error, created, updates };
}

const trialSub = () => new AcademySubscription({
  academyId, status: 'trial', plan: 'trial', maxPlayers: 25, startDate: new Date(), endDate: new Date(Date.now() + 10 * 864e5),
});
const paidSub = (days = 10) => new AcademySubscription({
  academyId, status: 'active', plan: 'month', maxPlayers: 300, packageSize: 300, durationMonths: 1,
  startDate: new Date(Date.now() - 20 * 864e5), endDate: new Date(Date.now() + days * 864e5),
});

test('activate: 300 package changed to 400 players, paid', async (t) => {
  const sub = trialSub();
  const { out, created } = await run(t, ctrl.activateSubscription, {
    sub, body: { plan: 'month', maxPlayers: 400, packageSize: 300, durationMonths: 1, amount: 450, paid: true, requestId: 'req-12345' },
  });
  assert.strictEqual(out.success, true);
  assert.deepStrictEqual([sub.status, sub.maxPlayers, sub.packageSize], ['active', 400, 300]);
  const [r] = created;
  assert.deepStrictEqual([r.kind, r.packageSize, r.maxPlayers, r.amount, r.paid, r.currency], ['new', 300, 400, 450, true, 'EGP']);
  // نفس وقت مدخل history ⇒ سكربت القديم يتخطاه
  assert.strictEqual(+r.historyAt, +sub.history.at(-1).changedAt);
});

test('activate from an old app: no payment fields ⇒ unpaid row, same behaviour', async (t) => {
  const sub = paidSub();
  const { created } = await run(t, ctrl.activateSubscription, { sub, body: { plan: 'year', maxPlayers: 200, durationMonths: 12 } });
  assert.deepStrictEqual([created[0].paid, created[0].amount, created[0].kind], [false, null, 'renewal']);
  assert.ok(Math.abs(sub.startDate - Date.now()) < 5000);
});

test('renewal from the current end keeps the remaining days', async (t) => {
  const sub = paidSub();
  const oldEnd = new Date(sub.endDate);
  await run(t, ctrl.activateSubscription, { sub, body: { plan: 'month', maxPlayers: 300, durationMonths: 3, startFrom: 'currentEnd' } });
  assert.strictEqual(+sub.startDate, +oldEnd);
  assert.ok(sub.endDate - oldEnd > 85 * 864e5);
  assert.strictEqual(sub.isWritable(), true);
});

test('a repeated request does not activate twice', async (t) => {
  const sub = paidSub();
  const before = +sub.endDate;
  const { out } = await run(t, ctrl.activateSubscription, {
    sub, body: { plan: 'month', maxPlayers: 300, requestId: 'req-12345', startFrom: 'currentEnd' },
    onCreate: () => { throw Object.assign(new Error('dup'), { code: 11000 }); },
  });
  assert.strictEqual(out.success, true);
  assert.strictEqual(+sub.endDate, before);
  assert.strictEqual(sub.history.length, 0);
});

test('paid without an amount is rejected before anything changes', async (t) => {
  const sub = trialSub();
  const { error, created } = await run(t, ctrl.activateSubscription, { sub, body: { plan: 'month', maxPlayers: 100, paid: true } });
  assert.strictEqual(error.statusCode, 400);
  assert.strictEqual(created.length, 0);
  assert.strictEqual(sub.status, 'trial');
});

test('saving the edit dialog on a trial academy keeps it a trial', async (t) => {
  const sub = trialSub();
  const { created } = await run(t, ctrl.updateSubscription, { sub, body: { status: 'active', playerPortalEnabled: true } });
  assert.deepStrictEqual([sub.status, sub.plan, sub.playerPortalEnabled], ['trial', 'trial', true]);
  assert.strictEqual(created.length, 0);
});

test('a suspended trial can be reactivated as a trial', async (t) => {
  const sub = trialSub();
  sub.status = 'suspended';
  await run(t, ctrl.updateSubscription, { sub, body: { status: 'active' } });
  assert.strictEqual(sub.status, 'trial');
});

test('editing the count updates the same log row and never its payment', async (t) => {
  const sub = paidSub();
  const end = +sub.endDate;
  const { updates, created } = await run(t, ctrl.updateSubscription, { sub, body: { maxPlayers: 400, packageSize: 300 } });
  assert.strictEqual(+sub.endDate, end);
  assert.deepStrictEqual([sub.maxPlayers, sub.packageSize, created.length, updates.length], [400, 300, 0, 1]);
  const set = updates[0][1].$set;
  assert.strictEqual(set.maxPlayers, 400);
  assert.ok(!('paid' in set) && !('amount' in set));
});

test('an old app turning a trial into a package through edit adds an unpaid row', async (t) => {
  const sub = trialSub();
  const { created } = await run(t, ctrl.updateSubscription, { sub, body: { plan: 'month', maxPlayers: 100, durationMonths: 1, status: 'active' } });
  assert.strictEqual(sub.status, 'active');
  assert.deepStrictEqual([created.length, created[0].paid], [1, false]);
});

const logRow = (over = {}) => {
  const r = new Record({
    academyId, academyName: 'أكاديمية النجوم', maxPlayers: 100, startDate: past, endDate: future,
    currency: 'EGP', date: '2026-11-01', historyAt: past, ...over,
  });
  r.save = async () => r.validate();
  return r;
};

test('log row: mark paid later, void, and no payment edits while voided', async (t) => {
  const row = logRow();
  const params = { id: String(row._id) };
  const go = (body) => run(t, ctrl.updateRecord, { body, params, records: [row] });
  assert.ok((await go({ paid: true })).error); // بلا مبلغ
  await go({ paid: true, amount: 250, paidOn: '2026-11-05' });
  assert.deepStrictEqual([row.paid, row.amount, row.paidOn], [true, 250, '2026-11-05']);
  await go({ voided: true });
  assert.strictEqual(row.voided, true);
  assert.ok((await go({ amount: 300 })).error);
  await go({ voided: false });
  assert.deepStrictEqual([row.voided, row.paid], [false, true]);
});

test('log list: Arabic-insensitive search and paging', async (t) => {
  const records = [logRow().toObject(), logRow({ academyName: 'القمة', historyAt: NOW }).toObject()];
  const { out } = await run(t, ctrl.listRecords, { query: { search: 'اكاديميه' }, records });
  assert.deepStrictEqual([out.meta.total, out.data[0].academyName], [1, 'أكاديمية النجوم']);
  const paged = await run(t, ctrl.listRecords, { query: { limit: '1', page: '2' }, records });
  assert.deepStrictEqual([paged.out.data.length, paged.out.meta.total, paged.out.meta.hasNext], [1, 2, false]);
});

test('every platform route sits behind super_admin', () => {
  const router = require('../src/routes/platformSubscription.routes');
  const firstRoute = router.stack.findIndex((l) => l.route);
  assert.strictEqual(firstRoute, 2); // protect ثم restrictTo
  let err;
  try { restrictTo('super_admin')({ user: { role: 'academy_admin' } }, {}, (e) => { err = e; }); } catch (e) { err = e; }
  assert.strictEqual(err.statusCode, 403);
});
