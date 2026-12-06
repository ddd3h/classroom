#!/usr/bin/env node
// Google Classroom API CLI (no deps). OAuth desktop flow with loopback redirect.
//   node api.js auth                         初回認証（ブラウザで許可）→ token.json
//   node api.js courses                      クラス一覧 (id / name)
//   node api.js topics <courseId>            トピック一覧
//   node api.js list <courseId> [n]          資料一覧（新しい順, title/state/topic/時刻）
//   node api.js post <courseId> <title> <topicName|-> <bodyFile|-> [--draft]
//        bodyFile '-' = stdin。topicName '-' = トピックなし
//        同じタイトルが既にあれば中止（--force で無視）
// courseId は数値ID / classroom URL の base64 ID のどちらでも可。
const fs = require('fs');
const http = require('http');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');

const DIR = __dirname;
const SECRET = path.join(DIR, 'client_secret.json');
const TOKEN = path.join(DIR, 'token.json');
const SCOPES = [
  'https://www.googleapis.com/auth/classroom.courses.readonly',
  'https://www.googleapis.com/auth/classroom.courseworkmaterials',
  'https://www.googleapis.com/auth/classroom.topics',
  'https://www.googleapis.com/auth/calendar.readonly',
  'https://www.googleapis.com/auth/calendar.events',
].join(' ');
const API = 'https://classroom.googleapis.com/v1';

const client = () => {
  const j = JSON.parse(fs.readFileSync(SECRET, 'utf8'));
  return j.installed || j.web;
};

async function tokenRequest(params) {
  const c = client();
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: c.client_id, client_secret: c.client_secret, ...params }),
  });
  const j = await r.json();
  if (!r.ok) throw new Error('token error: ' + JSON.stringify(j));
  return j;
}

async function auth() {
  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  const state = crypto.randomBytes(8).toString('hex');
  const server = http.createServer();
  await new Promise((res) => server.listen(0, '127.0.0.1', res));
  const redirect = `http://127.0.0.1:${server.address().port}`;
  const params = {
    client_id: client().client_id, redirect_uri: redirect, response_type: 'code',
    scope: SCOPES, access_type: 'offline', prompt: 'consent', state,
    code_challenge: challenge, code_challenge_method: 'S256',
  };
  // 任意: 認証時に開く Google アカウントを固定する（例: GOOGLE_LOGIN_HINT=operator@example.com）
  if (process.env.GOOGLE_LOGIN_HINT) params.login_hint = process.env.GOOGLE_LOGIN_HINT;
  const url = 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams(params);
  console.log('Open this URL if the browser did not open:\n' + url);
  const opener = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer' : 'xdg-open';
  execFile(opener, [url], () => {});
  const code = await new Promise((resolve, reject) => {
    server.on('request', (req, res) => {
      const q = new URL(req.url, redirect).searchParams;
      if (!q.get('code') && !q.get('error')) { res.end(); return; }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(q.get('code') ? '認証完了。このタブは閉じてOK。' : '認証失敗: ' + q.get('error'));
      server.close();
      if (q.get('state') !== state) reject(new Error('state mismatch'));
      else if (q.get('error')) reject(new Error(q.get('error')));
      else resolve(q.get('code'));
    });
  });
  const t = await tokenRequest({ code, code_verifier: verifier, grant_type: 'authorization_code', redirect_uri: redirect });
  if (!t.refresh_token) throw new Error('no refresh_token returned');
  fs.writeFileSync(TOKEN, JSON.stringify({ refresh_token: t.refresh_token }), { mode: 0o600 });
  console.log('AUTH_OK → token.json');
}

let accessToken;
async function getAccess() {
  if (accessToken) return accessToken;
  if (!fs.existsSync(TOKEN)) throw new Error('token.json なし。先に `node api.js auth`');
  const { refresh_token } = JSON.parse(fs.readFileSync(TOKEN, 'utf8'));
  accessToken = (await tokenRequest({ refresh_token, grant_type: 'refresh_token' })).access_token;
  return accessToken;
}

