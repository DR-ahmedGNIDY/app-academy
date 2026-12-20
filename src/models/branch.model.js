const mongoose = require('mongoose');

// فرع داخل الأكاديمية: الأكاديمية ← الفرع ← المجموعة ← اللاعب.
// لكل أكاديمية فرع رئيسي واحد بالظبط (isMain). التسجيل وإنشاء الأكاديمية وسكربت
// التهجير بيعملوه، وهو الفرع الافتراضي لأي بيانات تتسجّل من غير فرع.
// الفرع ما بيتمسحش: بيتوقف (isActive=false) عشان تاريخه يفضل سليم.
const branchSchema = new mongoose.Schema(
  {
    academyId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Academy',
      required: [true, 'الأكاديمية مطلوبة'],
    },
    name: {
      type: String,
      required: [true, 'اسم الفرع مطلوب'],
      trim: true,
      minlength: [2, 'اسم الفرع يجب أن يكون حرفين على الأقل'],
      maxlength: [100, 'اسم الفرع لا يمكن أن يتجاوز 100 حرف'],
    },
    address: { type: String, trim: true, maxlength: 300, default: '' },
    phone: { type: String, trim: true, maxlength: 30, default: '' },
    whatsapp: { type: String, trim: true, maxlength: 30, default: '' },
    isMain: { type: Boolean, default: false },
    order: { type: Number, default: 0 },
    isActive: { type: Boolean, default: true },
  },
  {
    timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
    toJSON: {
      transform(doc, ret) {
        ret._id = ret._id.toString();
        delete ret.__v;
        return ret;
      },
    },
  }
);

branchSchema.index({ academyId: 1, order: 1 });
// اسم الفرع مميّز داخل الأكاديمية (شامل الفروع الموقوفة — تتفعّل تاني بدل التكرار).
branchSchema.index({ academyId: 1, name: 1 }, { unique: true });
// فرع رئيسي واحد بس لكل أكاديمية — حتى لو طلبين جم في نفس اللحظة.
branchSchema.index(
  { academyId: 1, isMain: 1 },
  { unique: true, partialFilterExpression: { isMain: true } }
);

// أي تغيير في فروع أكاديمية يمسح الكاش بتاعها (عدد الفروع والفرع الرئيسي).
function invalidate(doc) {
  if (!doc || !doc.academyId) return;
  // require متأخر لتفادي الاستدعاء الدائري (الكاش بيستخدم الموديل ده).
  require('../utils/branchCache').invalidateAcademyBranches(doc.academyId);
}
branchSchema.post('save', invalidate);
branchSchema.post('findOneAndUpdate', invalidate);

const Branch = mongoose.model('Branch', branchSchema);
module.exports = Branch;
