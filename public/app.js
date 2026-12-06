// 指導報告 Web ツール — client (no framework). Hash routes: #/ , #/lesson/<cal>/<event> , #/settings
const $ = (s, el = document) => el.querySelector(s);
const view = $('#view');
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* ignore */ } },
};
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const WD = '日月火水木金土';
const KINDS = ['通常', '振替', '補習', '特訓', '体験', '自習'];
// subject tag chips (英数国理社他)
const chipsHtml = (id, subject) => `<span class="chips" id="${id}">` +
  Subjects.TAGS.map((t) => `<button type="button" class="chip ${(Subjects.toTags(subject) || []).includes(t) ? 'on' : ''}" data-t="${t}" aria-pressed="${(Subjects.toTags(subject) || []).includes(t)}">${t}</button>`).join('') + `</span>`;
const chipsValue = (id) => Subjects.fromTags([...document.querySelectorAll(`#${id} .chip.on`)].map((b) => b.dataset.t));
function bindChips(id, onChange) {
  document.querySelectorAll(`#${id} .chip`).forEach((b) => b.addEventListener('click', () => {
    b.classList.toggle('on'); b.setAttribute('aria-pressed', b.classList.contains('on'));
    onChange(chipsValue(id));
  }));
}
function setChips(id, subject) {
  const tags = Subjects.toTags(subject) || [];
  document.querySelectorAll(`#${id} .chip`).forEach((b) => { const on = tags.includes(b.dataset.t); b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); });
}
const fmtDay = (d) => { const x = new Date(d + 'T00:00:00+09:00'); return `${x.getMonth() + 1}/${x.getDate()}（${WD[x.getDay()]}）`; };
const ymd = (t) => new Date(t + 9 * 3600e3).toISOString().slice(0, 10);

function toast(msg, ms = 3000) { const t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), ms); }

