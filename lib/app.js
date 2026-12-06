// HTTP routing. createApp({google, db, llm, publicDir}) → (req, res) handler.
const fs = require('fs');
const path = require('path');
const { ReauthError, GoogleError } = require('./google');
const { LlmError } = require('./llm');
const { tokenFromRequest } = require('./access');
const { parseTitle, formatTitle, guessFields, buildProps, LESSON_KINDS } = require('./titles');
const { COURSE_SEED } = require('./config');
const { normalizeSubject } = require('../public/subjects');
const L = require('./lessons');

class HttpError extends Error { constructor(status, msg, extra = {}) { super(msg); this.status = status; this.extra = extra; } }

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/, HM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const jstTime = (date, hm) => ({ dateTime: `${date}T${hm}:00`, timeZone: 'Asia/Tokyo' });
function checkSlot(date, start, end) {
  if (!DATE_RE.test(date || '')) throw new HttpError(400, '日付の形式が不正です');
  if (!HM_RE.test(start || '') || !HM_RE.test(end || '')) throw new HttpError(400, '時刻の形式が不正です');
  if (end <= start) throw new HttpError(400, '終了は開始より後にしてください');
}
const ymd = (d) => new Date(d.getTime() + 9 * 3600e3).toISOString().slice(0, 10);

