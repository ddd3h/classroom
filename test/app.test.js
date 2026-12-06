const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { createApp } = require('../lib/app');
const { openDb } = require('../lib/db');
const { ReauthError } = require('../lib/google');
const { LlmError } = require('../lib/llm');

const COURSE = { id: 'C1', name: 'サンプル 太郎くん（CSコース）', calendarId: 'cal1' };
const EVENT = { id: 'E1', summary: 'サンプル太郎｜数学｜通常｜講師A', start: { dateTime: '2026-11-12T10:00:00Z' }, end: { dateTime: '2026-11-12T11:20:00Z' } };

function stubGoogle(over = {}) {
  const g = {
    created: 0, materials: [],
    listCourses: async () => [COURSE],
    listTopics: async () => [{ topicId: 'T1', name: '数学指導報告' }],
    listMaterials: async () => g.materials,
    listEvents: async () => [EVENT],
    getEvent: async () => EVENT,
    patchEvent: async (cal, id, p) => ({ ...EVENT, ...p }),
    createMaterial: async (cid, m) => { g.created++; await new Promise((r) => setTimeout(r, 30)); return { id: 'M' + g.created, alternateLink: 'L' + g.created, ...m }; },
    patchMaterial: async () => ({}),
    startAuth: () => ({ url: 'https://accounts.google.com/x' }),
    finishAuth: async () => ({ ok: true }),
    ...over,
  };
  return g;
}

async function start(google, llm = { proofread: async () => ({ learning: 'a\nb\nc', homework: 'h', usage: {}, model: 'm' }) }) {
  const db = openDb(':memory:');
  const app = createApp({ google, db, llm, publicDir: __dirname });
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  server.unref(); // a failing assert before close() must not hang the run
  const base = `http://127.0.0.1:${server.address().port}`;
  const req = async (method, p, body) => {
    const r = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, json: await r.json().catch(() => null) };
  };
  return { req, db, base, close: () => { server.closeAllConnections(); server.close(); } };
}

const POST_BODY = { calendarId: 'cal1', learning: 'a\nb\nc', homework: 'h', topicId: 'T1', title: '2026/11/12 指導報告' };

test('concurrent post creates one material; second gets 409', async () => {
  const g = stubGoogle(); const s = await start(g);
  const [a, b] = await Promise.all([s.req('POST', '/api/reports/E1/post', POST_BODY), s.req('POST', '/api/reports/E1/post', POST_BODY)]);
  assert.deepEqual([a.status, b.status].sort(), [200, 409]);
  assert.equal(g.created, 1);
  assert.equal(s.db.reports.get('E1').status, 'posted');
  assert.match(s.db.reports.get('E1').body, /^時間：19:00〜20:20\n担当講師：講師A\n/);
  s.close();
});

test('duplicate title+topic blocks unless force', async () => {
  const g = stubGoogle(); g.materials = [{ id: 'X', title: '2026/11/12 指導報告', topicId: 'T1', state: 'PUBLISHED', alternateLink: 'old' }];
  const s = await start(g);
  const a = await s.req('POST', '/api/reports/E1/post', POST_BODY);
  assert.equal(a.status, 409); assert.equal(a.json.duplicate, 'old'); assert.equal(g.created, 0);
  const b = await s.req('POST', '/api/reports/E1/post', { ...POST_BODY, force: true });
  assert.equal(b.status, 200); assert.equal(g.created, 1);
  s.close();
});

test('ReauthError maps to 503 reauth', async () => {
  const s = await start(stubGoogle({ listCourses: async () => { throw new ReauthError(); } }));
  const r = await s.req('GET', '/api/lessons?from=2026-11-10&to=2026-11-12');
  assert.equal(r.status, 503); assert.equal(r.json.reauth, true);
  s.close();
});

test('LlmError maps to 502', async () => {
  const s = await start(stubGoogle(), { proofread: async () => { throw new LlmError('AI の応答がタイムアウトしました'); } });
  const r = await s.req('POST', '/api/reports/E1/proofread', { calendarId: 'cal1', memo: 'm' });
  assert.equal(r.status, 502); assert.match(r.json.error, /タイムアウト/);
  s.close();
});

