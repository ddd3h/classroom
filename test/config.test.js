const test = require('node:test');
const assert = require('node:assert/strict');
const { studentFromCourseName, COURSE_SEED, TZ } = require('../lib/config');

test('studentFromCourseName strips honorific and course suffix', () => {
  assert.equal(studentFromCourseName('テスト花子さん（SSコース）'), 'テスト花子');
  assert.equal(studentFromCourseName('デモ一郎くん家庭教師'), 'デモ一郎');
  assert.equal(studentFromCourseName('デモ五郎くん個別指導（練習用会員）'), 'デモ五郎');
  assert.equal(studentFromCourseName('サンプル 太郎くん（CSコース）'), 'サンプル太郎');
});

test('COURSE_SEED has サンプル太郎くん teachers and TZ fixed', () => {
  assert.equal(COURSE_SEED['サンプル 太郎くん（CSコース）'].teacher['数学'], '講師A');
  assert.equal(TZ, 'Asia/Tokyo');
});
