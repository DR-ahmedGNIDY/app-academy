const mongoose = require('mongoose');
const Payroll = require('../models/payroll.model');
const Staff = require('../models/staff.model');
const StaffAttendance = require('../models/staff_attendance.model');
const SalaryAdvance = require('../models/salaryAdvance.model');
const AppError = require('../utils/AppError');
const { sendSuccess } = require('../utils/apiResponse');
const { logActivity } = require('../utils/activityLogger');
const { normalizeAdvance, planDeductions, advanceState, round2 } = require('../utils/salaryAdvances');
const { scopeFilter, assertRecordBranch } = require('../utils/branchScope');

const STAFF_OTHER_BRANCH = 'هذا الموظف تابع لفرع ليس لديك صلاحية عليه';

const computeNetSalary = ({ baseSalary, monthlyAttendanceTarget, presentCount, deductionType, deductionValue }) => {
  const absentCount = Math.max(monthlyAttendanceTarget - presentCount, 0);
  const salary = baseSalary || 0;
  let deductionAmount;
  if (deductionType === 'percentage') {
    deductionAmount = salary * (deductionValue / 100) * absentCount;
  } else {
    deductionAmount = deductionValue * absentCount;
  }
  deductionAmount = Math.min(deductionAmount, salary);
  const netSalary = salary - deductionAmount;
  return { absentCount, deductionAmount, netSalary };
};

const monthRange = (month) => {
  const [year, mon] = month.split('-').map(Number);
  const lastDay = new Date(year, mon, 0).getDate();
  return { startDate: `${month}-01`, endDate: `${month}-${String(lastDay).padStart(2, '0')}` };
};

/**
 * مجموع خصومات كل سلفة في رواتب الموظف، مفصولاً مدفوع/معلّق.
 * excludeMonth: يُستبعد راتب هذا الشهر (عند إعادة حسابه).
 * يرجّع Map advanceId → { paid, pending }.
 */
async function deductionTotalsByAdvance(academyId, staffIds, excludeMonth = null) {
  const match = { academyId: new mongoose.Types.ObjectId(String(academyId)), 'advanceDeductions.0': { $exists: true } };
  if (staffIds) match.staffId = { $in: staffIds };
  if (excludeMonth) match.month = { $ne: excludeMonth };
  const rows = await Payroll.aggregate([
    { $match: match },
    { $unwind: '$advanceDeductions' },
    {
      $group: {
        _id: { advanceId: '$advanceDeductions.advanceId', status: '$status' },
        total: { $sum: '$advanceDeductions.amount' },
      },
    },
  ]);
  const map = new Map();
  for (const r of rows) {
    const id = String(r._id.advanceId);
    const entry = map.get(id) || { paid: 0, pending: 0 };
    if (r._id.status === 'paid') entry.paid = round2(entry.paid + r.total);
    else entry.pending = round2(entry.pending + r.total);
    map.set(id, entry);
  }
  return map;
}

/**
 * يحسب ويحفظ راتب موظف لشهر (إنشاء أو إعادة حساب راتب معلّق) شاملاً خصم السلف.
 */
async function buildPayrollFor(staff, month) {
  const { startDate, endDate } = monthRange(month);
  const presentCount = await StaffAttendance.countDocuments({
    staffId: staff._id,
    status: 'present',
    date: { $gte: startDate, $lte: endDate },
  });

  const { absentCount, deductionAmount, netSalary } = computeNetSalary({
    baseSalary: staff.baseSalary,
    monthlyAttendanceTarget: staff.monthlyAttendanceTarget,
    presentCount,
    deductionType: staff.deductionType,
    deductionValue: staff.deductionValue,
  });

  // السلف المستحقة حتى هذا الشهر، والمخصوم منها في رواتب الشهور الأخرى.
  const advances = await SalaryAdvance.find({ staffId: staff._id, startMonth: { $lte: month } }).lean();
  let plan = { deductions: [], total: 0 };
  if (advances.length) {
    const totals = await deductionTotalsByAdvance(staff.academyId, [staff._id], month);
    const deductedElsewhere = {};
    for (const [id, t] of totals) deductedElsewhere[id] = round2(t.paid + t.pending);
    plan = planDeductions({ advances, deductedElsewhere, month, available: netSalary });
  }

  return Payroll.findOneAndUpdate(
    { staffId: staff._id, month },
    {
      academyId: staff.academyId,
      staffId: staff._id,
      month,
      baseSalary: staff.baseSalary || 0,
      monthlyAttendanceTarget: staff.monthlyAttendanceTarget,
      presentCount,
      absentCount,
      deductionType: staff.deductionType,
      deductionValue: staff.deductionValue,
      deductionAmount,
      netBeforeAdvances: round2(netSalary),
      advanceDeductions: plan.deductions,
      advanceDeductionTotal: plan.total,
      netSalary: round2(netSalary - plan.total),
      generatedAt: new Date(),
    },
    { upsert: true, new: true, runValidators: true }
  );
}

