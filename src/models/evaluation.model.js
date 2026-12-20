const mongoose = require('mongoose');
const branchPlugin = require('./plugins/branchPlugin');
const { scoresOf, averageOf, legacyFields } = require('../utils/evaluationCriteria');

// المعرّف الأصلي لمرجع populate لم يُعثر على وثيقته (null) — حتى لا يصل
// الحقل فارغاً للواجهة فتنهار قراءة التقييم (`as String`). '' لو غير معروف.
const originalRefId = (doc, path) => {
  const id = typeof doc?.populated === 'function' ? doc.populated(path) : null;
  return id ? String(id) : '';
};

const evaluationSchema = new mongoose.Schema(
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
    evaluatorId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'معرّف المقيِّم مطلوب'],
    },
    evaluationDate: {
      type: Date,
      required: [true, 'تاريخ التقييم مطلوب'],
      default: Date.now,
    },
    fitness: {
      type: Number,
      min: [1, 'الحد الأدنى للتقييم هو 1'],
      max: [10, 'الحد الأقصى للتقييم هو 10'],
    },
    basicSkills: {
      type: Number,
      min: [1, 'الحد الأدنى للتقييم هو 1'],
      max: [10, 'الحد الأقصى للتقييم هو 10'],
    },
    attack: {
      type: Number,
      min: [1, 'الحد الأدنى للتقييم هو 1'],
      max: [10, 'الحد الأقصى للتقييم هو 10'],
    },
    defense: {
      type: Number,
      min: [1, 'الحد الأدنى للتقييم هو 1'],
      max: [10, 'الحد الأقصى للتقييم هو 10'],
    },
    commitment: {
      type: Number,
      min: [1, 'الحد الأدنى للتقييم هو 1'],
      max: [10, 'الحد الأقصى للتقييم هو 10'],
    },
    // درجات البنود باسمها وقت التقييم (بنود الأكاديمية المخصّصة).
    // التقييم القديم بلا scores يُقرأ من الحقول الخمسة.
    scores: {
      type: [
        new mongoose.Schema(
          {
            key: { type: String, required: true },
            label: { type: String, required: true },
            value: { type: Number, required: true, min: [1, 'الحد الأدنى للتقييم هو 1'], max: [10, 'الحد الأقصى للتقييم هو 10'] },
          },
          { _id: false }
        ),
      ],
      default: undefined,
    },
    average: {
      type: Number,
    },
    notes: {
      type: String,
      trim: true,
      maxlength: [500, 'الملاحظات لا يمكن أن تتجاوز 500 حرف'],
    },
  },
  {
    timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
    toJSON: {
      virtuals: true,
      transform: function (doc, ret) {
        ret._id = ret._id.toString();
        ret.academyId = ret.academyId?.toString();
        // playerId قد يكون مُعبَّأً (populate) — نحتفظ بالاسم والكود قبل تحويله لمعرّف.
        if (ret.playerId && typeof ret.playerId === 'object' && ret.playerId.fullName !== undefined) {
          ret.playerName = ret.playerId.fullName;
          ret.playerCode = ret.playerId.playerCode;
          ret.playerId = ret.playerId._id?.toString();
        } else {
          ret.playerId = ret.playerId ? ret.playerId.toString() : originalRefId(doc, 'playerId');
        }
        // evaluatorId المُعبَّأ (populate) يُرسل كـ { _id, name } — الواجهة (حتى
        // النسخ القديمة) تقرأ الـ Map وتعرض اسم المقيِّم. كان يُحوَّل بـ toString()
        // فيصل النص "[object Object]" ويختفي الاسم. وغير المُعبَّأ يُرسل كنص.
        const ev = ret.evaluatorId;
        if (ev && typeof ev === 'object' && !(ev instanceof mongoose.Types.ObjectId) && ev._id !== undefined) {
          ret.evaluatorId = { _id: String(ev._id), name: ev.name ?? null };
        } else {
          ret.evaluatorId = ev ? String(ev) : originalRefId(doc, 'evaluatorId');
        }
        // scores دائماً (القديم يُحوَّل من الحقول الخمسة)، والحقول الخمسة دائماً
        // لأن نسخ التطبيق القديمة تقرأها بلا null-check (البند الغائب = المتوسط).
        const scores = scoresOf(ret);
        ret.scores = scores;
        if (ret.average === undefined || ret.average === null) ret.average = averageOf(scores);
        Object.assign(ret, legacyFields(scores, ret.average));
        delete ret.__v;
        return ret;
      },
    },
  }
);

// Auto-calculate average before save
evaluationSchema.pre('save', function (next) {
  // متوسط البنود الموجودة في التقييم نفسه (مخصّصة أو الخمسة القديمة).
  this.average = averageOf(scoresOf(this));
  next();
});

// Indexes
evaluationSchema.index({ playerId: 1 });
evaluationSchema.index({ academyId: 1 });
evaluationSchema.index({ playerId: 1, evaluationDate: -1 });
evaluationSchema.index({ academyId: 1, playerId: 1 });
// تقارير الأكاديمية تفلتر وترتّب بتاريخ التقييم.
evaluationSchema.index({ academyId: 1, evaluationDate: -1 });

// الفروع: فرع اللاعب وقت التقييم.
evaluationSchema.plugin(branchPlugin, { from: 'player', localField: 'playerId' });

const Evaluation = mongoose.model('Evaluation', evaluationSchema);
module.exports = Evaluation;