test('proofread saves draft and returns body', async () => {
  const s = await start(stubGoogle());
  const r = await s.req('POST', '/api/reports/E1/proofread', { calendarId: 'cal1', memo: 'm', homeworkMemo: 'hw' });
  assert.equal(r.status, 200); assert.match(r.json.body, /◯本日の学習内容\na\nb\nc/);
  assert.equal(s.db.reports.get('E1').memo, 'm');
  s.close();
});

test('reauth finish error is 400 and does not crash', async () => {
  const s = await start(stubGoogle({ finishAuth: async () => { throw new Error('state が一致しません'); } }));
  const r = await s.req('POST', '/api/reauth/finish', { pastedUrl: 'http://127.0.0.1:53682/?code=x&state=bad' });
  assert.equal(r.status, 400); assert.match(r.json.error, /state/);
  s.close();
});

test('teacher change patches only that event with new title', async () => {
  let patched; const s = await start(stubGoogle({ patchEvent: async (cal, id, p) => { patched = { cal, id, p }; return p; } }));
  const r = await s.req('POST', '/api/lessons/E1/teacher', { calendarId: 'cal1', teacher: '講師C' });
  assert.equal(r.status, 200);
  assert.equal(patched.id, 'E1'); assert.equal(patched.p.summary, 'サンプル太郎｜数学｜通常｜講師C'); assert.equal(patched.p.extendedProperties.private.teacher, '講師C');
  s.close();
});

test('structure on recurring instance patches series master', async () => {
  const inst = { id: 'R_20261112', recurringEventId: 'R', summary: 'サンプル太郎くん通常授業（数学）', start: EVENT.start, end: EVENT.end };
  let patched; const s = await start(stubGoogle({ getEvent: async (cal, id) => (id === 'R' ? { ...inst, id: 'R', recurringEventId: undefined } : inst), patchEvent: async (cal, id, p) => { patched = { id, p }; return p; } }));
  const dry = await s.req('POST', '/api/lessons/R_20261112/structure', { calendarId: 'cal1' });
  assert.equal(dry.json.title, 'サンプル太郎｜数学｜通常｜講師A'); assert.equal(patched, undefined);
  await s.req('POST', '/api/lessons/R_20261112/structure', { calendarId: 'cal1', apply: true });
  assert.equal(patched.id, 'R'); assert.equal(patched.p.extendedProperties.private.origTitle, 'サンプル太郎くん通常授業（数学）');
  s.close();
});

test('teachers CRUD', async () => {
  const s = await start(stubGoogle());
  assert.equal((await s.req('POST', '/api/teachers', { name: '講師D' })).status, 200);
  assert.equal((await s.req('POST', '/api/teachers', { name: '講師D' })).status, 400);
  const list = (await s.req('GET', '/api/teachers')).json;
  assert.equal(list.length, 4);
  s.close();
});

test('bad percent-escape URL returns 400 and server stays up', async () => {
  const s = await start(stubGoogle());
  const r = await fetch(s.base + '/%');
  assert.equal(r.status, 400);
  assert.equal((await s.req('GET', '/api/teachers')).status, 200);
  s.close();
});

test('post blocked when a foreign same-date report exists even if title differs', async () => {
  const g = stubGoogle(); g.materials = [{ id: 'X', title: '2026/11/12 指導報告', topicId: 'T1', state: 'PUBLISHED', alternateLink: 'old' }];
  const s = await start(g);
  const r = await s.req('POST', '/api/reports/E1/post', { ...POST_BODY, title: '2026/11/12 指導報告（通常）' });
  assert.equal(r.status, 409); assert.equal(r.json.duplicate, 'old'); assert.equal(g.created, 0);
  s.close();
});

test('material posted by this tool for another lesson does not mark this lesson as posted', async () => {
  const g = stubGoogle(); g.materials = [{ id: 'MINE', title: '2026/11/12 指導報告', topicId: 'T1', state: 'PUBLISHED', alternateLink: 'mine' }];
  const s = await start(g);
  s.db.reports.saveDraft('OTHER', { course_id: 'C1' });
  s.db.reports.markPosted('OTHER', { material_id: 'MINE', material_link: 'mine', title: 't', topic_id: 'T1', body: 'b' });
  const r = await s.req('GET', '/api/lessons?from=2026-11-12&to=2026-11-12');
  assert.equal(r.json.lessons[0].status, '未報告');
  s.close();
});

