const test = require('node:test');
const assert = require('node:assert/strict');
const { parseTitle, formatTitle, guessFields, buildProps, LESSON_KINDS } = require('../lib/titles');
const { COURSE_SEED } = require('../lib/config');

test('parseTitle full structured title with note', () => {
  assert.deepEqual(parseTitle('サンプル太郎｜数学｜通常｜講師A｜19日前倒し分'), {
    student: 'サンプル太郎', subject: '数学', kind: '通常', teacher: '講師A', teachers: ['講師A'], note: '19日前倒し分',
  });
});

test('parseTitle accepts half-width bars, spaces, multiple teachers', () => {
  const p = parseTitle('デモ二郎 | - | 通常 | 講師B・講師C');
  assert.deepEqual(p.teachers, ['講師B', '講師C']);
  assert.equal(p.note, '');
  assert.equal(p.subject, '-');
});

test('parseTitle returns null for unstructured or malformed', () => {
  assert.equal(parseTitle('サンプル太郎｜数学｜通常'), null);
  assert.equal(parseTitle('デモ二郎くん通常授業'), null);
  assert.equal(parseTitle('a｜b｜謎｜c'), null);
  assert.equal(parseTitle(''), null);
  assert.equal(parseTitle(undefined), null);
});

test('formatTitle round-trips', () => {
  const s = 'サンプル太郎｜数学｜通常｜講師A｜19日前倒し分';
  assert.equal(formatTitle(parseTitle(s)), s);
  assert.equal(formatTitle({ student: 'デモ二郎', subject: '-', kind: '通常', teacher: '講師B', note: '' }), 'デモ二郎｜-｜通常｜講師B');
});

test('guessFields for 振替 with subject', () => {
  const g = guessFields('【振替】サンプル花子さん通常授業（数学）', COURSE_SEED['サンプル 花子さん（SSコース）']);
  assert.equal(g.subject, '数学'); assert.equal(g.kind, '振替'); assert.equal(g.teacher, '講師A'); assert.equal(g.note, '');
});

test('guessFields for non-lesson test', () => {
  const g = guessFields('デモ一郎くん漢検3級', COURSE_SEED['デモ 一郎くん家庭教師']);
  assert.deepEqual({ kind: g.kind, subject: g.subject, teacher: g.teacher, note: g.note }, { kind: 'テスト', subject: '-', teacher: '-', note: '漢検3級' });
});

test('buildProps includes v=1 and origTitle', () => {
  const p = buildProps({ student: 'a', subject: 'b', kind: '通常', teacher: 'c', note: '' }, { courseId: '1', origTitle: 'x' });
  assert.equal(p.v, '1'); assert.equal(p.origTitle, 'x'); assert.equal(p.courseId, '1');
  assert.ok(LESSON_KINDS.has('通常'));
});
