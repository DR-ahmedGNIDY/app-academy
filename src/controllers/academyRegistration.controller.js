const Academy = require('../models/academy.model');
const User = require('../models/user.model');
const AcademySubscription = require('../models/academySubscription.model');
const Branch = require('../models/branch.model');
const { ensureMainBranch } = require('../utils/branchCache');
const AppError = require('../utils/AppError');
const { generateToken, generateRefreshToken } = require('../utils/jwt');
const { deleteImage } = require('../config/cloudinary');
const logger = require('../utils/logger');

const TRIAL_DAYS = 30;

// يطبّع قائمة الرياضات القادمة من فورم التسجيل (multipart):
// sports = نص JSON لقائمة، أو قائمة، أو نص مفصول بفواصل. fallback: sport المفردة.
// يزيل المسافات والفراغات والتكرار مع الحفاظ على الترتيب.
const parseSports = (sports, sport) => {
  let list = [];
  if (Array.isArray(sports)) {
    list = sports;
  } else if (typeof sports === 'string' && sports.trim().length > 0) {
    try {
      const parsed = JSON.parse(sports);
      list = Array.isArray(parsed) ? parsed : [String(parsed)];
    } catch (_) {
      list = sports.split(',');
    }
  }
  if (list.length === 0 && sport) list = [sport];
  const seen = new Set();
  const out = [];
  for (const raw of list) {
    const s = String(raw ?? '').trim();
    if (s && !seen.has(s)) { seen.add(s); out.push(s); }
  }
  return out;
};
const TRIAL_MAX_PLAYERS = 25;
const MAX_REGISTRATION_BRANCHES = 20;

/**
 * فروع الأكاديمية من فورم التسجيل (اختيارية): branches = قائمة أو نص JSON
 * لعناصر { name, address?, phone? }. أول عنصر = الفرع الرئيسي.
 * بيرجّع [] لو مفيش فروع (السلوك القديم: "الفرع الرئيسي" بعنوان المدينة)،
 * ويرمي Error برسالة عربية لو البيانات غلط.
 */
const parseBranches = (raw) => {
  if (raw === undefined || raw === null || raw === '') return [];
  let list = raw;
  if (typeof raw === 'string') {
    try { list = JSON.parse(raw); } catch (_) { throw new Error('بيانات الفروع غير صحيحة'); }
  }
  if (!Array.isArray(list)) throw new Error('بيانات الفروع غير صحيحة');
  if (list.length > MAX_REGISTRATION_BRANCHES) throw new Error(`الحد الأقصى ${MAX_REGISTRATION_BRANCHES} فرع عند التسجيل — تقدر تضيف الباقي بعدين`);
  const seen = new Set();
  return list.map((item) => {
    const name = String((item && item.name) ?? '').trim();
    const address = String((item && item.address) ?? '').trim();
    const phone = String((item && item.phone) ?? '').trim();
    if (name.length < 2 || name.length > 100) throw new Error('اسم الفرع يجب أن يكون بين 2 و 100 حرف');
    if (address.length > 300) throw new Error('عنوان الفرع طويل جداً');
    if (phone.length > 30) throw new Error('رقم تليفون الفرع طويل جداً');
    const key = name.toLowerCase();
    if (seen.has(key)) throw new Error(`اسم الفرع "${name}" متكرر`);
    seen.add(key);
    return { name, address, phone };
  });
};

