const mongoose = require('mongoose');

// سجل اشتراكات الأكاديميات في المنصة: سطر لكل تفعيل/تجديد، وهو مصدر إيرادات
// Nosait. لا علاقة له بمدفوعات اللاعبين (Subscription). لا يُحذف: يُلغى (voided).
const schema = new mongoose.Schema(
  {
    academyId: { type: mongoose.Schema.Types.ObjectId, ref: 'Academy', required: true },
    academyName: { type: String, default: '' },
    kind: { type: String, enum: ['new', 'renewal'], default: 'new' },
    // الباقة المختارة؛ maxPlayers قد يختلف عنها (باقة 300 معدّلة إلى 400).
    packageSize: { type: Number, default: null },
    maxPlayers: { type: Number, required: true },
    durationMonths: { type: Number, default: null },
    startDate: { type: Date, required: true },
    endDate: { type: Date, required: true },
    portalIncluded: { type: Boolean, default: false },
    currency: { type: String, enum: ['EGP', 'USD'], required: true },
    amount: { type: Number, min: 0, default: null }, // null = غير محدد
    paid: { type: Boolean, default: false },
    paidOn: { type: String, default: null }, // YYYY-MM-DD بتوقيت القاهرة
    date: { type: String, required: true }, // يوم التسجيل بتوقيت القاهرة
    note: { type: String, trim: true, maxlength: 300, default: '' },
    voided: { type: Boolean, default: false },
    source: { type: String, enum: ['app', 'backfill'], default: 'app' },
    // وقت مدخل history المقابل — يمنع تكرار التحويل من السجل القديم.
    historyAt: { type: Date, required: true },
    requestId: { type: String },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    createdByName: { type: String, default: '' },
  },
  { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } }
);

schema.index({ academyId: 1, historyAt: 1 }, { unique: true });
schema.index({ requestId: 1 }, { unique: true, partialFilterExpression: { requestId: { $type: 'string' } } });
schema.index({ date: -1 });

module.exports = mongoose.model('PlatformSubscriptionRecord', schema);
