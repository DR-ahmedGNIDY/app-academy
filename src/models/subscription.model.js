const mongoose = require('mongoose');
const branchPlugin = require('./plugins/branchPlugin');
const { PAYMENT_METHODS, paymentState } = require('../utils/subscriptionPayments');
const { FREEZE_REASONS, freezeState } = require('../utils/subscriptionFreeze');

// فترة تجميد (إصابة/سفر…). endDate حصري = بداية يوم الرجوع. تمديد نهاية
// الاشتراك يتم في الـ controller لحظة التجميد.
const freezeSchema = new mongoose.Schema(
  {
    startDate: { type: Date, required: true },
    endDate: { type: Date, required: true },
    days: { type: Number, required: true, min: 0 },
    reason: { type: String, enum: FREEZE_REASONS, default: 'other' },
    note: { type: String, trim: true, maxlength: 200 },
    createdByName: { type: String, trim: true, default: '' },
    endedEarlyAt: { type: Date, default: null },
  },
  { _id: true }
);

// دفعة واحدة من مبلغ الاشتراك (دفع جزئي / أقساط).
const paymentSchema = new mongoose.Schema(
  {
    amount: {
      type: Number,
      required: [true, 'مبلغ الدفعة مطلوب'],
      min: [0.01, 'مبلغ الدفعة يجب أن يكون أكبر من صفر'],
    },
    date: { type: Date, default: Date.now },
    method: { type: String, enum: PAYMENT_METHODS, default: 'cash' },
    note: { type: String, trim: true, maxlength: [200, 'ملاحظة الدفعة طويلة جداً'] },
    recordedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    recordedByName: { type: String, trim: true, default: '' },
    // رقم الإيصال (تسلسل لكل أكاديمية). القديم يُرقَّم عند أول طلب لإيصاله.
    receiptNo: { type: Number, default: null },
    // رابط مشاركة صورة الإيصال (واتساب) — يُحذف بعد 60 يوماً بمهمة دورية.
    shareToken: { type: String },
    shareImageUrl: { type: String },
    shareImagePublicId: { type: String },
    shareExpiresAt: { type: Date },
  },
  { _id: true }
);

