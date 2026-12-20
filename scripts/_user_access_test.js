/* eslint-disable no-console */
/**
 * اختبار تكاملي — صلاحيات الموظفين (المرحلة 0 من خطة الفروع):
 *   1) login و GET/PATCH /auth/me ترجع permissions لدور admin.
 *   2) PATCH /users/:id/access يغيّر الدور/الصلاحيات بقواعد النطاق.
 *
 * يعمل على قاعدة بيانات معزولة (nosait_access_test) — بيانات الإنتاج لا تُمَس
 * إطلاقاً، وتُحذف القاعدة المعزولة في النهاية مهما كانت النتيجة.
 *
 * التشغيل: node scripts/_user_access_test.js
 */
const TEST_DB = 'nosait_access_test';
process.env.MONGO_DB_NAME = TEST_DB;
process.env.PORT = process.env.TEST_PORT || '3998';
process.env.FRONTEND_URL = ''; // CORS مفتوح محلياً
process.env.NODE_ENV = 'test';

const mongoose = require('mongoose');
const server = require('../src/server');
const Academy = require('../src/models/academy.model');
const User = require('../src/models/user.model');

const BASE = `http://localhost:${process.env.PORT}/api/v1`;
const PASSWORD = 'AccessTest#2026';

let pass = 0;
let fail = 0;
const check = (label, cond, detail) => {
  if (cond) { pass++; console.log(`  ✅ ${label}`); }
  else { fail++; console.log(`  ❌ ${label}${detail !== undefined ? ' — ' + JSON.stringify(detail) : ''}`); }
};

async function api(path, { method = 'GET', token, body } = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try { json = await res.json(); } catch (_) { /* no body */ }
  return { status: res.status, body: json };
}

async function login(email) {
  const r = await api('/auth/login', { method: 'POST', body: { email, password: PASSWORD } });
  if (r.status !== 200) throw new Error(`login failed for ${email}: ${JSON.stringify(r.body)}`);
  return r;
}

const sameSet = (a, b) =>
  Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x) => b.includes(x));

