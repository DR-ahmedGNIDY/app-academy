/**
 * تهجير الفروع (المرحلة 1) — آمن، ويتعاد أي عدد من المرات.
 *
 * بيعمل:
 *   1) "الفرع الرئيسي" لكل أكاديمية ملهاش فرع رئيسي (بعنوانها وتليفونها).
 *   2) يربط كل البيانات القديمة اللي من غير فرع:
 *      - اللاعبين/المجموعات/الموظفين/طلبات التسجيل/المصروفات/المباريات/سجل النشاط/الإشعارات
 *        → الفرع الرئيسي (اللاعب في أكاديمية متعددة الفروع → فرع مجموعته لو ليها فرع).
 *      - الاشتراكات/الحضور/التقييمات/طلبات المتجر/تقييمات التمرين/إحصائيات المباريات
 *        → فرع اللاعب.
 *      - المرتبات/السلف/حضور الموظفين → فرع الموظف.
 *   3) حسابات الموظفين القديمة → "كل الفروع" (مفيش حاجة بتتغير عند حد).
 *
 * ما بيعملش:
 *   - ما بيمسحش ولا بيعدّل أي حقل غير branchId / branchAccess / branchIds.
 *   - ما بيغيّرش فرع أي سجل عنده فرع بالفعل.
 *   - المصروفات/المباريات/السجل/الإشعارات اللي branchId فيها null صريح (= عام) بتفضل عامة.
 *
 * الاستخدام (من backend/ ومعاه .env):
 *   node scripts/migrate_branches.js           ← تجربة: بيعدّ بس ومن غير أي كتابة
 *   node scripts/migrate_branches.js --apply   ← تنفيذ
 * قاعدة البيانات: MONGO_DB_NAME لو موجودة، وإلا 'basketball_academy' (نفس السيرفر).
 */
require('dotenv').config();
const mongoose = require('mongoose');

const APPLY = process.argv.includes('--apply');
const DB_NAME = process.env.MONGO_DB_NAME || 'basketball_academy';

const Branch = require('../src/models/branch.model');
const User = require('../src/models/user.model');
const { ensureMainBranch } = require('../src/utils/branchCache');

const m = (file) => require(`../src/models/${file}.model`);

// [الموديل، الاسم، المصدر، onlyMissing]
// onlyMissing: نملا الحقل الغايب بس (null صريح = عام، ما نلمسوش).
const TARGETS = [
  [m('player'), 'اللاعبين', 'group', false],
  [m('group'), 'المجموعات', 'main', false],
  [m('staff'), 'الموظفين', 'main', false],
  [m('registrationRequest'), 'طلبات التسجيل', 'main', false],
  [m('expense'), 'المصروفات', 'main', true],
  [m('match'), 'المباريات', 'main', true],
  [m('activity'), 'سجل النشاط', 'main', true],
  [m('notification'), 'الإشعارات', 'main', true],
  [m('subscription'), 'الاشتراكات', 'player', false],
  [m('attendance'), 'الحضور', 'player', false],
  [m('evaluation'), 'التقييمات', 'player', false],
  [m('storeOrder'), 'طلبات المتجر', 'player', false],
  [m('trainingRating'), 'تقييمات التمرين', 'player', false],
  [m('matchStat'), 'إحصائيات المباريات', 'player', false],
  [m('payroll'), 'المرتبات', 'staff', false],
  [m('salaryAdvance'), 'السلف', 'staff', false],
  [m('staff_attendance'), 'حضور الموظفين', 'staff', false],
];

const missingFilter = (onlyMissing) =>
  onlyMissing ? { branchId: { $exists: false } } : { branchId: null };

// يربط السجلات الناقصة بفرع مصدرها (اللاعب/الموظف/المجموعة)، والباقي للفرع الرئيسي.
async function linkBySource(Model, filter, sourceField, SourceModel, mainId) {
  let done = 0;
  const sourceIds = await Model.collection.distinct(sourceField, filter);
  if (sourceIds.length) {
    const sources = await SourceModel.collection
      .find({ _id: { $in: sourceIds.filter(Boolean) }, branchId: { $ne: null } })
      .project({ branchId: 1 })
      .toArray();
    const byBranch = new Map();
    for (const s of sources) {
      const key = String(s.branchId);
      if (!byBranch.has(key)) byBranch.set(key, { branchId: s.branchId, ids: [] });
      byBranch.get(key).ids.push(s._id);
    }
    for (const { branchId, ids } of byBranch.values()) {
      const r = await Model.collection.updateMany(
        { ...filter, [sourceField]: { $in: ids } },
        { $set: { branchId } }
      );
      done += r.modifiedCount;
    }
  }
  const rest = await Model.collection.updateMany(filter, { $set: { branchId: mainId } });
  return done + rest.modifiedCount;
}

