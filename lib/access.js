// Cloudflare Access JWT verification (RS256 via team JWKS). Blocks requests that bypass Cloudflare
// (e.g. hitting the origin server directly). No deps.
const crypto = require('crypto');

function createAccessVerifier({ teamDomain, aud, fetchImpl = fetch, now = Date.now, ttlMs = 3600_000 }) {
  const issuer = `https://${teamDomain}`;
  let jwks = null; // {at, keys: Map<kid, KeyObject>}

  async function loadKeys(force) {
    if (!force && jwks && now() - jwks.at < ttlMs) return jwks.keys;
    const r = await fetchImpl(`${issuer}/cdn-cgi/access/certs`, { signal: AbortSignal.timeout(10_000) });
    if (!r.ok) throw new Error('Access certs fetch failed');
    const j = await r.json();
    const keys = new Map((j.keys || []).filter((k) => k.kty === 'RSA').map((k) => [k.kid, crypto.createPublicKey({ key: k, format: 'jwk' })]));
    jwks = { at: now(), keys };
    return keys;
  }

  async function verify(token) {
    if (!token || typeof token !== 'string') throw new Error('no token');
    const parts = token.split('.');
    if (parts.length !== 3) throw new Error('malformed token');
    let head, payload;
    try { head = JSON.parse(Buffer.from(parts[0], 'base64url')); payload = JSON.parse(Buffer.from(parts[1], 'base64url')); }
    catch { throw new Error('malformed token'); }
    if (head.alg !== 'RS256') throw new Error('bad alg');
    let keys = await loadKeys(false);
    if (!keys.has(head.kid)) keys = await loadKeys(true); // key rotation
    const key = keys.get(head.kid);
    if (!key) throw new Error('unknown kid');
    const ok = crypto.verify('RSA-SHA256', Buffer.from(`${parts[0]}.${parts[1]}`), key, Buffer.from(parts[2], 'base64url'));
    if (!ok) throw new Error('bad signature');
    const auds = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
    if (!auds.includes(aud)) throw new Error('bad aud');
    if (payload.iss !== issuer) throw new Error('bad iss');
    if (typeof payload.exp !== 'number' || payload.exp * 1000 <= now()) throw new Error('token exp');
    return payload;
  }

  return { verify };
}

function tokenFromRequest(req) {
  const h = req.headers['cf-access-jwt-assertion'];
  if (h) return String(h);
  const m = String(req.headers.cookie || '').match(/(?:^|;\s*)CF_Authorization=([^;]+)/);
  return m ? m[1] : null;
}

module.exports = { createAccessVerifier, tokenFromRequest };
