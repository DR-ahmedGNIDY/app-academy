const test = require('node:test');
const assert = require('node:assert');
const mongoose = require('mongoose');

const Evaluation = require('../src/models/evaluation.model');
const User = require('../src/models/user.model');
const Player = require('../src/models/player.model');
const { evaluationDateRange, MAX_ACADEMY_EVALUATIONS_LIMIT } = require('../src/utils/evaluationQuery');

// وثائق في الذاكرة فقط — بلا اتصال بقاعدة البيانات.
const newEvaluation = () => new Evaluation({
  academyId: new mongoose.Types.ObjectId(),
  playerId: new mongoose.Types.ObjectId(),
  evaluatorId: new mongoose.Types.ObjectId(),
  fitness: 7, basicSkills: 6, attack: 8, defense: 5, commitment: 9,
});
const toJson = (doc) => JSON.parse(JSON.stringify(doc));

test('populated evaluator is sent as {_id, name} (was "[object Object]")', () => {
  const user = new User({ name: 'كابتن أحمد', email: 'c@test.local', password: 'x', role: 'admin' });
  const ev = newEvaluation();
  ev.evaluatorId = user;
  const json = toJson(ev);
  assert.deepStrictEqual(json.evaluatorId, { _id: user._id.toString(), name: 'كابتن أحمد' });
});

test('unpopulated evaluator stays a plain id string', () => {
  const ev = newEvaluation();
  const json = toJson(ev);
  assert.strictEqual(json.evaluatorId, ev.evaluatorId.toString());
  assert.strictEqual(typeof json.playerId, 'string');
});

test('populated player keeps name/code and a string playerId', () => {
  const player = new Player({ fullName: 'لاعب تجربة', playerCode: 'T-0001' });
  const ev = newEvaluation();
  ev.playerId = player;
  const json = toJson(ev);
  assert.strictEqual(json.playerId, player._id.toString());
  assert.strictEqual(json.playerName, 'لاعب تجربة');
  assert.strictEqual(json.playerCode, 'T-0001');
});

test('date range: none / invalid ⇒ null', () => {
  assert.strictEqual(evaluationDateRange(undefined, undefined), null);
  assert.strictEqual(evaluationDateRange('', 'not-a-date'), null);
});

test('date range: midnight end is extended to the end of that day', () => {
  const r = evaluationDateRange('2026-11-01T00:00:00.000', '2026-11-30T00:00:00.000');
  assert.deepStrictEqual(r.$gte, new Date('2026-11-01T00:00:00.000'));
  const end = r.$lte;
  assert.strictEqual(end.getDate(), 30);
  assert.strictEqual(end.getHours(), 23);
  assert.strictEqual(end.getMinutes(), 59);
});

test('date range: an end with a time is kept as is', () => {
  const r = evaluationDateRange(null, '2026-11-30T15:30:00.000');
  assert.strictEqual(r.$gte, undefined);
  assert.deepStrictEqual(r.$lte, new Date('2026-11-30T15:30:00.000'));
});

test('report limit allows the 500 the reports ask for', () => {
  assert.ok(MAX_ACADEMY_EVALUATIONS_LIMIT >= 500);
});
