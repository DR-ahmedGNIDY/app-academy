/**
 * يحوّل اشتراكات المنصة القديمة (AcademySubscription.history) إلى سطور في سجل
 * الاشتراكات: غير مدفوعة وبلا مبلغ، ليعلّم Super Admin المدفوع منها بنفسه.
 *
 * لا يغيّر أي اشتراك. آمن للتكرار (فهرس فريد academyId + historyAt).
 *   node scripts/backfill_platform_subscription_records.js          ← عرض فقط
 *   node scripts/backfill_platform_subscription_records.js --apply  ← كتابة
 */
require('dotenv').config();
const mongoose = require('mongoose');
const Academy = require('../src/models/academy.model');
const AcademySubscription = require('../src/models/academySubscription.model');
const Record = require('../src/models/platformSubscriptionRecord.model');
const { recordsFromHistory } = require('../src/utils/platformSubscriptions');

const apply = process.argv.includes('--apply');

(async () => {
  if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI غير موجود في البيئة');
  await mongoose.connect(process.env.MONGODB_URI, { dbName: 'basketball_academy', autoIndex: apply });
  if (apply) await Record.init(); // الفهارس الفريدة قبل الكتابة

  const academies = new Map(
    (await Academy.find({}).select('name currency').lean()).map((a) => [String(a._id), a])
  );
  let created = 0;
  let skipped = 0;
  for (const sub of await AcademySubscription.find({}).lean()) {
    const academy = academies.get(String(sub.academyId));
    if (!academy) continue;
    for (const row of recordsFromHistory(sub, academy)) {
      const exists = await Record.exists({ academyId: row.academyId, historyAt: row.historyAt });
      if (exists) { skipped += 1; continue; }
      if (apply) await Record.create(row);
      created += 1;
      console.log(`${apply ? '➕' : '🔎'} ${row.date} | ${row.academyName} | ${row.maxPlayers} لاعب | ${row.durationMonths} شهر | ${row.currency}`);
    }
  }
  console.log(`${apply ? 'تم إنشاء' : 'سيتم إنشاء'} ${created} سطر، وتخطّي ${skipped} موجود${apply ? '' : ' — عرض فقط، أضف --apply للكتابة'}`);
  await mongoose.disconnect();
})().catch((err) => {
  console.error('❌', err.message);
  process.exit(1);
});
