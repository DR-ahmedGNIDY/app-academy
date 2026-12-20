const mongoose = require('mongoose');

/**
 * يضيف branchId للموديل ويملأه تلقائياً لو السجل اتعمل من غير فرع.
 * ده صمّام أمان: التطبيقات القديمة ومسارات الكود اللي لسه ما بتبعتش الفرع
 * ما يطلعش منها بيانات "يتيمة" من غير فرع.
 *
 * options.from:
 *   'academy' → الفرع الرئيسي للأكاديمية (اللاعب: فرع مجموعته لو الأكاديمية متعددة الفروع)
 *   'player'  → فرع اللاعب (localField = 'playerId')
 *   'staff'   → فرع الموظف (localField = 'staffId')
 *   'none'    → الحقل بس من غير تعبئة (سجل النشاط والإشعارات: الكود هو اللي يحدده)
 * options.allowGeneral: null الصريح معناه "عام على الأكاديمية" (المصروفات والمباريات)،
 *   فمش بيتملى غير لو الحقل مش متبعت خالص.
 *
 * ملحوظة: bulkWrite و updateMany مش بيعدّوا على hooks الـ documents؛ دول بيتظبطوا
 * صراحةً في الكنترولرات (المرحلة 2)، وسكربت التهجير بيملا أي فراغ.
 */
function branchPlugin(schema, opts = {}) {
  const { from = 'academy', localField = null, groupField = null, allowGeneral = false } = opts;

  schema.add({ branchId: { type: mongoose.Schema.Types.ObjectId, ref: 'Branch' } });
  schema.index({ academyId: 1, branchId: 1 });

  if (from === 'none') return;

  const idOrNull = (v) => {
    if (!v) return null;
    if (v._id) return v._id; // مستند populated
    return mongoose.isValidObjectId(v) ? v : null; // يستبعد {$in: ...} وغيرها
  };

  async function resolveBranchId(academyId, sourceId, groupId) {
    const { getAcademyBranchInfo } = require('../../utils/branchCache');
    const info = await getAcademyBranchInfo(academyId);
    if (!info) return null;
    // أكاديمية بفرع واحد: الفرع الرئيسي من الكاش من غير أي query.
    if (info.count > 1) {
      let ref = null;
      if (from === 'player' && sourceId) {
        ref = await mongoose.model('Player').findById(sourceId).select('branchId').lean();
      } else if (from === 'staff' && sourceId) {
        ref = await mongoose.model('Staff').findById(sourceId).select('branchId').lean();
      } else if (from === 'academy' && groupId) {
        ref = await mongoose.model('Group').findById(groupId).select('branchId').lean();
      }
      if (ref && ref.branchId) return ref.branchId;
    }
    return info.mainBranchId;
  }

  // create / save / insertMany (insertMany بيعمل validate لكل مستند).
  schema.pre('validate', async function () {
    if (this.branchId) return;
    if (allowGeneral && this.branchId === null) return;
    const academyId = idOrNull(this.academyId);
    if (!academyId) return;
    const branchId = await resolveBranchId(
      academyId,
      localField ? idOrNull(this.get(localField)) : null,
      groupField ? idOrNull(this.get(groupField)) : null
    );
    if (branchId) this.branchId = branchId;
  });

  // upsert (مثلاً المرتبات وحضور الموظفين): السجل الجديد ياخد الفرع عن طريق
  // $setOnInsert؛ السجل الموجود ما يتغيّرش فرعه.
  async function upsertHook() {
    const options = this.getOptions ? this.getOptions() : {};
    if (!options.upsert) return;
    const update = this.getUpdate() || {};
    const has = (obj) => !!obj && Object.prototype.hasOwnProperty.call(obj, 'branchId');
    if (has(update) || has(update.$set) || has(update.$setOnInsert)) return;

    const filter = this.getFilter() || {};
    const pick = (key) => idOrNull(
      filter[key] ?? update[key] ?? update.$set?.[key] ?? update.$setOnInsert?.[key]
    );
    const academyId = pick('academyId');
    if (!academyId) return;
    const branchId = await resolveBranchId(
      academyId,
      localField ? pick(localField) : null,
      groupField ? pick(groupField) : null
    );
    if (!branchId) return;
    update.$setOnInsert = { ...(update.$setOnInsert || {}), branchId };
    this.setUpdate(update);
  }
  schema.pre('findOneAndUpdate', upsertHook);
  schema.pre('updateOne', upsertHook);
}

module.exports = branchPlugin;
