const mongoose = require('mongoose');
const branchPlugin = require('./plugins/branchPlugin');

const groupSchema = new mongoose.Schema(
  {
    academyId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Academy',
      required: [true, 'معرّف الأكاديمية مطلوب'],
    },
    name: {
      type: String,
      required: [true, 'اسم المجموعة مطلوب'],
      trim: true,
      minlength: [2, 'الاسم يجب أن يكون حرفين على الأقل'],
      maxlength: [150, 'الاسم لا يمكن أن يتجاوز 150 حرف'],
    },
    capacity: {
      type: Number,
      min: [1, 'السعة القصوى يجب أن تكون 1 على الأقل'],
      default: null,
    },
    isActive: {
      type: Boolean,
      default: true,
    },
    // ترتيب العرض داخل الأكاديمية (سحب وإفلات). إضافي ومتوافق — الافتراضي 0.
    order: {
      type: Number,
      default: 0,
    },
    // مدرب المجموعة (اختياري) — موظف من نفس الأكاديمية.
    coachId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Staff',
      default: null,
    },
    // سعر اشتراك خاص بالمجموعة (اختياري): يملأ مبلغ الاشتراك تلقائياً عند
    // تسجيل/تجديد اشتراك لاعب في المجموعة، ويبقى قابلاً للتعديل.
    customPriceEnabled: {
      type: Boolean,
      default: false,
    },
    customPrice: {
      type: Number,
      min: [0, 'سعر المجموعة لا يمكن أن يكون سالباً'],
      default: null,
    },
  },
  {
    timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
    toJSON: {
      virtuals: true,
      transform: function (doc, ret) {
        ret._id = ret._id.toString();
        ret.academyId = ret.academyId?.toString();
        // المدرب مُعبَّأ (populate) ⇒ coachId نص + coachName؛ وإلا نص أو null.
        const coach = ret.coachId;
        if (coach && typeof coach === 'object' && coach.fullName !== undefined) {
          ret.coachName = coach.fullName;
          ret.coachId = String(coach._id);
        } else {
          ret.coachId = coach ? String(coach) : null;
          ret.coachName = ret.coachName ?? null;
        }
        ret.customPriceEnabled = ret.customPriceEnabled === true;
        ret.customPrice = ret.customPrice ?? null;
        delete ret.__v;
        return ret;
      },
    },
  }
);

groupSchema.index({ academyId: 1 });
groupSchema.index({ academyId: 1, order: 1 });

// الفروع: المجموعة تابعة لفرع.
groupSchema.plugin(branchPlugin, { from: 'academy' });

const Group = mongoose.model('Group', groupSchema);
module.exports = Group;
