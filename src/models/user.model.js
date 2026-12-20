const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const ADMIN_PERMISSIONS = require('../constants/permissions');

const userSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: [true, 'الاسم مطلوب'],
      trim: true,
      minlength: [2, 'الاسم يجب أن يكون حرفين على الأقل'],
      maxlength: [100, 'الاسم لا يمكن أن يتجاوز 100 حرف'],
    },
    email: {
      type: String,
      required: [true, 'البريد الإلكتروني مطلوب'],
      unique: true,
      lowercase: true,
      trim: true,
      match: [/^\w+([.-]?\w+)*@\w+([.-]?\w+)*(\.\w{2,3})+$/, 'البريد الإلكتروني غير صحيح'],
    },
    password: {
      type: String,
      required: [true, 'كلمة المرور مطلوبة'],
      minlength: [8, 'كلمة المرور يجب أن تكون 8 أحرف على الأقل'],
      select: false,
    },
    role: {
      type: String,
      enum: ['super_admin', 'academy_admin', 'admin'],
      default: 'academy_admin',
    },
    // صلاحيات دقيقة لحسابات role='admin' فقط (يُنشئها مدير الأكاديمية عبر
    // /users). super_admin و academy_admin غير مقيَّدين بهذا الحقل إطلاقاً.
    permissions: {
      type: [String],
      default: [],
      validate: {
        validator: (arr) => arr.every((p) => ADMIN_PERMISSIONS.includes(p)),
        message: 'صلاحية غير صحيحة',
      },
    },
    academyId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Academy',
      required: function () {
        return this.role === 'academy_admin' || this.role === 'admin';
      },
    },
    // فروع الموظف (role='admin'): 'all' = كل الفروع، وأي فرع يتفتح بعد كده.
    // 'selected' = الفروع اللي في branchIds بس. academy_admin و super_admin دايماً كل الفروع.
    // نفس الصلاحيات (permissions) بتشتغل على كل فروعه.
    branchAccess: {
      type: String,
      enum: { values: ['all', 'selected'], message: 'نوع الوصول للفروع غير صحيح' },
      default: 'all',
    },
    branchIds: {
      type: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Branch' }],
      default: [],
    },
    isActive: {
      type: Boolean,
      default: true,
    },
    // يزيد عند تغيير كلمة المرور — كل التوكنات (والجلسات المحفوظة) الأقدم تُرفض.
    tokenVersion: {
      type: Number,
      default: 0,
    },
  },
  {
    timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
    toJSON: {
      transform: function (doc, ret) {
        ret._id = ret._id.toString();
        delete ret.password;
        delete ret.__v;
        return ret;
      },
    },
  }
);

// ─── Indexes ──────────────────────────────────────────────────────────────────
userSchema.index({ academyId: 1 });
userSchema.index({ role: 1 });
userSchema.index({ isActive: 1 });

// ─── Virtuals ─────────────────────────────────────────────────────────────────
userSchema.virtual('full_name').get(function () {
  return this.name;
});

// ─── Middleware ───────────────────────────────────────────────────────────────
userSchema.pre('save', async function (next) {
  if (!this.isModified('password')) return next();
  if (!this.isNew) this.tokenVersion = (this.tokenVersion || 0) + 1;
  this.password = await bcrypt.hash(this.password, 12);
  next();
});

userSchema.methods.comparePassword = async function (candidatePassword) {
  return bcrypt.compare(candidatePassword, this.password);
};

const User = mongoose.model('User', userSchema);
module.exports = User;
