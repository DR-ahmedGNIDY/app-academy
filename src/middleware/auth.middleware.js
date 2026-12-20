const AppError = require('../utils/AppError');
const { verifyToken } = require('../utils/jwt');
const User = require('../models/user.model');

const protect = async (req, res, next) => {
  let token;

  if (req.headers.authorization && req.headers.authorization.startsWith('Bearer ')) {
    token = req.headers.authorization.split(' ')[1];
  }

  if (!token) {
    return next(new AppError('يجب تسجيل الدخول للوصول إلى هذا المورد', 401));
  }

  try {
    const decoded = verifyToken(token);
    const user = await User.findById(decoded.id).select('-password');

    if (!user) return next(new AppError('المستخدم غير موجود', 401));
    if (!user.isActive) return next(new AppError('تم تعطيل هذا الحساب', 401));
    // توكن صدر قبل آخر تغيير لكلمة المرور (التوكنات القديمة بلا tv تُعامل كـ 0).
    if ((decoded.tv ?? 0) !== (user.tokenVersion ?? 0)) {
      return next(new AppError('انتهت الجلسة — سجّل الدخول مرة أخرى', 401));
    }

    req.user = user;
    next();
  } catch (error) {
    return next(new AppError('رمز التحقق غير صحيح أو منتهي الصلاحية', 401));
  }
};

const restrictTo = (...roles) => {
  return (req, res, next) => {
    if (!roles.includes(req.user.role)) {
      return next(new AppError('ليس لديك صلاحية لتنفيذ هذا الإجراء', 403));
    }
    next();
  };
};

// super_admin/academy_admin غير مقيَّدين؛ role='admin' يحتاج أحد المفاتيح ضمن permissions.
// أكثر من مفتاح = يكفي أيٌّ منها (OR). لاشتراط مفتاحين معاً تُسلسَل الدالة مرتين.
const requirePermission = (...keys) => {
  return (req, res, next) => {
    if (req.user.role === 'super_admin' || req.user.role === 'academy_admin') {
      return next();
    }
    if (req.user.role === 'admin' && keys.some((k) => req.user.permissions?.includes(k))) {
      return next();
    }
    return next(new AppError('ليس لديك صلاحية لتنفيذ هذا الإجراء', 403));
  };
};

module.exports = { protect, restrictTo, requirePermission };