async function waitForDb() {
  for (let i = 0; i < 100; i++) {
    if (mongoose.connection.readyState === 1) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('DB connection timeout');
}

(async () => {
  let exitCode = 1;
  try {
    await waitForDb();
    if (mongoose.connection.name !== TEST_DB) {
      throw new Error(`SAFETY ABORT: connected to "${mongoose.connection.name}", expected "${TEST_DB}"`);
    }
    console.log(`DB: ${mongoose.connection.name} (isolated)`);
    await mongoose.connection.db.dropDatabase(); // بداية نظيفة

    // ─── بيانات تجريبية ───────────────────────────────────────────────────
    const acadA = await Academy.create({ name: 'أكاديمية اختبار أ', phone: '01000000001', address: 'القاهرة' });
    const acadB = await Academy.create({ name: 'أكاديمية اختبار ب', phone: '01000000002', address: 'الجيزة' });
    const superAdmin = await User.create({ name: 'سوبر', email: 'super@nosait-test.com', password: PASSWORD, role: 'super_admin' });
    const ownerA = await User.create({ name: 'مدير أ', email: 'owner.a@nosait-test.com', password: PASSWORD, role: 'academy_admin', academyId: acadA._id });
    const adminA = await User.create({
      name: 'مشرف أ', email: 'admin.a@nosait-test.com', password: PASSWORD, role: 'admin',
      academyId: acadA._id, permissions: ['register_players', 'view_reports'],
    });
    const adminB = await User.create({
      name: 'مشرف ب', email: 'admin.b@nosait-test.com', password: PASSWORD, role: 'admin',
      academyId: acadB._id, permissions: ['use_store'],
    });

    // ─── 1) الصلاحيات في ردود تسجيل الدخول و /auth/me ──────────────────────
    console.log('\n[1] permissions in login / me');
    const sLogin = await login('super@nosait-test.com');
    const oLogin = await login('owner.a@nosait-test.com');
    const aLogin = await login('admin.a@nosait-test.com');
    const tSuper = sLogin.body.token;
    const tOwner = oLogin.body.token;
    const tAdmin = aLogin.body.token;

    check('login admin → permissions موجودة وصحيحة',
      sameSet(aLogin.body.data.permissions, ['register_players', 'view_reports']), aLogin.body.data.permissions);
    check('login admin → role=admin و academy_id صحيح',
      aLogin.body.data.role === 'admin' && String(aLogin.body.data.academy_id) === String(acadA._id));
    check('login academy_admin → permissions=[]', sameSet(oLogin.body.data.permissions, []), oLogin.body.data.permissions);
    check('login super_admin → permissions=[] و academy_id=null',
      sameSet(sLogin.body.data.permissions, []) && sLogin.body.data.academy_id === null);
    check('login → حقول الرد القديمة باقية (name/email/academy_name/created_at/subscription)',
      ['_id', 'name', 'email', 'academy_name', 'created_at', 'subscription'].every((k) => k in aLogin.body.data));

    let me = await api('/auth/me', { token: tAdmin });
    check('GET /auth/me admin → permissions', me.status === 200 && sameSet(me.body.data.permissions, ['register_players', 'view_reports']), me.body);
    const upd = await api('/auth/me', { method: 'PATCH', token: tAdmin, body: { name: 'مشرف أ معدّل' } });
    check('PATCH /auth/me admin → permissions في الرد', upd.status === 200 && sameSet(upd.body.data.permissions, ['register_players', 'view_reports']), upd.body);

    // ─── 2) تعديل الصلاحيات ─────────────────────────────────────────────────
    console.log('\n[2] PATCH /users/:id/access');
    let r = await api('/matches', { method: 'POST', token: tAdmin, body: {} });
    check('قبل التعديل: مشرف بدون add_matches → 403 على إضافة مباراة', r.status === 403, r.status);

    r = await api(`/users/${adminA._id}/access`, { method: 'PATCH', token: tOwner, body: { permissions: ['add_matches', 'use_store', 'use_store'] } });
    check('مدير الأكاديمية يعدّل صلاحيات مشرفه → 200', r.status === 200, r.body);
    check('الرد يحتوي الصلاحيات الجديدة بدون تكرار', r.status === 200 && sameSet(r.body.data.permissions, ['add_matches', 'use_store']), r.body?.data?.permissions);
    check('الرد يحتوي role=admin و academyId مُعبّأ', r.body?.data?.role === 'admin' && r.body?.data?.academyId?.name === 'أكاديمية اختبار أ');

    me = await api('/auth/me', { token: tAdmin });
    check('نفس توكن المشرف لسه شغال ويرجع الصلاحيات الجديدة', me.status === 200 && sameSet(me.body.data.permissions, ['add_matches', 'use_store']), me.body?.data?.permissions);

    r = await api('/matches', { method: 'POST', token: tAdmin, body: {} });
    check('بعد التعديل فوراً: إضافة مباراة لم تعد 403 (السيرفر يطبّق الصلاحية الجديدة)', r.status !== 403, r.status);
    r = await api('/players', { method: 'POST', token: tAdmin, body: {} });
    check('بعد إزالة register_players: تسجيل لاعب → 403', r.status === 403, r.status);

    r = await api(`/users/${adminA._id}/access`, { method: 'PATCH', token: tOwner, body: { permissions: ['hack_everything'] } });
    check('صلاحية غير معروفة → رفض 4xx', r.status >= 400 && r.status < 500 && r.status !== 404, r.status);
    r = await api(`/users/${adminA._id}/access`, { method: 'PATCH', token: tOwner, body: { role: 'super_admin' } });
    check('محاولة الترقية لـ super_admin → رفض', r.status >= 400 && r.status < 500, r.status);
    r = await api(`/users/${adminA._id}/access`, { method: 'PATCH', token: tOwner, body: { permissions: 'add_matches' } });
    check('permissions ليست قائمة → رفض', r.status >= 400 && r.status < 500, r.status);
    me = await api('/auth/me', { token: tAdmin });
    check('الطلبات المرفوضة لم تغيّر شيئاً', sameSet(me.body.data.permissions, ['add_matches', 'use_store']), me.body.data.permissions);

    r = await api(`/users/${adminA._id}/access`, { method: 'PATCH', token: tOwner, body: { role: 'admin' } });
    check('role بدون permissions → الصلاحيات الحالية تبقى', r.status === 200 && sameSet(r.body.data.permissions, ['add_matches', 'use_store']), r.body?.data?.permissions);

    r = await api(`/users/${adminA._id}/access`, { method: 'PATCH', token: tOwner, body: { permissions: [] } });
    check('تفريغ كل الصلاحيات مسموح', r.status === 200 && sameSet(r.body.data.permissions, []), r.body?.data?.permissions);

    r = await api(`/users/${adminA._id}/access`, { method: 'PATCH', token: tOwner, body: { role: 'academy_admin', permissions: ['use_album'] } });
    check('ترقية لمدير أكاديمية → role=academy_admin والصلاحيات تتفرّغ', r.status === 200 && r.body.data.role === 'academy_admin' && sameSet(r.body.data.permissions, []), r.body?.data);
    me = await api('/auth/me', { token: tAdmin });
    check('/auth/me بعد الترقية → academy_admin', me.body?.data?.role === 'academy_admin');
    r = await api('/players', { method: 'POST', token: tAdmin, body: {} });
    check('بعد الترقية: تسجيل لاعب لم يعد 403', r.status !== 403, r.status);

    r = await api(`/users/${adminA._id}/access`, { method: 'PATCH', token: tOwner, body: { role: 'admin', permissions: ['record_evaluations'] } });
    check('تحويله لمشرف مرة تانية بصلاحية واحدة', r.status === 200 && r.body.data.role === 'admin' && sameSet(r.body.data.permissions, ['record_evaluations']), r.body?.data);

    // ─── 3) قواعد النطاق والحماية ───────────────────────────────────────────
    console.log('\n[3] scope & safety rules');
    r = await api(`/users/${ownerA._id}/access`, { method: 'PATCH', token: tOwner, body: { role: 'admin' } });
    check('المدير لا يعدّل صلاحيات حسابه هو → 400', r.status === 400, r.status);
    r = await api(`/users/${adminB._id}/access`, { method: 'PATCH', token: tOwner, body: { permissions: ['view_reports'] } });
    check('مدير أكاديمية أ لا يعدّل موظف أكاديمية ب → 403', r.status === 403, r.status);
    r = await api(`/users/${superAdmin._id}/access`, { method: 'PATCH', token: tOwner, body: { role: 'admin' } });
    check('لا أحد يعدّل حساب المدير العام → 403', r.status === 403, r.status);
    r = await api(`/users/${ownerA._id}/access`, { method: 'PATCH', token: tAdmin, body: { role: 'admin' } });
    check('المشرف (admin) لا يملك تعديل الصلاحيات → 403', r.status === 403, r.status);
    r = await api(`/users/${adminA._id}/access`, { method: 'PATCH', body: { permissions: [] } });
    check('بدون تسجيل دخول → 401', r.status === 401, r.status);
    r = await api(`/users/${new mongoose.Types.ObjectId()}/access`, { method: 'PATCH', token: tOwner, body: { permissions: [] } });
    check('مستخدم غير موجود → 404', r.status === 404, r.status);
    r = await api('/users/not-an-id/access', { method: 'PATCH', token: tOwner, body: { permissions: [] } });
    check('معرّف غير صالح → 4xx', r.status >= 400 && r.status < 500, r.status);

    r = await api(`/users/${ownerA._id}/access`, { method: 'PATCH', token: tSuper, body: { role: 'admin' } });
    check('آخر مدير أكاديمية نشط لا يتحوّل لمشرف (حتى من السوبر أدمن) → 400', r.status === 400, r.body);
    const ownerA2 = await User.create({ name: 'مدير أ٢', email: 'owner.a2@nosait-test.com', password: PASSWORD, role: 'academy_admin', academyId: acadA._id });
    r = await api(`/users/${ownerA2._id}/access`, { method: 'PATCH', token: tOwner, body: { role: 'admin', permissions: ['view_reports'] } });
    check('مع وجود مدير آخر: تحويل مدير ثانٍ لمشرف مسموح', r.status === 200 && r.body.data.role === 'admin', r.body);
    r = await api(`/users/${adminB._id}/access`, { method: 'PATCH', token: tSuper, body: { permissions: ['use_store', 'use_album'] } });
    check('السوبر أدمن يعدّل موظف أي أكاديمية', r.status === 200 && sameSet(r.body.data.permissions, ['use_store', 'use_album']), r.body);

    const list = await api(`/users/academy/${acadA._id}`, { token: tOwner });
    const rowA = (list.body?.data || []).find((u) => u._id === String(adminA._id));
    check('قائمة الموظفين ترجع permissions (لتعبئة شاشة التعديل)', rowA && sameSet(rowA.permissions, ['record_evaluations']), rowA);

    const updated = await User.findById(adminA._id).select('+password');
    check('تعديل الصلاحيات لا يغيّر كلمة المرور ولا tokenVersion',
      (await updated.comparePassword(PASSWORD)) && (updated.tokenVersion || 0) === 0);

    // ─── 4) قراءة بيانات التقارير للمشرف (كانت 403 دائماً) ──────────────────
    console.log('\n[4] report data reads for admin');
    const Expense = require('../src/models/expense.model');
    await Expense.create({ academyId: acadA._id, name: 'إيجار أ', amount: 100, date: '2026-12-01', category: 'rent', createdBy: ownerA._id });
    await Expense.create({ academyId: acadB._id, name: 'إيجار ب', amount: 999, date: '2026-12-01', category: 'rent', createdBy: ownerA._id });
    const setPerms = (perms) => api(`/users/${adminA._id}/access`, { method: 'PATCH', token: tOwner, body: { role: 'admin', permissions: perms } });

    await setPerms(['record_evaluations']);
    r = await api(`/subscriptions/academy/${acadA._id}`, { token: tAdmin });
    check('قائمة اشتراكات الأكاديمية: مشرف بلا view_reports/record_subscriptions → 403', r.status === 403, r.status);
    await setPerms(['view_reports']);
    r = await api(`/subscriptions/academy/${acadA._id}`, { token: tAdmin });
    check('قائمة اشتراكات الأكاديمية: مشرف معه view_reports → 200', r.status === 200, r.status);
    await setPerms(['record_subscriptions']);
    r = await api(`/subscriptions/academy/${acadA._id}`, { token: tAdmin });
    check('قائمة اشتراكات الأكاديمية: مشرف معه record_subscriptions → 200', r.status === 200, r.status);
    r = await api(`/subscriptions/academy/${acadB._id}`, { token: tAdmin });
    check('قائمة اشتراكات أكاديمية أخرى → 403', r.status === 403, r.status);

    r = await api(`/subscriptions/academy/${acadA._id}/player-status`, { token: tAdmin });
    check('حالة اشتراكات اللاعبين (player-status) للمشرف → 200', r.status === 200, r.status);
    r = await api(`/subscriptions/academy/${acadB._id}/player-status`, { token: tAdmin });
    check('player-status لأكاديمية أخرى → 403', r.status === 403, r.status);

    await setPerms(['view_reports']);
    r = await api('/expenses', { token: tAdmin });
    check('المصروفات: مشرف معه view_reports فقط → 403', r.status === 403, r.status);
    await setPerms(['view_dashboard_revenue']);
    r = await api('/expenses', { token: tAdmin });
    check('المصروفات: مشرف معه view_dashboard_revenue فقط → 403', r.status === 403, r.status);
    await setPerms(['view_reports', 'view_dashboard_revenue']);
    r = await api(`/expenses?academyId=${acadB._id}`, { token: tAdmin });
    const exp = r.body?.data || [];
    check('المصروفات: مشرف معه الصلاحيتين → 200 ومصروفات أكاديميته فقط (حتى لو طلب أكاديمية أخرى)',
      r.status === 200 && exp.length === 1 && exp[0].name === 'إيجار أ', { status: r.status, exp });
    r = await api('/expenses', { method: 'POST', token: tAdmin, body: { name: 'x', amount: 1, date: '2026-12-02', category: 'rent' } });
    check('المشرف لا يضيف مصروفات → 403', r.status === 403, r.status);
    r = await api('/expenses/report?startDate=2026-12-01&endDate=2026-12-31', { token: tAdmin });
    check('تقرير المصروفات التفصيلي يبقى للمدير فقط → 403', r.status === 403, r.status);
    r = await api(`/expenses/${new mongoose.Types.ObjectId()}`, { token: tAdmin });
    check('قراءة مصروف منفرد تبقى للمدير فقط → 403', r.status === 403, r.status);
    r = await api('/expenses', { token: tOwner });
    check('مدير الأكاديمية يقرأ المصروفات كما كان → 200', r.status === 200 && (r.body?.data || []).length === 1, r.status);
    r = await api('/expenses', { token: tSuper });
    check('السوبر أدمن على /expenses بدون تغيير (403 كما كان)', r.status === 403, r.status);

    const bLogin = await login('admin.b@nosait-test.com');
    r = await api(`/subscriptions/academy/${acadA._id}`, { token: bLogin.body.token });
    check('مشرف أكاديمية ب لا يقرأ اشتراكات أكاديمية أ → 403', r.status === 403, r.status);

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
