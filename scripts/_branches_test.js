/* eslint-disable no-console */
/**
 * اختبار تكاملي — أساس الفروع (المرحلة 1):
 *   1) التسجيل وإنشاء الأكاديمية بيعملوا "الفرع الرئيسي".
 *   2) سكربت التهجير على بيانات قديمة: التجربة ما بتكتبش، --apply بيربط كله، والإعادة ما بتغيّرش.
 *   3) /branches: إضافة/تعديل/إيقاف/رئيسي وقواعدها والنطاق.
 *   4) التعبئة التلقائية لـ branchId (فرع واحد / أكتر من فرع / upsert / insertMany / عام).
 *   5) فروع الموظف في /users و login و /auth/me.
 *
 * قاعدة بيانات معزولة (nosait_branches_test) — الإنتاج ما بيتلمسش، وبتتمسح في الآخر.
 * التشغيل: node scripts/_branches_test.js
 */
const TEST_DB = 'nosait_branches_test';
process.env.MONGO_DB_NAME = TEST_DB;
process.env.PORT = process.env.TEST_PORT || '3997';
process.env.FRONTEND_URL = '';
process.env.NODE_ENV = 'test';

const path = require('path');
const { spawnSync } = require('child_process');
const mongoose = require('mongoose');
const server = require('../src/server');
const Academy = require('../src/models/academy.model');
const AcademySubscription = require('../src/models/academySubscription.model');
const User = require('../src/models/user.model');
const Branch = require('../src/models/branch.model');
const Group = require('../src/models/group.model');
const Player = require('../src/models/player.model');
const Subscription = require('../src/models/subscription.model');
const Attendance = require('../src/models/attendance.model');
const Staff = require('../src/models/staff.model');
const Payroll = require('../src/models/payroll.model');
const StaffAttendance = require('../src/models/staff_attendance.model');
const Expense = require('../src/models/expense.model');
const { generateToken } = require('../src/utils/jwt');
const { clearBranchCache } = require('../src/utils/branchCache');

const BASE = `http://localhost:${process.env.PORT}/api/v1`;
const PASSWORD = 'BranchTest#2026';
const oid = () => new mongoose.Types.ObjectId();
const days = (n) => new Date(Date.now() + n * 86400000);

let pass = 0;
let fail = 0;
const check = (label, cond, detail) => {
  if (cond) { pass++; console.log(`  ✅ ${label}`); }
  else { fail++; console.log(`  ❌ ${label}${detail !== undefined ? ' — ' + JSON.stringify(detail) : ''}`); }
};

async function api(p, { method = 'GET', token, body } = {}) {
  const res = await fetch(BASE + p, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try { json = await res.json(); } catch (_) { /* no body */ }
  return { status: res.status, body: json };
}
const tokenOf = (u) => generateToken(u._id, u.tokenVersion || 0);
const same = (a, b) => String(a) === String(b);

function runMigration(apply) {
  const r = spawnSync(process.execPath, ['scripts/migrate_branches.js', ...(apply ? ['--apply'] : [])], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, MONGO_DB_NAME: TEST_DB },
    encoding: 'utf8',
    timeout: 240000,
  });
  return { code: r.status, out: (r.stdout || '') + (r.stderr || '') };
}

