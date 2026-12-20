const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const {
  getUserBranchAccess,
  canAccessBranch,
  resolveRequestBranches,
  branchFilter,
} = require('../src/utils/branchScope');

const A = new mongoose.Types.ObjectId().toString();
const B = new mongoose.Types.ObjectId().toString();
const C = new mongoose.Types.ObjectId().toString();

const owner = { role: 'academy_admin' };
const superAdmin = { role: 'super_admin' };
const staffAll = { role: 'admin', branchAccess: 'all', branchIds: [] };
const staffLegacy = { role: 'admin' }; // حساب قديم من غير الحقول
const staffAB = { role: 'admin', branchAccess: 'selected', branchIds: [A, new mongoose.Types.ObjectId(B)] };
const staffNone = { role: 'admin', branchAccess: 'selected', branchIds: [] };

const req = (user, query = {}, body = {}) => ({ user, query, body });

test('المدير والسوبر أدمن وموظف كل الفروع والحساب القديم: كل الفروع', () => {
  for (const u of [owner, superAdmin, staffAll, staffLegacy]) {
    assert.deepEqual(getUserBranchAccess(u), { all: true, branchIds: [] });
  }
});

test('موظف مقصور: فروعه بس كنصوص ومن غير تكرار', () => {
  const dup = { ...staffAB, branchIds: [A, A, B] };
  assert.deepEqual(getUserBranchAccess(dup), { all: false, branchIds: [A, B] });
  assert.deepEqual(getUserBranchAccess(staffAB), { all: false, branchIds: [A, B] });
});

test('مدير أكاديمية عنده branchAccess=selected بالغلط: برضه كل الفروع', () => {
  const odd = { role: 'academy_admin', branchAccess: 'selected', branchIds: [A] };
  assert.equal(getUserBranchAccess(odd).all, true);
});

test('canAccessBranch', () => {
  assert.equal(canAccessBranch(owner, C), true);
  assert.equal(canAccessBranch(staffAB, A), true);
  assert.equal(canAccessBranch(staffAB, new mongoose.Types.ObjectId(B)), true);
  assert.equal(canAccessBranch(staffAB, C), false);
  assert.equal(canAccessBranch(staffAB, null), false);
  assert.equal(canAccessBranch(null, A), false);
});

test('resolveRequestBranches: من غير فرع مختار', () => {
  assert.deepEqual(resolveRequestBranches(req(owner)), { branchIds: null, requested: null });
  assert.deepEqual(resolveRequestBranches(req(staffAll)), { branchIds: null, requested: null });
  assert.deepEqual(resolveRequestBranches(req(staffAB)), { branchIds: [A, B], requested: null });
  // "all" و "" نفس معنى من غير فرع
  assert.deepEqual(resolveRequestBranches(req(staffAB, { branchId: 'all' })).branchIds, [A, B]);
  assert.deepEqual(resolveRequestBranches(req(owner, { branchId: '' })).branchIds, null);
});

test('resolveRequestBranches: فرع مختار', () => {
  assert.deepEqual(resolveRequestBranches(req(owner, { branchId: C })), { branchIds: [C], requested: C });
  assert.deepEqual(resolveRequestBranches(req(staffAB, { branchId: B })), { branchIds: [B], requested: B });
  assert.deepEqual(
    resolveRequestBranches(req(staffAB, {}, { branchId: A }), { source: 'body' }),
    { branchIds: [A], requested: A }
  );
});

test('resolveRequestBranches: الرفض', () => {
  assert.throws(() => resolveRequestBranches(req(staffAB, { branchId: C })), (e) => e.statusCode === 403);
  assert.throws(() => resolveRequestBranches(req(owner, { branchId: 'xyz' })), (e) => e.statusCode === 400);
  assert.throws(() => resolveRequestBranches(req(staffNone)), (e) => e.statusCode === 403);
  // فرع في الـ body مش بيتقري لو المصدر query
  assert.deepEqual(resolveRequestBranches(req(staffAB, {}, { branchId: C })).branchIds, [A, B]);
});

test('branchFilter', () => {
  assert.deepEqual(branchFilter(null), {});
  const one = branchFilter([A]);
  assert.ok(one.branchId instanceof mongoose.Types.ObjectId);
  assert.equal(String(one.branchId), A);
  const two = branchFilter([A, B], 'player.branchId');
  assert.deepEqual(two['player.branchId'].$in.map(String), [A, B]);
});