/** يعيد حساب رواتب الموظف المعلّقة من شهر معيّن (بعد إضافة/حذف سلفة). */
async function recalcPendingPayrolls(staffId, fromMonth) {
  const pending = await Payroll.find({ staffId, status: 'pending', month: { $gte: fromMonth } })
    .sort({ month: 1 }).select('month');
  if (!pending.length) return 0;
  const staff = await Staff.findById(staffId);
  if (!staff) return 0;
  for (const p of pending) await buildPayrollFor(staff, p.month);
  return pending.length;
}

// ─── POST /payroll/generate ──────────────────────────────────────────────────
const generatePayroll = async (req, res, next) => {
  const { month, staffId, force } = req.body;
  if (!month || !/^\d{4}-\d{2}$/.test(month)) {
    return next(new AppError('الشهر مطلوب بصيغة YYYY-MM', 400));
  }

  // موظفين الفرع المختار / فروع المدير المقصور بس. المرتب بيتسجّل على فرع الموظف.
  const staffFilter = { academyId: req.user.academyId, isActive: true, ...scopeFilter(req) };
  if (staffId) staffFilter._id = staffId;

  const staffList = await Staff.find(staffFilter);
  if (staffList.length === 0) {
    return next(new AppError('لا يوجد موظفون لتوليد الرواتب لهم', 404));
  }

  const results = [];
  for (const staff of staffList) {
    const existing = await Payroll.findOne({ staffId: staff._id, month });
    if (existing && existing.status === 'paid' && !force) {
      results.push(existing);
      continue;
    }

    const payrollDoc = await buildPayrollFor(staff, month);

    logActivity(req, {
      actionType: 'GENERATE_PAYROLL', entityType: 'PAYROLL',
      entityId: payrollDoc._id, entityName: staff.fullName, academyId: staff.academyId,
    });
    results.push(payrollDoc);
  }

  return sendSuccess(res, { data: results, message: 'تم توليد الرواتب بنجاح' });
};

// ─── GET /payroll ────────────────────────────────────────────────────────────
const getPayrollList = async (req, res, next) => {
  const filter = { academyId: req.user.academyId, ...scopeFilter(req) };
  if (req.query.month) filter.month = req.query.month;
  if (req.query.staffId) filter.staffId = req.query.staffId;
  if (req.query.status) filter.status = req.query.status;

  const records = await Payroll.find(filter).populate('staffId', 'fullName position').sort({ month: -1 });
  return sendSuccess(res, { data: records, message: 'تم جلب الرواتب بنجاح' });
};

// ─── GET /payroll/report ─────────────────────────────────────────────────────
const getPayrollReport = async (req, res, next) => {
  const { month } = req.query;
  if (!month || !/^\d{4}-\d{2}$/.test(month)) {
    return next(new AppError('الشهر مطلوب بصيغة YYYY-MM', 400));
  }

  const records = await Payroll.find({ academyId: req.user.academyId, month, ...scopeFilter(req) })
    .populate('staffId', 'fullName position');

  const report = records.map((r) => ({
    staffId: r.staffId?._id?.toString(),
    fullName: r.staffId?.fullName,
    position: r.staffId?.position,
    baseSalary: r.baseSalary,
    deductionAmount: r.deductionAmount,
    advanceDeduction: r.advanceDeductionTotal || 0,
    netSalary: r.netSalary,
    status: r.status,
  }));

  const totals = report.reduce(
    (acc, r) => ({
      totalBaseSalary: acc.totalBaseSalary + r.baseSalary,
      totalDeductions: acc.totalDeductions + r.deductionAmount,
      totalAdvanceDeductions: round2(acc.totalAdvanceDeductions + r.advanceDeduction),
      totalNetSalary: acc.totalNetSalary + r.netSalary,
    }),
    { totalBaseSalary: 0, totalDeductions: 0, totalAdvanceDeductions: 0, totalNetSalary: 0 }
  );

  return sendSuccess(res, { data: { report, totals }, message: 'تم جلب تقرير الرواتب بنجاح' });
};

// ─── PATCH /payroll/:id/mark-paid ────────────────────────────────────────────
const markPaid = async (req, res, next) => {
  const payroll = await Payroll.findById(req.params.id);
  if (!payroll) return next(new AppError('سجل الراتب غير موجود', 404));
  if (payroll.academyId.toString() !== req.user.academyId?.toString()) {
    return next(new AppError('ليس لديك صلاحية لتعديل هذا السجل', 403));
  }
  assertRecordBranch(req, payroll);

  payroll.status = 'paid';
  payroll.paidAt = new Date();
  await payroll.save();

  logActivity(req, {
    actionType: 'MARK_PAYROLL_PAID', entityType: 'PAYROLL',
    entityId: payroll._id, entityName: payroll.month, academyId: payroll.academyId,
  });
  return sendSuccess(res, { data: payroll, message: 'تم تأكيد دفع الراتب بنجاح' });
};

