/* eslint-disable no-console */
/**
 * اختبار عزل الفروع (المرحلة 2):
 *   أكاديمية فيها فرعين (AAA و BBB) وبيانات كاملة في كل فرع + بيانات عامة (GEN).
 *   موظف مقصور على فرع واحد (بكل الصلاحيات) بيلف على كل الـ endpoints:
 *     1) مفيش أي رد فيه id أو اسم من الفرع التاني.
 *     2) أي سجل من الفرع التاني (قراءة أو تعديل أو حذف) → 403/404.
 *     3) الإضافة من غير فرع بتروح على فرعه، والإضافة في فرع تاني مرفوضة.
 *     4) الأرقام (الإيرادات/المديونيات/المصروفات/الأرباح) محسوبة على فرعه بس.
 *     5) مدير الأكاديمية: كل الفروع من غير اختيار، والفرع المختار بـ ?branchId= بس.
 *
 * قاعدة بيانات معزولة (nosait_branch_isolation_test) — الإنتاج ما بيتلمسش، وبتتمسح في الآخر.
 * التشغيل: node scripts/_branch_isolation_test.js
 */
const TEST_DB = 'nosait_branch_isolation_test';
process.env.MONGO_DB_NAME = TEST_DB;
process.env.PORT = process.env.TEST_PORT || '3996';
process.env.FRONTEND_URL = '';
process.env.NODE_ENV = 'test';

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
const Evaluation = require('../src/models/evaluation.model');
const Staff = require('../src/models/staff.model');
const Payroll = require('../src/models/payroll.model');
const StaffAttendance = require('../src/models/staff_attendance.model');
const SalaryAdvance = require('../src/models/salaryAdvance.model');
const Expense = require('../src/models/expense.model');
const Match = require('../src/models/match.model');
const MatchStat = require('../src/models/matchStat.model');
const RegistrationRequest = require('../src/models/registrationRequest.model');
const StoreProduct = require('../src/models/storeProduct.model');
const StoreOrder = require('../src/models/storeOrder.model');
const TrainingRating = require('../src/models/trainingRating.model');
const Notification = require('../src/models/notification.model');
const Activity = require('../src/models/activity.model');
const Conversation = require('../src/models/conversation.model');
const ALL_PERMISSIONS = require('../src/constants/permissions');
const { templateForSport } = require('../src/utils/matchStatsCatalog');
const { generateToken } = require('../src/utils/jwt');
const { clearBranchCache } = require('../src/utils/branchCache');

const BASE = `http://localhost:${process.env.PORT}/api/v1`;
const PASSWORD = 'IsolationTest#2026';
const SPORT = 'كرة سلة';
const WORKDAY = 'السبت';

const pad = (n) => String(n).padStart(2, '0');
const now = new Date();
const TODAY = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
const MONTH = TODAY.slice(0, 7);
const MONTH_START = `${MONTH}-01`;
const days = (n) => new Date(Date.now() + n * 86400000);

let pass = 0;
let fail = 0;
const check = (label, cond, detail) => {
  if (cond) { pass++; console.log(`  ✅ ${label}`); }
  else { fail++; console.log(`  ❌ ${label}${detail !== undefined ? ' — ' + JSON.stringify(detail).slice(0, 600) : ''}`); }
};

