const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../lib/db');

test('seeds three teachers', () => {
  const db = openDb(':memory:');
  assert.deepEqual(db.teachers.list().map((t) => t.name), ['講師A', '講師B', '講師C']);
});

test('duplicate teacher throws; new teacher appended active', () => {
  const db = openDb(':memory:');
  assert.throws(() => db.teachers.add('講師C'));
  const t = db.teachers.add('講師D');
  assert.equal(t.active, 1);
  db.teachers.update(t.id, { active: 0 });
  assert.equal(db.teachers.list().find((x) => x.name === '講師D').active, 0);
});

test('saveDraft upserts single row', () => {
  const db = openDb(':memory:');
  db.reports.saveDraft('E1', { course_id: 'C', event_date: '2026-11-12', memo: 'a' });
  db.reports.saveDraft('E1', { memo: 'b', learning: 'L' });
  const r = db.reports.get('E1');
  assert.equal(r.memo, 'b'); assert.equal(r.learning, 'L'); assert.equal(r.course_id, 'C'); assert.equal(r.status, 'draft');
});

test('markPosted sets status posted and link', () => {
  const db = openDb(':memory:');
  db.reports.saveDraft('E1', { course_id: 'C' });
  db.reports.markPosted('E1', { material_id: 'M', material_link: 'L', title: 'T', topic_id: 'X', body: 'B' });
  const r = db.reports.get('E1');
  assert.equal(r.status, 'posted'); assert.equal(r.material_link, 'L'); assert.ok(r.posted_at);
});

test('upsertFromClassroom derives student for unknown course and keeps edits', () => {
  const db = openDb(':memory:');
  db.courses.upsertFromClassroom([{ id: '1', name: 'テスト花子さん（SSコース）', calendarId: 'c' }, { id: '2', name: 'サンプル 太郎くん（CSコース）', calendarId: 'd' }]);
  assert.equal(db.courses.get('1').student, 'テスト花子');
  assert.equal(JSON.parse(db.courses.get('2').default_teacher_json)['数学'], '講師A');
  db.courses.update('1', { student: 'テスト花子編集' });
  db.courses.upsertFromClassroom([{ id: '1', name: 'テスト花子さん（SSコース）', calendarId: 'c' }]);
  assert.equal(db.courses.get('1').student, 'テスト花子編集');
});

test('report format/good/challenge persist, format defaults to standard', () => {
  const db = openDb(':memory:');
  assert.equal(db.reports.saveDraft('F1', { memo: 'a' }).format, 'standard');
  const r = db.reports.saveDraft('F1', { format: 'online11', good: 'g', challenge: 'c' });
  assert.deepEqual([r.format, r.good, r.challenge], ['online11', 'g', 'c']);
});
