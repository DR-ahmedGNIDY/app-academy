const Staff = require('../models/staff.model');
const AppError = require('../utils/AppError');
const { sendSuccess, sendPaginated } = require('../utils/apiResponse');
const { deleteImage } = require('../config/cloudinary');
const logger = require('../utils/logger');
const { logActivity } = require('../utils/activityLogger');
const escapeRegex = require('../utils/escapeRegex');
const {
  scopeFilter, assertRecordBranch, resolveWriteBranch, applyWriteBranch,
} = require('../utils/branchScope');

const STAFF_OTHER_BRANCH = 'هذا الموظف تابع لفرع ليس لديك صلاحية عليه';

const parseArrayField = (raw) => {
  if (raw === undefined || raw === null) return undefined;
  if (Array.isArray(raw)) return raw.map((s) => String(s).trim()).filter(Boolean);
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return [];
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) return parsed.map((s) => String(s).trim()).filter(Boolean);
    } catch (_) {
      // not JSON — fall through to comma-split
    }
    return trimmed.split(',').map((s) => s.trim()).filter(Boolean);
  }
  return undefined;
};

// ─── GET /staff ──────────────────────────────────────────────────────────────
const getStaff = async (req, res, next) => {
  const page = Math.max(1, parseInt(req.query.page) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 20));
  const skip = (page - 1) * limit;

  const filter = { academyId: req.user.academyId, ...scopeFilter(req) };

  if (req.query.showInactive !== 'true') {
    filter.isActive = true;
  }

  if (req.query.search && req.query.search.trim().length > 0) {
    const regex = new RegExp(escapeRegex(req.query.search.trim()), 'i');
    filter.$or = [{ fullName: regex }, { phone: regex }, { position: regex }];
  }

  const [staff, total] = await Promise.all([
    Staff.find(filter).sort({ created_at: -1 }).skip(skip).limit(limit),
    Staff.countDocuments(filter),
  ]);

  return sendPaginated(res, { data: staff, total, page, limit, message: 'تم جلب الموظفين بنجاح' });
};

// ─── GET /staff/:id ──────────────────────────────────────────────────────────
const getStaffById = async (req, res, next) => {
  const staff = await Staff.findById(req.params.id);
  if (!staff) return next(new AppError('الموظف غير موجود', 404));
  if (staff.academyId.toString() !== req.user.academyId?.toString()) {
    return next(new AppError('ليس لديك صلاحية للوصول إلى هذا الموظف', 403));
  }
  assertRecordBranch(req, staff, { message: STAFF_OTHER_BRANCH });
  return sendSuccess(res, { data: staff, message: 'تم جلب بيانات الموظف بنجاح' });
};

// ─── POST /staff ─────────────────────────────────────────────────────────────
const createStaff = async (req, res, next) => {
  const {
    fullName, position, phone, email, hireDate, baseSalary,
    monthlyAttendanceTarget, deductionType, deductionValue,
  } = req.body;

  const staffData = {
    academyId: req.user.academyId,
    fullName,
    position,
    phone,
    hireDate,
    monthlyAttendanceTarget,
    deductionType,
    deductionValue,
  };

  if (email !== undefined && email !== '') staffData.email = email;
  if (baseSalary !== undefined && baseSalary !== '') staffData.baseSalary = baseSalary;

  const workingDays = parseArrayField(req.body.workingDays);
  if (workingDays !== undefined) staffData.workingDays = workingDays;

  if (req.file) {
    staffData.photo_url = req.file.path;
    staffData.photo_public_id = req.file.filename;
  }

  // الفرع الأساسي للموظف (مرتبه بيتحسب عليه): المبعوت/المختار، أو فرع المدير المقصور، أو الرئيسي.
  applyWriteBranch(staffData, await resolveWriteBranch(req, req.user.academyId));

  const staff = await Staff.create(staffData);

  logger.info(`Staff created: ${staff.fullName}`);
  logActivity(req, {
    actionType: 'ADD_STAFF', entityType: 'STAFF',
    entityId: staff._id, entityName: staff.fullName, academyId: staff.academyId,
  });
  return sendSuccess(res, { data: staff, message: 'تم إضافة الموظف بنجاح', statusCode: 201 });
};

// ─── PUT /staff/:id ──────────────────────────────────────────────────────────
const updateStaff = async (req, res, next) => {
  const staff = await Staff.findById(req.params.id).select('+photo_public_id');
  if (!staff) return next(new AppError('الموظف غير موجود', 404));
  if (staff.academyId.toString() !== req.user.academyId?.toString()) {
    return next(new AppError('ليس لديك صلاحية لتعديل هذا الموظف', 403));
  }
  assertRecordBranch(req, staff, { message: STAFF_OTHER_BRANCH });
  // نقل الموظف لفرع تاني (الفرع الأساسي). المرتبات القديمة بتفضل على فرعها.
  const bodyBranch = req.body.branchId;
  if (bodyBranch !== undefined && bodyBranch !== null && bodyBranch !== '' &&
      String(bodyBranch) !== String(staff.branchId)) {
    const target = await resolveWriteBranch(req, staff.academyId, { fromQuery: false });
    if (target.branchId) staff.branchId = target.branchId;
  }

  const allowedFields = [
    'fullName', 'position', 'phone', 'email', 'hireDate', 'baseSalary',
    'monthlyAttendanceTarget', 'deductionType', 'deductionValue',
  ];
  for (const field of allowedFields) {
    if (req.body[field] !== undefined) staff[field] = req.body[field];
  }

  const workingDays = parseArrayField(req.body.workingDays);
  if (workingDays !== undefined) staff.workingDays = workingDays;

  if (req.file) {
    if (staff.photo_public_id) {
      await deleteImage(staff.photo_public_id).catch(() => {});
    }
    staff.photo_url = req.file.path;
    staff.photo_public_id = req.file.filename;
  }

  await staff.save();

  logger.info(`Staff updated: ${staff.fullName}`);
  logActivity(req, {
    actionType: 'UPDATE_STAFF', entityType: 'STAFF',
    entityId: staff._id, entityName: staff.fullName, academyId: staff.academyId,
  });
  return sendSuccess(res, { data: staff, message: 'تم تحديث بيانات الموظف بنجاح' });
};

// ─── DELETE /staff/:id ───────────────────────────────────────────────────────
const deleteStaff = async (req, res, next) => {
  const staff = await Staff.findById(req.params.id);
  if (!staff) return next(new AppError('الموظف غير موجود', 404));
  if (staff.academyId.toString() !== req.user.academyId?.toString()) {
    return next(new AppError('ليس لديك صلاحية لحذف هذا الموظف', 403));
  }
  assertRecordBranch(req, staff, { message: STAFF_OTHER_BRANCH });

  staff.isActive = false;
  await staff.save();

  logger.info(`Staff deleted (soft): ${staff.fullName}`);
  logActivity(req, {
    actionType: 'DELETE_STAFF', entityType: 'STAFF',
    entityId: staff._id, entityName: staff.fullName, academyId: staff.academyId,
  });
  return sendSuccess(res, { message: 'تم حذف الموظف بنجاح' });
};

module.exports = { getStaff, getStaffById, createStaff, updateStaff, deleteStaff };
