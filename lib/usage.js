const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const https = require('https');
const { execFileSync } = require('child_process');
const { topLevel } = require('./git');

const KEYCHAIN_SERVICE = 'Claude Code-credentials';
const API_BILLING_VARS = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY'];
const FRESH_MS = 60000;
const STALE_MS = 15 * 60000;

function hasApiKeyHelper(file) {
  try {
    const v = JSON.parse(fs.readFileSync(file, 'utf8')).apiKeyHelper;
    return typeof v === 'string' && v !== '';
  } catch (e) {
    return false;
  }
}

function apiBilling(cwd = process.cwd()) {
  const envVar = API_BILLING_VARS.find((k) => process.env[k]);
  if (envVar) return envVar;
  let repo = cwd;
  try {
    repo = topLevel(cwd);
  } catch (e) {}
  const userDir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
  const files = [path.join(userDir, 'settings.json'), path.join(repo, '.claude', 'settings.json'), path.join(repo, '.claude', 'settings.local.json')];
  return files.some(hasApiKeyHelper) ? 'apiKeyHelper' : null;
}

function cachePath() {
  return process.env.RMT_USAGE_CACHE || path.join(os.tmpdir(), 'rmt-usage-cache.json');
}

function readCache(maxAge) {
  try {
    const c = JSON.parse(fs.readFileSync(cachePath(), 'utf8'));
    return Date.now() - c.at < maxAge ? c.data : null;
  } catch (e) {
    return null;
  }
}

function writeCache(data) {
  try {
    fs.writeFileSync(cachePath(), JSON.stringify({ at: Date.now(), data }));
  } catch (e) {}
}

function readToken() {
  let raw = null;
  try {
    raw = fs.readFileSync(path.join(os.homedir(), '.claude', '.credentials.json'), 'utf8');
  } catch (e) {
    if (process.platform === 'darwin' && !process.env.RMT_NO_KEYCHAIN) {
      try {
        raw = execFileSync('security', ['find-generic-password', '-s', KEYCHAIN_SERVICE, '-w'], {
          encoding: 'utf8',
          timeout: 5000,
          stdio: ['ignore', 'pipe', 'ignore'],
        });
      } catch (e2) {
        raw = null;
      }
    }
  }
  if (!raw) return null;
  try {
    const creds = JSON.parse(raw);
    return (creds.claudeAiOauth && creds.claudeAiOauth.accessToken) || null;
  } catch (e) {
    return null;
  }
}

function fakeJson() {
  return process.env.RMT_USAGE_JSON || process.env.AUTOPILOT_USAGE_JSON || '';
}

function pick(d) {
  return { five_hour: d.five_hour, seven_day: d.seven_day };
}

function fetchUsage() {
  const fake = fakeJson();
  if (fake) return Promise.resolve(pick(JSON.parse(fake)));
  const api = apiBilling(process.cwd());
  if (api) return Promise.reject(new Error('API billing (' + api + ')'));
  const token = readToken();
  if (!token) return Promise.reject(new Error('no claude.ai login token'));
  const cached = readCache(FRESH_MS);
  if (cached) return Promise.resolve(cached);
  const url = process.env.RMT_USAGE_URL || 'https://api.anthropic.com/api/oauth/usage';
  return new Promise((resolve, reject) => {
    const req = (url.startsWith('http:') ? http : https).request(
      url,
      {
        headers: { Authorization: 'Bearer ' + token, 'anthropic-beta': 'oauth-2025-04-20', 'User-Agent': 'rmt-usage' },
        timeout: 10000,
      },
      (res) => {
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () => {
          if (res.statusCode !== 200) return reject(new Error('HTTP ' + res.statusCode));
          try {
            const d = pick(JSON.parse(body));
            writeCache(d);
            resolve(d);
          } catch (e) {
            reject(e);
          }
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end();
  }).catch((e) => {
    const stale = readCache(STALE_MS);
    if (stale) return stale;
    throw e;
  });
}

async function readUsage() {
  try {
    return await fetchUsage();
  } catch (e) {
    return null;
  }
}

function fmt(w) {
  if (!w || w.utilization == null) return 'n/a';
  const t = w.resets_at ? new Date(w.resets_at) : null;
  return Math.round(w.utilization) + '%' + (t && !isNaN(t) ? ' (resets ' + t.toLocaleString('sv').slice(5, 16) + ')' : '');
}

async function main(argv) {
  let d;
  try {
    d = await fetchUsage();
  } catch (e) {
    const m = e.message;
    console.log(/^(HTTP |no claude|API billing)/.test(m) ? m : 'error: ' + m);
    return 1;
  }
  if (argv.includes('--json')) {
    console.log(JSON.stringify(d));
    return 0;
  }
  console.log('5h: ' + fmt(d.five_hour));
  console.log('7d: ' + fmt(d.seven_day));
  return 0;
}

module.exports = { readUsage, apiBilling, main };
