const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { createAccessVerifier } = require('../lib/access');

const TEAM = 'team.cloudflareaccess.com', AUD = 'aud123';
const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256' };
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
function sign(payload, { kid = 'k1', key = privateKey } = {}) {
  const head = b64({ alg: 'RS256', kid, typ: 'JWT' }) + '.' + b64(payload);
  return head + '.' + crypto.sign('RSA-SHA256', Buffer.from(head), key).toString('base64url');
}
const now = () => 1_800_000_000_000;
const good = { aud: [AUD], iss: `https://${TEAM}`, exp: 1_800_000_600, email: 't@example.com' };
let fetches = 0;
const fetchImpl = async (url) => { fetches++; assert.equal(url, `https://${TEAM}/cdn-cgi/access/certs`); return { ok: true, json: async () => ({ keys: [jwk] }) }; };
const mk = () => createAccessVerifier({ teamDomain: TEAM, aud: AUD, fetchImpl, now });

test('valid token passes and returns email', async () => {
  assert.equal((await mk().verify(sign(good))).email, 't@example.com');
});
test('missing token rejected', async () => {
  await assert.rejects(mk().verify(undefined), /token/);
});
test('wrong audience rejected', async () => {
  await assert.rejects(mk().verify(sign({ ...good, aud: ['other'] })), /aud/);
});
test('wrong issuer rejected', async () => {
  await assert.rejects(mk().verify(sign({ ...good, iss: 'https://evil.cloudflareaccess.com' })), /iss/);
});
test('expired token rejected', async () => {
  await assert.rejects(mk().verify(sign({ ...good, exp: 1_799_999_000 })), /exp/);
});
test('signature by another key rejected', async () => {
  const other = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
  await assert.rejects(mk().verify(sign(good, { key: other })), /signature/);
});
test('alg none / tampered payload rejected', async () => {
  const t = sign(good).split('.');
  await assert.rejects(mk().verify(`${b64({ alg: 'none', kid: 'k1' })}.${t[1]}.`), /alg|signature/);
  await assert.rejects(mk().verify(`${t[0]}.${b64({ ...good, email: 'x' })}.${t[2]}`), /signature/);
});
test('JWKS cached between calls', async () => {
  fetches = 0; const v = mk();
  await v.verify(sign(good)); await v.verify(sign(good));
  assert.equal(fetches, 1);
});
