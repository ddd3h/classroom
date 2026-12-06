// Google Classroom + Calendar REST client (operator refresh token). No deps.
const fs = require('fs');
const crypto = require('crypto');

const SCOPES = [
  'https://www.googleapis.com/auth/classroom.courses.readonly',
  'https://www.googleapis.com/auth/classroom.courseworkmaterials',
  'https://www.googleapis.com/auth/classroom.topics',
  'https://www.googleapis.com/auth/calendar.readonly',
  'https://www.googleapis.com/auth/calendar.events',
].join(' ');
const CR = 'https://classroom.googleapis.com/v1';
const CA = 'https://www.googleapis.com/calendar/v3';
const REDIRECT = 'http://127.0.0.1:53682';

class GoogleError extends Error {
  constructor(status, body) { super(`Google API ${status}: ${JSON.stringify(body).slice(0, 300)}`); this.status = status; this.body = body; }
}
class ReauthError extends Error {
  constructor(msg = 'Google 再認証が必要です') { super(msg); }
}

function createGoogle({ secretPath, tokenPath, fetchImpl = fetch }) {
  const client = () => { const j = JSON.parse(fs.readFileSync(secretPath, 'utf8')); return j.installed || j.web; };
  let access = null; // {token, exp}
  let pending = null; // {state, verifier}

  async function tokenRequest(params) {
    const c = client();
    const r = await fetchImpl('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: c.client_id, client_secret: c.client_secret, ...params }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) {
      if (j.error === 'invalid_grant' || r.status === 401) throw new ReauthError();
      throw new GoogleError(r.status, j);
    }
    return j;
  }

  async function getAccess() {
    if (access && Date.now() < access.exp - 60_000) return access.token;
    if (!fs.existsSync(tokenPath)) throw new ReauthError('token.json がありません');
    const { refresh_token } = JSON.parse(fs.readFileSync(tokenPath, 'utf8'));
    const t = await tokenRequest({ refresh_token, grant_type: 'refresh_token' });
    access = { token: t.access_token, exp: Date.now() + (t.expires_in || 3600) * 1000 };
    return access.token;
  }

  async function call(method, url, body) {
    const r = await fetchImpl(url, {
      method,
      headers: { Authorization: 'Bearer ' + (await getAccess()), 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    const j = await r.json().catch(() => ({}));
    if (r.status === 401) { access = null; throw new ReauthError(); }
    if (!r.ok) throw new GoogleError(r.status, j.error || j);
    return j;
  }

  async function all(url, key) {
    const out = []; let pt = '';
    do {
      const j = await call('GET', url + (url.includes('?') ? '&' : '?') + (pt ? 'pageToken=' + encodeURIComponent(pt) : ''));
      out.push(...(j[key] || [])); pt = j.nextPageToken;
    } while (pt);
    return out;
  }

  const enc = encodeURIComponent;
  return {
    connected: () => fs.existsSync(tokenPath),
    // Account of the linked token = id of the primary calendar (no extra email scope needed).
    async account() {
      const j = await call('GET', `${CA}/users/me/calendarList?minAccessRole=owner&maxResults=250`);
      return (j.items || []).find((c) => c.primary)?.id || null;
    },
    // Unlink: revoke the refresh token at Google (best effort) and delete token.json.
    async disconnect() {
      let rt = null;
      try { rt = JSON.parse(fs.readFileSync(tokenPath, 'utf8')).refresh_token; } catch { /* no token */ }
      if (rt) {
        try {
          await fetchImpl('https://oauth2.googleapis.com/revoke', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: rt }), signal: AbortSignal.timeout(10_000) });
        } catch { /* revoke is best effort */ }
      }
      fs.rmSync(tokenPath, { force: true });
      access = null; pending = null;
      return { ok: true };
    },
    async listCourses() {
      return (await all(`${CR}/courses?courseStates=ACTIVE&teacherId=me`, 'courses')).map((c) => ({ id: c.id, name: c.name, calendarId: c.calendarId }));
    },
    async listTopics(courseId) {
      return (await all(`${CR}/courses/${courseId}/topics`, 'topic')).map((t) => ({ topicId: t.topicId, name: t.name }));
    },
    async listMaterials(courseId) {
      return all(`${CR}/courses/${courseId}/courseWorkMaterials?courseWorkMaterialStates=PUBLISHED&courseWorkMaterialStates=DRAFT`, 'courseWorkMaterial');
    },
    async createMaterial(courseId, { title, description, topicId }) {
      const body = { title, description, state: 'PUBLISHED' };
      if (topicId) body.topicId = topicId;
      return call('POST', `${CR}/courses/${courseId}/courseWorkMaterials`, body);
    },
    async patchMaterial(courseId, id, { description }) {
      return call('PATCH', `${CR}/courses/${courseId}/courseWorkMaterials/${id}?updateMask=description`, { description });
    },
    async listEvents(calendarId, timeMin, timeMax) {
      const items = await all(`${CA}/calendars/${enc(calendarId)}/events?singleEvents=true&orderBy=startTime&timeZone=Asia/Tokyo&maxResults=2500&timeMin=${enc(timeMin)}&timeMax=${enc(timeMax)}`, 'items');
      return items.filter((e) => e.status !== 'cancelled');
    },
    async getEvent(calendarId, eventId) {
      return call('GET', `${CA}/calendars/${enc(calendarId)}/events/${enc(eventId)}`);
    },
    async createEvent(calendarId, body) {
      return call('POST', `${CA}/calendars/${enc(calendarId)}/events`, body);
    },
    async deleteEvent(calendarId, eventId) {
      return call('DELETE', `${CA}/calendars/${enc(calendarId)}/events/${enc(eventId)}`);
    },
    async patchEvent(calendarId, eventId, patch) {
      return call('PATCH', `${CA}/calendars/${enc(calendarId)}/events/${enc(eventId)}`, patch);
    },
    startAuth() {
      const verifier = crypto.randomBytes(32).toString('base64url');
      const state = crypto.randomBytes(12).toString('hex');
      pending = { state, verifier };
      const params = {
        client_id: client().client_id, redirect_uri: REDIRECT, response_type: 'code', scope: SCOPES,
        access_type: 'offline', prompt: 'consent', state,
        code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
      };
      // 任意: 再認証時に開く Google アカウントを固定する（例: GOOGLE_LOGIN_HINT=operator@example.com）
      if (process.env.GOOGLE_LOGIN_HINT) params.login_hint = process.env.GOOGLE_LOGIN_HINT;
      const url = 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams(params);
      return { url };
    },
    async finishAuth(pastedUrl, redirectUri = REDIRECT) {
      let q;
      try { q = new URL(String(pastedUrl).trim()).searchParams; } catch { throw new Error('URL を読み取れません'); }
      if (!pending || q.get('state') !== pending.state) throw new Error('state が一致しません。もう一度「再認証」から始めてください');
      if (q.get('error')) throw new Error('認可エラー: ' + q.get('error'));
      const t = await tokenRequest({ code: q.get('code'), code_verifier: pending.verifier, grant_type: 'authorization_code', redirect_uri: redirectUri });
      if (!t.refresh_token) throw new Error('refresh_token が返りませんでした');
      fs.writeFileSync(tokenPath, JSON.stringify({ refresh_token: t.refresh_token }), { mode: 0o600 });
      pending = null;
      access = t.access_token ? { token: t.access_token, exp: Date.now() + (t.expires_in || 3600) * 1000 } : null;
      return { ok: true };
    },
  };
}

module.exports = { createGoogle, GoogleError, ReauthError, SCOPES, REDIRECT };
