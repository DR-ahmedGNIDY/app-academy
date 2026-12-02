const mongoose = require('mongoose');

// كارت تأكيد من المساعد الذكي: أمر مُقترح لم يُنفَّذ. لا يُنفَّذ إلا بضغطة
// المدير على "تأكيد" خلال 10 دقائق، ومرة واحدة فقط. يُحذف مع عمر المحادثة (30 يوماً).
const aiPendingActionSchema = new mongoose.Schema(
  {
    academyId: { type: mongoose.Schema.Types.ObjectId, ref: 'Academy', required: true },
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    type: { type: String, enum: ['payment', 'attendance', 'subscription', 'freeze', 'match', 'match_players'], required: true },
    title: { type: String, required: true },
    // بيانات التنفيذ (يحسبها السيرفر — لا تُقبل من الواجهة إلا عبر fields).
    payload: { type: mongoose.Schema.Types.Mixed, required: true },
    // للعرض: [{ label, value }]
    lines: { type: [mongoose.Schema.Types.Mixed], default: [] },
    // الخانات القابلة للتعديل: [{ key, label, kind, value, min, max, options }]
    fields: { type: [mongoose.Schema.Types.Mixed], default: [] },
    warnings: { type: [String], default: [] },
    status: {
      type: String,
      enum: ['pending', 'executing', 'confirmed', 'cancelled', 'failed'],
      default: 'pending',
    },
    message: { type: String, default: '' },
    result: { type: mongoose.Schema.Types.Mixed, default: null },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } }
);

aiPendingActionSchema.index({ userId: 1, created_at: -1 });
aiPendingActionSchema.index({ created_at: 1 }, { expireAfterSeconds: 30 * 24 * 3600 });

module.exports = mongoose.model('AiPendingAction', aiPendingActionSchema);
