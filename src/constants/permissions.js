// مفاتيح الصلاحيات المتاحة لحسابات "admin" المُنشأة بواسطة مدير الأكاديمية.
// مصدر وحيد للحقيقة يُستخدم في تحقق موديل User وفي middleware.requirePermission.
module.exports = [
  'register_players',
  'record_subscriptions',
  'record_evaluations',
  'add_matches',
  'manage_tournaments',
  'use_album',
  'use_store',
  'view_reports',
  'view_dashboard_revenue',
  // إعطاء خصم على اشتراك لاعب (مدير الأكاديمية يملكها دائماً).
  'give_discounts',
  // مدير الفرع (الفروع — المرحلة 2): بتشتغل على فروع الموظف بس.
  'manage_expenses', // المصروفات: إضافة وتعديل وحذف وتقرير
  'manage_staff', // الموظفين وحضورهم والمرتبات والسلف
  'view_profit_loss', // تقرير الأرباح والخسائر
];