async function api(method, path, body) {
  const r = await fetch(path, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (r.status === 503 && j.reauth) { $('#reauth').hidden = false; }
  if (!r.ok) { const e = new Error(j.error || `エラー (${r.status})`); e.status = r.status; e.data = j; throw e; }
  return j;
}

function buildBody({ format, date, start, end, teacher, learning, good, challenge, homework }) {
  if (format === 'online11') {
    const t = (v) => (v || '').trim();
    return `日時：${date.replace(/-/g, '/')} ${start}〜${end}\n\n〇 今回の指導内容\n${t(learning)}\n\n〇 生徒さんの良かった点\n${t(good)}\n\n〇 今後の課題と解決策\n${t(challenge)}\n\n〇 次回までの宿題\n${t(homework)}`;
  }
  return `時間：${start}〜${end}\n担当講師：${teacher}\n\n◯本日の学習内容\n${(learning || '').trim()}\n\n◯次回までの宿題\n${(homework || '').trim()}`;
}

// ---------- header: teacher picker ----------
let teachers = [];
async function loadTeachers() {
  teachers = await api('GET', '/api/teachers');
  const sel = $('#teacher');
  const cur = store.get('teacher') ?? '';
  sel.innerHTML = `<option value="">全員</option>` + teachers.filter((t) => t.active).map((t) => `<option ${t.name === cur ? 'selected' : ''}>${esc(t.name)}</option>`).join('');
}
$('#teacher').addEventListener('change', (e) => { store.set('teacher', e.target.value); if (!location.hash.startsWith('#/lesson')) route(); });

// ---------- reauth ----------
$('#reauthStart').addEventListener('click', async () => { const { url } = await api('GET', '/api/reauth/start'); window.open(url, '_blank'); });
$('#reauthFinish').addEventListener('click', async () => {
  $('#reauthMsg').textContent = '';
  try { await api('POST', '/api/reauth/finish', { pastedUrl: $('#reauthUrl').value }); $('#reauth').hidden = true; toast('再認証しました'); route(); }
  catch (e) { $('#reauthMsg').textContent = e.message; }
});

// ---------- list ----------
let range = { from: ymd(Date.now() - 14 * 864e5), to: ymd(Date.now()) };
async function renderList(refresh = false) {
  view.innerHTML = `<div class="toolbar">
      <input type="date" id="from" value="${range.from}"> 〜 <input type="date" id="to" value="${range.to}">
      <span class="spacer"></span>
      <label><input type="checkbox" id="onlyTodo" ${store.get('onlyTodo') === '1' ? 'checked' : ''}> 未報告のみ</label>
      <button id="reload" type="button">更新</button>
      <a href="#/new"><button class="primary" type="button">＋ 授業を追加</button></a>
    </div><div id="list"><p class="empty">読み込み中…</p></div>`;
  $('#from').onchange = (e) => { range.from = e.target.value; renderList(); };
  $('#to').onchange = (e) => { range.to = e.target.value; renderList(); };
  $('#reload').onclick = () => renderList(true);
  $('#onlyTodo').onchange = (e) => { store.set('onlyTodo', e.target.checked ? '1' : '0'); renderList(); };
  const teacher = $('#teacher').value;
  let data;
  try { data = await api('GET', `/api/lessons?from=${range.from}&to=${range.to}&teacher=${encodeURIComponent(teacher)}${refresh ? '&refresh=1' : ''}`); }
  catch (e) { $('#list').innerHTML = `<div class="notice bad">${esc(e.message)}</div>`; return; }
  let lessons = data.lessons.slice().reverse(); // newest first
  if (store.get('onlyTodo') === '1') lessons = lessons.filter((l) => l.status !== '投稿済み');
  let html = '', day = '';
  for (const l of lessons) {
    if (l.date !== day) { day = l.date; html += `<div class="day">${fmtDay(day)}</div>`; }
    html += `<a class="row" href="#/lesson/${encodeURIComponent(l.calendarId)}/${encodeURIComponent(l.eventId)}">
      <span class="time">${l.start}<br>${l.end}</span>
      <span><span class="name">${esc(l.student)}</span> <span class="sub">${esc(l.subject === '-' ? '' : l.subject)} ${esc(l.kind === '通常' ? '' : l.kind)}</span><br><span class="sub">${esc(l.teacher)}${l.note ? '・' + esc(l.note) : ''}</span></span>
      <span class="badge ${l.status}">${l.status}</span></a>`;
  }
  if (!lessons.length) html = `<p class="empty">この期間の授業はありません</p>`;
  if (data.unstructured.length) {
    html += `<div class="card unstruct"><h3>タイトルが構造化されていない予定（${data.unstructured.length}件）</h3>` +
      data.unstructured.map((u, i) => `<div class="item"><span>${fmtDay(u.date)} ${u.start} <b>${esc(u.summary)}</b><br><span class="meta">${esc(u.courseName)}</span></span><button type="button" data-i="${i}">構造化</button></div>`).join('') + `</div>`;
  }
  $('#list').innerHTML = html;
  $('#list').querySelectorAll('.unstruct button').forEach((b) => b.onclick = () => structure(data.unstructured[b.dataset.i]));
}

async function structure(u) {
  try {
    const dry = await api('POST', `/api/lessons/${encodeURIComponent(u.eventId)}/structure`, { calendarId: u.calendarId });
    const t = prompt(`この予定のタイトルを次のように変更します${dry.series ? '（繰り返し予定の全回）' : ''}。\n形式: 生徒｜科目｜種別｜講師｜メモ\n必要なら修正してOKを押してください。`, dry.title);
    if (!t) return;
    const [student, subject, kind, teacher, ...note] = t.split(/[｜|]/).map((s) => s.trim());
    await api('POST', `/api/lessons/${encodeURIComponent(u.eventId)}/structure`, { calendarId: u.calendarId, apply: true, fields: { student, subject, kind, teacher, note: note.join('｜') } });
    toast('構造化しました'); renderList(true);
  } catch (e) { toast(e.message, 5000); }
}

// ---------- lesson detail ----------
async function renderLesson(calendarId, eventId) {
  view.innerHTML = `<p class="empty">読み込み中…</p>`;
  const q = `?calendarId=${encodeURIComponent(calendarId)}`;
  const enc = encodeURIComponent(eventId);
  let d;
  try { d = await api('GET', `/api/lessons/${enc}${q}`); } catch (e) { view.innerHTML = `<div class="notice bad">${esc(e.message)}</div><a href="#/">← 一覧へ</a>`; return; }
  const { lesson: l, report: r } = d;
  const posted = r?.status === 'posted';
  const fmt = r?.format === 'online11' ? 'online11' : 'standard';
  const tOpts = [...new Set([...d.teachers.filter((t) => t.active).map((t) => t.name), ...l.teachers, l.teacher])]
    .map((n) => `<option ${n === l.teacher ? 'selected' : ''}>${esc(n)}</option>`).join('');
  const topicOpts = `<option value="">（トピックなし）</option>` + d.topics.map((t) => `<option value="${t.topicId}" ${t.topicId === d.suggestedTopicId ? 'selected' : ''}>${esc(t.name)}</option>`).join('');
  view.innerHTML = `
    <p><a href="#/">← 一覧へ</a></p>
    <div class="card">
      <h2>${esc(l.student)} <span class="meta">${esc(d.course.name)}</span></h2>
      <div class="meta" id="lmeta"></div>
      <h3 style="margin-top:12px">授業の情報 <span class="hint">変更するとカレンダー（この回のみ）に自動で反映</span> <span class="hint" id="fmsg"></span></h3>
      <div class="grid">
 <span>日付</span><input type="date" id="ldate" value="${l.date}">
        <span>時間</span><span><input type="time" id="lstart" value="${l.start}"> 〜 <input type="time" id="lend" value="${l.end}"></span>
        <span>科目</span>${chipsHtml('lsub', l.subject)}
        <span>種別</span><select id="lkind">${KINDS.map((k) => `<option ${k === l.kind ? 'selected' : ''}>${k}</option>`).join('')}</select>
        <span>担当講師</span><select id="lt">${tOpts}</select>
        <span>メモ</span><input id="lnote" value="${esc(l.note || '')}" placeholder="例: 19日前倒し分">
      </div>
    </div>
    ${posted ? `<div class="notice ok">投稿済みです。<a href="${esc(r.material_link)}" target="_blank" rel="noopener">Classroom で見る</a></div>` : ''}
    ${!posted && d.existing ? `<div class="notice warn">この授業の報告は Classroom に既にあるようです（${esc(d.existing.title)}）。<a href="${esc(d.existing.link)}" target="_blank" rel="noopener">確認する</a></div>` : ''}
    <div class="card">
      <div class="grid">
        <span>タイトル</span><span id="title">${esc(d.suggestedTitle)}</span>
        <span>トピック</span><select id="topic" ${posted ? 'disabled' : ''}>${topicOpts}</select>
      </div>
    </div>
    <div class="card" ${posted ? 'hidden' : ''}>
      <label class="block" for="memo">授業メモ <span class="hint">雑でOK。やったこと・できたこと・つまずき</span></label>
      <textarea id="memo">${esc(r?.memo || '')}</textarea>
      <label class="block" for="hwmemo">宿題メモ</label>
      <textarea id="hwmemo" style="min-height:60px">${esc(r?.homework_memo || '')}</textarea>
      <div class="actions"><button class="primary" id="ai" type="button">AIで校正</button><span class="meta" id="aimsg"></span></div>
    </div>
    <div class="card">
      <h3>本文 <span class="hint">直接編集できます</span></h3>
      <label class="block" for="format">フォーマット</label>
      <select id="format" ${posted ? 'disabled' : ''}><option value="standard" ${fmt === 'standard' ? 'selected' : ''}>通常（◯本日の学習内容）</option><option value="online11" ${fmt === 'online11' ? 'selected' : ''}>1:1 オンライン</option></select>
      <label class="block" for="learning" id="learningLabel"></label>
      <textarea id="learning" style="min-height:130px">${esc(r?.learning || '')}</textarea>
      <div id="onlineOnly1"><label class="block" for="good">〇 生徒さんの良かった点</label>
      <textarea id="good" style="min-height:70px">${esc(r?.good || '')}</textarea>
      <label class="block" for="challenge">〇 今後の課題と解決策</label>
      <textarea id="challenge" style="min-height:70px">${esc(r?.challenge || '')}</textarea></div>
      <label class="block" for="homework" id="homeworkLabel"></label>
      <textarea id="homework" style="min-height:60px">${esc(r?.homework || '')}</textarea>
      <label class="block">プレビュー</label>
      <pre class="preview" id="preview"></pre>
      <div class="actions">
        ${posted ? `<button class="primary" id="update" type="button" ${r.material_id ? '' : 'disabled'}>修正して保存</button>`
                 : `<button id="save" type="button">下書き保存</button><button class="primary" id="post" type="button">投稿</button>`}
      </div>
    </div>
    <p style="text-align:right"><button id="del" type="button" class="danger" ${posted ? 'disabled title="投稿済みの授業は削除できません"' : ''}>この授業を削除</button></p>`;
  const teacherNow = () => $('#lt').value;
  const meta = () => { $('#lmeta').textContent = `${fmtDay(l.date)} ${l.start}〜${l.end}・${l.subject === '-' ? '' : l.subject} ${l.kind}${l.note ? '・' + l.note : ''}`; };
  meta();
  let saving = Promise.resolve();
  const saveFields = (patch, revert) => {
    saving = saving.then(async () => {
      $('#fmsg').textContent = '保存中…';
      try {
        const out = await api('POST', `/api/lessons/${enc}/fields`, { calendarId, ...patch });
        Object.assign(l, out.fields);
        for (const k of ['date', 'start', 'end']) if (patch[k]) l[k] = patch[k];
        if (!posted && patch.date) $('#title').textContent = `${l.date.replace(/-/g, '/')} 指導報告`;
        if (!posted && out.suggestedTopicId && $('#topic').value !== out.suggestedTopicId && 'subject' in patch) $('#topic').value = out.suggestedTopicId;
        meta(); preview(); $('#fmsg').textContent = '✓ カレンダーに反映しました';
      } catch (err) { revert(); $('#fmsg').textContent = ''; toast(err.message, 5000); }
    });
  };
  bindChips('lsub', (v) => saveFields({ subject: v }, () => setChips('lsub', l.subject)));
  $('#lkind').onchange = (e) => saveFields({ kind: e.target.value }, () => (e.target.value = l.kind));
  $('#lt').onchange = (e) => saveFields({ teacher: e.target.value }, () => (e.target.value = l.teacher));
  $('#lnote').onchange = (e) => saveFields({ note: e.target.value.trim() }, () => (e.target.value = l.note || ''));
  const timeRevert = () => { $('#ldate').value = l.date; $('#lstart').value = l.start; $('#lend').value = l.end; };
  const saveTime = () => saveFields({ date: $('#ldate').value, start: $('#lstart').value, end: $('#lend').value }, timeRevert);
  ['ldate', 'lstart', 'lend'].forEach((id) => ($('#' + id).onchange = saveTime));
  $('#del').onclick = async () => {
    if (!confirm(`${fmtDay(l.date)} ${l.start} の ${l.student} の授業をカレンダーから削除します。\n（繰り返し予定の場合はこの回だけ）よろしいですか？`)) return;
    try { await api('DELETE', `/api/lessons/${enc}?calendarId=${encodeURIComponent(calendarId)}`); toast('削除しました'); location.hash = '#/'; }
    catch (err) { toast(err.message, 5000); }
  };
  const preview = () => {
    $('#preview').textContent = buildBody({ format: $('#format').value, date: l.date, start: l.start, end: l.end, teacher: posted ? r.teacher : teacherNow(), learning: $('#learning').value, good: $('#good').value, challenge: $('#challenge').value, homework: $('#homework').value });
  };
  const applyFormat = () => {
    const on = $('#format').value === 'online11';
    $('#onlineOnly1').hidden = !on;
    $('#learningLabel').textContent = on ? '〇 今回の指導内容' : '◯本日の学習内容';
    $('#homeworkLabel').textContent = on ? '〇 次回までの宿題' : '◯次回までの宿題';
    preview();
  };
  $('#format').addEventListener('change', applyFormat);
  ['learning', 'good', 'challenge', 'homework'].forEach((id) => $('#' + id).addEventListener('input', preview));
  applyFormat();
  const fields = () => ({ calendarId, memo: $('#memo').value, homeworkMemo: $('#hwmemo').value, format: $('#format').value, learning: $('#learning').value, good: $('#good').value, challenge: $('#challenge').value, homework: $('#homework').value, topicId: $('#topic').value || null });

  if (!posted) {
    $('#ai').onclick = async () => {
      if (!$('#memo').value.trim()) { toast('授業メモを入力してください'); return; }
      const b = $('#ai'); b.disabled = true; $('#aimsg').textContent = '校正中…（10〜30秒）';
      try {
        const out = await api('POST', `/api/reports/${enc}/proofread`, fields());
        $('#learning').value = out.learning; $('#good').value = out.good || ''; $('#challenge').value = out.challenge || ''; $('#homework').value = out.homework; preview(); $('#aimsg').textContent = '校正しました。内容を確認してください';
      } catch (e) { $('#aimsg').textContent = e.message + '（本文欄に直接書いて投稿もできます）'; }
      finally { b.disabled = false; }
    };
    $('#save').onclick = async () => { try { await api('PUT', `/api/reports/${enc}`, fields()); toast('下書きを保存しました'); } catch (e) { toast(e.message, 5000); } };
    const doPost = async (force) => {
      const f = fields();
      if (!f.learning.trim()) { toast('学習内容が空です'); return; }
      if (!force && !confirm(`「${$('#title').textContent}」を ${l.student} のクラスに投稿しますか？\n保護者も閲覧します。`)) return;
      const b = $('#post'); b.disabled = true;
      try { const out = await api('POST', `/api/reports/${enc}/post`, { ...f, force }); toast('投稿しました'); renderLesson(calendarId, eventId); void out; }
      catch (e) {
        if (e.status === 409 && e.data?.duplicate) {
          if (confirm(`同じタイトル・トピックの投稿が既にあります。\n${e.data.duplicate}\n\nそれでも投稿しますか？`)) return doPost(true);
        } else toast(e.message, 5000);
      } finally { b.disabled = false; }
    };
    $('#post').onclick = () => doPost(false);
  } else if (r.material_id) {
    $('#update').onclick = async () => {
      if (!confirm('Classroom の投稿内容を書き換えます。よろしいですか？')) return;
      try { await api('POST', `/api/reports/${enc}/update`, { learning: $('#learning').value, good: $('#good').value, challenge: $('#challenge').value, homework: $('#homework').value }); toast('修正しました'); }
      catch (e) { toast(e.message, 5000); }
    };
  }
}

// ---------- new lesson ----------
async function renderNew() {
  view.innerHTML = `<p><a href="#/">← 一覧へ</a></p><p class="empty">読み込み中…</p>`;
  let courses = [];
  try { [teachers, courses] = await Promise.all([api('GET', '/api/teachers'), api('GET', '/api/courses')]); } catch (e) { view.innerHTML += `<div class="notice bad">${esc(e.message)}</div>`; return; }
  courses = courses.filter((c) => c.calendar_id);
  const me = $('#teacher').value;
  view.innerHTML = `<p><a href="#/">← 一覧へ</a></p>
    <div class="card"><h2>授業を追加</h2><p class="meta">クラスのカレンダーに予定を作成します。</p>
      <div class="grid">
        <span>クラス</span><select id="nc">${courses.map((c) => `<option value="${esc(c.course_id)}">${esc(c.student)}（${esc(c.name)}）</option>`).join('')}</select>
        <span>日付</span><input type="date" id="nd" value="${ymd(Date.now())}">
        <span>時間</span><span><input type="time" id="ns" value="19:00"> 〜 <input type="time" id="ne" value="20:20"></span>
        <span>科目</span>${chipsHtml('nsub', '')}
        <span>種別</span><select id="nk">${KINDS.map((k) => `<option>${k}</option>`).join('')}</select>
        <span>担当講師</span><select id="nt">${teachers.filter((t) => t.active).map((t) => `<option ${t.name === me ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}</select>
        <span>メモ</span><input id="nn" placeholder="例: 11/18分振替">
        <span>繰り返し</span><span><select id="nr">${[1, 2, 4, 8, 12, 16, 20].map((n) => `<option value="${n}">${n === 1 ? 'なし（1回だけ）' : `毎週 ${n} 回`}</option>`).join('')}</select></span>
      </div>
      <p class="meta" id="npreview"></p>
      <div class="actions"><button class="primary" id="ncreate" type="button">カレンダーに追加</button></div>
    </div>`;
  let teacherTouched = !!me;
  const byId = Object.fromEntries(courses.map((c) => [c.course_id, c]));
  const defaultTeacher = () => {
    if (teacherTouched) return;
    let d = {}; try { d = JSON.parse(byId[$('#nc').value]?.default_teacher_json || '{}'); } catch { /* ignore */ }
    const t = d[chipsValue('nsub')] ?? d['*'];
    if (t && [...$('#nt').options].some((o) => o.value === t)) $('#nt').value = t;
  };
  const pv = () => { const c = byId[$('#nc').value]; $('#npreview').textContent = 'カレンダーのタイトル: ' + [c?.student, chipsValue('nsub'), $('#nk').value, $('#nt').value].join('｜') + ($('#nn').value.trim() ? '｜' + $('#nn').value.trim() : ''); };
  $('#ns').onchange = () => { const [h, m] = $('#ns').value.split(':').map(Number); const t = h * 60 + m + 80; if (t < 24 * 60) $('#ne').value = `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`; pv(); };
  $('#nt').onchange = () => { teacherTouched = true; pv(); };
  $('#nc').addEventListener('change', () => { defaultTeacher(); pv(); });
  bindChips('nsub', () => { defaultTeacher(); pv(); });
  ['nn', 'nk', 'ne', 'nd'].forEach((id) => $('#' + id).addEventListener('input', pv));
  defaultTeacher(); pv();
  $('#ncreate').onclick = async () => {
    const b = $('#ncreate'); b.disabled = true;
    try {
      const out = await api('POST', '/api/lessons', { courseId: $('#nc').value, date: $('#nd').value, start: $('#ns').value, end: $('#ne').value, subject: chipsValue('nsub'), kind: $('#nk').value, teacher: $('#nt').value, note: $('#nn').value, repeatWeeks: Number($('#nr').value) });
      toast('カレンダーに追加しました');
      const d = $('#nd').value; if (d < range.from) range.from = d; if (d > range.to) range.to = d;
      // a repeating series has per-week instance ids → go to the list instead of the series master
      location.hash = Number($('#nr').value) > 1 ? '#/' : `#/lesson/${encodeURIComponent(out.calendarId)}/${encodeURIComponent(out.eventId)}`;
    } catch (e) { toast(e.message, 5000); } finally { b.disabled = false; }
  };
}

