const mongoose = require('mongoose');
const branchPlugin = require('./plugins/branchPlugin');

// سلفة موظف/مدرب: تُصرف يوم date وتُخصم من الراتب على installments قسط
// بدءاً من startMonth. المخصوم فعلياً يُقرأ من Payroll.advanceDeductions.
const salaryAdvanceSchema = new mongoose.Schema(
  {
    academyId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Academy',
      required: [true, 'معرّف الأكاديمية مطلوب'],
    },
    staffId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Staff',
      required: [true, 'معرّف الموظف مطلوب'],
    },
    amount: {
      type: Number,
      required: [true, 'مبلغ السلفة مطلوب'],
      min: [0.01, 'مبلغ السلفة يجب أن يكون أكبر من صفر'],
    },
    // تاريخ الصرف 'YYYY-MM-DD' (نفس صيغة المصروفات).
    date: {
      type: String,
      required: [true, 'تاريخ السلفة مطلوب'],
      match: [/^\d{4}-\d{2}-\d{2}$/, 'صيغة التاريخ غير صحيحة'],
    },
    startMonth: {
      type: String,
      required: true,
      match: [/^\d{4}-\d{2}$/, 'صيغة الشهر غير صحيحة'],
    },
    installments: {
      type: Number,
      default: 1,
      min: [1, 'عدد الأقساط 1 على الأقل'],
      max: [12, 'عدد الأقساط 12 على الأكثر'],
    },
    note: { type: String, trim: true, maxlength: 200, default: '' },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    createdByName: { type: String, trim: true, default: '' },
  },
  {
    timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
    toJSON: {
      transform: function (doc, ret) {
        ret._id = ret._id.toString();
        ret.academyId = ret.academyId?.toString();
        if (ret.staffId && typeof ret.staffId === 'object' && ret.staffId.fullName !== undefined) {
          ret.staffName = ret.staffId.fullName;
          ret.staffPosition = ret.staffId.position || '';
          ret.staffId = String(ret.staffId._id);
        } else {
          ret.staffId = ret.staffId ? String(ret.staffId) : null;
        }
        ret.createdBy = ret.createdBy ? String(ret.createdBy) : null;
        delete ret.__v;
        return ret;
      },
    },
  }
);

salaryAdvanceSchema.index({ academyId: 1, staffId: 1, startMonth: 1 });
salaryAdvanceSchema.index({ academyId: 1, date: 1 });

// الفروع: فرع الموظف وقت السلفة.
salaryAdvanceSchema.plugin(branchPlugin, { from: 'staff', localField: 'staffId' });

module.exports = mongoose.model('SalaryAdvance', salaryAdvanceSchema);