function createApp({ google, db, llm, publicDir, access = null }) {
  const inflight = new Set();
  L.invalidate(); // fresh cache per app instance

  async function ensureCourses() {
    const list = await L.cached('courses', () => google.listCourses());
    db.courses.upsertFromClassroom(list);
    return list;
  }
  async function courseByCalendar(calendarId) {
    await ensureCourses();
    const c = db.courses.byCalendar(calendarId);
    if (!c) throw new HttpError(404, 'クラスが見つかりません');
    return { id: c.course_id, name: c.name, calendarId: c.calendar_id, student: c.student, defaults: JSON.parse(c.default_teacher_json || '{}') };
  }
  async function loadLesson(eventId, calendarId) {
    if (!calendarId) throw new HttpError(400, 'calendarId が必要です');
    const course = await courseByCalendar(calendarId);
    const event = await google.getEvent(calendarId, eventId);
    const lesson = L.toLesson(event, course);
    if (!lesson) throw new HttpError(400, 'この予定は授業ではありません');
    return { course, event, lesson };
  }
  // published materials, minus ones this tool posted for a *different* lesson
  const candidates = (materials, eventId) => {
    const owners = db.reports.materialOwners();
    return materials.filter((m) => m.state !== 'DRAFT' && (!owners.has(m.id) || owners.get(m.id) === eventId));
  };
  const badTeacher = (t) => !t || /^[?？-]$/.test(String(t).trim());
  async function suggest(course, lesson) {
    const ctx = await L.courseContext(google, course, true);
    const topic = L.pickTopic(ctx.topics, lesson.subject);
    const published = candidates(ctx.materials, lesson.eventId);
    const existing = lesson.unstructured ? null : L.matchMaterial(lesson, published, ctx.topicsById);
    return { ctx, topic, existing, title: L.reportTitle(lesson.date) };
  }
  const draftFields = (b, lesson) => ({
    event_date: lesson.date, course_id: lesson.courseId, calendar_id: lesson.calendarId, teacher: lesson.teacher, subject: lesson.subject, kind: lesson.kind,
    start_hm: lesson.start, end_hm: lesson.end,
    memo: b.memo, homework_memo: b.homeworkMemo, learning: b.learning, homework: b.homework,
    format: L.FORMATS.includes(b.format) ? b.format : undefined, good: b.good, challenge: b.challenge, topic_id: b.topicId, title: L.reportTitle(lesson.date),
  });
  const bodyOf = (r) => L.buildBody({ format: r.format, date: r.event_date, start: r.start_hm, end: r.end_hm, teacher: r.teacher, learning: r.learning, good: r.good, challenge: r.challenge, homework: r.homework });

  const routes = [
    ['GET', /^\/api\/health$/, async () => {
      try { await ensureCourses(); return { google: 'ok' }; } catch (e) { if (e instanceof ReauthError) return { google: 'reauth' }; throw e; }
    }],
    ['GET', /^\/api\/google$/, async () => {
      if (!google.connected()) return { connected: false, account: null };
      try { return { connected: true, account: await google.account() }; }
      catch (e) { if (e instanceof ReauthError) return { connected: false, account: null, expired: true }; throw e; }
    }],
    ['POST', /^\/api\/google\/disconnect$/, async () => { await google.disconnect(); L.invalidate(); return { ok: true }; }],
    ['GET', /^\/api\/reauth\/start$/, async () => google.startAuth()],
    ['POST', /^\/api\/reauth\/finish$/, async (m, b) => {
      try { await google.finishAuth(b.pastedUrl); } catch (e) { throw new HttpError(400, e.message); }
      L.invalidate(); return { ok: true };
    }],
    ['GET', /^\/api\/lessons$/, async (m, b, q) => {
      await ensureCourses();
      const today = ymd(new Date());
      const from = q.get('from') || ymd(new Date(Date.now() - 14 * 864e5));
      const to = q.get('to') || today;
      return L.listLessons(google, db, { from, to, teacher: q.get('teacher') || '', noCache: q.get('refresh') === '1' });
    }],
    ['GET', /^\/api\/lessons\/([^/]+)$/, async (m, b, q) => {
      const { course, lesson } = await loadLesson(m[1], q.get('calendarId'));
      const s = await suggest(course, lesson);
      const report = db.reports.get(lesson.eventId);
      return {
        lesson, course: { id: course.id, name: course.name, student: course.student }, report,
        topics: s.ctx.topics, suggestedTopicId: report?.topic_id ?? s.topic?.topicId ?? null, suggestedTitle: report?.status === 'posted' ? report.title : s.title,
        existing: report?.status === 'posted' ? null : (s.existing ? { title: s.existing.title, link: s.existing.alternateLink } : null),
        teachers: db.teachers.list(),
      };
    }],
    // Edit this occurrence's structured fields (subject / kind / teacher / note) → calendar title + props.
    ['POST', /^\/api\/lessons\/([^/]+)\/(?:fields|teacher)$/, async (m, b) => {
      const event = await google.getEvent(b.calendarId, m[1]);
      const f = parseTitle(event.summary);
      if (!f) throw new HttpError(400, '構造化されていない予定です');
      const next = { ...f };
      for (const k of ['subject', 'kind', 'teacher', 'note']) {
        if (b[k] === undefined) continue;
        const v = String(b[k]).trim();
        if (/[｜|]/.test(v)) throw new HttpError(400, '「｜」は使えません');
        next[k] = v;
      }
      next.subject = normalizeSubject(next.subject);
      if (next.subject === null) throw new HttpError(400, '科目が不正です');
      if (!LESSON_KINDS.has(next.kind)) throw new HttpError(400, '種別が不正です');
      if (badTeacher(next.teacher)) throw new HttpError(400, '講師を選んでください');
      const summary = formatTitle(next);
      const priv = { ...(event.extendedProperties?.private || {}), subject: next.subject, kind: next.kind, teacher: next.teacher, note: next.note || '' };
      const patch = { summary, extendedProperties: { private: priv } };
      if (b.date !== undefined || b.start !== undefined || b.end !== undefined) {
        if (!event.start?.dateTime) throw new HttpError(400, '終日予定の時刻は変更できません');
        const s0 = L.jst(event.start.dateTime), e0 = L.jst(event.end.dateTime);
        const date = b.date ?? s0.date, st = b.start ?? s0.hm, en = b.end ?? e0.hm;
        checkSlot(date, st, en);
        patch.start = jstTime(date, st); patch.end = jstTime(date, en);
      }
      await google.patchEvent(b.calendarId, m[1], patch);
      L.invalidate('ev:');
      const r = db.reports.get(m[1]);
      if (r && r.status !== 'posted') db.reports.saveDraft(m[1], { teacher: next.teacher, subject: next.subject, kind: next.kind });
      const course = await courseByCalendar(b.calendarId);
      const ctx = await L.courseContext(google, course, false);
      return { ok: true, summary, fields: next, suggestedTopicId: L.pickTopic(ctx.topics, next.subject)?.topicId ?? null };
    }],
    ['POST', /^\/api\/lessons\/([^/]+)\/structure$/, async (m, b) => {
      const course = await courseByCalendar(b.calendarId);
      const event = await google.getEvent(b.calendarId, m[1]);
      const targetId = event.recurringEventId || event.id;
      const target = targetId === event.id ? event : await google.getEvent(b.calendarId, targetId);
      const orig = target.extendedProperties?.private?.origTitle || target.summary || '';
      const cfg = { student: course.student, subject: COURSE_SEED[course.name]?.subject, teacher: course.defaults };
      const fields = { ...guessFields(orig, cfg), ...(b.fields || {}) };
      const title = formatTitle(fields);
      if (!parseTitle(title)) throw new HttpError(400, '構造化できない内容です');
      if (b.apply && (fields.teacher === '?' || (LESSON_KINDS.has(fields.kind) && badTeacher(fields.teacher)))) throw new HttpError(400, '担当講師を入力してください');
      if (!b.apply) return { title, fields, series: targetId !== event.id };
      await google.patchEvent(b.calendarId, targetId, { summary: title, extendedProperties: { private: buildProps(fields, { courseId: course.id, origTitle: orig }) } });
      L.invalidate('ev:');
      return { ok: true, title };
    }],
    ['POST', /^\/api\/lessons$/, async (m, b) => {
      await ensureCourses();
      const c = db.courses.get(String(b.courseId || ''));
      if (!c || !c.calendar_id) throw new HttpError(404, 'クラスが見つかりません');
      checkSlot(b.date, b.start, b.end);
      const subject = normalizeSubject(b.subject);
      if (subject === null) throw new HttpError(400, '科目が不正です');
      const fields = { student: c.student, subject, kind: String(b.kind || '通常'), teacher: String(b.teacher || '').trim(), note: String(b.note || '').trim() };
      if (Object.values(fields).some((v) => /[｜|]/.test(v))) throw new HttpError(400, '「｜」は使えません');
      if (!LESSON_KINDS.has(fields.kind)) throw new HttpError(400, '種別が不正です');
      if (badTeacher(fields.teacher)) throw new HttpError(400, '講師を選んでください');
      const n = Math.max(1, Math.min(52, Number(b.repeatWeeks) || 1));
      const summary = formatTitle(fields);
      const body = { summary, start: jstTime(b.date, b.start), end: jstTime(b.date, b.end), extendedProperties: { private: buildProps(fields, { courseId: c.course_id, origTitle: summary }) } };
      if (n > 1) body.recurrence = [`RRULE:FREQ=WEEKLY;COUNT=${n}`];
      const ev = await google.createEvent(c.calendar_id, body);
      L.invalidate('ev:');
      return { ok: true, eventId: ev.id, calendarId: c.calendar_id, summary };
    }],
    ['DELETE', /^\/api\/lessons\/([^/]+)$/, async (m, b, q) => {
      if (db.reports.get(m[1])?.status === 'posted') throw new HttpError(409, '報告を投稿済みの授業は削除できません');
      const cal = q.get('calendarId');
      if (!cal) throw new HttpError(400, 'calendarId が必要です');
      await google.deleteEvent(cal, m[1]);
      L.invalidate('ev:');
      return { ok: true };
    }],
    ['POST', /^\/api\/reports\/([^/]+)\/proofread$/, async (m, b) => {
      const { course, lesson } = await loadLesson(m[1], b.calendarId);
      const out = await llm.proofread({ student: course.student, subject: lesson.subject, memo: b.memo, homeworkMemo: b.homeworkMemo, sessionId: lesson.eventId, format: L.FORMATS.includes(b.format) ? b.format : 'standard' });
      const r = db.reports.get(lesson.eventId);
      if (r?.status === 'posted') throw new HttpError(409, '投稿済みです');
      const saved = db.reports.saveDraft(lesson.eventId, draftFields({ ...b, learning: out.learning, good: out.good, challenge: out.challenge, homework: out.homework }, lesson));
      db.logLlm(saved.id, out.model, out.usage);
      return { learning: out.learning, good: out.good, challenge: out.challenge, homework: out.homework, body: bodyOf(saved) };
    }],
    ['PUT', /^\/api\/reports\/([^/]+)$/, async (m, b) => {
      const { lesson } = await loadLesson(m[1], b.calendarId);
      if (db.reports.get(lesson.eventId)?.status === 'posted') throw new HttpError(409, '投稿済みです');
      const saved = db.reports.saveDraft(lesson.eventId, draftFields(b, lesson));
      return { report: saved, body: bodyOf(saved) };
    }],
    ['POST', /^\/api\/reports\/([^/]+)\/post$/, async (m, b) => {
      const id = m[1];
      if (inflight.has(id)) throw new HttpError(409, '投稿処理中です');
      inflight.add(id);
      try {
        if (db.reports.get(id)?.status === 'posted') throw new HttpError(409, '投稿済みです');
        const { lesson } = await loadLesson(id, b.calendarId);
        if (badTeacher(lesson.teacher)) throw new HttpError(400, '担当講師が未設定です（カレンダーの講師欄を確認してください）');
        const r = db.reports.saveDraft(id, draftFields(b, lesson));
        if (!r.title) throw new HttpError(400, 'タイトルがありません');
        if (!(r.learning || '').trim()) throw new HttpError(400, '学習内容が空です');
        const mats = await google.listMaterials(lesson.courseId);
        const pub = candidates(mats, id);
        const topicsById = Object.fromEntries((await google.listTopics(lesson.courseId)).map((t) => [t.topicId, t.name]));
        const dup = pub.find((x) => x.title === r.title && (x.topicId || null) === (r.topic_id || null)) || L.matchMaterial(lesson, pub, topicsById);
        if (dup && !b.force) throw new HttpError(409, '同じタイトル・トピックの投稿があります', { duplicate: dup.alternateLink });
        const body = bodyOf(r);
        const mat = await google.createMaterial(lesson.courseId, { title: r.title, description: body, topicId: r.topic_id || undefined });
        db.reports.markPosted(id, { material_id: mat.id, material_link: mat.alternateLink, title: r.title, topic_id: r.topic_id, body });
        L.invalidate(`mat:${lesson.courseId}`);
        return { ok: true, link: mat.alternateLink };
      } finally { inflight.delete(id); }
    }],
    ['POST', /^\/api\/reports\/([^/]+)\/update$/, async (m, b) => {
      const r = db.reports.get(m[1]);
      if (r?.status !== 'posted' || !r.material_id) throw new HttpError(400, 'このツールで投稿した報告のみ修正できます');
      const next = db.reports.saveDraft(m[1], { learning: b.learning ?? r.learning, good: b.good ?? r.good, challenge: b.challenge ?? r.challenge, homework: b.homework ?? r.homework });
      const body = bodyOf(next);
      await google.patchMaterial(r.course_id, r.material_id, { description: body });
      db.reports.updateBody(m[1], body);
      return { ok: true, body, link: r.material_link };
    }],
    ['GET', /^\/api\/tokens$/, async () => db.tokens.list()],
    ['POST', /^\/api\/tokens$/, async (m, b) => { try { return db.tokens.create(b.name); } catch (e) { throw new HttpError(400, e.message); } }],
    ['DELETE', /^\/api\/tokens\/(\d+)$/, async (m) => { db.tokens.revoke(Number(m[1])); return { ok: true }; }],
    ['GET', /^\/api\/teachers$/, async () => db.teachers.list()],
    ['POST', /^\/api\/teachers$/, async (m, b) => { try { return db.teachers.add(b.name); } catch (e) { throw new HttpError(400, /UNIQUE/.test(e.message) ? '同じ名前の講師がいます' : e.message); } }],
    ['PATCH', /^\/api\/teachers\/(\d+)$/, async (m, b) => db.teachers.update(Number(m[1]), b)],
    ['GET', /^\/api\/courses$/, async () => { await ensureCourses(); return db.courses.list(); }],
    ['PATCH', /^\/api\/courses\/([^/]+)$/, async (m, b) => { try { return db.courses.update(m[1], b); } catch (e) { throw new HttpError(400, e.message); } }],
  ];

  function send(res, status, obj) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(obj));
  }
  function serveStatic(pathname, res) {
    let rel;
    try { rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, ''); }
    catch { res.writeHead(400); res.end('bad request'); return; }
    const file = path.resolve(publicDir, rel);
    if (!file.startsWith(path.resolve(publicDir) + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); res.end('not found'); return; }
    // no-cache: browsers and the Cloudflare edge must revalidate, so deploys show up without a hard reload
    const headers = { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' };
    if (path.basename(file) === 'index.html') {
      // cache-bust assets with their mtime (Cloudflare caches .js/.css by extension)
      const v = (f) => Math.floor(fs.statSync(path.join(publicDir, f)).mtimeMs).toString(36);
      const html = fs.readFileSync(file, 'utf8').replace(/(src|href)="(app\.js|subjects\.js|style\.css)"/g, (m, a, f) => `${a}="${f}?v=${v(f)}"`);
      res.writeHead(200, headers); res.end(html); return;
    }
    res.writeHead(200, headers);
    fs.createReadStream(file).pipe(res);
  }

  // Token routes (/ext/api/...) — meant to be exempted from Cloudflare Access by a Bypass policy.
  // Authenticated only by "Authorization: Bearer crt_..."; token management and reauth are never reachable this way.
  const TOKEN_DENY = [/^\/api\/tokens/, /^\/api\/reauth\//, /^\/api\/google/];
  return async function handler(req, res) {
    const raw = new URL(req.url, 'http://x');
    if (req.method === 'GET' && ['/ext/api/docs', '/ext/api/llms.txt'].includes(raw.pathname)) {
      res.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8', 'Cache-Control': 'no-store' });
      return fs.createReadStream(path.join(__dirname, '..', 'docs', 'api-for-ai.md')).pipe(res);
    }
    if (raw.pathname === '/ext/api' || raw.pathname.startsWith('/ext/api/')) {
      const m = String(req.headers.authorization || '').match(/^Bearer\s+(\S+)$/i);
      if (!m || !db.tokens.verify(m[1])) return send(res, 401, { error: 'API トークンが無効です' });
      const p = raw.pathname.slice(4);
      if (TOKEN_DENY.some((re) => re.test(p))) return send(res, 403, { error: 'このエンドポイントはトークンでは使えません' });
      return route(req, res, new URL(p + raw.search, 'http://x'));
    }
    if (access) {
      try { await access.verify(tokenFromRequest(req)); }
      catch { res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('Forbidden: Cloudflare Access 経由でアクセスしてください'); return; }
    }
    if (!raw.pathname.startsWith('/api/')) return serveStatic(raw.pathname, res);
    return route(req, res, raw);
  };

  async function route(req, res, url) {
    let body = {};
    try {
      if (['POST', 'PUT', 'PATCH'].includes(req.method)) {
        if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) return send(res, 415, { error: 'Content-Type は application/json にしてください' });
        let raw = ''; for await (const c of req) raw += c;
        body = raw ? JSON.parse(raw) : {};
      }
      for (const [method, re, fn] of routes) {
        const m = url.pathname.match(re);
        if (m && method === req.method) return send(res, 200, await fn(m, body, url.searchParams));
      }
      return send(res, 404, { error: 'not found' });
    } catch (e) {
      if (e instanceof ReauthError) return send(res, 503, { error: e.message, reauth: true });
      if (e instanceof LlmError) return send(res, 502, { error: e.message });
      if (e instanceof HttpError) return send(res, e.status, { error: e.message, ...e.extra });
      if (e instanceof GoogleError) return send(res, 502, { error: e.message });
      if (e instanceof SyntaxError) return send(res, 400, { error: 'JSON が不正です' });
      console.error(e);
      return send(res, 500, { error: String(e.message || e) });
    }
  }
}

module.exports = { createApp };
