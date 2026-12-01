const test = require('node:test');
const assert = require('node:assert');

const { weekdayOf, subscriptionStateOf, buildRosterRows } = require('../src/utils/attendanceRoster');

const d = (y, m, day, h = 12) => new Date(y, m - 1, day, h);
const now = d(2026, 12, 1); // الثلاثاء

test('weekday of a YYYY-MM-DD date (local, no UTC shift)', () => {
  assert.strictEqual(weekdayOf('2026-12-01'), 'الثلاثاء');
  assert.strictEqual(weekdayOf('2026-12-05'), 'السبت');
});

test('subscription state: none / active / expired / exhausted / frozen', () => {
  assert.strictEqual(subscriptionStateOf(null, now), 'none');
  assert.strictEqual(subscriptionStateOf({ endDate: d(2026, 12, 20) }, now), 'active');
  assert.strictEqual(subscriptionStateOf({ endDate: d(2026, 11, 20) }, now), 'expired');
  assert.strictEqual(subscriptionStateOf({ endDate: d(2026, 12, 20), exhaustedAt: d(2026, 11, 30) }, now), 'expired');
  const frozen = {
    endDate: d(2026, 12, 30),
    freezes: [{ startDate: d(2026, 11, 28, 0), endDate: d(2026, 12, 10, 0), days: 12 }],
  };
  assert.strictEqual(subscriptionStateOf(frozen, now), 'frozen');
});

test('rows: present today, scheduled today, group name, counts', () => {
  const players = [
    { _id: 'p1', fullName: 'أحمد', playerCode: 'Y-0001', groupId: 'g1', attendanceDays: ['الثلاثاء', 'الخميس'] },
    { _id: 'p2', fullName: 'بلال', playerCode: 'Y-0002', groupId: null, attendanceDays: ['السبت'] },
  ];
  const r = buildRosterRows({
    players,
    records: [{ _id: 'a1', playerId: 'p1', kind: 'regular', time: '17:05' }],
    latestSubs: { p1: { endDate: d(2026, 12, 20) } },
    groups: { g1: 'تحت 12' },
    date: '2026-12-01',
    now,
  });
  assert.strictEqual(r.weekday, 'الثلاثاء');
  assert.deepStrictEqual(r.counts, { total: 2, present: 1, scheduled: 1 });

  const [a, b] = r.rows;
  assert.strictEqual(a.presentToday, true);
  assert.strictEqual(a.attendanceId, 'a1');
  assert.strictEqual(a.attendanceTime, '17:05');
  assert.strictEqual(a.groupName, 'تحت 12');
  assert.strictEqual(a.scheduledToday, true);
  assert.strictEqual(a.subscriptionState, 'active');

  assert.strictEqual(b.presentToday, false);
  assert.strictEqual(b.attendanceId, null);
  assert.strictEqual(b.groupId, null);
  assert.strictEqual(b.scheduledToday, false);
  assert.strictEqual(b.subscriptionState, 'none');
});