test('post rejects unknown teacher "?"', async () => {
  const g = stubGoogle({ getEvent: async () => ({ ...EVENT, summary: 'サンプル太郎｜数学｜通常｜?' }) });
  const s = await start(g);
  const r = await s.req('POST', '/api/reports/E1/post', POST_BODY);
  assert.equal(r.status, 400); assert.equal(g.created, 0);
  s.close();
});

test('structure apply rejects teacher "?"', async () => {
  let patched = false;
  const s = await start(stubGoogle({ getEvent: async () => ({ ...EVENT, summary: '謎の予定' }), patchEvent: async () => { patched = true; } }));
  const r = await s.req('POST', '/api/lessons/E1/structure', { calendarId: 'cal1', apply: true, fields: { teacher: '?' } });
  assert.equal(r.status, 400); assert.equal(patched, false);
  s.close();
});

test('non-JSON content type on POST is rejected', async () => {
  const g = stubGoogle(); const s = await start(g);
  const r = await fetch(s.base + '/api/reports/E1/post', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify(POST_BODY) });
  assert.equal(r.status, 415); assert.equal(g.created, 0);
  s.close();
});

test('fields edit patches only this event and returns new topic suggestion', async () => {
  let patched;
  const g = stubGoogle({
    listTopics: async () => [{ topicId: 'T1', name: '数学指導報告' }, { topicId: 'T2', name: '社会指導報告' }],
    getEvent: async () => ({ ...EVENT, summary: 'サンプル太郎｜数学｜通常｜講師A｜19日前倒し分', extendedProperties: { private: { origTitle: 'orig', v: '1' } } }),
    patchEvent: async (cal, id, p) => { patched = { id, p }; return p; },
  });
  const s = await start(g);
  const r = await s.req('POST', '/api/lessons/E1/fields', { calendarId: 'cal1', subject: '社会', kind: '振替', note: '' });
  assert.equal(r.status, 200);
  assert.equal(patched.id, 'E1');
  assert.equal(patched.p.summary, 'サンプル太郎｜社会｜振替｜講師A');
  assert.equal(patched.p.extendedProperties.private.subject, '社会');
  assert.equal(patched.p.extendedProperties.private.origTitle, 'orig');
  assert.equal(r.json.suggestedTopicId, 'T2');
  s.close();
});

test('fields edit rejects invalid kind and bad teacher', async () => {
  let patched = false;
  const s = await start(stubGoogle({ patchEvent: async () => { patched = true; } }));
  assert.equal((await s.req('POST', '/api/lessons/E1/fields', { calendarId: 'cal1', kind: '謎' })).status, 400);
  assert.equal((await s.req('POST', '/api/lessons/E1/fields', { calendarId: 'cal1', teacher: '?' })).status, 400);
  assert.equal((await s.req('POST', '/api/lessons/E1/fields', { calendarId: 'cal1', subject: 'a｜b' })).status, 400);
  assert.equal(patched, false);
  s.close();
});

test('fields edit updates unposted draft subject/kind/teacher', async () => {
  const s = await start(stubGoogle());
  s.db.reports.saveDraft('E1', { course_id: 'C1', subject: '数学', teacher: '講師A' });
  await s.req('POST', '/api/lessons/E1/fields', { calendarId: 'cal1', teacher: '講師C', subject: '社会' });
  const r = s.db.reports.get('E1');
  assert.equal(r.teacher, '講師C'); assert.equal(r.subject, '社会');
  s.close();
});