// ---------- settings ----------
async function renderSettings() {
  view.innerHTML = `<p><a href="#/">← 一覧へ</a></p><p class="empty">読み込み中…</p>`;
  let courses = [], tokens = [];
  try { [teachers, courses, tokens] = await Promise.all([api('GET', '/api/teachers'), api('GET', '/api/courses'), api('GET', '/api/tokens')]); } catch (e) { view.innerHTML += `<div class="notice bad">${esc(e.message)}</div>`; return; }
  view.innerHTML = `<p><a href="#/">← 一覧へ</a></p>
    <div class="card"><h3>講師</h3>
      <table class="set">${teachers.map((t) => `<tr><td>${esc(t.name)}</td><td style="text-align:right"><label><input type="checkbox" data-id="${t.id}" ${t.active ? 'checked' : ''}> 有効</label></td></tr>`).join('')}</table>
      <div class="actions"><input id="newT" placeholder="講師の名前（例: 講師D）"><button id="addT" type="button">追加</button></div>
    </div>
    <div class="card"><h3>Google 連携</h3>
      <p class="meta" id="gstat">確認中…</p>
      <p class="meta">連携を解除すると Google 側の許可も取り消され、すぐ再認証の案内が出ます。別のアカウントで連携してしまったときや、同期をやり直したいときに使います。再認証は必ず連携対象の Google アカウントで行ってください。</p>
      <div class="actions"><button type="button" class="danger" id="gdisc">連携を解除して再認証</button></div>
    </div>
    <div class="card"><h3>API トークン</h3>
      <p class="meta">外部（スクリプト等）から <code>${esc(location.origin)}/ext/api/...</code> を <code>Authorization: Bearer &lt;トークン&gt;</code> で呼べます。トークンは作成時に一度だけ表示されます。AI に使わせるときは、トークンと一緒に説明書 <a href="/ext/api/docs" target="_blank">${esc(location.origin)}/ext/api/docs</a> を渡してください。</p>
      <table class="set">${tokens.map((t) => `<tr><td>${esc(t.name)} <span class="meta">${esc(t.prefix)}…</span><br><span class="meta">作成 ${esc((t.created_at || '').slice(0, 10))}・最終使用 ${esc((t.last_used_at || '-').slice(0, 16).replace('T', ' '))}</span></td><td style="text-align:right">${t.revoked_at ? '<span class="meta">無効化済み</span>' : `<button type="button" class="danger" data-tok="${t.id}">無効化</button>`}</td></tr>`).join('')}</table>
      <div class="actions"><input id="newTok" placeholder="用途（例: 自宅PCのスクリプト）"><button id="addTok" type="button">作成</button></div>
      <pre class="preview" id="tokOut" hidden></pre>
    </div>
    <div class="card"><h3>クラス</h3><p class="meta">生徒名はカレンダーのタイトルに使われます。既定講師は「構造化」時の初期値です（例: {"数学":"講師A","*":"講師B"}）。</p>
      <table class="set">${courses.map((c) => `<tr><td>${esc(c.name)}<br><input type="text" data-c="${esc(c.course_id)}" data-k="student" value="${esc(c.student)}"></td><td><input type="text" data-c="${esc(c.course_id)}" data-k="default_teacher_json" value="${esc(c.default_teacher_json)}"></td></tr>`).join('')}</table>
    </div>`;
  view.querySelectorAll('input[data-id]').forEach((cb) => cb.onchange = async () => { await api('PATCH', `/api/teachers/${cb.dataset.id}`, { active: cb.checked }); toast('保存しました'); loadTeachers(); });
  api('GET', '/api/google').then((g) => {
    $('#gstat').textContent = g.connected ? `連携中: ${g.account || '（アカウント不明）'}` : (g.expired ? '期限切れ（再認証が必要です）' : '未連携');
  }).catch((e) => { $('#gstat').textContent = e.message; });
  $('#gdisc').onclick = async () => {
    if (!confirm('Google 連携を解除します。再認証するまで授業一覧や投稿は使えません。よろしいですか？')) return;
    try {
      await api('POST', '/api/google/disconnect');
      $('#reauth').hidden = false; $('#reauthUrl').value = ''; $('#reauthMsg').textContent = '';
      $('#gstat').textContent = '未連携';
      toast('連携を解除しました。上の案内に沿って再認証してください', 6000);
      window.scrollTo(0, 0);
    } catch (e) { toast(e.message, 5000); }
  };
  $('#addTok').onclick = async () => {
    try {
      const t = await api('POST', '/api/tokens', { name: $('#newTok').value });
      await renderSettings();
      $('#tokOut').hidden = false;
      $('#tokOut').textContent = `新しいトークン（この画面を離れると二度と表示されません）:\n${t.token}`;
    } catch (e) { toast(e.message, 5000); }
  };
  view.querySelectorAll('button[data-tok]').forEach((b) => b.onclick = async () => {
    if (!confirm('このトークンを無効化します。元に戻せません。よろしいですか？')) return;
    try { await api('DELETE', `/api/tokens/${b.dataset.tok}`); toast('無効化しました'); renderSettings(); } catch (e) { toast(e.message, 5000); }
  });
  $('#addT').onclick = async () => { try { await api('POST', '/api/teachers', { name: $('#newT').value }); await loadTeachers(); renderSettings(); toast('追加しました'); } catch (e) { toast(e.message, 5000); } };
  view.querySelectorAll('input[data-c]').forEach((inp) => inp.onchange = async () => {
    try { await api('PATCH', `/api/courses/${encodeURIComponent(inp.dataset.c)}`, { [inp.dataset.k]: inp.value }); toast('保存しました'); }
    catch (e) { toast(e.message, 5000); }
  });
}

// ---------- router ----------
function route() {
  const h = location.hash || '#/';
  const m = h.match(/^#\/lesson\/([^/]+)\/([^/]+)$/);
  if (m) return renderLesson(decodeURIComponent(m[1]), decodeURIComponent(m[2]));
  if (h === '#/settings') return renderSettings();
  if (h === '#/new') return renderNew();
  return renderList();
}
window.addEventListener('hashchange', route);
loadTeachers().catch(() => {}).finally(route);
