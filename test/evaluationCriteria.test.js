const test = require('node:test');
const assert = require('node:assert');
const mongoose = require('mongoose');

const {
  activeCriteria, updateCriteria, resolveScores, scoresOf, averageOf, legacyFields, LEGACY_KEYS,
} = require('../src/utils/evaluationCriteria');
const Evaluation = require('../src/models/evaluation.model');

let n = 0;
const fakeKey = () => `c_test${++n}`;

test('academy without settings ⇒ the five default criteria', () => {
  assert.deepStrictEqual(activeCriteria(undefined).map((c) => c.key), LEGACY_KEYS);
  assert.strictEqual(activeCriteria([])[3].label, 'الدفاع');
});

test('rename keeps the key, new item gets a key, removed item stays inactive', () => {
  const r = updateCriteria(undefined, [
    { key: 'fitness', label: 'اللياقة' },
    { key: 'defense', label: 'الدفاع العميق' },
    { label: 'الجانب الخططي' },
  ], fakeKey);
  assert.ok(!r.error, r.error);
  const active = activeCriteria(r.value);
  assert.deepStrictEqual(active.map((c) => c.key), ['fitness', 'defense', 'c_test1']);
  assert.strictEqual(active[1].label, 'الدفاع العميق');
  const inactive = r.value.filter((c) => !c.isActive).map((c) => c.key);
  assert.deepStrictEqual(inactive.sort(), ['attack', 'basicSkills', 'commitment']);
});

test('criteria validation', () => {
  assert.ok(updateCriteria(undefined, []).error);
  assert.ok(updateCriteria(undefined, Array.from({ length: 9 }, (_, i) => ({ label: `بند ${i}` }))).error);
  assert.ok(updateCriteria(undefined, [{ label: 'أ' }]).error);
  assert.ok(updateCriteria(undefined, [{ label: 'السرعة' }, { label: 'السرعة' }]).error);
});

test('new app: scores by criteria, label snapshot, every item required', () => {
  const criteria = updateCriteria(undefined, [{ key: 'defense', label: 'الدفاع العميق' }, { label: 'التمرير' }], fakeKey).value;
  const key2 = activeCriteria(criteria)[1].key;
  const ok = resolveScores(criteria, { scores: [{ key: 'defense', value: 8 }, { key: key2, value: 6 }] });
  assert.deepStrictEqual(ok.scores, [
    { key: 'defense', label: 'الدفاع العميق', value: 8 },
    { key: key2, label: 'التمرير', value: 6 },
  ]);
  assert.ok(resolveScores(criteria, { scores: [{ key: 'defense', value: 8 }] }).error);
  assert.ok(resolveScores(criteria, { scores: [{ key: 'defense', value: 11 }, { key: key2, value: 6 }] }).error);
});

test('old app sends the five fields ⇒ accepted with current labels', () => {
  const criteria = updateCriteria(undefined, [{ key: 'defense', label: 'الدفاع العميق' }], fakeKey).value;
  const r = resolveScores(criteria, { fitness: 5, basicSkills: 6, attack: 7, defense: 8, commitment: 9 });
  assert.strictEqual(r.scores.length, 5);
  assert.strictEqual(r.scores.find((x) => x.key === 'defense').label, 'الدفاع العميق');
  assert.ok(resolveScores(undefined, { fitness: 5 }).error);
});

test('legacy evaluation is read from the five fields; average and filler', () => {
  const scores = scoresOf({ fitness: 6, basicSkills: 7, attack: 8, defense: 9, commitment: 10 });
  assert.strictEqual(scores.length, 5);
  assert.strictEqual(averageOf(scores), 8);
  const custom = [{ key: 'defense', label: 'الدفاع العميق', value: 9 }, { key: 'c_x', label: 'التمرير', value: 5 }];
  assert.deepStrictEqual(legacyFields(custom, 7), { fitness: 7, basicSkills: 7, attack: 7, defense: 9, commitment: 7 });
});

test('evaluation JSON always has scores + the five fields (old apps do not crash)', () => {
  const ev = new Evaluation({
    academyId: new mongoose.Types.ObjectId(),
    playerId: new mongoose.Types.ObjectId(),
    evaluatorId: new mongoose.Types.ObjectId(),
    scores: [{ key: 'defense', label: 'الدفاع العميق', value: 9 }, { key: 'c_x', label: 'التمرير', value: 5 }],
    defense: 9,
  });
  const json = JSON.parse(JSON.stringify(ev));
  assert.strictEqual(json.scores.length, 2);
  assert.strictEqual(json.average, 7);
  for (const k of LEGACY_KEYS) assert.strictEqual(typeof json[k], 'number', k);
  assert.strictEqual(json.defense, 9);
  assert.strictEqual(json.fitness, 7);

  const legacy = JSON.parse(JSON.stringify(new Evaluation({
    academyId: new mongoose.Types.ObjectId(),
    playerId: new mongoose.Types.ObjectId(),
    evaluatorId: new mongoose.Types.ObjectId(),
    fitness: 5, basicSkills: 5, attack: 5, defense: 5, commitment: 5,
  })));
  assert.deepStrictEqual(legacy.scores.map((s) => s.label), ['اللياقة', 'المهارات الأساسية', 'الهجوم', 'الدفاع', 'الالتزام']);
});
