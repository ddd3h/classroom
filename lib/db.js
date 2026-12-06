// SQLite store (node:sqlite, no deps).
const { DatabaseSync } = require('node:sqlite');
const crypto = require('crypto');
const { COURSE_SEED, DEFAULT_TEACHERS, studentFromCourseName } = require('./config');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS teachers (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, active INTEGER NOT NULL DEFAULT 1, sort INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS courses (course_id TEXT PRIMARY KEY, name TEXT, calendar_id TEXT, student TEXT, default_teacher_json TEXT);
CREATE TABLE IF NOT EXISTS reports (
  id INTEGER PRIMARY KEY, event_id TEXT NOT NULL UNIQUE, event_date TEXT, course_id TEXT, calendar_id TEXT, teacher TEXT, subject TEXT, kind TEXT,
  start_hm TEXT, end_hm TEXT, memo TEXT, homework_memo TEXT, learning TEXT, homework TEXT, body TEXT, title TEXT, topic_id TEXT,
  status TEXT NOT NULL DEFAULT 'draft', material_id TEXT, material_link TEXT, posted_at TEXT, updated_at TEXT);
CREATE TABLE IF NOT EXISTS api_tokens (id INTEGER PRIMARY KEY, name TEXT NOT NULL, hash TEXT NOT NULL UNIQUE, prefix TEXT, created_at TEXT, last_used_at TEXT, revoked_at TEXT);
CREATE TABLE IF NOT EXISTS llm_log (id INTEGER PRIMARY KEY, report_id INTEGER, model TEXT, prompt_tokens INTEGER, completion_tokens INTEGER, created_at TEXT);
`;
const REPORT_FIELDS = ['event_date', 'course_id', 'calendar_id', 'teacher', 'subject', 'kind', 'start_hm', 'end_hm', 'memo', 'homework_memo', 'learning', 'homework', 'format', 'good', 'challenge', 'body', 'title', 'topic_id'];
const now = () => new Date().toISOString();

function openDb(path) {
  const db = new DatabaseSync(path);
  if (path !== ':memory:') db.exec('PRAGMA journal_mode=WAL');
  db.exec(SCHEMA);
  const cols = new Set(db.prepare('PRAGMA table_info(reports)').all().map((c) => c.name));
  for (const [c, def] of [['format', "TEXT NOT NULL DEFAULT 'standard'"], ['good', 'TEXT'], ['challenge', 'TEXT']]) {
    if (!cols.has(c)) db.exec(`ALTER TABLE reports ADD COLUMN ${c} ${def}`);
  }
  if (db.prepare('SELECT COUNT(*) n FROM teachers').get().n === 0) {
    DEFAULT_TEACHERS.forEach((n, i) => db.prepare('INSERT INTO teachers(name, sort) VALUES (?, ?)').run(n, i));
  }

  const teachers = {
    list: () => db.prepare('SELECT * FROM teachers ORDER BY sort, id').all(),
    add(name) {
      const n = String(name || '').trim();
      if (!n) throw new Error('名前が空です');
      const sort = db.prepare('SELECT COALESCE(MAX(sort), -1) + 1 s FROM teachers').get().s;
      const r = db.prepare('INSERT INTO teachers(name, sort) VALUES (?, ?)').run(n, sort);
      return db.prepare('SELECT * FROM teachers WHERE id = ?').get(r.lastInsertRowid);
    },
    update(id, { active, sort, name }) {
      if (active !== undefined) db.prepare('UPDATE teachers SET active = ? WHERE id = ?').run(active ? 1 : 0, id);
      if (sort !== undefined) db.prepare('UPDATE teachers SET sort = ? WHERE id = ?').run(sort, id);
      if (name !== undefined) db.prepare('UPDATE teachers SET name = ? WHERE id = ?').run(String(name).trim(), id);
      return db.prepare('SELECT * FROM teachers WHERE id = ?').get(id);
    },
  };

  const courses = {
    upsertFromClassroom(list) {
      for (const c of list) {
        const ex = db.prepare('SELECT * FROM courses WHERE course_id = ?').get(c.id);
        if (ex) { db.prepare('UPDATE courses SET name = ?, calendar_id = ? WHERE course_id = ?').run(c.name, c.calendarId || null, c.id); continue; }
        const seed = COURSE_SEED[c.name];
        db.prepare('INSERT INTO courses(course_id, name, calendar_id, student, default_teacher_json) VALUES (?, ?, ?, ?, ?)')
          .run(c.id, c.name, c.calendarId || null, seed?.student || studentFromCourseName(c.name), JSON.stringify(seed?.teacher || {}));
      }
    },
    list: () => db.prepare('SELECT * FROM courses ORDER BY name').all(),
    get: (id) => db.prepare('SELECT * FROM courses WHERE course_id = ?').get(id),
    byCalendar: (cal) => db.prepare('SELECT * FROM courses WHERE calendar_id = ?').get(cal),
    update(id, { student, default_teacher_json }) {
      if (student !== undefined) db.prepare('UPDATE courses SET student = ? WHERE course_id = ?').run(student, id);
      if (default_teacher_json !== undefined) {
        JSON.parse(default_teacher_json);
        db.prepare('UPDATE courses SET default_teacher_json = ? WHERE course_id = ?').run(default_teacher_json, id);
      }
      return courses.get(id);
    },
  };

  const reports = {
    get: (eventId) => db.prepare('SELECT * FROM reports WHERE event_id = ?').get(eventId) || null,
    saveDraft(eventId, fields) {
      if (!reports.get(eventId)) db.prepare('INSERT INTO reports(event_id, updated_at) VALUES (?, ?)').run(eventId, now());
      for (const k of REPORT_FIELDS) if (fields[k] !== undefined) db.prepare(`UPDATE reports SET ${k} = ? WHERE event_id = ?`).run(fields[k], eventId);
      db.prepare('UPDATE reports SET updated_at = ? WHERE event_id = ?').run(now(), eventId);
      return reports.get(eventId);
    },
    markPosted(eventId, { material_id, material_link, title, topic_id, body }) {
      if (!reports.get(eventId)) reports.saveDraft(eventId, {});
      db.prepare("UPDATE reports SET status = 'posted', material_id = ?, material_link = ?, title = ?, topic_id = ?, body = ?, posted_at = ?, updated_at = ? WHERE event_id = ?")
        .run(material_id, material_link, title, topic_id ?? null, body, now(), now(), eventId);
      return reports.get(eventId);
    },
    materialOwners: () => new Map(db.prepare('SELECT material_id, event_id FROM reports WHERE material_id IS NOT NULL').all().map((r) => [r.material_id, r.event_id])),
    updateBody(eventId, body) {
      db.prepare('UPDATE reports SET body = ?, updated_at = ? WHERE event_id = ?').run(body, now(), eventId);
      return reports.get(eventId);
    },
  };

  const sha = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');
  const tokens = {
    list: () => db.prepare('SELECT id, name, prefix, created_at, last_used_at, revoked_at FROM api_tokens ORDER BY id DESC').all(),
    create(name) {
      const n = String(name || '').trim();
      if (!n) throw new Error('名前が空です');
      const token = 'crt_' + crypto.randomBytes(32).toString('base64url');
      const r = db.prepare('INSERT INTO api_tokens(name, hash, prefix, created_at) VALUES (?, ?, ?, ?)').run(n, sha(token), token.slice(0, 8), now());
      return { id: Number(r.lastInsertRowid), name: n, token };
    },
    revoke(id) { db.prepare('UPDATE api_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').run(now(), id); },
    verify(token) {
      if (!token) return null;
      const row = db.prepare('SELECT * FROM api_tokens WHERE hash = ? AND revoked_at IS NULL').get(sha(token));
      if (!row) return null;
      db.prepare('UPDATE api_tokens SET last_used_at = ? WHERE id = ?').run(now(), row.id);
      return { id: row.id, name: row.name };
    },
  };

  function logLlm(reportId, model, usage = {}) {
    db.prepare('INSERT INTO llm_log(report_id, model, prompt_tokens, completion_tokens, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(reportId ?? null, model, usage.prompt_tokens ?? null, usage.completion_tokens ?? null, now());
  }

  return { teachers, courses, reports, tokens, logLlm, close: () => db.close() };
}

module.exports = { openDb };
