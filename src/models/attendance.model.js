const mongoose = require('mongoose');
const branchPlugin = require('./plugins/branchPlugin');

// سجل حضور اللاعب. نُخزّن سجلات "الحضور" فقط — الغياب يُحسب اشتقاقاً في التقارير
// من خلال مقارنة أيام تدريب اللاعب (attendanceDays) بأيام الحضور المسجّلة، حتى
// لا نُنشئ كتابات زائدة ونُحافظ على الأداء.
const attendanceSchema = new mongoose.Schema(
  {
    playerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Player',
      required: [true, 'معرّف اللاعب مطلوب'],
    },
    academyId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Academy',
      required: [true, 'معرّف الأكاديمية مطلوب'],
    },
    sport: {
      type: String,
      trim: true,
      default: null,
    },
    // اليوم المحلي بصيغة 'YYYY-MM-DD' كما يُرسله الجهاز — أساس منع التكرار اليومي.
    date: {
      type: String,
      required: [true, 'تاريخ الحضور مطلوب'],
      match: [/^\d{4}-\d{2}-\d{2}$/, 'صيغة التاريخ غير صحيحة'],
    },
    // وقت التسجيل المحلي بصيغة 'HH:mm'.
    time: {
      type: String,
      required: [true, 'وقت الحضور مطلوب'],
      match: [/^\d{2}:\d{2}$/, 'صيغة الوقت غير صحيحة'],
    },
    // طابع زمني دقيق للترتيب الزمني (مستقل عن صيغة date/time النصية).
    timestamp: {
      type: Date,
      default: Date.now,
    },
    status: {
      type: String,
      enum: {
        values: ['present'],
        message: 'حالة الحضور غير صحيحة',
      },
      default: 'present',
    },
    // true إذا سُجّل هذا الحضور رغم انتهاء اشتراك اللاعب وقت المسح (زر "حضور والدفع لاحقاً").
    subscriptionExpiredAtCheckin: {
      type: Boolean,
      default: false,
    },
    // نوع الحضور (يحدّد لأي اشتراك يُحتسب):
    //  regular   → حضور عادي، يُحتسب للاشتراك الذي يقع تاريخه داخل فترته.
    //  pay_later → اشتراك منتهي + "حضور والدفع لاحقاً": يُحتسب للاشتراك الجديد (التجديد).
    //  makeup    → "تعويض غياب سابق": يُحتسب للاشتراك السابق (subscriptionId).
    //  free      → "حصة مجانية": لا يُحتسب في أي اشتراك.
    // السجلات القديمة بلا kind: pay_later لو subscriptionExpiredAtCheckin، وإلا regular.
    kind: {
      type: String,
      enum: {
        values: ['regular', 'pay_later', 'makeup', 'free', 'match'],
        message: 'نوع الحضور غير صحيح',
      },
      default: 'regular',
    },
    // وقت إرسال إشعار "قيّم تمرينك" (null = لم يُرسل) — انظر trainingRatingScheduler.
    ratingRequestSentAt: {
      type: Date,
      default: null,
    },
    // حضور يوم مباراة (kind: 'match'): المباراة، وهل يُحتسب ضمن حصص الاشتراك.
    matchId: { type: mongoose.Schema.Types.ObjectId, ref: 'Match', default: null },
    countsAsSession: { type: Boolean, default: false },
    // الاشتراك الذي يُحتسب له حضور التعويض (makeup فقط).
    subscriptionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Subscription',
      default: null,
    },
  },
  {
    timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
    toJSON: {
      virtuals: true,
      transform: function (doc, ret) {
        ret._id = ret._id.toString();
        // playerId قد يكون مُعبَّأً (populated) أو ObjectId خام
        if (ret.playerId && ret.playerId._id) {
          ret.playerId._id = ret.playerId._id.toString();
        } else if (ret.playerId) {
          ret.playerId = ret.playerId.toString();
        }
        ret.academyId = ret.academyId?.toString();
        delete ret.__v;
        return ret;
      },
    },
  }
);

// منع تكرار حضور نفس اللاعب في نفس اليوم على مستوى قاعدة البيانات
// (حماية مؤكدة حتى عند تسابق الطلبات).
attendanceSchema.index({ playerId: 1, date: 1 }, { unique: true });
// تسريع السجل والتقارير.
attendanceSchema.index({ academyId: 1, date: 1 });
attendanceSchema.index({ ratingRequestSentAt: 1, timestamp: 1 });
attendanceSchema.index({ academyId: 1, sport: 1, date: 1 });

// الفروع: فرع اللاعب وقت الحضور.
attendanceSchema.plugin(branchPlugin, { from: 'player', localField: 'playerId' });

const Attendance = mongoose.model('Attendance', attendanceSchema);
module.exports = Attendance;
