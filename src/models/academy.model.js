const mongoose = require('mongoose');

const academySchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: [true, 'اسم الأكاديمية مطلوب'],
      trim: true,
      minlength: [2, 'الاسم يجب أن يكون حرفين على الأقل'],
      maxlength: [150, 'الاسم لا يمكن أن يتجاوز 150 حرف'],
    },
    logo_url: {
      type: String,
      default: null,
    },
    logo_public_id: {
      type: String,
      default: null,
      select: false,
    },
    phone: {
      type: String,
      required: [true, 'رقم الهاتف مطلوب'],
      trim: true,
      match: [/^[0-9+\-\s()]{7,20}$/, 'رقم الهاتف غير صحيح'],
    },
    // رقم واتساب المتجر — تُرسَل إليه طلبات الشراء. اختياري وهجرة آمنة:
    // إذا لم يُضبط تقع رسالة الشراء تلقائياً على phone (fallback في الـ controller).
    storeWhatsApp: {
      type: String,
      trim: true,
      default: '',
      match: [/^[0-9+\-\s()]{0,20}$/, 'رقم واتساب المتجر غير صحيح'],
    },
    address: {
      type: String,
      required: [true, 'العنوان مطلوب'],
      trim: true,
      maxlength: [300, 'العنوان لا يمكن أن يتجاوز 300 حرف'],
    },
    // روابط التواصل الاجتماعي — اختيارية، تظهر للاعب في لوحة التحكم الخاصة به إن وُجدت.
    websiteUrl: {
      type: String,
      trim: true,
      default: '',
    },
    facebookUrl: {
      type: String,
      trim: true,
      default: '',
    },
    tiktokUrl: {
      type: String,
      trim: true,
      default: '',
    },
    instagramUrl: {
      type: String,
      trim: true,
      default: '',
    },
    // تخصيص بطاقة اللاعب — لون البطاقة وشعارها النصي، اختياريان لكل أكاديمية.
    cardColor: {
      type: String,
      enum: { values: ['navy', 'red', 'orange', 'black'], message: 'لون البطاقة غير صحيح' },
      default: 'navy',
    },
    cardSlogan: {
      type: String,
      trim: true,
      maxlength: [40, 'شعار البطاقة لا يمكن أن يتجاوز 40 حرف'],
      default: 'معًا نحو القمة',
    },
    currency: {
      type: String,
      // العملة تُشتق من دولة الأكاديمية (كل الدول العربية) — نسمح بكل عملاتها
      // + USD للمرونة/التوافق مع الأكاديميات القديمة.
      enum: {
        values: [
          'EGP', 'SAR', 'AED', 'KWD', 'QAR', 'BHD', 'OMR', 'JOD', 'LBP', 'SYP',
          'IQD', 'ILS', 'YER', 'LYD', 'TND', 'DZD', 'MAD', 'MRU', 'SDG', 'SOS',
          'DJF', 'KMF', 'USD',
        ],
        message: 'العملة غير صحيحة',
      },
      // الأكاديميات الحالية تبقى على الجنيه المصري (هجرة آمنة)
      default: 'EGP',
    },
    // الرياضات الموجودة بالأكاديمية (Multi-sport support).
    // الفورم الأونلاين العام لتسجيل اللاعبين (/join/:code). مقفول افتراضياً.
    // sports فارغة = كل رياضات الأكاديمية.
    onlineRegistration: {
      enabled: { type: Boolean, default: false },
      code: { type: String, default: undefined },
      sports: { type: [String], default: [] },
      welcomeMessage: { type: String, trim: true, maxlength: 300, default: '' },
    },
    // قائمة نصية حرّة قابلة للتوسعة مستقبلاً بأي رياضة.
    // الأكاديميات الحالية تُهاجَر تلقائياً إلى رياضة واحدة فيستمر النظام كما هو.
    sports: {
      type: [String],
      default: ['كرة سلة'],
      validate: {
        validator: function (arr) {
          return (
            Array.isArray(arr) &&
            arr.length > 0 &&
            arr.every((s) => typeof s === 'string' && s.trim().length > 0)
          );
        },
        message: 'يجب اختيار رياضة واحدة على الأقل',
      },
    },
    // بنود التقييم المخصّصة (حتى 8). غيابها = البنود الخمسة الافتراضية.
    // البند المحذوف يبقى isActive:false علشان تاريخ التقييمات.
    evaluationCriteria: {
      type: [
        new mongoose.Schema(
          {
            key: { type: String, required: true, trim: true },
            label: { type: String, required: true, trim: true, maxlength: 40 },
            order: { type: Number, default: 0 },
            isActive: { type: Boolean, default: true },
          },
          { _id: false }
        ),
      ],
      default: undefined,
    },
    isActive: {
      type: Boolean,
      default: true,
    },
  },
  {
    timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
    toJSON: {
      virtuals: true,
      transform: function (doc, ret) {
        ret._id = ret._id.toString();
        delete ret.__v;
        delete ret.logo_public_id;
        return ret;
      },
    },
  }
);

academySchema.virtual('player_count', {
  ref: 'Player',
  localField: '_id',
  foreignField: 'academyId',
  count: true,
});

academySchema.index({ name: 'text' });
// كود الفورم الأونلاين العام (/join/:code) — فريد للأكاديميات التي فعّلته.
academySchema.index({ 'onlineRegistration.code': 1 }, { unique: true, sparse: true });
academySchema.index({ isActive: 1 });

const Academy = mongoose.model('Academy', academySchema);
module.exports = Academy;
