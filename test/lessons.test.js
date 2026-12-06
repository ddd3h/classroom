const test = require('node:test');
const assert = require('node:assert/strict');
const { toLesson, matchMaterial, pickTopic, reportTitle, buildBody, listLessons } = require('../lib/lessons');

const course = { id: 'C1', name: 'サンプル 太郎くん（CSコース）', calendarId: 'cal1' };
const ev = (summary, s, e, extra = {}) => ({ id: 'E1', summary, start: { dateTime: s }, end: { dateTime: e }, ...extra });

test('toLesson converts UTC to JST date and HH:MM', () => {
  const l = toLesson(ev('サンプル太郎｜数学｜通常｜講師A', '2026-11-12T10:00:00Z', '2026-11-12T11:20:00Z'), course);
  assert.equal(l.date, '2026-11-12'); assert.equal(l.start, '19:00'); assert.equal(l.end, '20:20');
  assert.equal(l.subject, '数学'); assert.deepEqual(l.teachers, ['講師A']); assert.equal(l.courseId, 'C1'); assert.equal(l.calendarId, 'cal1');
});

test('toLesson crosses midnight JST correctly', () => {
  const l = toLesson(ev('サンプル太郎｜数学｜通常｜講師A', '2026-10-23T15:30:00Z', '2026-10-23T16:50:00Z'), course);
  assert.equal(l.date, '2026-10-24'); assert.equal(l.start, '00:30');
});

test('toLesson skips all-day and non-lesson; flags unstructured', () => {
  assert.equal(toLesson({ id: 'x', summary: 'サンプル太郎｜数学｜通常｜講師A', start: { date: '2026-11-12' }, end: { date: '2026-11-13' } }, course), null);
  assert.equal(toLesson(ev('サンプル太郎｜-｜テスト｜-', '2026-11-12T10:00:00Z', '2026-11-12T11:00:00Z'), course), null);
  const u = toLesson(ev('デモ二郎くん通常授業', '2026-11-12T10:00:00Z', '2026-11-12T11:00:00Z'), course);
  assert.equal(u.unstructured, true); assert.equal(u.summary, 'デモ二郎くん通常授業');
});

test('matchMaterial picks same-date material with matching subject topic', () => {
  const topics = { T1: '国語指導報告', T2: '社会指導報告' };
  const mats = [{ id: 'm1', title: '2026/10/24 指導報告', topicId: 'T1' }, { id: 'm2', title: '2026/10/24 指導報告', topicId: 'T2' }];
  const l = { date: '2026-10-24', subject: '社会' };
  assert.equal(matchMaterial(l, mats, topics).id, 'm2');
  assert.equal(matchMaterial({ date: '2026-10-25', subject: '社会' }, mats, topics), null);
});

test('matchMaterial with generic topic matches by date only', () => {
  const mats = [{ id: 'm1', title: '2026/11/12 指導報告', topicId: 'T' }];
  assert.equal(matchMaterial({ date: '2026-11-12', subject: '-' }, mats, { T: '指導報告' }).id, 'm1');
});

test('pickTopic prefers subject topic then generic', () => {
  assert.equal(pickTopic([{ topicId: 'a', name: '指導報告' }, { topicId: 'b', name: '数学指導報告' }], '数学').topicId, 'b');
  assert.equal(pickTopic([{ topicId: 'a', name: '指導報告' }], '数学').name, '指導報告');
  assert.equal(pickTopic([], '数学'), null);
});

test('reportTitle is always "YYYY/MM/DD 指導報告"', () => {
  assert.equal(reportTitle('2026-11-07'), '2026/11/07 指導報告');
});

test('buildBody exact format', () => {
  assert.equal(buildBody({ start: '19:00', end: '20:20', teacher: '講師A', learning: ' a\nb\nc ', homework: 'd\n' }),
    '時間：19:00〜20:20\n担当講師：講師A\n\n◯本日の学習内容\na\nb\nc\n\n◯次回までの宿題\nd');
});

test('buildBody online11 format', () => {
  assert.equal(buildBody({ format: 'online11', date: '2026-11-26', start: '19:00', end: '20:20', teacher: '講師A', learning: ' a ', good: 'b', challenge: 'c', homework: 'd\n' }),
    '日時：2026/11/26 19:00〜20:20\n\n〇 今回の指導内容\na\n\n〇 生徒さんの良かった点\nb\n\n〇 今後の課題と解決策\nc\n\n〇 次回までの宿題\nd');
});

test('listLessons filters by teacher and derives status', async () => {
  const google = {
    listCourses: async () => [course],
    listEvents: async () => [
      ev('サンプル太郎｜数学｜通常｜講師A', '2026-11-12T10:00:00Z', '2026-11-12T11:20:00Z', { id: 'A' }),
      ev('サンプル太郎｜国語｜通常｜講師B・講師A', '2026-11-13T10:00:00Z', '2026-11-13T11:20:00Z', { id: 'B' }),
      ev('サンプル太郎｜社会｜通常｜講師C', '2026-11-14T10:00:00Z', '2026-11-14T11:20:00Z', { id: 'C' }),
      ev('手書きの予定', '2026-11-14T12:00:00Z', '2026-11-14T13:00:00Z', { id: 'D' }),
    ],
    listMaterials: async () => [{ id: 'm', title: '2026/11/12 指導報告', topicId: 'T1', alternateLink: 'L', state: 'PUBLISHED' }],
    listTopics: async () => [{ topicId: 'T1', name: '数学指導報告' }],
  };
  const db = { reports: { get: (id) => (id === 'B' ? { status: 'draft' } : null) } };
  const r = await listLessons(google, db, { from: '2026-11-10', to: '2026-11-15', teacher: '講師A', noCache: true });
  assert.deepEqual(r.lessons.map((l) => [l.eventId, l.status]), [['A', '投稿済み'], ['B', '下書き']]);
  assert.equal(r.lessons[0].link, 'L');
  assert.equal(r.unstructured.length, 1);
  const all = await listLessons(google, db, { from: '2026-11-10', to: '2026-11-15', noCache: true });
  assert.equal(all.lessons.find((l) => l.eventId === 'C').status, '未報告');
});