// POST /api/v1/register-academy  (عام) — تسجيل ذاتي لأكاديمية جديدة.
// ينشئ تلقائياً: Academy + User(academy_admin) + AcademySubscription(trial).
// يسجّل الدخول مباشرة (يعيد token) لتجربة سلسة.
const registerAcademy = async (req, res, next) => {
  const { academyName, adminName, phone, email, city, sport, sports, password, currency } =
    req.body;
  // الفروع اتراجعت في الـ validator؛ هنا بس بنحوّلها.
  const branchInputs = parseBranches(req.body.branches);

  // منع تكرار البريد قبل أي إنشاء.
  const existing = await User.findOne({ email: String(email).toLowerCase().trim() });
  if (existing) {
    if (req.file && req.file.filename) await deleteImage(req.file.filename).catch(() => {});
    return next(new AppError('البريد الإلكتروني مستخدم بالفعل', 409));
  }

  let academy;
  let user;
  let mainBranch;
  let branches = [];
  try {
    // 1) الأكاديمية
    academy = await Academy.create({
      name: academyName,
      phone,
      address: city, // المدينة تُخزَّن كعنوان (النموذج الحالي يتطلب address)
      // العملة مشتقّة من الدولة المختارة في الفرونت؛ الافتراضي EGP لو غابت.
      currency: currency || 'EGP',
      sports: parseSports(sports, sport),
      logo_url: req.file ? req.file.path : null,
      logo_public_id: req.file ? req.file.filename : null,
    });

    // 1.5) الفرع الرئيسي (كل بيانات الأكاديمية بتتربط بيه لحد ما تضيف فروع تانية)
    // لو اختار فروع في الفورم: أولها الرئيسي بالاسم والعنوان اللي كتبهم، والباقي بالترتيب.
    const [mainInput, ...extraInputs] = branchInputs;
    mainBranch = await ensureMainBranch(academy._id, {
      name: mainInput?.name,
      address: mainInput?.address || city || '',
      phone: mainInput?.phone || phone || '',
    });
    branches = [mainBranch];
    for (let i = 0; i < extraInputs.length; i++) {
      const b = extraInputs[i];
      branches.push(await Branch.create({
        academyId: academy._id, name: b.name, address: b.address, phone: b.phone, isMain: false, order: i + 1,
      }));
    }

    // 2) مدير الأكاديمية
    user = await User.create({
      name: adminName,
      email,
      password,
      role: 'academy_admin',
      academyId: academy._id,
    });

    // 3) اشتراك تجريبي (7 أيام / 7 لاعبين)
    const now = new Date();
    const endDate = new Date(now.getTime() + TRIAL_DAYS * 24 * 60 * 60 * 1000);
    await AcademySubscription.create({
      academyId: academy._id,
      status: 'trial',
      plan: 'trial',
      maxPlayers: TRIAL_MAX_PLAYERS,
      startDate: now,
      endDate,
      // الأكاديمية الجديدة تحصل على بوابة اللاعب مفعّلة تلقائياً أثناء التجربة.
      playerPortalEnabled: true,
      history: [
        {
          action: 'CREATED_TRIAL',
          plan: 'trial',
          maxPlayers: TRIAL_MAX_PLAYERS,
          startDate: now,
          endDate,
          changedByName: adminName,
          note: 'إنشاء أكاديمية جديدة عبر التسجيل الذاتي',
          changedAt: now,
        },
      ],
    });

    logger.info(`Academy registered: ${academy.name} (${user.email}) — trial ${TRIAL_DAYS}d`);
  } catch (err) {
    // تنظيف عند الفشل حتى لا تبقى بيانات ناقصة.
    if (user) await User.deleteOne({ _id: user._id }).catch(() => {});
    if (academy) await Branch.deleteMany({ academyId: academy._id }).catch(() => {});
    if (academy) await Academy.deleteOne({ _id: academy._id }).catch(() => {});
    if (req.file && req.file.filename) await deleteImage(req.file.filename).catch(() => {});
    return next(err);
  }

  // تسجيل دخول تلقائي.
  const token = generateToken(user._id, user.tokenVersion || 0);
  const refreshToken = generateRefreshToken(user._id, user.tokenVersion || 0);

  return res.status(201).json({
    success: true,
    message: 'تم إنشاء الأكاديمية بنجاح',
    token,
    refreshToken,
    data: {
      _id: user._id,
      name: user.name,
      email: user.email,
      role: user.role,
      academy_id: academy._id.toString(),
      academy_name: academy.name,
      created_at: user.created_at,
      branch_access: 'all',
      branch_ids: [],
      branches: branches.filter(Boolean).map((b) => ({
        _id: String(b._id),
        name: b.name,
        is_main: Boolean(b.isMain),
        address: b.address || '',
        phone: b.phone || '',
        whatsapp: b.whatsapp || '',
      })),
    },
  });
};

module.exports = { registerAcademy, parseSports, parseBranches };