const subscriptionSchema = new mongoose.Schema(
  {
    academyId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Academy',
      required: [true, 'معرّف الأكاديمية مطلوب'],
    },
    playerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Player',
      required: [true, 'معرّف اللاعب مطلوب'],
    },
    type: {
      type: String,
      enum: {
        values: ['NEW_SUBSCRIPTION', 'RENEWAL'],
        message: 'نوع الاشتراك يجب أن يكون NEW_SUBSCRIPTION أو RENEWAL',
      },
      required: [true, 'نوع الاشتراك مطلوب'],
    },
    amount: {
      type: Number,
      required: [true, 'مبلغ الاشتراك مطلوب'],
      min: [0, 'مبلغ الاشتراك لا يمكن أن يكون سالباً'],
    },
    startDate: {
      type: Date,
      required: [true, 'تاريخ بداية الاشتراك مطلوب'],
    },
    endDate: {
      type: Date,
      required: [true, 'تاريخ نهاية الاشتراك مطلوب'],
      validate: {
        validator: function (value) {
          return value > this.startDate;
        },
        message: 'تاريخ النهاية يجب أن يكون بعد تاريخ البداية',
      },
    },
    // عدد حصص الاشتراك (اختياري). عند استهلاكها ينتهي الاشتراك حتى لو لم ينتهِ تاريخه.
    sessionsLimit: {
      type: Number,
      default: null,
      min: [1, 'عدد الحصص يجب أن يكون 1 على الأقل'],
      max: [365, 'عدد الحصص كبير جداً'],
    },
    // لحظة استهلاك آخر حصة (null = لم تُستهلك). النهاية الفعلية = exhaustedAt ?? endDate.
    exhaustedAt: {
      type: Date,
      default: null,
    },
    notes: {
      type: String,
      trim: true,
      maxlength: [500, 'الملاحظات لا يمكن أن تتجاوز 500 حرف'],
    },
    // سجل الدفعات. غياب الحقل (اشتراك قديم) = مدفوع بالكامل يوم الإنشاء.
    payments: {
      type: [paymentSchema],
      default: undefined,
    },
    // فترات التجميد (لا تُحسب أيامها غياباً).
    freezes: {
      type: [freezeSchema],
      default: undefined,
    },
    // مجموع payments (مُخزَّن لتسريع تقارير المديونيات). غيابه = amount.
    paidAmount: {
      type: Number,
      min: [0, 'المبلغ المدفوع لا يمكن أن يكون سالباً'],
    },
    // الخصم: amount = المطلوب بعد الخصم، baseAmount = السعر قبله.
    // غيابهما (اشتراك قديم أو بلا خصم) = لا خصم.
    baseAmount: {
      type: Number,
      min: [0, 'السعر الأصلي لا يمكن أن يكون سالباً'],
      default: undefined,
    },
    discount: {
      type: new mongoose.Schema(
        {
          amount: { type: Number, required: true, min: [0, 'الخصم لا يمكن أن يكون سالباً'] },
          reason: { type: String, trim: true, maxlength: [100, 'سبب الخصم طويل جداً'], default: '' },
          byName: { type: String, trim: true, default: '' },
        },
        { _id: false }
      ),
      default: undefined,
    },
  },
  {
    timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
    toJSON: {
      virtuals: true,
      transform: function (doc, ret) {
        ret._id = ret._id.toString();
        ret.academyId = ret.academyId?.toString();

        // إذا كان playerId مُحمَّلاً (populated object) نحتفظ به كـ object
        // ونحوّل فقط الـ _id الداخلي إلى string
        // إذا كان ObjectId عادياً نحوّله إلى string
        if (ret.playerId && typeof ret.playerId === 'object' && ret.playerId._id !== undefined) {
          // populated — stringify the nested _id only
          ret.playerId._id = ret.playerId._id?.toString();
        } else if (ret.playerId) {
          ret.playerId = ret.playerId.toString();
        }

        // حالة الدفع — القديم بلا paidAmount يظهر مدفوعاً بالكامل.
        Object.assign(ret, paymentState(ret));
        // حالة التجميد: frozen | scheduled | null + التجميد المفتوح.
        Object.assign(ret, freezeState(ret));
        ret.freezes = (ret.freezes || []).map((f) => ({ ...f, _id: f._id?.toString() }));
        ret.payments = (ret.payments || []).map(({ shareImagePublicId, shareToken, ...p }) => ({
          ...p,
          _id: p._id?.toString(),
          recordedBy: p.recordedBy?.toString() ?? null,
        }));

        delete ret.__v;
        return ret;
      },
    },
  }
);

// Virtuals
subscriptionSchema.virtual('isActive').get(function () {
  return !this.exhaustedAt && new Date() <= this.endDate;
});

subscriptionSchema.virtual('status').get(function () {
  return !this.exhaustedAt && new Date() <= this.endDate ? 'active' : 'expired';
});

// Indexes
subscriptionSchema.index({ playerId: 1 });
subscriptionSchema.index({ academyId: 1 });
subscriptionSchema.index({ academyId: 1, playerId: 1 });
subscriptionSchema.index({ endDate: 1 });
subscriptionSchema.index({ type: 1 });
subscriptionSchema.index({ academyId: 1, paidAmount: 1 });
// صفحة الإيصال العامة تبحث بالـ token، ومهمة التنظيف بتاريخ الانتهاء.
subscriptionSchema.index({ 'payments.shareToken': 1 }, { sparse: true });
subscriptionSchema.index({ 'payments.shareExpiresAt': 1 }, { sparse: true });

// الفروع: فرع اللاعب وقت الاشتراك (يفضل كده حتى لو اللاعب اتنقل).
subscriptionSchema.plugin(branchPlugin, { from: 'player', localField: 'playerId' });

const Subscription = mongoose.model('Subscription', subscriptionSchema);
module.exports = Subscription;
