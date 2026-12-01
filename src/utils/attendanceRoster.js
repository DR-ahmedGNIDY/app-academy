/**
 * قائمة اللاعبين للتحضير من شاشة الحضور (دوال نقية).
 *
 * صف لكل لاعب: هل حضر في التاريخ المطلوب، هل اليوم من أيام تمرينه، وحالة
 * اشتراكه الأخير (نشط / منتهي / مجمّد / لا يوجد) — نفس تعريفات شاشة المسح.
 */
const { activeFreeze } = require('./subscriptionFreeze');

// أيام الأسبوع بالعربي مرتبطة بـ Date.getDay() — مطابقة لـ player.attendanceDays.
const WEEKDAY_AR = ['الأحد', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];

/** اسم يوم الأسبوع لتاريخ 'YYYY-MM-DD' (بتوقيت محلي، بدون إزاحة UTC). */
function weekdayOf(dateStr) {
  const [y, m, d] = String(dateStr).split('-').map(Number);
  return WEEKDAY_AR[new Date(y, m - 1, d).getDay()];
}

/** حالة آخر اشتراك: active | expired | frozen | none. */
function subscriptionStateOf(sub, now = new Date()) {
  if (!sub) return 'none';
  const active = !sub.exhaustedAt && new Date(sub.endDate) >= now;
  if (!active) return 'expired';
  return activeFreeze(sub, now) ? 'frozen' : 'active';
}

/**
 * يبني صفوف القائمة.
 * players: [{ _id, fullName, playerCode, image_url, sport, groupId, attendanceDays }]
 * records: سجلات حضور التاريخ [{ _id, playerId, kind, time }]
 * latestSubs: { [playerId]: subscription }   groups: { [groupId]: name }
 */
function buildRosterRows({ players, records, latestSubs, groups, date, now = new Date() }) {
  const weekday = weekdayOf(date);
  const byPlayer = new Map(records.map((r) => [String(r.playerId), r]));
  const rows = players.map((p) => {
    const id = String(p._id);
    const rec = byPlayer.get(id);
    const groupId = p.groupId ? String(p.groupId) : null;
    return {
      id,
      fullName: p.fullName,
      playerCode: p.playerCode,
      image_url: p.image_url || null,
      sport: p.sport || null,
      groupId,
      groupName: groupId ? groups[groupId] || null : null,
      scheduledToday: Array.isArray(p.attendanceDays) && p.attendanceDays.includes(weekday),
      presentToday: !!rec,
      attendanceId: rec ? String(rec._id) : null,
      attendanceKind: rec ? rec.kind || 'regular' : null,
      attendanceTime: rec ? rec.time || null : null,
      subscriptionState: subscriptionStateOf(latestSubs[id], now),
    };
  });
  return {
    date,
    weekday,
    rows,
    counts: {
      total: rows.length,
      present: rows.filter((r) => r.presentToday).length,
      scheduled: rows.filter((r) => r.scheduledToday).length,
    },
  };
}

module.exports = { WEEKDAY_AR, weekdayOf, subscriptionStateOf, buildRosterRows };
