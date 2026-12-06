const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createGoogle, ReauthError } = require('../lib/google');

function setup(handler) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'g-'));
  fs.writeFileSync(path.join(dir, 's.json'), JSON.stringify({ installed: { client_id: 'cid', client_secret: 'cs' } }));
  fs.writeFileSync(path.join(dir, 't.json'), JSON.stringify({ refresh_token: 'rt' }));
  const calls = [];
  const fetchImpl = async (url, opts = {}) => {
    calls.push(String(url));
    const [status, body] = handler(String(url), opts);
    return { ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) };
  };
  const g = createGoogle({ secretPath: path.join(dir, 's.json'), tokenPath: path.join(dir, 't.json'), fetchImpl });
  return { g, calls, dir };
}
const tokenOk = (u) => u.includes('oauth2.googleapis.com/token') ? [200, { access_token: 'at', expires_in: 3600 }] : null;

test('invalid_grant from token endpoint raises ReauthError', async () => {
  const { g } = setup((u) => u.includes('/token') ? [400, { error: 'invalid_grant' }] : [200, {}]);
  await assert.rejects(g.listCourses(), ReauthError);
});

test('API 401 raises ReauthError', async () => {
  const { g } = setup((u) => tokenOk(u) || [401, { error: { code: 401 } }]);
  await assert.rejects(g.listCourses(), ReauthError);
});

test('listMaterials follows nextPageToken', async () => {
  const { g } = setup((u) => tokenOk(u) || (u.includes('pageToken=p2')
    ? [200, { courseWorkMaterial: [{ id: '2' }] }]
    : [200, { courseWorkMaterial: [{ id: '1' }], nextPageToken: 'p2' }]));
  const ms = await g.listMaterials('c1');
  assert.deepEqual(ms.map((m) => m.id), ['1', '2']);
});

test('access token is cached across calls', async () => {
  const { g, calls } = setup((u) => tokenOk(u) || [200, { courses: [] }]);
  await g.listCourses(); await g.listCourses();
  assert.equal(calls.filter((u) => u.includes('oauth2.googleapis.com/token')).length, 1);
});

test('finishAuth rejects state mismatch and leaves token file', async () => {
  const { g, dir } = setup((u) => tokenOk(u) || [200, {}]);
  const { url } = g.startAuth();
  assert.match(url, /code_challenge=/);
  await assert.rejects(g.finishAuth('http://127.0.0.1:53682/?code=x&state=WRONG'), /state/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 't.json'))).refresh_token, 'rt');
});

test('finishAuth with valid state writes new refresh token', async () => {
  const { g, dir } = setup((u) => u.includes('/token') ? [200, { access_token: 'at2', refresh_token: 'rt2', expires_in: 3600 }] : [200, {}]);
  const { url } = g.startAuth();
  const state = new URL(url).searchParams.get('state');
  await g.finishAuth(`http://127.0.0.1:53682/?code=abc&state=${state}`);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 't.json'))).refresh_token, 'rt2');
});

test('disconnect revokes refresh token and deletes token.json; account reads primary calendar', async () => {
  const { g, calls, dir } = setup((u) => tokenOk(u) || (u.includes('calendarList') ? [200, { items: [{ id: 'x@group', primary: false }, { id: 'me@example.com', primary: true }] }] : [200, {}]));
  assert.equal(g.connected(), true);
  assert.equal(await g.account(), 'me@example.com');
  await g.disconnect();
  assert.ok(calls.some((u) => u.includes('oauth2.googleapis.com/revoke')));
  assert.equal(fs.existsSync(path.join(dir, 't.json')), false);
  assert.equal(g.connected(), false);
  await assert.rejects(g.listCourses(), ReauthError);
});