(async () => {
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    console.error('❌ MONGODB_URI غير موجود في البيئة');
    process.exit(1);
  }
  await mongoose.connect(uri, { dbName: DB_NAME });
  console.log(`✅ متصل: ${mongoose.connection.host} / ${DB_NAME}`);
  console.log(APPLY ? '⚙️  وضع التنفيذ (--apply)\n' : '🔍 وضع التجربة — مفيش أي كتابة. للتنفيذ: --apply\n');

  if (APPLY) {
    // الفهارس الفريدة (فرع رئيسي واحد/اسم مميّز) لازم تكون موجودة قبل الإنشاء.
    await Branch.createIndexes();
  }

  const academies = await mongoose.connection.db
    .collection('academies')
    .find({})
    .project({ name: 1, isActive: 1 })
    .toArray();
  const academyIds = new Set(academies.map((a) => String(a._id)));
  const nameOf = new Map(academies.map((a) => [String(a._id), a.name]));

  // 1) الفرع الرئيسي
  const mains = await Branch.find({ isMain: true }).select('academyId').lean();
  const mainOf = new Map(mains.map((b) => [String(b.academyId), b._id]));
  const needMain = academies.filter((a) => !mainOf.has(String(a._id)));
  console.log(`الأكاديميات: ${academies.length} — منها ${needMain.length} محتاجة "الفرع الرئيسي"`);
  if (APPLY) {
    for (const a of needMain) {
      const main = await ensureMainBranch(a._id);
      if (main) mainOf.set(String(a._id), main._id);
    }
    console.log(`✅ اتعمل الفرع الرئيسي لـ ${needMain.length} أكاديمية`);
  }

  const branchCounts = new Map(
    (await Branch.aggregate([{ $group: { _id: '$academyId', n: { $sum: 1 } } }]))
      .map((r) => [String(r._id), r.n])
  );

  // 2) ربط البيانات
  const Player = m('player');
  const Staff = m('staff');
  const Group = m('group');
  const summary = [];
  let orphansTotal = 0;
  const touchedAcademies = new Map();

  for (const [Model, label, source, onlyMissing] of TARGETS) {
    const miss = missingFilter(onlyMissing);
    const perAcademy = await Model.collection.aggregate([
      { $match: miss },
      { $group: { _id: '$academyId', n: { $sum: 1 } } },
    ]).toArray();

    let pending = 0;
    let fixed = 0;
    let orphans = 0;
    for (const row of perAcademy) {
      const aid = row._id ? String(row._id) : null;
      if (!aid || !academyIds.has(aid)) {
        orphans += row.n; // من غير أكاديمية أو أكاديميته مش موجودة
        continue;
      }
      pending += row.n;
      touchedAcademies.set(aid, (touchedAcademies.get(aid) || 0) + row.n);
      if (!APPLY) continue;

      const mainId = mainOf.get(aid);
      if (!mainId) continue;
      const filter = { academyId: row._id, ...miss };
      const multi = (branchCounts.get(aid) || 1) > 1;
      if (!multi || source === 'main') {
        const r = await Model.collection.updateMany(filter, { $set: { branchId: mainId } });
        fixed += r.modifiedCount;
      } else if (source === 'group') {
        fixed += await linkBySource(Model, filter, 'groupId', Group, mainId);
      } else if (source === 'player') {
        fixed += await linkBySource(Model, filter, 'playerId', Player, mainId);
      } else if (source === 'staff') {
        fixed += await linkBySource(Model, filter, 'staffId', Staff, mainId);
      }
    }
    orphansTotal += orphans;
    summary.push({ label, pending, fixed, orphans });
  }

  // 3) حسابات الموظفين → كل الفروع
  const usersFilter = { branchAccess: { $exists: false } };
  const usersPending = await User.collection.countDocuments(usersFilter);
  let usersFixed = 0;
  if (APPLY && usersPending) {
    const r = await User.collection.updateMany(usersFilter, {
      $set: { branchAccess: 'all', branchIds: [] },
    });
    usersFixed = r.modifiedCount;
  }

  console.log('\nالبيانات اللي من غير فرع:');
  console.log('النوع'.padEnd(22) + 'محتاجة ربط'.padEnd(14) + (APPLY ? 'اتربطت'.padEnd(10) : '') + 'من غير أكاديمية');
  for (const s of summary) {
    console.log(
      s.label.padEnd(22) + String(s.pending).padEnd(14)
      + (APPLY ? String(s.fixed).padEnd(10) : '') + String(s.orphans)
    );
  }
  console.log(`حسابات المستخدمين`.padEnd(22) + String(usersPending).padEnd(14) + (APPLY ? String(usersFixed).padEnd(10) : '') + '0');

  if (touchedAcademies.size) {
    console.log('\nحسب الأكاديمية:');
    for (const [aid, n] of [...touchedAcademies.entries()].sort((a, b) => b[1] - a[1])) {
      console.log(`  ${nameOf.get(aid) || aid}: ${n} سجل`);
    }
  }

  if (APPLY) {
    // تأكيد: مفيش سجل باقي من غير فرع (غير اللي ملهوش أكاديمية).
    let left = 0;
    for (const [Model, , , onlyMissing] of TARGETS) {
      left += await Model.collection.countDocuments({
        ...missingFilter(onlyMissing),
        academyId: { $in: academies.map((a) => a._id) },
      });
    }
    console.log(left === 0
      ? '\n✅ اكتمل التهجير — كل البيانات مربوطة بفرع'
      : `\n⚠️ لسه ${left} سجل من غير فرع — راجع الأخطاء فوق`);
    if (orphansTotal) console.log(`ℹ️ ${orphansTotal} سجل قديم من غير أكاديمية موجودة — اتسابوا زي ما هم`);
    // فهارس branchId الجديدة (createIndexes بتضيف الناقص بس، وما بتمسحش أي فهرس).
    let indexWarnings = 0;
    for (const Model of [...TARGETS.map((t) => t[0]), User]) {
      try {
        await Model.createIndexes();
      } catch (e) {
        indexWarnings += 1;
        console.warn(`⚠️ فهرس ${Model.modelName}: ${e.message}`);
      }
    }
    console.log(indexWarnings ? `⚠️ الفهارس: ${indexWarnings} تحذير (البيانات اتهجّرت سليمة)` : '✅ الفهارس جاهزة');
  }

  await mongoose.disconnect();
  process.exit(0);
})().catch(async (err) => {
  console.error('❌ فشل التهجير:', err);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});