async function waitForDb() {
  for (let i = 0; i < 150; i++) {
    if (mongoose.connection.readyState === 1) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('DB connection timeout');
}

const playerDoc = (academyId, extra = {}) => ({
  academyId, fullName: 'لاعب اختبار', birthDate: new Date('2014-03-15'),
  parentName: 'ولي أمر', parentRelationship: 'أب', parentPhone: '01012345670',
  sport: 'كرة سلة', attendanceDays: ['السبت'], ...extra,
});

(async () => {
  let exitCode = 1;
  try {
    await waitForDb();
    if (mongoose.connection.name !== TEST_DB) {
      throw new Error(`SAFETY ABORT: connected to "${mongoose.connection.name}", expected "${TEST_DB}"`);
    }
    console.log(`DB: ${mongoose.connection.name} (isolated)`);
    await mongoose.connection.db.dropDatabase();
    await Branch.createIndexes();
    const db = mongoose.connection.db;

    const superAdmin = await User.create({ name: 'سوبر', email: 'super@nosait-test.com', password: PASSWORD, role: 'super_admin' });
    const tSuper = tokenOf(superAdmin);

    // ─── 1) إنشاء الأكاديمية ───────────────────────────────────────────────
    console.log('\n[1] academy creation → main branch');
    let r = await api('/register-academy', {
      method: 'POST',
      body: {
        academyName: 'أكاديمية التسجيل', adminName: 'مدير التسجيل', phone: '01011112222',
        email: 'reg.owner@nosait-test.com', city: 'الإسكندرية', sports: JSON.stringify(['كرة سلة']),
        password: PASSWORD,
      },
    });
    check('التسجيل الذاتي → 201', r.status === 201, r.body);
    const regAcademyId = r.body?.data?.academy_id;
    const regBranches = await Branch.find({ academyId: regAcademyId });
    check('التسجيل عمل فرع رئيسي واحد بعنوان المدينة',
      regBranches.length === 1 && regBranches[0].isMain && regBranches[0].name === 'الفرع الرئيسي'
      && regBranches[0].address === 'الإسكندرية' && regBranches[0].phone === '01011112222',
      regBranches.map((b) => b.toJSON()));
    check('رد التسجيل فيه الفرع الرئيسي وكل الفروع',
      r.body?.data?.branch_access === 'all' && r.body?.data?.branches?.length === 1
      && r.body.data.branches[0].is_main === true, r.body?.data);

    r = await api('/academies', { method: 'POST', token: tSuper, body: { name: 'أكاديمية السوبر', phone: '01033334444', address: 'طنطا' } });
    check('إنشاء أكاديمية من السوبر أدمن → 201', r.status === 201, r.body);
    const superBranches = await Branch.find({ academyId: r.body?.data?._id });
    check('… وعمل لها فرع رئيسي بعنوانها', superBranches.length === 1 && superBranches[0].isMain && superBranches[0].address === 'طنطا');

    // ─── 2) التهجير على بيانات قديمة ──────────────────────────────────────
    console.log('\n[2] migration on legacy data');
    // أكاديمية "قديمة": بياناتها مكتوبة مباشرة في القاعدة من غير فروع (زي الإنتاج النهارده).
    const legacy = await Academy.create({ name: 'أكاديمية قديمة', phone: '01055556666', address: 'المنصورة' });
    await AcademySubscription.create({ academyId: legacy._id, status: 'active', plan: 'month', maxPlayers: 200, startDate: days(-10), endDate: days(50) });
    const L = legacy._id;
    const lOwnerId = oid();
    const lStaffUserId = oid();
    const hash = (await User.create({ name: 'tmp', email: 'tmp@nosait-test.com', password: PASSWORD, role: 'super_admin' }));
    const pwHash = (await User.findById(hash._id).select('+password')).password;
    await User.deleteOne({ _id: hash._id });
    await db.collection('users').insertMany([
      { _id: lOwnerId, name: 'مدير قديم', email: 'legacy.owner@nosait-test.com', password: pwHash, role: 'academy_admin', academyId: L, permissions: [], isActive: true, tokenVersion: 0 },
      { _id: lStaffUserId, name: 'مشرف قديم', email: 'legacy.staff@nosait-test.com', password: pwHash, role: 'admin', academyId: L, permissions: ['register_players'], isActive: true, tokenVersion: 0 },
    ]);
    const gL = oid();
    const pL1 = oid();
    const pL2 = oid();
    const sL = oid();
    await db.collection('groups').insertOne({ _id: gL, academyId: L, name: 'مجموعة قديمة', isActive: true, order: 0 });
    await db.collection('players').insertMany([
      { _id: pL1, ...playerDoc(L, { groupId: gL }), playerCode: 'Y-9001', isActive: true },
      { _id: pL2, ...playerDoc(L), playerCode: 'Y-9002', isActive: true },
    ]);
    await db.collection('staffs').insertOne({ _id: sL, academyId: L, fullName: 'كابتن قديم', isActive: true });
    await db.collection('subscriptions').insertMany([
      { academyId: L, playerId: pL1, amount: 500 }, { academyId: L, playerId: pL2, amount: 300 },
    ]);
    await db.collection('attendances').insertOne({ academyId: L, playerId: pL1, date: '2026-12-01', status: 'present' });
    await db.collection('expenses').insertMany([
      { academyId: L, name: 'إيجار قديم', amount: 100 },
      { academyId: L, name: 'إعلانات عامة', amount: 50, branchId: null }, // null صريح = عام
    ]);
    await db.collection('payrolls').insertOne({ academyId: L, staffId: sL, month: '2026-11', netSalary: 1000 });
    await db.collection('activities').insertOne({ academyId: L, actionType: 'CREATE_PLAYER', entityType: 'PLAYER', createdAt: new Date() });
    // سجل من غير أكاديمية موجودة (يتساب زي ما هو)
    await db.collection('players').insertOne({ ...playerDoc(oid()), playerCode: 'Y-9003', isActive: true });

    let mig = runMigration(false);
    check('التجربة (من غير --apply) خلصت بنجاح', mig.code === 0, mig.out.slice(-500));
    check('التجربة ما عملتش أي فرع للأكاديمية القديمة', (await Branch.countDocuments({ academyId: L })) === 0);
    check('التجربة ما ربطتش أي لاعب', (await db.collection('players').countDocuments({ academyId: L, branchId: { $exists: true } })) === 0);
    check('التجربة بتعرض اللي محتاج ربط', /اللاعبين\s+2/.test(mig.out), mig.out.slice(-900));

    mig = runMigration(true);
    check('التنفيذ (--apply) خلص بنجاح', mig.code === 0 && mig.out.includes('اكتمل التهجير'), mig.out.slice(-900));
    clearBranchCache();
    const lMain = await Branch.findOne({ academyId: L, isMain: true });
    check('اتعمل الفرع الرئيسي للأكاديمية القديمة بعنوانها', !!lMain && lMain.address === 'المنصورة' && lMain.phone === '01055556666');
    const linked = async (col, filter = {}) => {
      const docs = await db.collection(col).find({ academyId: L, ...filter }).toArray();
      return docs.length > 0 && docs.every((d) => same(d.branchId, lMain._id));
    };
    check('اللاعبين والمجموعات والموظفين اتربطوا بالرئيسي',
      (await linked('players')) && (await linked('groups')) && (await linked('staffs')));
    check('الاشتراكات والحضور والمرتبات وسجل النشاط اتربطوا',
      (await linked('subscriptions')) && (await linked('attendances')) && (await linked('payrolls')) && (await linked('activities')));
    const exps = await db.collection('expenses').find({ academyId: L }).toArray();
    check('المصروف القديم اتربط والمصروف العام (null صريح) فضل عام',
      exps.find((e) => e.name === 'إيجار قديم')?.branchId && same(exps.find((e) => e.name === 'إيجار قديم').branchId, lMain._id)
      && exps.find((e) => e.name === 'إعلانات عامة')?.branchId === null, exps.map((e) => [e.name, e.branchId]));
    const lUsers = await db.collection('users').find({ academyId: L }).toArray();
    check('حسابات الموظفين القديمة بقت "كل الفروع"', lUsers.every((u) => u.branchAccess === 'all' && Array.isArray(u.branchIds) && u.branchIds.length === 0));
    check('السجل اللي ملهوش أكاديمية اتساب', (await db.collection('players').countDocuments({ playerCode: 'Y-9003', branchId: { $exists: true } })) === 0);

    const before = JSON.stringify(await db.collection('players').find({ academyId: L }).project({ branchId: 1 }).toArray());
    mig = runMigration(true);
    const after = JSON.stringify(await db.collection('players').find({ academyId: L }).project({ branchId: 1 }).toArray());
    check('إعادة التشغيل: نجاح ومفيش تغيير ولا فرع زيادة',
      mig.code === 0 && before === after && (await Branch.countDocuments({ academyId: L })) === 1, mig.out.slice(-400));

    // ─── 3) /branches ────────────────────────────────────────────────────
    console.log('\n[3] /branches API');
    const lOwner = await User.findById(lOwnerId);
    const lStaff = await User.findById(lStaffUserId);
    const tOwner = tokenOf(lOwner);
    const tStaff = tokenOf(lStaff);
    const regOwner = await User.findOne({ email: 'reg.owner@nosait-test.com' });
    const tReg = tokenOf(regOwner);

    r = await api('/branches', { token: tOwner });
    check('المدير يشوف فروعه (الرئيسي)', r.status === 200 && r.body.data.length === 1 && r.body.data[0].isMain, r.body);
    r = await api('/branches', { method: 'POST', token: tOwner, body: { name: 'فرع المعادي', address: 'المعادي - شارع 9', phone: '01077778888', whatsapp: '01077778888' } });
    check('إضافة فرع → 201 وترتيبه بعد الرئيسي ومش رئيسي', r.status === 201 && r.body.data.order === 1 && r.body.data.isMain === false, r.body);
    const bB = r.body.data._id;
    r = await api('/branches', { method: 'POST', token: tOwner, body: { name: 'فرع المعادي' } });
    check('نفس الاسم → 409', r.status === 409, r.body);
    r = await api('/branches', { method: 'POST', token: tOwner, body: { name: 'ف' } });
    check('اسم قصير → 422 (التحقق)', r.status === 422, r.body);
    r = await api('/branches', { method: 'POST', token: tOwner, body: {} });
    check('من غير اسم → 422 (التحقق)', r.status === 422, r.body);
    r = await api('/branches', { method: 'POST', token: tStaff, body: { name: 'فرع المشرف' } });
    check('المشرف ما يضيفش فروع → 403', r.status === 403, r.body);
    r = await api('/branches', { method: 'POST', token: tReg, body: { name: 'فرع أكاديمية تانية', academyId: String(L) } });
    check('مدير أكاديمية تانية: academyId في الطلب بيتجاهل والفرع بيتعمل عنده هو',
      r.status === 201 && same(r.body.data.academyId, regAcademyId), r.body);
    r = await api(`/branches/${bB}`, { method: 'PATCH', token: tReg, body: { name: 'اختراق' } });
    check('تعديل فرع أكاديمية تانية → 404', r.status === 404, r.body);
    r = await api('/branches', { token: tSuper });
    check('السوبر أدمن من غير academyId → 400', r.status === 400, r.body);
    r = await api(`/branches?academyId=${L}`, { token: tSuper });
    check('السوبر أدمن مع academyId → فروع الأكاديمية', r.status === 200 && r.body.data.length === 2, r.body);

    r = await api(`/branches/${bB}`, { method: 'PATCH', token: tOwner, body: { name: 'فرع المعادي الجديد', phone: '01099990000' } });
    check('تعديل الاسم والتليفون', r.status === 200 && r.body.data.name === 'فرع المعادي الجديد' && r.body.data.phone === '01099990000', r.body);
    r = await api(`/branches/${lMain._id}`, { method: 'PATCH', token: tOwner, body: { isMain: false } });
    check('إلغاء صفة الرئيسي مباشرة → 400', r.status === 400, r.body);
    r = await api(`/branches/${lMain._id}`, { method: 'PATCH', token: tOwner, body: { isActive: false } });
    check('إيقاف الفرع الرئيسي → 400', r.status === 400, r.body);

    r = await api(`/branches/${bB}`, { method: 'PATCH', token: tOwner, body: { isMain: true } });
    check('جعل فرع المعادي رئيسي → 200', r.status === 200 && r.body.data.isMain === true, r.body);
    check('… وفضل فيه رئيسي واحد بس', (await Branch.countDocuments({ academyId: L, isMain: true })) === 1
      && (await Branch.findById(lMain._id)).isMain === false);

    r = await api(`/branches/${lMain._id}`, { method: 'PATCH', token: tOwner, body: { isActive: false } });
    check('إيقاف فرع فيه لاعبين → 400 برسالة فيها العدد', r.status === 400 && /2 لاعب/.test(r.body?.message || ''), r.body);
    await db.collection('players').updateMany({ academyId: L }, { $set: { branchId: new mongoose.Types.ObjectId(bB) } });
    await db.collection('groups').updateMany({ academyId: L }, { $set: { branchId: new mongoose.Types.ObjectId(bB) } });
    await db.collection('staffs').updateMany({ academyId: L }, { $set: { branchId: new mongoose.Types.ObjectId(bB) } });
    r = await api(`/branches/${lMain._id}`, { method: 'PATCH', token: tOwner, body: { isActive: false } });
    check('بعد نقل اللاعبين والمجموعات والموظفين: الإيقاف → 200', r.status === 200 && r.body.data.isActive === false, r.body);
    r = await api('/branches', { token: tOwner });
    check('القائمة العادية من غير الموقوف', r.status === 200 && r.body.data.length === 1, r.body?.data?.map((b) => b.name));
    r = await api('/branches?includeInactive=true&withCounts=true', { token: tOwner });
    const bBRow = r.body?.data?.find((b) => b._id === bB);
    check('includeInactive + withCounts للمدير', r.status === 200 && r.body.data.length === 2
      && bBRow?.playersCount === 2 && bBRow?.groupsCount === 1, r.body?.data);
    r = await api(`/branches/${lMain._id}`, { method: 'PATCH', token: tOwner, body: { isMain: true } });
    check('جعل فرع موقوف رئيسي → 400', r.status === 400, r.body);
    r = await api(`/branches/${lMain._id}`, { method: 'PATCH', token: tOwner, body: { isActive: true } });
    check('إعادة التفعيل → 200', r.status === 200 && r.body.data.isActive === true, r.body);
    const bA = String(lMain._id); // "الفرع الرئيسي" القديم — دلوقتي فرع عادي

    // ─── 4) التعبئة التلقائية ─────────────────────────────────────────────
    console.log('\n[4] automatic branchId');
    clearBranchCache();
    const regMain = await Branch.findOne({ academyId: regAcademyId, isMain: true });
    const regSubOk = await AcademySubscription.findOne({ academyId: regAcademyId });
    check('(تجهيز) أكاديمية التسجيل ليها اشتراك منصة', !!regSubOk);
    const p1 = await Player.create(playerDoc(regAcademyId));
    check('أكاديمية بفرع واحد: لاعب جديد من غير فرع → الرئيسي', same(p1.branchId, regMain._id));
    const s1 = await Subscription.create({ academyId: regAcademyId, playerId: p1._id, type: 'NEW_SUBSCRIPTION', amount: 100, baseAmount: 100, startDate: days(0), endDate: days(30) });
    check('… واشتراكه → الرئيسي', same(s1.branchId, regMain._id));
    const e1 = await Expense.create({ academyId: regAcademyId, name: 'مصروف', amount: 10, date: '2026-12-01', category: 'rent', createdBy: regOwner._id });
    const e2 = await Expense.create({ academyId: regAcademyId, name: 'مصروف عام', amount: 10, date: '2026-12-01', category: 'rent', createdBy: regOwner._id, branchId: null });
    check('مصروف من غير فرع → الرئيسي، ومصروف null صريح → عام', same(e1.branchId, regMain._id) && e2.branchId === null);

    // أكاديمية بفرعين: المصدر بيحدد الفرع
    const gB = await Group.create({ academyId: L, name: 'مجموعة المعادي', branchId: bB });
    const pB = await Player.create(playerDoc(L, { groupId: gB._id }));
    check('أكاديمية بفرعين: لاعب في مجموعة فرع المعادي → فرع المعادي', same(pB.branchId, bB), pB.branchId);
    const gA = await Group.create({ academyId: L, name: 'مجموعة الفرع التاني', branchId: bA });
    const pA = await Player.create(playerDoc(L, { groupId: gA._id }));
    check('… ولاعب في مجموعة الفرع التاني → الفرع التاني', same(pA.branchId, bA));
    const pNoGroup = await Player.create(playerDoc(L));
    check('… ولاعب من غير مجموعة → الرئيسي الحالي (المعادي)', same(pNoGroup.branchId, bB));
    const sA = await Subscription.create({ academyId: L, playerId: pA._id, type: 'NEW_SUBSCRIPTION', amount: 100, baseAmount: 100, startDate: days(0), endDate: days(30) });
    check('اشتراك لاعب الفرع التاني → فرع اللاعب', same(sA.branchId, bA));
    const explicit = await Subscription.create({ academyId: L, playerId: pA._id, type: 'NEW_SUBSCRIPTION', amount: 100, baseAmount: 100, startDate: days(31), endDate: days(60), branchId: bB });
    check('فرع متبعت صراحةً ما بيتغيرش', same(explicit.branchId, bB));
    const [att] = await Attendance.insertMany([{ academyId: L, playerId: pA._id, date: '2026-12-10', time: '17:00', status: 'present' }]);
    check('insertMany للحضور → فرع اللاعب', same(att.branchId, bA), att.branchId);
    const staffA = await Staff.create({ academyId: L, fullName: 'كابتن الفرع التاني', position: 'مدرب', phone: '01088887777', hireDate: days(-100), baseSalary: 3000, monthlyAttendanceTarget: 12, workingDays: ['السبت'], deductionType: 'fixed', deductionValue: 0, branchId: bA });
    const pay = await Payroll.findOneAndUpdate(
      { staffId: staffA._id, month: '2026-12' },
      { staffId: staffA._id, academyId: L, month: '2026-12', baseSalary: 3000, netSalary: 3000 },
      { upsert: true, new: true }
    );
    check('upsert مرتب (findOneAndUpdate) → فرع الموظف', same(pay?.branchId, bA), pay?.branchId);
    const satt = await StaffAttendance.findOneAndUpdate(
      { staffId: staffA._id, date: '2026-12-10' },
      { staffId: staffA._id, academyId: L, date: '2026-12-10', status: 'present', markedBy: lOwnerId },
      { upsert: true, new: true }
    );
    check('upsert حضور موظف → فرع الموظف', same(satt?.branchId, bA), satt?.branchId);
    await Branch.updateOne({ _id: bB }, { $set: { phone: '01000000000' } }); // ما يأثرش
    const pay2 = await Payroll.findOneAndUpdate(
      { staffId: staffA._id, month: '2026-12' },
      { staffId: staffA._id, academyId: L, month: '2026-12', baseSalary: 3000, netSalary: 2900 },
      { upsert: true, new: true }
    );
    check('upsert على سجل موجود ما بيغيّرش فرعه', same(pay2.branchId, bA) && pay2.netSalary === 2900);

    r = await api('/groups', { method: 'POST', token: tReg, body: { name: 'مجموعة من التطبيق' } });
    const apiGroup = r.body?.data?._id ? await Group.findById(r.body.data._id) : null;
    check('مجموعة من التطبيق القديم (من غير فرع) → الرئيسي', r.status === 201 && apiGroup && same(apiGroup.branchId, regMain._id), r.body);
    r = await api('/expenses', { method: 'POST', token: tReg, body: { name: 'كهرباء', amount: 200, date: '2026-12-05', category: 'electricity' } });
    const apiExp = r.body?.data?._id ? await Expense.findById(r.body.data._id) : null;
    check('مصروف من التطبيق القديم → الرئيسي', r.status === 201 && apiExp && same(apiExp.branchId, regMain._id), r.body);

    // ─── 5) فروع الموظف ──────────────────────────────────────────────────
    console.log('\n[5] staff branch access');
    r = await api('/users', { method: 'POST', token: tOwner, body: { academyId: String(L), name: 'موظف المعادي', email: 'maadi.staff@nosait-test.com', password: PASSWORD, role: 'admin', permissions: ['register_players'], branchAccess: 'selected', branchIds: [bB] } });
    check('إضافة موظف مقصور على فرع → 201', r.status === 201 && r.body.data.branchAccess === 'selected' && same(r.body.data.branchIds[0], bB), r.body);
    const maadiId = r.body?.data?._id;
    r = await api('/users', { method: 'POST', token: tOwner, body: { academyId: String(L), name: 'موظف بلا فرع', email: 'nobranch@nosait-test.com', password: PASSWORD, role: 'admin', branchAccess: 'selected', branchIds: [] } });
    check('selected من غير فروع → 400', r.status === 400, r.body);
    r = await api('/users', { method: 'POST', token: tOwner, body: { academyId: String(L), name: 'موظف فرع غريب', email: 'foreign@nosait-test.com', password: PASSWORD, role: 'admin', branchAccess: 'selected', branchIds: [String(regMain._id)] } });
    check('فرع من أكاديمية تانية → 400', r.status === 400, r.body);
    r = await api('/users', { method: 'POST', token: tOwner, body: { academyId: String(L), name: 'موظف', email: 'badid@nosait-test.com', password: PASSWORD, role: 'admin', branchAccess: 'selected', branchIds: ['nope'] } });
    check('معرّف فرع غلط → 422 (التحقق)', r.status === 422, r.body);
    r = await api('/users', { method: 'POST', token: tOwner, body: { academyId: String(L), name: 'موظف قديم الشكل', email: 'oldclient@nosait-test.com', password: PASSWORD, role: 'admin', permissions: ['register_players'] } });
    check('تطبيق قديم (من غير حقول الفروع) → كل الفروع', r.status === 201 && r.body.data.branchAccess === 'all' && r.body.data.branchIds.length === 0, r.body);
    r = await api('/users', { method: 'POST', token: tOwner, body: { academyId: String(L), name: 'مدير تاني', email: 'owner2@nosait-test.com', password: PASSWORD, role: 'academy_admin', branchAccess: 'selected', branchIds: [bB] } });
    check('مدير أكاديمية مع selected → بيتحول كل الفروع', r.status === 201 && r.body.data.branchAccess === 'all', r.body);

    r = await api(`/users/${maadiId}/access`, { method: 'PATCH', token: tOwner, body: { permissions: ['register_players', 'view_reports'] } });
    check('تعديل الصلاحيات بس → الفروع زي ما هي', r.status === 200 && r.body.data.branchAccess === 'selected' && r.body.data.branchIds.length === 1, r.body);
    r = await api(`/users/${maadiId}/access`, { method: 'PATCH', token: tOwner, body: { branchAccess: 'selected', branchIds: [bB, bA, bB] } });
    check('فرعين (مع تكرار) → فرعين', r.status === 200 && r.body.data.branchIds.length === 2, r.body);
    r = await api(`/users/${maadiId}/access`, { method: 'PATCH', token: tOwner, body: { branchAccess: 'all' } });
    check('كل الفروع → branchIds فاضية', r.status === 200 && r.body.data.branchAccess === 'all' && r.body.data.branchIds.length === 0, r.body);
    r = await api(`/users/${maadiId}/access`, { method: 'PATCH', token: tOwner, body: { branchAccess: 'selected', branchIds: [bB] } });
    check('رجوع لفرع واحد', r.status === 200 && r.body.data.branchIds.length === 1);

    const maadiLogin = await api('/auth/login', { method: 'POST', body: { email: 'maadi.staff@nosait-test.com', password: PASSWORD } });
    const md = maadiLogin.body?.data;
    check('login للموظف المقصور: selected وفرعه بس',
      maadiLogin.status === 200 && md.branch_access === 'selected' && md.branch_ids.length === 1
      && md.branches.length === 1 && md.branches[0]._id === bB && md.branches[0].is_main === true, md);
    const tMaadi = maadiLogin.body?.token;
    r = await api('/auth/me', { token: tMaadi });
    check('/auth/me نفس الفروع', r.status === 200 && r.body.data.branches.length === 1 && r.body.data.branches[0]._id === bB, r.body?.data);
    r = await api('/branches?includeInactive=true', { token: tMaadi });
    check('GET /branches للموظف المقصور: فرعه بس (حتى مع includeInactive)', r.status === 200 && r.body.data.length === 1 && r.body.data[0]._id === bB, r.body);

    const ownerLogin = await api('/auth/login', { method: 'POST', body: { email: 'legacy.owner@nosait-test.com', password: PASSWORD } });
    const od = ownerLogin.body?.data;
    check('login للمدير: كل الفروع النشطة بالترتيب',
      ownerLogin.status === 200 && od.branch_access === 'all' && od.branch_ids.length === 0
      && od.branches.length === 2 && od.branches[0]._id === bA && od.branches[1]._id === bB, od?.branches);

    r = await api(`/branches/${bA}`, { method: 'PATCH', token: tOwner, body: { isActive: false } });
    check('إيقاف فرع فيه لاعبين ومجموعة وموظف → 400 بالتفاصيل',
      r.status === 400 && /لاعب/.test(r.body?.message) && /مجموعة/.test(r.body?.message) && /موظف/.test(r.body?.message), r.body);
    await Player.updateMany({ academyId: L, branchId: bA }, { $set: { branchId: bB } });
    await Group.updateMany({ academyId: L, branchId: bA }, { $set: { branchId: bB } });
    await Staff.updateMany({ academyId: L, branchId: bA }, { $set: { branchId: bB } });
    await api(`/users/${maadiId}/access`, { method: 'PATCH', token: tOwner, body: { branchAccess: 'selected', branchIds: [bA] } });
    r = await api(`/branches/${bA}`, { method: 'PATCH', token: tOwner, body: { isActive: false } });
    check('فرع مربوط بيه حساب موظف → 400', r.status === 400 && /حساب/.test(r.body?.message), r.body);

    exitCode = fail === 0 ? 0 : 1;
  } catch (err) {
    console.error('TEST CRASHED:', err);
    exitCode = 1;
  } finally {
    try {
      if (mongoose.connection.name === TEST_DB) await mongoose.connection.db.dropDatabase();
    } catch (_) { /* ignore */ }
    console.log(`\nResult: ${pass} passed, ${fail} failed`);
    server.close();
    await mongoose.disconnect().catch(() => {});
    process.exit(exitCode);
  }
})();