async function call(method, p, body) {
  const r = await fetch(API + p, {
    method,
    headers: { Authorization: 'Bearer ' + (await getAccess()), 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${method} ${p} → ${r.status} ${JSON.stringify(j.error || j)}`);
  return j;
}

async function all(p, key) {
  const out = [];
  let tok;
  do {
    const sep = p.includes('?') ? '&' : '?';
    const j = await call('GET', p + (tok ? `${sep}pageToken=${tok}` : ''));
    out.push(...(j[key] || []));
    tok = j.nextPageToken;
  } while (tok);
  return out;
}

// classroom URL の ID (base64 of numeric id) → 数値 ID
function courseId(s) {
  if (/^\d+$/.test(s)) return s;
  const d = Buffer.from(s, 'base64').toString('utf8');
  if (/^\d+$/.test(d)) return d;
  throw new Error('bad courseId: ' + s);
}

const topicsOf = (cid) => all(`/courses/${cid}/topics`, 'topic');
const materialsOf = (cid) =>
  all(`/courses/${cid}/courseWorkMaterials?courseWorkMaterialStates=PUBLISHED&courseWorkMaterialStates=DRAFT`, 'courseWorkMaterial');

async function main() {
  const [cmd, ...a] = process.argv.slice(2);
  const flags = new Set(a.filter((x) => x.startsWith('--')));
  const args = a.filter((x) => !x.startsWith('--'));
  switch (cmd) {
    case 'auth':
      return auth();
    case 'courses': {
      const cs = await all('/courses?courseStates=ACTIVE&teacherId=me', 'courses');
      for (const c of cs) console.log(`${c.id}\t${Buffer.from(c.id).toString('base64')}\t${c.name}`);
      return;
    }
    case 'topics': {
      for (const t of await topicsOf(courseId(args[0]))) console.log(`${t.topicId}\t${t.name}`);
      return;
    }
    case 'list': {
      const cid = courseId(args[0]);
      const topics = Object.fromEntries((await topicsOf(cid)).map((t) => [t.topicId, t.name]));
      const ms = await materialsOf(cid);
      for (const m of ms.slice(0, Number(args[1] || 15)))
        console.log(`${m.state}\t${m.title}\t${topics[m.topicId] || '-'}\t${m.updateTime}`);
      return;
    }
    case 'show': {
      const m = (await materialsOf(courseId(args[0]))).find((m) => m.title === args[1]);
      if (!m) throw new Error('not found');
      console.log(`${m.state}\t${m.title}\t${m.alternateLink}\n${m.description || ''}`);
      return;
    }
    case 'post': {
      const [cidRaw, title, topicName, bodyFile] = args;
      if (!title || !topicName || !bodyFile) throw new Error('usage: post <courseId> <title> <topic|-> <bodyFile|->');
      const cid = courseId(cidRaw);
      const description = fs.readFileSync(bodyFile === '-' ? 0 : bodyFile, 'utf8').replace(/\s+$/, '');
      const existing = (await materialsOf(cid)).filter((m) => m.title === title);
      if (existing.length && !flags.has('--force'))
        throw new Error(`同タイトル既存 (${existing.map((m) => m.state).join(',')})。--force で無視`);
      const req = { title, description, state: flags.has('--draft') ? 'DRAFT' : 'PUBLISHED' };
      if (topicName !== '-') {
        const t = (await topicsOf(cid)).find((t) => t.name === topicName);
        if (!t) throw new Error(`トピック「${topicName}」なし`);
        req.topicId = t.topicId;
      }
      const m = await call('POST', `/courses/${cid}/courseWorkMaterials`, req);
      console.log(`POSTED\t${m.state}\t${m.title}\t${m.alternateLink}`);
      return;
    }
    default:
      console.log(fs.readFileSync(__filename, 'utf8').split('\n').slice(1, 10).join('\n'));
  }
}

main().catch((e) => { console.error('ERROR', e.message); process.exit(1); });
