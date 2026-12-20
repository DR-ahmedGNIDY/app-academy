const mongoose = require('mongoose');
const branchPlugin = require('./plugins/branchPlugin');

// سجل النشاط: يحفظ كل عملية يقوم بها مستخدمو الأكاديمية مع اسم المستخدم.
const activitySchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    userName: {
      type: String,
      required: true,
      trim: true,
    },
    academyId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Academy',
      required: true,
    },
    actionType: {
      type: String,
      required: true,
      enum: [
        'CREATE_PLAYER', 'UPDATE_PLAYER', 'DELETE_PLAYER',
        'ADD_SUBSCRIPTION', 'RENEW_SUBSCRIPTION', 'DELETE_SUBSCRIPTION',
        'ADD_PAYMENT', 'DELETE_PAYMENT',
        'FREEZE_SUBSCRIPTION', 'UNFREEZE_SUBSCRIPTION',
        'ADD_EVALUATION', 'UPDATE_EVALUATION', 'DELETE_EVALUATION', 'UPDATE_EVALUATION_CRITERIA',
        'RECORD_ATTENDANCE',
        'ADD_USER', 'UPDATE_USER', 'DELETE_USER',
        'UPDATE_ACADEMY',
        'ADD_STAFF', 'UPDATE_STAFF', 'DELETE_STAFF',
        'MARK_STAFF_ATTENDANCE',
        'GENERATE_PAYROLL', 'MARK_PAYROLL_PAID', 'ADD_SALARY_ADVANCE', 'DELETE_SALARY_ADVANCE',
        'ADD_EXPENSE', 'UPDATE_EXPENSE', 'DELETE_EXPENSE',
        // منصة SaaS (Nosait)
        'REGISTER_ACADEMY', 'ACTIVATE_SUBSCRIPTION', 'UPDATE_SUBSCRIPTION',
        // حسابات اللاعبين (Player Portal) — Audit Log
        'CREATE_PLAYER_ACCOUNT', 'CHANGE_PLAYER_PASSWORD', 'RESET_PLAYER_PASSWORD',
        'ENABLE_PLAYER_ACCOUNT', 'DISABLE_PLAYER_ACCOUNT',
        // المجموعات (Groups / Training cohorts)
        'CREATE_GROUP', 'UPDATE_GROUP', 'DELETE_GROUP', 'PLAYER_MOVED_BETWEEN_GROUPS',
        // ألبوم الأكاديمية (Academy Album)
        'CREATE_ALBUM_IMAGE', 'UPDATE_ALBUM_IMAGE', 'DELETE_ALBUM_IMAGE',
        // متجر الأكاديمية (Academy Store)
        'CREATE_PRODUCT', 'UPDATE_PRODUCT', 'DELETE_PRODUCT',
        'CREATE_STORE_ORDER', 'UPDATE_STORE_ORDER',
        // المباريات (Matches)
        'CREATE_MATCH', 'UPDATE_MATCH', 'DELETE_MATCH',
        // الفروع (Branches)
        'CREATE_BRANCH', 'UPDATE_BRANCH',
      ],
    },
    entityType: {
      type: String,
      required: true,
      enum: [
        'PLAYER', 'SUBSCRIPTION', 'EVALUATION', 'ATTENDANCE', 'USER', 'ACADEMY',
        'STAFF', 'STAFF_ATTENDANCE', 'PAYROLL', 'EXPENSE',
        'PLATFORM_SUBSCRIPTION', 'PLAYER_ACCOUNT', 'GROUP', 'ALBUM',
        'PRODUCT', 'STORE_ORDER', 'MATCH', 'BRANCH',
      ],
    },
    entityId: {
      type: String,
      default: null,
    },
    entityName: {
      type: String,
      default: '',
      trim: true,
    },
  },
  {
    timestamps: { createdAt: 'createdAt', updatedAt: false },
    toJSON: {
      virtuals: true,
      transform: function (doc, ret) {
        ret._id = ret._id.toString();
        ret.userId = ret.userId?.toString();
        ret.academyId = ret.academyId?.toString();
        delete ret.__v;
        return ret;
      },
    },
  }
);

activitySchema.index({ academyId: 1, createdAt: -1 });

// الفروع: فرع العملية (الكود بيحدده؛ فاضي = على مستوى الأكاديمية).
activitySchema.plugin(branchPlugin, { from: 'none' });

const Activity = mongoose.model('Activity', activitySchema);
module.exports = Activity;
