// Calendar title restructure: 生徒｜科目｜種別｜講師[｜メモ]
//   node restructure.mjs            → dry-run, writes restructure-plan.tsv
//   node restructure.mjs --apply    → patch events (stores original title in extendedProperties.private.origTitle)
//   node restructure.mjs --revert   → restore origTitle
import fs from 'fs';
const DIR = new URL('.', import.meta.url).pathname;
const APPLY = process.argv.includes('--apply');
const REVERT = process.argv.includes('--revert');

const sec = JSON.parse(fs.readFileSync(DIR + 'client_secret.json')).installed;
const { refresh_token } = JSON.parse(fs.readFileSync(DIR + 'token.json'));
const tok = await (await fetch('https://oauth2.googleapis.com/token', { method: 'POST', body: new URLSearchParams({ client_id: sec.client_id, client_secret: sec.client_secret, refresh_token, grant_type: 'refresh_token' }) })).json();
const H = { Authorization: 'Bearer ' + tok.access_token, 'Content-Type': 'application/json' };
const CR = 'https://classroom.googleapis.com/v1', CA = 'https://www.googleapis.com/calendar/v3';
async function all(url, key) {
  const out = []; let pt = '';
  do {
    const j = await (await fetch(url + (url.includes('?') ? '&' : '?') + (pt ? 'pageToken=' + pt : ''), { headers: H })).json();
    if (j.error) throw new Error(url + ' ' + JSON.stringify(j.error));
    out.push(...(j[key] || [])); pt = j.nextPageToken;
  } while (pt);
  return out;
}

import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const { COURSE_SEED: COURSES } = require('./lib/config.js');
const { LESSON_KINDS: LESSON, guessFields, normTeacher } = require('./lib/titles.js');
const parse = (orig, cfg) => guessFields(orig, cfg);

// ---- load ----
const courses = (await all(CR + '/courses?teacherId=me&courseStates=ACTIVE', 'courses')).filter((c) => COURSES[c.name] && c.calendarId);
const plan = [];
for (const co of courses) {
  const cfg = COURSES[co.name];
  // reports → teacher by date
  const mats = await all(`${CR}/courses/${co.id}/courseWorkMaterials?courseWorkMaterialStates=PUBLISHED`, 'courseWorkMaterial');
  const topics = Object.fromEntries((await all(`${CR}/courses/${co.id}/topics`, 'topic')).map((t) => [t.topicId, t.name]));
  const byDay = {};
  for (const m of mats) {
    const d = (m.title || '').match(/(\d{4})\/(\d{2})\/(\d{2})/); if (!d) continue;
    const t = ((m.description || '').match(/担当(?:講師)?[：:]\s*([^\n]+)/) || [])[1];
    if (!t) continue;
    (byDay[`${d[1]}-${d[2]}-${d[3]}`] ??= []).push({ teacher: normTeacher(t), subj: (topics[m.topicId] || '').slice(0, 2) });
  }
  const masters = await all(`${CA}/calendars/${encodeURIComponent(co.calendarId)}/events?singleEvents=false&maxResults=2500`, 'items');
  for (const e of masters) {
    if (e.status === 'cancelled' || !e.summary) continue;
    const priv = e.extendedProperties?.private || {};
    const orig = priv.origTitle || e.summary;
    if (REVERT) { if (priv.origTitle) plan.push({ cal: co.calendarId, id: e.id, from: e.summary, to: priv.origTitle, revert: true }); continue; }
    const { kind, subject, note } = parse(orig, cfg);
    let teacher = '-', src = '';
    if (LESSON.has(kind)) {
      const day = (e.start.dateTime || e.start.date).slice(0, 10);
      const hits = (byDay[day] || []).filter((r) => !r.subj || subject === '-' || r.subj === subject || !/^(国語|数学|社会)$/.test(r.subj));
      if (!e.recurrence && hits.length) { teacher = hits[0].teacher; src = 'report'; }
      else { teacher = cfg.teacher[subject] || cfg.teacher['*'] || '?'; src = 'default'; }
    }
    const to = [cfg.student, subject, kind, teacher].join('｜') + (note ? '｜' + note : '');
    if (e.recurrence && LESSON.has(kind) && !REVERT) {
      const inst = await all(`${CA}/calendars/${encodeURIComponent(co.calendarId)}/events/${e.id}/instances?maxResults=2500&timeMax=${new Date().toISOString()}`, 'items');
      for (const i of inst) {
        if (i.status === 'cancelled') continue;
        const day = (i.start.dateTime || i.start.date).slice(0, 10);
        const hit = (byDay[day] || []).find((r) => !r.subj || subject === '-' || r.subj === subject || !/^(国語|数学|社会)$/.test(r.subj));
        if (!hit || hit.teacher === teacher) continue;
        const ito = [cfg.student, subject, kind, hit.teacher].join('｜') + (note ? '｜' + note : '');
        plan.push({ cal: co.calendarId, id: i.id, date: day, course: co.name, from: i.summary, to: ito, src: 'report-inst', recur: true, instance: true,
          props: { origTitle: orig, student: cfg.student, subject, kind, teacher: hit.teacher, note, courseId: co.id, v: '1' } });
      }
    }
    plan.push({ cal: co.calendarId, id: e.id, date: (e.start.dateTime || e.start.date).slice(0, 10), course: co.name, from: e.summary, to, src, recur: !!e.recurrence,
      props: { origTitle: orig, student: cfg.student, subject, kind, teacher, note, courseId: co.id, v: '1' } });
  }
}

plan.sort((a, b) => (a.course + a.date).localeCompare(b.course + b.date));
fs.writeFileSync(DIR + 'restructure-plan.tsv', 'date\tcourse\trecur\tsrc\tfrom\tto\n' + plan.map((p) => [p.date, p.course, p.recur ? 'R' : '', p.src, p.from, p.to].join('\t')).join('\n') + '\n');
const changed = plan.filter((p) => p.from !== p.to).sort((a, b) => (a.instance ? 1 : 0) - (b.instance ? 1 : 0));
console.log(`plan: ${plan.length} events, ${changed.length} to change, unknown teacher: ${plan.filter((p) => p.props?.teacher === '?').length}`);

if (APPLY || REVERT) {
  let ok = 0;
  for (const p of changed) {
    const body = REVERT ? { summary: p.to } : { summary: p.to, extendedProperties: { private: p.props } };
    const r = await fetch(`${CA}/calendars/${encodeURIComponent(p.cal)}/events/${p.id}`, { method: 'PATCH', headers: H, body: JSON.stringify(body) });
    if (r.ok) ok++; else console.error('FAIL', p.from, r.status, (await r.text()).slice(0, 200));
  }
  console.log(`patched ${ok}/${changed.length}`);
}