// ─── السلف ────────────────────────────────────────────────────────────────────

/** يضيف حالة الخصم (مدفوع/مجدول/متبقٍ) لكل سلفة. */
async function withAdvanceState(academyId, advances) {
  const totals = await deductionTotalsByAdvance(academyId, null);
  return advances.map((a) => {
    const json = a.toJSON ? a.toJSON() : a;
    return { ...json, ...advanceState(json, totals.get(String(json._id)) || {}) };
  });
}

// ─── GET /payroll/advances?staffId=&status= ─────────────────────────────────
const getAdvances = async (req, res, next) => {
  const filter = { academyId: req.user.academyId, ...scopeFilter(req) };
  if (req.query.staffId) {
    if (!mongoose.Types.ObjectId.isValid(req.query.staffId)) {
      return next(new AppError('معرّف الموظف غير صحيح', 400));
    }
    filter.staffId = req.query.staffId;
  }
  const advances = await SalaryAdvance.find(filter)
    .populate('staffId', 'fullName position')
    .sort({ date: -1, created_at: -1 })
    .limit(500);
  let data = await withAdvanceState(req.user.academyId, advances);
  if (req.query.status === 'open') data = data.filter((a) => a.status !== 'settled');
  if (req.query.status === 'settled') data = data.filter((a) => a.status === 'settled');
  return sendSuccess(res, { data, message: 'تم جلب السلف بنجاح' });
};

// ─── POST /payroll/advances ─────────────────────────────────────────────────
const createAdvance = async (req, res, next) => {
  const { staffId } = req.body;
  if (!staffId || !mongoose.Types.ObjectId.isValid(staffId)) {
    return next(new AppError('اختر الموظف', 400));
  }
  const staff = await Staff.findById(staffId);
  if (!staff || staff.isActive === false ||
      staff.academyId.toString() !== req.user.academyId?.toString()) {
    return next(new AppError('الموظف غير موجود', 404));
  }
  assertRecordBranch(req, staff, { message: STAFF_OTHER_BRANCH });

  const paidMonths = await Payroll.distinct('month', { staffId: staff._id, status: 'paid' });
  const parsed = normalizeAdvance(req.body, { paidMonths });
  if (parsed.error) return next(new AppError(parsed.error, 400));

  const advance = await SalaryAdvance.create({
    ...parsed.value,
    academyId: staff.academyId,
    staffId: staff._id,
    createdBy: req.user._id,
    createdByName: req.user.name || '',
  });

  // راتب معلّق اتولّد بالفعل لشهر الخصم أو بعده ⇒ نحدّث خصمه فوراً.
  const recalculated = await recalcPendingPayrolls(staff._id, advance.startMonth);

  logActivity(req, {
    actionType: 'ADD_SALARY_ADVANCE', entityType: 'PAYROLL',
    entityId: advance._id, entityName: staff.fullName, academyId: staff.academyId,
  });
  await advance.populate('staffId', 'fullName position');
  const [data] = await withAdvanceState(staff.academyId, [advance]);
  return sendSuccess(res, {
    data: { ...data, recalculatedPayrolls: recalculated },
    message: 'تم تسجيل السلفة بنجاح',
    statusCode: 201,
  });
};

// ─── DELETE /payroll/advances/:id ───────────────────────────────────────────
const deleteAdvance = async (req, res, next) => {
  if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
    return next(new AppError('معرّف السلفة غير صحيح', 400));
  }
  const advance = await SalaryAdvance.findById(req.params.id);
  if (!advance) return next(new AppError('السلفة غير موجودة', 404));
  if (advance.academyId.toString() !== req.user.academyId?.toString()) {
    return next(new AppError('ليس لديك صلاحية لحذف هذه السلفة', 403));
  }
  assertRecordBranch(req, advance);
  // سلفة اتخصم منها في راتب مدفوع لا تُحذف (التاريخ المالي ثابت).
  const paidUse = await Payroll.exists({ status: 'paid', 'advanceDeductions.advanceId': advance._id });
  if (paidUse) {
    return next(new AppError('لا يمكن حذف سلفة اتخصم منها في راتب مدفوع', 409));
  }

  await advance.deleteOne();
  const recalculated = await recalcPendingPayrolls(advance.staffId, advance.startMonth);

  const staff = await Staff.findById(advance.staffId).select('fullName');
  logActivity(req, {
    actionType: 'DELETE_SALARY_ADVANCE', entityType: 'PAYROLL',
    entityId: advance._id, entityName: staff?.fullName || '', academyId: advance.academyId,
  });
  return sendSuccess(res, {
    data: { recalculatedPayrolls: recalculated },
    message: 'تم حذف السلفة',
  });
};

module.exports = {
  generatePayroll,
  getPayrollList,
  getPayrollReport,
  markPaid,
  getAdvances,
  createAdvance,
  deleteAdvance,
};
