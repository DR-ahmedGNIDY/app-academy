const test = require('node:test');
const assert = require('node:assert');

const { normalizeAdvance, planDeductions, advanceState, nextMonth, installmentOf } = require('../src/utils/salaryAdvances');
const { summarize } = require('../src/utils/profitLoss');

const adv = (id, amount, { installments = 1, startMonth = '2026-12', date = '2026-12-05' } = {}) =>
  ({ _id: id, amount, installments, startMonth, date });

test('normalize: defaults to one installment starting the advance month', () => {
  const r = normalizeAdvance({ amount: 1000, date: '2026-12-05' });
  assert.deepStrictEqual(r.value, { amount: 1000, date: '2026-12-05', installments: 1, startMonth: '2026-12', note: '' });
});

test('normalize: month already paid ⇒ deduction starts next month', () => {
  const r = normalizeAdvance({ amount: 500, date: '2026-12-28' }, { paidMonths: ['2026-12'] });
  assert.strictEqual(r.value.startMonth, '2027-01');
  assert.ok(normalizeAdvance({ amount: 500, date: '2026-12-28', startMonth: '2026-12' }, { paidMonths: ['2026-12'] }).error);
});

test('normalize: validation', () => {
  assert.ok(normalizeAdvance({ amount: 0, date: '2026-12-05' }).error);
  assert.ok(normalizeAdvance({ amount: 100, date: '05/12/2026' }).error);
  assert.ok(normalizeAdvance({ amount: 100, date: '2026-12-05', installments: 13 }).error);
  assert.ok(normalizeAdvance({ amount: 100, date: '2026-12-05', installments: 1.5 }).error);
});

test('nextMonth rolls the year', () => {
  assert.strictEqual(nextMonth('2026-12'), '2027-01');
  assert.strictEqual(nextMonth('2026-03'), '2026-04');
});

test('one-month advance is deducted fully', () => {
  const r = planDeductions({ advances: [adv('a', 1000)], month: '2026-12', available: 5000 });
  assert.deepStrictEqual(r, { deductions: [{ advanceId: 'a', amount: 1000 }], total: 1000 });
});

test('installments: 1000 over 3 months, last one takes the cents', () => {
  const a = adv('a', 1000, { installments: 3 });
  assert.strictEqual(installmentOf(a), 333.33);
  const m1 = planDeductions({ advances: [a], month: '2026-12', available: 5000 });
  assert.strictEqual(m1.total, 333.33);
  const m3 = planDeductions({ advances: [a], deductedElsewhere: { a: 666.66 }, month: '2027-02', available: 5000 });
  assert.strictEqual(m3.total, 333.34);
  const done = planDeductions({ advances: [a], deductedElsewhere: { a: 1000 }, month: '2027-03', available: 5000 });
  assert.strictEqual(done.total, 0);
});

test('salary not enough ⇒ deduct what is available, rest carries over', () => {
  const r = planDeductions({ advances: [adv('a', 3000)], month: '2026-12', available: 2000 });
  assert.strictEqual(r.total, 2000);
  const next = planDeductions({ advances: [adv('a', 3000)], deductedElsewhere: { a: 2000 }, month: '2027-01', available: 2000 });
  assert.strictEqual(next.total, 1000);
});

test('future start month is not deducted yet; oldest advance first', () => {
  const r = planDeductions({
    advances: [adv('new', 500, { date: '2026-12-20' }), adv('old', 400, { date: '2026-12-01' }), adv('later', 300, { startMonth: '2027-01' })],
    month: '2026-12',
    available: 600,
  });
  assert.deepStrictEqual(r.deductions, [{ advanceId: 'old', amount: 400 }, { advanceId: 'new', amount: 200 }]);
});

test('advance state: open / partial / settled', () => {
  assert.strictEqual(advanceState(adv('a', 900)).status, 'open');
  const partial = advanceState(adv('a', 900, { installments: 3 }), { paid: 300, pending: 300 });
  assert.deepStrictEqual(partial, { deductedPaid: 300, scheduled: 300, remaining: 300, installment: 300, status: 'partial' });
  assert.strictEqual(advanceState(adv('a', 900), { paid: 900 }).status, 'settled');
});

test('P&L: advances are a cost on the day given, legacy summary unchanged', () => {
  const legacy = summarize({ subscriptions: 10000, payrollPaid: 3000 });
  assert.strictEqual(legacy.costsTotal, 3000);
  assert.strictEqual(legacy.payroll.advances, 0);

  const withAdvance = summarize({ subscriptions: 10000, payrollPaid: 2000, advancesGiven: 1000 });
  assert.strictEqual(withAdvance.costsTotal, 3000); // راتب 3000 = سلفة 1000 + صافي 2000
  assert.strictEqual(withAdvance.netProfit, 7000);
  assert.deepStrictEqual(withAdvance.payroll, { paid: 2000, advances: 1000 });
});
