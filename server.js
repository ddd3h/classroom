// 指導報告 Web ツール — entry point.
const fs = require('fs');
const path = require('path');
const http = require('http');

// minimal .env loader (KEY=VALUE, optional quotes)
const envPath = path.join(__dirname, '.env');
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
}

const { createGoogle } = require('./lib/google');
const { openDb } = require('./lib/db');
const llm = require('./lib/llm');
const { createApp } = require('./lib/app');
const { createAccessVerifier } = require('./lib/access');

// Cloudflare Access: set both to enforce (production). Unset → no check (local dev).
const access = process.env.CF_ACCESS_TEAM_DOMAIN && process.env.CF_ACCESS_AUD
  ? createAccessVerifier({ teamDomain: process.env.CF_ACCESS_TEAM_DOMAIN, aud: process.env.CF_ACCESS_AUD })
  : null;
if (!access) console.warn('WARNING: Cloudflare Access verification disabled (CF_ACCESS_TEAM_DOMAIN / CF_ACCESS_AUD not set)');

const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data'));
fs.mkdirSync(DATA_DIR, { recursive: true });
const secretPath = process.env.CLIENT_SECRET_PATH || path.join(__dirname, 'client_secret.json');
const tokenPath = process.env.TOKEN_PATH || path.join(__dirname, 'token.json');

const app = createApp({
  google: createGoogle({ secretPath, tokenPath }),
  db: openDb(path.join(DATA_DIR, 'app.db')),
  llm,
  publicDir: path.join(__dirname, 'public'),
  access,
});

const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || '127.0.0.1';
http.createServer(app).listen(PORT, HOST, () => console.log(`REPORT_TOOL_READY http://${HOST}:${PORT}`));