test('create lesson inserts structured event in course calendar', async () => {
  let created;
  const s = await start(stubGoogle({ createEvent: async (cal, body) => { created = { cal, body }; return { id: 'NEW', ...body }; } }));
  const r = await s.req('POST', '/api/lessons', { courseId: 'C1', date: '2026-11-25', start: '19:00', end: '20:20', subject: '数学', kind: '振替', teacher: '講師A', note: '11/18分', repeatWeeks: 1 });
  assert.equal(r.status, 200); assert.equal(r.json.eventId, 'NEW');
  assert.equal(created.cal, 'cal1');
  assert.equal(created.body.summary, 'サンプル太郎｜数学｜振替｜講師A｜11/18分');
  assert.deepEqual(created.body.start, { dateTime: '2026-11-25T19:00:00', timeZone: 'Asia/Tokyo' });
  assert.deepEqual(created.body.end, { dateTime: '2026-11-25T20:20:00', timeZone: 'Asia/Tokyo' });
  assert.equal(created.body.extendedProperties.private.v, '1');
  assert.equal(created.body.recurrence, undefined);
  s.close();
});

test('create lesson with repeatWeeks adds weekly RRULE', async () => {
  let created;
  const s = await start(stubGoogle({ createEvent: async (cal, body) => { created = body; return { id: 'NEW' }; } }));
  await s.req('POST', '/api/lessons', { courseId: 'C1', date: '2026-11-25', start: '19:00', end: '20:20', subject: '', kind: '通常', teacher: '講師A', repeatWeeks: 4 });
  assert.deepEqual(created.recurrence, ['RRULE:FREQ=WEEKLY;COUNT=4']);
  assert.equal(created.summary, 'サンプル太郎｜-｜通常｜講師A');
  s.close();
});

test('create lesson validates time, kind, teacher', async () => {
  let n = 0;
  const s = await start(stubGoogle({ createEvent: async () => { n++; return { id: 'x' }; } }));
  const base = { courseId: 'C1', date: '2026-11-25', start: '19:00', end: '20:20', kind: '通常', teacher: '講師A' };
  assert.equal((await s.req('POST', '/api/lessons', { ...base, end: '18:00' })).status, 400);
  assert.equal((await s.req('POST', '/api/lessons', { ...base, date: '2026/11/25' })).status, 400);
  assert.equal((await s.req('POST', '/api/lessons', { ...base, kind: 'テスト' })).status, 400);
  assert.equal((await s.req('POST', '/api/lessons', { ...base, teacher: '?' })).status, 400);
  assert.equal((await s.req('POST', '/api/lessons', { ...base, courseId: 'NOPE' })).status, 404);
  assert.equal(n, 0);
  s.close();
});

test('fields edit can move date and time', async () => {
  let patched;
  const s = await start(stubGoogle({ patchEvent: async (cal, id, p) => { patched = p; return p; } }));
  const r = await s.req('POST', '/api/lessons/E1/fields', { calendarId: 'cal1', date: '2026-11-13', start: '18:30', end: '19:50' });
  assert.equal(r.status, 200);
  assert.deepEqual(patched.start, { dateTime: '2026-11-13T18:30:00', timeZone: 'Asia/Tokyo' });
  assert.deepEqual(patched.end, { dateTime: '2026-11-13T19:50:00', timeZone: 'Asia/Tokyo' });
  s.close();
});

test('delete lesson removes only that occurrence; refused when posted', async () => {
  const deleted = [];
  const s = await start(stubGoogle({ deleteEvent: async (cal, id) => { deleted.push(id); } }));
  assert.equal((await s.req('DELETE', '/api/lessons/E1?calendarId=cal1')).status, 200);
  assert.deepEqual(deleted, ['E1']);
  s.db.reports.saveDraft('E2', {}); s.db.reports.markPosted('E2', { material_id: 'M', material_link: 'L', title: 't', body: 'b' });
  assert.equal((await s.req('DELETE', '/api/lessons/E2?calendarId=cal1')).status, 409);
  assert.deepEqual(deleted, ['E1']);
  s.close();
});

test('fields edit normalizes multi-subject and rejects unknown subject', async () => {
  let patched;
  const s = await start(stubGoogle({ patchEvent: async (cal, id, p) => { patched = p; return p; } }));
  const r = await s.req('POST', '/api/lessons/E1/fields', { calendarId: 'cal1', subject: '社数英' });
  assert.equal(r.status, 200); assert.equal(patched.summary, 'サンプル太郎｜英数社｜通常｜講師A');
  patched = null;
  assert.equal((await s.req('POST', '/api/lessons/E1/fields', { calendarId: 'cal1', subject: '古文' })).status, 400);
  assert.equal(patched, null);
  s.close();
});