async function api(p, { method = 'GET', token, body } = {}) {
  const res = await fetch(BASE + p, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch (_) { /* no body */ }
  return { status: res.status, body: json, text };
}
const tokenOf = (u) => generateToken(u._id, u.tokenVersion || 0);
const ids = (arr) => (arr || []).map((x) => String(x._id ?? x));

async function waitForDb() {
  for (let i = 0; i < 150; i++) {
    if (mongoose.connection.readyState === 1) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('DB connection timeout');
}

/** بيانات فرع كاملة بعلامة مميزة في كل الأسماء (AAA / BBB). */
async function seedBranch({ academyId, branchId, mark, owner, n, product }) {
  const d = {};
  d.group = await Group.create({ academyId, branchId, name: `مجموعة ${mark}`, sport: SPORT });
  d.player = await Player.create({
    academyId, groupId: d.group._id, fullName: `لاعب ${mark}`, birthDate: new Date('2014-03-15'),
    parentName: `ولي أمر ${mark}`, parentRelationship: 'أب', parentPhone: `0101234567${n}`,
    sport: SPORT, attendanceDays: ['السبت'],
  });
  d.sub = await Subscription.create({
    academyId, playerId: d.player._id, type: 'NEW_SUBSCRIPTION', amount: 1000 * n,
    startDate: days(-5), endDate: days(25),
    payments: [{ amount: 300 * n, date: new Date(), method: 'cash' }], paidAmount: 300 * n,
  });
  d.att = await Attendance.create({ academyId, playerId: d.player._id, date: TODAY, time: '10:00', status: 'present' });
  d.eval = await Evaluation.create({ academyId, playerId: d.player._id, evaluatorId: owner._id, evaluationDate: new Date(), notes: `تقييم ${mark}` });
  d.staff = await Staff.create({
    academyId, branchId, fullName: `موظف ${mark}`, position: 'مدرب', phone: `0111111111${n}`,
    hireDate: days(-100), baseSalary: 3000 * n, monthlyAttendanceTarget: 20, deductionType: 'fixed', deductionValue: 0, workingDays: [WORKDAY],
  });
  d.payroll = await Payroll.create({
    academyId, staffId: d.staff._id, month: MONTH, baseSalary: 3000 * n, monthlyAttendanceTarget: 20,
    presentCount: 20, absentCount: 0, deductionType: 'fixed', deductionValue: 0, deductionAmount: 0, netSalary: 3000 * n,
  });
  d.staffAtt = await StaffAttendance.create({ academyId, staffId: d.staff._id, date: TODAY, status: 'present' });
  d.advance = await SalaryAdvance.create({ academyId, staffId: d.staff._id, amount: 100 * n, date: TODAY, startMonth: MONTH, installments: 1 });
  d.expense = await Expense.create({ academyId, branchId, name: `مصروف ${mark}`, amount: 111 * n, date: TODAY, category: 'rent' });
  d.match = await Match.create({
    academyId, branchId, name: `مباراة ${mark}`, location: 'ملعب', date: TODAY, time: '17:00', sport: SPORT,
    playerIds: [d.player._id], hasFee: true, feeAmount: 50 * n, addToRevenue: true,
    payments: [{ playerId: d.player._id, amount: 50 * n, paidAt: new Date() }],
  });
  const tpl = templateForSport(SPORT);
  d.matchStat = await MatchStat.create({
    academyId, matchId: d.match._id, playerId: d.player._id, sport: tpl.sport, templateKey: tpl.key,
    matchDate: TODAY, stats: { [tpl.fields.find((f) => f.leader).key]: 7 * n }, rating: 7,
  });
  d.regReq = await RegistrationRequest.create({
    academyId, branchId, playerName: `طلب ${mark}`, birthDate: new Date('2015-01-01'),
    parentName: `ولي ${mark}`, parentRelationship: 'أم', parentPhone: `0122222222${n}`, sport: SPORT,
  });
  d.order = await StoreOrder.create({
    academyId, productId: product._id, productName: product.name, price: 100,
    playerId: d.player._id, playerName: d.player.fullName,
  });
  d.rating = await TrainingRating.create({ academyId, playerId: d.player._id, attendanceId: d.att._id, date: TODAY, stars: 4 });
  d.notif = await Notification.create({
    recipientType: 'academy', recipientId: academyId, academyId, branchId,
    type: 'ATTENDANCE_PRESENT', title: `إشعار ${mark}`, body: `حضور لاعب ${mark}`,
  });
  d.activity = await Activity.create({
    userId: owner._id, userName: owner.name, academyId, branchId, actionType: 'CREATE_PLAYER',
    entityType: 'PLAYER', entityId: d.player._id, entityName: `لاعب ${mark}`,
  });
  d.convo = await Conversation.create({ academyId, playerId: d.player._id, lastMessage: `رسالة ${mark}`, lastMessageAt: new Date() });
  return d;
}

/** كل الـ ids والعلامة اللي لازم ما تظهرش لموظف الفرع التاني. */
function forbiddenOf(branchId, d, mark) {
  const list = [String(branchId), mark];
  for (const doc of Object.values(d)) list.push(String(doc._id));
  return list;
}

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
    clearBranchCache();

    // ─── التجهيز ──────────────────────────────────────────────────────────
    const academy = await Academy.create({ name: 'أكاديمية العزل', phone: '01099998888', address: 'القاهرة', sports: [SPORT], playerPortalEnabled: true });
    const A = academy._id;
    await AcademySubscription.create({ academyId: A, status: 'active', plan: 'month', maxPlayers: 500, startDate: days(-10), endDate: days(50) });
    const brA = await Branch.create({ academyId: A, name: 'فرع AAA', isMain: true, order: 0 });
    const brB = await Branch.create({ academyId: A, name: 'فرع BBB', isMain: false, order: 1 });
    clearBranchCache();

    const owner = await User.create({ name: 'مدير العزل', email: 'owner@iso-test.com', password: PASSWORD, role: 'academy_admin', academyId: A });
    const staffUser = (email, branchIds) => User.create({
      name: `موظف ${email}`, email, password: PASSWORD, role: 'admin', academyId: A,
      permissions: [...ALL_PERMISSIONS], branchAccess: 'selected', branchIds,
    });
    const userA = await staffUser('a@iso-test.com', [brA._id]);
    const userB = await staffUser('b@iso-test.com', [brB._id]);
    const userAll = await User.create({
      name: 'موظف كل الفروع', email: 'all@iso-test.com', password: PASSWORD, role: 'admin', academyId: A,
      permissions: [...ALL_PERMISSIONS], branchAccess: 'all', branchIds: [],
    });
    const tOwner = tokenOf(owner);
    const tA = tokenOf(userA);
    const tB = tokenOf(userB);
    const tAll = tokenOf(userAll);
    let tAB;

    const product = await StoreProduct.create({ academyId: A, name: 'تيشيرت', price: 100, image_url: 'https://x/y.png', image_public_id: 'x/y' });
    const dA = await seedBranch({ academyId: A, branchId: brA._id, mark: 'AAA', owner, n: 1, product });
    const dB = await seedBranch({ academyId: A, branchId: brB._id, mark: 'BBB', owner, n: 2, product });
    // بيانات عامة (من غير فرع): مصروف عام + مباراة عامة فيها لاعبين الفرعين + إشعار عام.
    const genExpense = await Expense.create({ academyId: A, branchId: null, name: 'مصروف GEN', amount: 333, date: TODAY, category: 'water' });
    const genMatch = await Match.create({
      academyId: A, branchId: null, name: 'مباراة GEN', location: 'استاد', date: TODAY, time: '19:00', sport: SPORT,
      playerIds: [dA.player._id, dB.player._id], hasFee: true, feeAmount: 15, addToRevenue: true,
      payments: [{ playerId: dA.player._id, amount: 15, paidAt: new Date() }, { playerId: dB.player._id, amount: 15, paidAt: new Date() }],
      reminderLog: [{ playerId: dB.player._id, sentAt: new Date() }],
    });
    const genNotif = await Notification.create({ recipientType: 'academy', recipientId: A, academyId: A, branchId: null, type: 'ATTENDANCE_PRESENT', title: 'إشعار GEN' });

    console.log('\n[0] البذور اتربطت بالفروع صح');
    check('اللاعب ورث فرع مجموعته (A و B)', String(dA.player.branchId) === String(brA._id) && String(dB.player.branchId) === String(brB._id));
    check('الاشتراك/الحضور/التقييم/الطلب/التقييم اليومي/الإحصائية ورثوا فرع اللاعب',
      [dB.sub, dB.att, dB.eval, dB.order, dB.rating, dB.matchStat].every((x) => String(x.branchId) === String(brB._id)),
      [dB.sub, dB.att, dB.eval, dB.order, dB.rating, dB.matchStat].map((x) => x.branchId));
    check('المرتب/حضور الموظف/السلفة ورثوا فرع الموظف',
      [dB.payroll, dB.staffAtt, dB.advance].every((x) => String(x.branchId) === String(brB._id)));
    check('المصروف والمباراة العامة من غير فرع', genExpense.branchId === null && genMatch.branchId === null);

    // ─── 1) مفيش تسريب في أي قائمة/تقرير ──────────────────────────────────
    const acad = String(A);
    const listEndpoints = [
      '/players', '/players/search?q=لاعب', '/players/account-stats',
      '/groups', `/groups/academy/${acad}`, '/groups/coach-options',
      `/subscriptions/academy/${acad}`, `/subscriptions/academy/${acad}/player-status`,
      `/subscriptions/academy/${acad}/revenue`, `/subscriptions/academy/${acad}/debts`,
      `/attendance?date=${TODAY}`, `/attendance?startDate=${MONTH_START}&endDate=${TODAY}`,
      '/attendance/report', `/attendance/roster?date=${TODAY}`, '/attendance/players',
      `/evaluations/academy/${acad}`,
      '/dashboard/stats', '/dashboard/revenue-by-month', '/dashboard/subscriptions-by-type',
      '/dashboard/players-by-birth-year', '/dashboard/evaluation-distribution',
      '/dashboard/recent-activities', `/dashboard/sport-stats?sport=${encodeURIComponent(SPORT)}`,
      '/staff', '/staff-attendance', `/staff-attendance/report?startDate=${MONTH_START}&endDate=${TODAY}`,
      '/payroll', `/payroll/report?month=${MONTH}`, '/payroll/advances',
      '/expenses', `/expenses/report?startDate=${MONTH_START}&endDate=${TODAY}`,
      `/finance/profit-loss?from=${MONTH_START}&to=${TODAY}`,
      '/registration-requests', '/registration-requests?status=pending', '/registration-requests/settings',
      '/match-stats/leaderboard', '/chat/conversations', '/notifications', '/store/orders',
      '/matches', `/matches/revenue?startDate=${MONTH_START}&endDate=${TODAY}`, `/matches/${genMatch._id}`,
      `/match-stats/match/${genMatch._id}`,
      '/training-ratings', '/branches', '/auth/me',
    ];

    const sides = [
      { label: 'A', token: tA, own: dA, other: dB, ownBranch: brA, otherBranch: brB, otherMark: 'BBB', ownMark: 'AAA' },
      { label: 'B', token: tB, own: dB, other: dA, ownBranch: brB, otherBranch: brA, otherMark: 'AAA', ownMark: 'BBB' },
    ];

    for (const side of sides) {
      console.log(`\n[1] موظف فرع ${side.label}: مفيش أي بيانات من الفرع التاني في ${listEndpoints.length} endpoint`);
      const forbidden = forbiddenOf(side.otherBranch._id, side.other, side.otherMark);
      // المصروف العام مش لموظف الفرع؛ المباراة/الإشعار العام مسموحين.
      forbidden.push(String(genExpense._id), 'مصروف GEN');
      for (const ep of listEndpoints) {
        const r = await api(ep, { token: side.token });
        const leaks = forbidden.filter((f) => r.text.includes(f));
        check(`GET ${ep} → ${r.status}${leaks.length ? ' تسريب' : ''}`, r.status === 200 && leaks.length === 0,
          { status: r.status, leaks, msg: r.body?.message });
      }
      // ببعتها كمان بـ ?branchId= الفرع التاني: لازم 403 (مش يرجّع بياناته).
      const r = await api(`/players?branchId=${side.otherBranch._id}`, { token: side.token });
      check('طلب الفرع التاني صراحةً بـ ?branchId= → 403', r.status === 403, r.body);
    }

    // ─── 2) البيانات الصح بتظهر (مش بس فاضية) ─────────────────────────────
    console.log('\n[2] موظف A بيشوف بيانات فرعه + العام المسموح');
    let r = await api('/players', { token: tA });
    check('اللاعبين: لاعب AAA بس', r.status === 200 && ids(r.body.data).join() === String(dA.player._id), ids(r.body?.data));
    r = await api('/matches', { token: tA });
    const mIds = ids(r.body?.data);
    check('المباريات: مباراة AAA + المباراة العامة (من غير BBB)',
      mIds.length === 2 && mIds.includes(String(dA.match._id)) && mIds.includes(String(genMatch._id)), mIds);
    const gm = (r.body?.data || []).find((m) => m._id === String(genMatch._id));
    check('المباراة العامة: لاعبين فرعه بس + مدفوعاتهم بس',
      gm && gm.playerIds.join() === String(dA.player._id) && gm.payments.length === 1 && gm.reminderLog.length === 0, gm);
    r = await api(`/matches/${genMatch._id}`, { token: tA });
    check('تفاصيل المباراة العامة: لاعب AAA بس', r.status === 200 && r.body.data.players.length === 1
      && r.body.data.players[0].fullName === 'لاعب AAA', r.body?.data?.players);
    r = await api(`/match-stats/match/${genMatch._id}`, { token: tA });
    check('إحصائيات المباراة العامة: صف لاعب AAA بس', r.status === 200 && r.body.data.rows.length === 1, r.body?.data?.rows);
    r = await api('/notifications', { token: tA });
    const nTitles = (r.body?.data?.items || []).map((x) => x.title);
    check('الإشعارات: AAA + العام', nTitles.includes('إشعار AAA') && nTitles.includes('إشعار GEN') && !nTitles.includes('إشعار BBB'), nTitles);
    r = await api('/expenses', { token: tA });
    check('المصروفات: مصروف AAA بس (العام لأ)', ids(r.body?.data).join() === String(dA.expense._id), ids(r.body?.data));
    r = await api(`/expenses/report?startDate=${MONTH_START}&endDate=${TODAY}`, { token: tA });
    check('تقرير المصروفات = 111', r.body?.data?.totalAmount === 111, r.body?.data);
    r = await api('/dashboard/stats', { token: tA });
    check('الداشبورد: إجمالي اللاعبين 1', /"totalPlayers":1\b/.test(r.text), r.body?.data);
    r = await api(`/subscriptions/academy/${acad}/debts`, { token: tA });
    check('المديونيات: لاعب AAA بس', r.status === 200 && !r.text.includes('BBB') && r.text.includes('AAA'), r.body?.data);
    r = await api(`/finance/profit-loss?from=${MONTH_START}&to=${TODAY}`, { token: tA });
    check('الأرباح والخسائر شغالة لموظف الفرع', r.status === 200, r.body);
    r = await api(`/payroll/report?month=${MONTH}`, { token: tA });
    check('تقرير المرتبات = 3000', r.body?.data?.totals?.totalNetSalary === 3000, r.body?.data?.totals);
    r = await api('/staff', { token: tA });
    check('الموظفين: موظف AAA بس', ids(r.body?.data).join() === String(dA.staff._id), ids(r.body?.data));
    r = await api('/chat/conversations', { token: tA });
    check('المحادثات: لاعب AAA بس', (r.body?.data || []).map((c) => c.player.fullName).join() === 'لاعب AAA', r.body?.data);
    r = await api('/registration-requests', { token: tA });
    check('طلبات التسجيل: طلب AAA بس + العدّاد 1', (r.body?.data?.items || []).map((x) => x.playerName).join() === 'طلب AAA'
      && r.body.data.counts.pending === 1, r.body?.data);

    // ─── 3) سجلات الفرع التاني: قراءة/تعديل/حذف → ممنوع ───────────────────
    console.log('\n[3] موظف A على سجلات فرع B → ممنوع');
    const o = dB;
    const denied = [
      ['GET', `/players/${o.player._id}`], ['GET', `/players/${o.player._id}/evaluations`],
      ['GET', `/players/${o.player._id}/account`], ['PUT', `/players/${o.player._id}`, { fullName: 'اختراق' }],
      ['DELETE', `/players/${o.player._id}`], ['PATCH', `/players/${o.player._id}/change-group`, { groupId: dA.group._id }],
      ['GET', `/groups/${o.group._id}`], ['PATCH', `/groups/${o.group._id}`, { name: 'اختراق' }], ['DELETE', `/groups/${o.group._id}`],
      ['GET', `/subscriptions/player/${o.player._id}`], ['GET', `/subscriptions/player/${o.player._id}/defaults`],
      ['GET', `/subscriptions/${o.sub._id}`], ['POST', `/subscriptions/${o.sub._id}/payments`, { amount: 10 }],
      ['POST', '/subscriptions', { playerId: o.player._id, type: 'RENEWAL', amount: 100, startDate: TODAY, endDate: days(30).toISOString().slice(0, 10) }],
      ['DELETE', `/subscriptions/${o.sub._id}`],
      ['GET', `/attendance/player/${o.player._id}/summary`], ['DELETE', `/attendance/${o.att._id}`],
      ['POST', '/attendance', { playerId: o.player._id, date: TODAY, time: '11:00', status: 'present' }],
      ['GET', `/evaluations/player/${o.player._id}`], ['GET', `/evaluations/player/${o.player._id}/latest`],
      ['GET', `/evaluations/${o.eval._id}`], ['PUT', `/evaluations/${o.eval._id}`, { notes: 'اختراق' }],
      ['DELETE', `/evaluations/${o.eval._id}`],
      ['GET', `/staff/${o.staff._id}`], ['PUT', `/staff/${o.staff._id}`, { fullName: 'اختراق' }], ['DELETE', `/staff/${o.staff._id}`],
      ['POST', '/staff-attendance', { staffId: o.staff._id, date: TODAY, status: 'absent' }],
      ['PATCH', `/payroll/${o.payroll._id}/mark-paid`], ['DELETE', `/payroll/advances/${o.advance._id}`],
      ['POST', '/payroll/advances', { staffId: o.staff._id, amount: 50, date: TODAY, startMonth: MONTH, installments: 1 }],
      ['GET', `/expenses/${o.expense._id}`], ['PUT', `/expenses/${o.expense._id}`, { amount: 1 }], ['DELETE', `/expenses/${o.expense._id}`],
      ['GET', `/expenses/${genExpense._id}`], ['DELETE', `/expenses/${genExpense._id}`],
      ['GET', `/matches/${o.match._id}`], ['PUT', `/matches/${o.match._id}`, { name: 'اختراق' }], ['DELETE', `/matches/${o.match._id}`],
      ['PUT', `/matches/${genMatch._id}`, { name: 'اختراق' }], ['DELETE', `/matches/${genMatch._id}`],
      ['POST', `/matches/${genMatch._id}/players`, { playerIds: [o.player._id] }],
      ['DELETE', `/matches/${genMatch._id}/players/${o.player._id}`],
      ['POST', `/matches/${genMatch._id}/payments/${o.player._id}`], ['DELETE', `/matches/${genMatch._id}/payments/${o.player._id}`],
      ['GET', `/match-stats/match/${o.match._id}`], ['GET', `/match-stats/player/${o.player._id}`],
      ['GET', `/chat/conversations/${o.player._id}/messages`], ['POST', `/chat/conversations/${o.player._id}/messages`, { text: 'اختراق' }],
      ['PATCH', `/store/orders/${o.order._id}/status`, { status: 'completed' }],
      ['POST', `/registration-requests/${o.regReq._id}/reject`, { reason: 'اختراق' }],
      ['POST', `/registration-requests/${o.regReq._id}/accept`, {}],
      ['PATCH', `/notifications/${o.notif._id}/read`],
    ];
    for (const [method, p, body] of denied) {
      r = await api(p, { method, token: tA, body });
      check(`${method} ${p.replace(/[0-9a-f]{24}/g, ':id')} → ${r.status}`, r.status === 403 || r.status === 404, { status: r.status, msg: r.body?.message });
    }
    r = await api('/attendance', { method: 'POST', token: tA, body: { playerId: o.player._id, date: TODAY, time: '11:00', status: 'present' } });
    check('تسجيل حضور لاعب فرع تاني: رسالة فيها اسم فرعه', /فرع BBB/.test(r.body?.message || ''), r.body?.message);

    // ولا حاجة من فرع B اتغيّرت.
    const after = {
      player: await Player.findById(o.player._id).lean(), group: await Group.findById(o.group._id).lean(),
      sub: await Subscription.findById(o.sub._id).lean(), staff: await Staff.findById(o.staff._id).lean(),
      payroll: await Payroll.findById(o.payroll._id).lean(), expense: await Expense.findById(o.expense._id).lean(),
      gen: await Expense.findById(genExpense._id).lean(), match: await Match.findById(o.match._id).lean(),
      genMatch: await Match.findById(genMatch._id).lean(), order: await StoreOrder.findById(o.order._id).lean(),
      req: await RegistrationRequest.findById(o.regReq._id).lean(), notif: await Notification.findById(o.notif._id).lean(),
      att: await Attendance.countDocuments({ playerId: o.player._id }), adv: await SalaryAdvance.countDocuments({ staffId: o.staff._id }),
      subs: await Subscription.countDocuments({ playerId: o.player._id }), staffAtt: await StaffAttendance.findById(o.staffAtt._id).lean(),
    };
    check('بيانات فرع B زي ما هي بعد كل المحاولات',
      after.player?.fullName === 'لاعب BBB' && after.player.isActive !== false && after.group?.name === 'مجموعة BBB'
      && after.sub?.paidAmount === 600 && after.staff?.fullName === 'موظف BBB' && after.payroll?.status !== 'paid'
      && after.expense?.amount === 222 && after.gen?.amount === 333 && after.match?.name === 'مباراة BBB'
      && after.genMatch?.name === 'مباراة GEN' && after.genMatch.playerIds.length === 2 && after.genMatch.payments.length === 2
      && after.order?.status === 'pending' && after.req?.status === 'pending' && !after.notif?.isRead
      && after.att === 1 && after.adv === 1 && after.subs === 1 && after.staffAtt?.status === 'present', after);

    // ─── 4) الإضافة: من غير فرع → فرعه، فرع تاني → مرفوض ─────────────────
    console.log('\n[4] الإضافة من موظف الفرع');
    r = await api('/expenses', { method: 'POST', token: tA, body: { name: 'مصروف جديد AAA', amount: 5, date: TODAY, category: 'rent' } });
    check('مصروف من غير فرع → فرع A', r.status === 201 && r.body.data.branchId === String(brA._id), r.body?.data);
    r = await api('/expenses', { method: 'POST', token: tA, body: { name: 'x', amount: 5, date: TODAY, category: 'rent', branchId: String(brB._id) } });
    check('مصروف في فرع B → 403', r.status === 403, r.body);
    r = await api('/expenses', { method: 'POST', token: tA, body: { name: 'x', amount: 5, date: TODAY, category: 'rent', branchId: null } });
    check('مصروف عام (null) من موظف فرع → 403', r.status === 403, r.body);
    r = await api('/staff', { method: 'POST', token: tA, body: { fullName: 'موظف جديد AAA', position: 'مدرب', phone: '01155555555', hireDate: TODAY, baseSalary: 1000, monthlyAttendanceTarget: 20, deductionType: 'fixed', deductionValue: 0, workingDays: [WORKDAY] } });
    check('موظف جديد → فرع A', r.status === 201 && r.body.data.branchId === String(brA._id), { status: r.status, d: r.body?.data?.branchId, m: r.body?.message });
    r = await api('/matches', { method: 'POST', token: tA, body: { name: 'مباراة جديدة AAA', location: 'ملعب', date: TODAY, time: '18:00' } });
    check('مباراة جديدة → فرع A', r.status === 201 && r.body.data.branchId === String(brA._id), r.body?.data?.branchId);
    r = await api('/matches', { method: 'POST', token: tA, body: { name: 'مباراة عامة', location: 'ملعب', date: TODAY, time: '18:00', branchId: null } });
    check('مباراة عامة من موظف فرع → 403', r.status === 403, r.body);
    r = await api('/groups', { method: 'POST', token: tA, body: { name: 'مجموعة جديدة AAA', sport: SPORT } });
    check('مجموعة جديدة → فرع A', r.status === 201 && r.body.data.branchId === String(brA._id), { s: r.status, b: r.body?.data?.branchId, m: r.body?.message });
    r = await api('/groups', { method: 'POST', token: tA, body: { name: 'مجموعة x', sport: SPORT, branchId: String(brB._id) } });
    check('مجموعة في فرع B → 403', r.status === 403, r.body);
    r = await api(`/matches/${genMatch._id}/players`, { method: 'POST', token: tA, body: { playerIds: [String(dA.player._id)] } });
    check('إضافة لاعب فرعه لمباراة عامة → 200 (والرد فيه لاعبينه بس)', r.status === 200 && r.body.data.playerIds.join() === String(dA.player._id), r.body?.data?.playerIds);
    r = await api(`/match-stats/match/${genMatch._id}`, {
      method: 'PUT', token: tA,
      body: { rows: [{ playerId: String(dA.player._id), rating: 8 }, { playerId: String(dB.player._id), rating: 1 }] },
    });
    const statsA = await MatchStat.findOne({ matchId: genMatch._id, playerId: dA.player._id }).lean();
    const statsB = await MatchStat.findOne({ matchId: genMatch._id, playerId: dB.player._id }).lean();
    check('إحصائيات المباراة العامة: لاعب A اتسجّل بفرعه، ولاعب B اتجاهل',
      r.status === 200 && statsA?.rating === 8 && String(statsA.branchId) === String(brA._id) && !statsB, { statsA, statsB });
    r = await api('/attendance', { method: 'POST', token: tA, body: { playerId: dA.player._id, date: TODAY, time: '12:00', status: 'present', type: 'makeup' } });
    check('تسجيل حضور لاعب فرعه شغال', r.status === 201 || r.status === 200 || r.status === 409, { s: r.status, m: r.body?.message });

    // ─── 5) مدير الأكاديمية والفرع المختار ─────────────────────────────────
    console.log('\n[5] مدير الأكاديمية');
    r = await api('/players', { token: tOwner });
    check('كل الفروع: اللاعبين الاتنين', r.body?.data?.length === 2, ids(r.body?.data));
    r = await api(`/players?branchId=${brB._id}`, { token: tOwner });
    check('?branchId=B: لاعب BBB بس', ids(r.body?.data).join() === String(dB.player._id), ids(r.body?.data));
    r = await api('/expenses', { token: tOwner });
    check('مصروفات كل الفروع فيها العام', ids(r.body?.data).includes(String(genExpense._id)) && r.body.data.length === 4, ids(r.body?.data));
    r = await api(`/expenses?branchId=${brA._id}`, { token: tOwner });
    check('مصروفات فرع A: من غير العام', !ids(r.body?.data).includes(String(genExpense._id)) && r.body.data.length === 2, ids(r.body?.data));
    r = await api(`/matches?branchId=${brB._id}`, { token: tOwner });
    const ownerB = ids(r.body?.data);
    check('مباريات فرع B: B + العامة', ownerB.includes(String(dB.match._id)) && ownerB.includes(String(genMatch._id)) && !ownerB.includes(String(dA.match._id)), ownerB);
    r = await api(`/matches/${genMatch._id}`, { token: tOwner });
    check('المدير بيشوف كل لاعبين المباراة العامة', r.body?.data?.players?.length === 2 && r.body.data.match.playerIds.length === 2);
    r = await api(`/finance/profit-loss?from=${MONTH_START}&to=${TODAY}`, { token: tOwner });
    const plAll = r.body?.data;
    r = await api(`/finance/profit-loss?from=${MONTH_START}&to=${TODAY}&branchId=${brA._id}`, { token: tOwner });
    const plOwnerA = r.body?.data;
    r = await api(`/finance/profit-loss?from=${MONTH_START}&to=${TODAY}`, { token: tA });
    const plA = r.body?.data;
    check('أرباح فرع A للمدير = أرباح موظف A', JSON.stringify(plOwnerA) === JSON.stringify(plA), { plOwnerA, plA });
    check('أرباح كل الفروع ≠ أرباح فرع A', JSON.stringify(plAll) !== JSON.stringify(plOwnerA));
    r = await api('/players', { token: tAll });
    check('موظف "كل الفروع": اللاعبين الاتنين', r.body?.data?.length === 2);
    r = await api(`/matches/${genMatch._id}`, { method: 'PUT', token: tAll, body: { notes: 'تعديل' } });
    check('موظف "كل الفروع" يعدّل المباراة العامة', r.status === 200, r.body);

    // ─── 6) نقل لاعب لفرع تاني: التاريخ يفضل، والجديد يروح للفرع الجديد ──
    console.log('\n[6] نقل لاعب من A لـ B');
    r = await api(`/subscriptions/academy/${acad}/revenue`, { token: tA });
    const revBefore = r.body?.data;
    r = await api(`/players/${dA.player._id}`, { method: 'PUT', token: tOwner, body: { branchId: String(brB._id) } });
    const moved = await Player.findById(dA.player._id).lean();
    check('اللاعب اتنقل لـ B ومن غير مجموعة', r.status === 200 && String(moved.branchId) === String(brB._id) && !moved.groupId, { s: r.status, b: moved.branchId, g: moved.groupId, m: r.body?.message });
    const oldSub = await Subscription.findById(dA.sub._id).lean();
    check('اشتراكه القديم فضل على A', String(oldSub.branchId) === String(brA._id));
    r = await api(`/subscriptions/academy/${acad}/revenue`, { token: tA });
    check('إيراد A ما اتغيّرش بعد النقل (اشتراكه القديم فضل محسوب على A)',
      r.status === 200 && revBefore?.totalRevenue === 350 && JSON.stringify(r.body.data) === JSON.stringify(revBefore), { before: revBefore, after: r.body?.data });
    r = await api(`/subscriptions/academy/${acad}/revenue`, { token: tB });
    check('إيراد B ما اتحسبش عليه اشتراك اللاعب القديم', r.status === 200 && r.body.data.totalRevenue === 600 + 100, r.body?.data);
    r = await api(`/players/${dA.player._id}`, { token: tA });
    check('موظف A ما بقاش يشوف اللاعب بعد النقل', r.status === 403, r.status);
    r = await api(`/players/${dA.player._id}`, { token: tB });
    check('موظف B بقى يشوفه', r.status === 200, r.status);
    r = await api(`/subscriptions/player/${dA.player._id}`, { token: tB });
    check('موظف B بيشوف تاريخ اشتراكاته كله (حتى اللي على A)', r.status === 200 && r.text.includes(String(dA.sub._id)), r.status);
    r = await api(`/subscriptions/${dA.sub._id}`, { token: tA });
    check('موظف A لسه يقدر يفتح الاشتراك القديم (سجل فرعه)', r.status === 200, r.status);

    // ─── 7) نقل مجموعة + المرتبات + حضور الموظفين ─────────────────────────
    console.log('\n[7] نقل مجموعة وتوليد المرتبات');
    const p2 = await Player.create({
      academyId: A, groupId: dA.group._id, fullName: 'لاعب AAA تاني', birthDate: new Date('2013-05-05'),
      parentName: 'ولي', parentRelationship: 'أب', parentPhone: '01019999999', sport: SPORT, attendanceDays: ['السبت'],
    });
    r = await api(`/groups/${dA.group._id}`, { method: 'PATCH', token: tA, body: { branchId: String(brB._id) } });
    check('موظف A ينقل مجموعته لفرع B → 403', r.status === 403, { s: r.status, m: r.body?.message });
    r = await api(`/groups/${dA.group._id}`, { method: 'PATCH', token: tOwner, body: { branchId: String(brB._id) } });
    const g2 = await Group.findById(dA.group._id).lean();
    const p2After = await Player.findById(p2._id).lean();
    check('المدير ينقل المجموعة → المجموعة ولاعبينها راحوا B',
      r.status === 200 && String(g2.branchId) === String(brB._id) && String(p2After.branchId) === String(brB._id),
      { s: r.status, g: g2.branchId, p: p2After.branchId, m: r.body?.message });
    r = await api('/payroll/generate', { method: 'POST', token: tA, body: { month: MONTH, force: true } });
    const genStaff = (r.body?.data || []).map((x) => String(x.staffId?._id || x.staffId));
    check('توليد المرتبات من موظف A: موظفين فرعه بس',
      r.status === 200 && genStaff.length >= 1 && !genStaff.includes(String(dB.staff._id)) && genStaff.includes(String(dA.staff._id)),
      { s: r.status, genStaff, m: r.body?.message });
    r = await api('/staff-attendance', { method: 'POST', token: tA, body: { staffId: String(dA.staff._id), date: TODAY, status: 'absent' } });
    check('تسجيل حضور موظف فرعه شغال', r.status === 200 || r.status === 201, { s: r.status, m: r.body?.message });
    r = await api(`/payroll/${dA.payroll._id}/mark-paid`, { method: 'PATCH', token: tA });
    check('تأكيد دفع مرتب موظف فرعه شغال', r.status === 200, { s: r.status, m: r.body?.message });

    // ─── 8) المرحلة 3: حسابات الموظفين + الفروع في التسجيل ────────────────
    console.log('\n[8] حسابات الموظفين والتسجيل بفروع');
    const userA2 = await staffUser('a2@iso-test.com', [brA._id]);
    const userAB = await staffUser('ab@iso-test.com', [brA._id, brB._id]);
    r = await api(`/users/academy/${acad}`, { token: tA });
    const seenEmails = (r.body?.data || []).map((u) => u.email).sort();
    check('موظف A يشوف حسابه + موظفين فرعه بس',
      r.status === 200 && seenEmails.join() === ['a2@iso-test.com', 'a@iso-test.com'].sort().join(), seenEmails);
    r = await api(`/users/academy/${acad}`, { token: tAB = tokenOf(userAB) });
    const seenAB = (r.body?.data || []).map((u) => u.email);
    check('موظف A+B يشوف موظفين A و B (مش المدير ولا كل الفروع)',
      ['a@iso-test.com', 'a2@iso-test.com', 'b@iso-test.com', 'ab@iso-test.com'].every((e) => seenAB.includes(e))
      && !seenAB.includes('owner@iso-test.com') && !seenAB.includes('all@iso-test.com'), seenAB);
    r = await api(`/users/${userB._id}`, { token: tA });
    check('موظف A يفتح حساب موظف B → 403', r.status === 403, r.status);
    r = await api(`/users/${owner._id}`, { token: tA });
    check('موظف A يفتح حساب المدير → 403', r.status === 403, r.status);
    r = await api(`/users/${userA2._id}`, { token: tA });
    check('موظف A يفتح حساب زميله في نفس الفرع → 200', r.status === 200, r.status);
    r = await api(`/users/academy/${acad}`, { token: tOwner });
    check('المدير يشوف كل الحسابات', (r.body?.data || []).length === 6, (r.body?.data || []).length);
    r = await api('/branches?withCounts=true&includeInactive=true', { token: tOwner });
    const cA = (r.body?.data || []).find((b) => b._id === String(brA._id));
    check('عدد الموظفين في GET /branches?withCounts', r.status === 200 && typeof cA?.staffCount === 'number' && cA.staffCount >= 1, cA);

    r = await api('/register-academy', {
      method: 'POST',
      body: {
        academyName: 'أكاديمية الفروع', adminName: 'مدير الفروع', phone: '01044443333', email: 'branches.owner@iso-test.com',
        city: 'الجيزة', sports: [SPORT], password: PASSWORD,
        branches: [{ name: 'فرع الدقي', address: 'شارع التحرير' }, { name: 'فرع الشيخ زايد', address: 'الحي الأول' }, { name: 'فرع أكتوبر' }],
      },
    });
    const regB = r.body?.data?.branches || [];
    check('التسجيل بـ 3 فروع → 201 والرد فيه الـ 3 والرئيسي أولهم',
      r.status === 201 && regB.length === 3 && regB[0].name === 'فرع الدقي' && regB[0].is_main === true
      && regB[0].address === 'شارع التحرير' && regB[2].name === 'فرع أكتوبر' && regB[2].address === '', { s: r.status, regB, m: r.body?.message });
    const dbB = await Branch.find({ academyId: r.body?.data?.academy_id }).sort({ order: 1 }).lean();
    check('… ومتسجّلين في القاعدة بالترتيب وفرع رئيسي واحد',
      dbB.length === 3 && dbB.filter((b) => b.isMain).length === 1 && dbB.map((b) => b.order).join() === '0,1,2', dbB.map((b) => [b.name, b.order, b.isMain]));
    r = await api('/register-academy', {
      method: 'POST',
      body: {
        academyName: 'أكاديمية مكررة', adminName: 'مدير', phone: '01044443334', email: 'dup.branches@iso-test.com',
        city: 'الجيزة', sports: [SPORT], password: PASSWORD, branches: [{ name: 'فرع 1' }, { name: 'فرع 1' }],
      },
    });
    check('فروع بأسماء مكررة في التسجيل → 422 ومفيش أكاديمية اتعملت',
      r.status === 422 && !(await Academy.exists({ name: 'أكاديمية مكررة' })), { s: r.status, m: r.body?.message });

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
