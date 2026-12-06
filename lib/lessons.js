// Lesson list assembly: calendar events + Classroom materials + DB drafts.
const { parseTitle, LESSON_KINDS } = require('./titles');
const { TZ } = require('./config');

const dtf = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
function jst(iso) {
  const p = Object.fromEntries(dtf.formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, hm: `${p.hour}:${p.minute}` };
}

function toLesson(event, course) {
  if (!event.start?.dateTime) return null; // all-day
  const s = jst(event.start.dateTime), e = jst(event.end.dateTime);
  const base = { eventId: event.id, recurringEventId: event.recurringEventId || '', calendarId: course.calendarId, courseId: course.id, courseName: course.name, date: s.date, start: s.hm, end: e.hm };
  const f = parseTitle(event.summary);
  if (!f) return { ...base, unstructured: true, summary: event.summary || '' };
  if (!LESSON_KINDS.has(f.kind)) return null;
  return { ...base, ...f };
}

const titleDate = (t) => { const m = (t || '').match(/(\d{4})\/(\d{2})\/(\d{2})/); return m ? `${m[1]}-${m[2]}-${m[3]}` : null; };
const topicSubject = (name) => (name || '').replace(/指導報告$/, '') || null;

function matchMaterial(lesson, materials, topicsById) {
  for (const m of materials) {
    if (titleDate(m.title) !== lesson.date) continue;
    const subj = topicSubject(topicsById[m.topicId]);
    if (!subj || lesson.subject === '-' || subj === lesson.subject) return m;
  }
  return null;
}

function pickTopic(topics, subject) {
  return topics.find((t) => t.name === `${subject}指導報告`) || topics.find((t) => t.name === '指導報告') || null;
}

// Report title is fixed: "YYYY/MM/DD 指導報告" (user decision 2026-11-20).
function reportTitle(date) {
  return `${date.replace(/-/g, '/')} 指導報告`;
}

const FORMATS = ['standard', 'online11'];

function buildBody({ format, date, start, end, teacher, learning, good, challenge, homework }) {
  if (format === 'online11') {
    const t = (v) => (v || '').trim();
    const when = date ? `${date.replace(/-/g, '/')} ${start}〜${end}` : `${start}〜${end}`;
    return `日時：${when}\n\n〇 今回の指導内容\n${t(learning)}\n\n〇 生徒さんの良かった点\n${t(good)}\n\n〇 今後の課題と解決策\n${t(challenge)}\n\n〇 次回までの宿題\n${t(homework)}`;
  }
  return `時間：${start}〜${end}\n担当講師：${teacher}\n\n◯本日の学習内容\n${(learning || '').trim()}\n\n◯次回までの宿題\n${(homework || '').trim()}`;
}

// --- cached Google reads ---
const cache = new Map();
const TTL = 60_000;
async function cached(key, fn, noCache) {
  const hit = cache.get(key);
  if (!noCache && hit && Date.now() - hit.t < TTL) return hit.v;
  const v = await fn();
  cache.set(key, { t: Date.now(), v });
  return v;
}
function invalidate(prefix) { for (const k of cache.keys()) if (!prefix || k.startsWith(prefix)) cache.delete(k); }

// JST day bounds → ISO
const dayStart = (d) => `${d}T00:00:00+09:00`;
const dayEnd = (d) => `${d}T23:59:59+09:00`;

async function courseContext(google, course, noCache) {
  const [materials, topics] = await Promise.all([
    cached(`mat:${course.id}`, () => google.listMaterials(course.id), noCache),
    cached(`top:${course.id}`, () => google.listTopics(course.id), noCache),
  ]);
  return { materials, topics, topicsById: Object.fromEntries(topics.map((t) => [t.topicId, t.name])) };
}

async function listLessons(google, db, { from, to, teacher, noCache = false }) {
  const courses = (await cached('courses', () => google.listCourses(), noCache)).filter((c) => c.calendarId);
  const lessons = [], unstructured = [];
  const owners = db.reports.materialOwners?.() || new Map();
  await Promise.all(courses.map(async (course) => {
    const events = await cached(`ev:${course.calendarId}:${from}:${to}`, () => google.listEvents(course.calendarId, dayStart(from), dayEnd(to)), noCache);
    const ctx = await courseContext(google, course, noCache);
    for (const e of events) {
      const l = toLesson(e, course);
      if (!l) continue;
      if (l.unstructured) { unstructured.push(l); continue; }
      if (teacher && !l.teachers.includes(teacher)) continue;
      const rep = db.reports.get(l.eventId);
      const mat = matchMaterial(l, ctx.materials.filter((m) => m.state !== 'DRAFT' && (!owners.has(m.id) || owners.get(m.id) === l.eventId)), ctx.topicsById);
      if (rep?.status === 'posted') { l.status = '投稿済み'; l.link = rep.material_link; }
      else if (mat) { l.status = '投稿済み'; l.link = mat.alternateLink; }
      else if (rep?.status === 'draft') l.status = '下書き';
      else l.status = '未報告';
      lessons.push(l);
    }
  }));
  const ord = (a, b) => (a.date + a.start).localeCompare(b.date + b.start);
  return { lessons: lessons.sort(ord), unstructured: unstructured.sort(ord) };
}

module.exports = { FORMATS, toLesson, matchMaterial, pickTopic, reportTitle, buildBody, listLessons, courseContext, cached, invalidate, jst, titleDate, topicSubject };