test('post ignores client-supplied title and uses the lesson date', async () => {
  let made;
  const g = stubGoogle({ createMaterial: async (cid, m) => { made = m; return { id: 'M', alternateLink: 'L' }; } });
  const s = await start(g);
  const r = await s.req('POST', '/api/reports/E1/post', { ...POST_BODY, title: '好きなタイトル' });
  assert.equal(r.status, 200); assert.equal(made.title, '2026/11/12 指導報告');
  s.close();
});

test('access verifier blocks requests without valid token (API and static)', async () => {
  const db = openDb(':memory:');
  const access = { verify: async (t) => { if (t !== 'ok') throw new Error('bad token'); return { email: 'a@b' }; } };
  const app = createApp({ google: stubGoogle(), db, llm: {}, publicDir: __dirname, access });
  const server = http.createServer(app); await new Promise((r) => server.listen(0, '127.0.0.1', r)); server.unref();
  const base = `http://127.0.0.1:${server.address().port}`;
  assert.equal((await fetch(base + '/api/teachers')).status, 403);
  assert.equal((await fetch(base + '/app.test.js')).status, 403);
  assert.equal((await fetch(base + '/api/teachers', { headers: { 'Cf-Access-Jwt-Assertion': 'ok' } })).status, 200);
  assert.equal((await fetch(base + '/api/teachers', { headers: { Cookie: 'x=1; CF_Authorization=ok' } })).status, 200);
  server.closeAllConnections(); server.close();
});

test('API token: /ext/api works with Bearer only, bypasses Access check, cannot manage tokens', async () => {
  const db = openDb(':memory:');
  const access = { verify: async (t) => { if (t !== 'ok') throw new Error('bad token'); return { email: 'a@b' }; } };
  const app = createApp({ google: stubGoogle(), db, llm: {}, publicDir: __dirname, access });
  const server = http.createServer(app); await new Promise((r) => server.listen(0, '127.0.0.1', r)); server.unref();
  const base = `http://127.0.0.1:${server.address().port}`;
  const cf = { 'Cf-Access-Jwt-Assertion': 'ok', 'Content-Type': 'application/json' };
  const { token, id } = await (await fetch(base + '/api/tokens', { method: 'POST', headers: cf, body: JSON.stringify({ name: 'script' }) })).json();
  assert.match(token, /^crt_/);
  const bearer = { Authorization: `Bearer ${token}` };
  assert.equal((await fetch(base + '/ext/api/teachers')).status, 401);
  const doc = await fetch(base + '/ext/api/docs');
  assert.equal(doc.status, 200); assert.match(await doc.text(), /Authorization: Bearer/);
  assert.equal((await fetch(base + '/ext/api/teachers', { headers: { Authorization: 'Bearer crt_wrong' } })).status, 401);
  assert.equal((await fetch(base + '/ext/api/teachers', { headers: bearer })).status, 200);
  assert.equal((await fetch(base + '/ext/api/tokens', { headers: bearer })).status, 403);
  assert.equal((await fetch(base + '/ext/api/reauth/start', { headers: bearer })).status, 403);
  assert.equal((await fetch(base + '/ext/api/google', { headers: bearer })).status, 403);
  assert.equal((await fetch(base + '/ext/api/google/disconnect', { method: 'POST', headers: { ...bearer, 'Content-Type': 'application/json' }, body: '{}' })).status, 403);
  assert.equal((await fetch(base + '/api/teachers', { headers: bearer })).status, 403); // normal path still needs Access
  const list = await (await fetch(base + '/api/tokens', { headers: cf })).json();
  assert.equal(list[0].prefix, token.slice(0, 8)); assert.equal(list[0].hash, undefined); assert.ok(list[0].last_used_at);
  await fetch(base + `/api/tokens/${id}`, { method: 'DELETE', headers: cf });
  assert.equal((await fetch(base + '/ext/api/teachers', { headers: bearer })).status, 401);
  server.closeAllConnections(); server.close();
});
