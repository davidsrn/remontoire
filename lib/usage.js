const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');
const { topLevel } = require('./git');

const KEYCHAIN_SERVICE = 'Claude Code-credentials';
const API_BILLING_VARS = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY'];
const FRESH_MS = 3 * 60000;
const STALE_MS = 15 * 60000;
const LOCK_STALE_MS = 15000;
const LOCK_WAIT_MS = 2000;
const HISTORY_MAX = 1024 * 1024;
const PACE_MS = 30 * 60000;
const PACE_MIN_MS = 10 * 60000;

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

function readState() {
  try {
    return JSON.parse(fs.readFileSync(cachePath(), 'utf8')) || {};
  } catch (e) {
    return {};
  }
}

function writeState(c) {
  try {
    fs.writeFileSync(cachePath(), JSON.stringify(c));
  } catch (e) {}
}

function rawState() {
  try {
    return fs.readFileSync(cachePath(), 'utf8');
  } catch (e) {
    return '';
  }
}

function appendHistory(d) {
  try {
    const f = path.join(path.dirname(cachePath()), 'rmt-usage-history.jsonl');
    fs.appendFileSync(f, JSON.stringify({ at: new Date().toISOString(), five_hour: d.five_hour, seven_day: d.seven_day }) + '\n');
    if (fs.statSync(f).size > HISTORY_MAX) {
      const lines = fs.readFileSync(f, 'utf8').split('\n').filter(Boolean);
      fs.writeFileSync(f, lines.slice(Math.floor(lines.length / 2)).join('\n') + '\n');
    }
  } catch (e) {}
}

function historyTail() {
  const f = path.join(path.dirname(cachePath()), 'rmt-usage-history.jsonl');
  let fd;
  try {
    fd = fs.openSync(f, 'r');
    const size = fs.fstatSync(fd).size;
    const buf = Buffer.alloc(Math.min(size, 16384));
    fs.readSync(fd, buf, 0, buf.length, size - buf.length);
    return buf.toString('utf8').split('\n').flatMap((l) => {
      try {
        return [JSON.parse(l)];
      } catch (e) {
        return [];
      }
    });
  } catch (e) {
    return [];
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

// When the 5h window fills at the pace of the last half hour, or null when it resets first or there is too little to go on.
function forecast(w, now = Date.now()) {
  const reset = w ? new Date(w.resets_at).getTime() : NaN;
  if (!(reset > now) || typeof w.utilization !== 'number') return null;
  const first = historyTail().find((e) => {
    const h = e && e.five_hour;
    return h && typeof h.utilization === 'number' && Math.abs(Date.parse(h.resets_at) - reset) < 60000 && now - Date.parse(e.at) <= PACE_MS;
  });
  if (!first) return null;
  const span = now - Date.parse(first.at);
  const used = w.utilization - first.five_hour.utilization;
  if (span < PACE_MIN_MS || used <= 0) return null;
  const full = now + (Math.max(0, 100 - w.utilization) * span) / used;
  return full < reset ? full : null;
}

function retryAfterMs(h) {
  const n = Number(h);
  if (h !== undefined && h !== '' && Number.isFinite(n) && n >= 0) return n * 1000;
  const t = Date.parse(h);
  return Number.isFinite(t) && t > Date.now() ? t - Date.now() : 300000;
}

function takeLock(f, retry = true) {
  try {
    fs.closeSync(fs.openSync(f, 'wx'));
    return 'own';
  } catch (e) {
    if (e.code !== 'EEXIST') return 'none';
  }
  try {
    if (retry && Date.now() - fs.statSync(f).mtimeMs >= LOCK_STALE_MS) {
      fs.unlinkSync(f);
      return takeLock(f, false);
    }
  } catch (e) {}
  return null;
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

function request(token) {
  const url = process.env.RMT_USAGE_URL || 'https://api.anthropic.com/api/oauth/usage';
  return new Promise((resolve, reject) => {
    const req = require(url.startsWith('http:') ? 'http' : 'https').request(
      url,
      {
        headers: { Authorization: 'Bearer ' + token, 'anthropic-beta': 'oauth-2025-04-20', 'User-Agent': 'rmt-usage' },
        timeout: 10000,
      },
      (res) => {
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
      }
    );
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end();
  });
}

function failing(c, error, ms) {
  const now = Date.now();
  const n = { ...c, blockedUntil: now + ms, failingSince: c.failingSince || now, error };
  writeState(n);
  return { c: n };
}

async function fetchOnce(token, c) {
  let r;
  try {
    r = await request(token);
  } catch (e) {
    return failing(c, e.message, 60000);
  }
  if (r.status === 200) {
    let d;
    try {
      d = pick(JSON.parse(r.body));
    } catch (e) {
      return failing(c, 'bad response', 60000);
    }
    const n = { at: Date.now(), data: d, historyAt: Date.now() };
    writeState(n);
    appendHistory(d);
    return { c: n };
  }
  if (r.status === 429) return failing(c, 'HTTP 429', retryAfterMs(r.headers['retry-after']));
  if (r.status >= 500) return failing(c, 'HTTP ' + r.status, 60000);
  return { c, error: 'HTTP ' + r.status, permanent: true };
}

function recordReading(rl) {
  try {
    if (!rl || typeof rl !== 'object') return;
    const fresh = {};
    for (const k of ['five_hour', 'seven_day']) {
      const w = rl[k];
      if (!w || typeof w.used_percentage !== 'number' || !Number.isFinite(w.used_percentage)) continue;
      const t = typeof w.resets_at === 'number' && Number.isFinite(w.resets_at) ? new Date(w.resets_at * 1000) : null;
      fresh[k] = { utilization: w.used_percentage, resets_at: t && !isNaN(t) ? t.toISOString() : null };
    }
    if (!Object.keys(fresh).length) return;
    const c = readState();
    const old = c.data || {};
    const data = { ...fresh };
    for (const k of ['five_hour', 'seven_day']) {
      if (!data[k] && old[k] && Date.parse(old[k].resets_at) > Date.now()) data[k] = old[k];
    }
    const now = Date.now();
    const n = { ...c, at: now, data };
    delete n.failingSince;
    delete n.error;
    if (!(now - c.historyAt < FRESH_MS)) {
      appendHistory(data);
      n.historyAt = now;
    }
    writeState(n);
  } catch (e) {}
}

function result(c, kind, error) {
  const usable = !!c.data && Date.now() - c.at < STALE_MS;
  return {
    data: usable ? c.data : null,
    at: c.at || null,
    failingSince: c.failingSince || null,
    blockedUntil: c.blockedUntil || null,
    error: error || c.error || null,
    kind: kind || (usable ? 'stale' : 'limited'),
  };
}

async function usageState() {
  const none = (error) => ({ data: null, at: null, failingSince: null, blockedUntil: null, error, kind: 'unavailable' });
  const fake = fakeJson();
  if (fake) {
    try {
      return { data: pick(JSON.parse(fake)), at: Date.now(), failingSince: null, blockedUntil: null, error: null, kind: 'ok' };
    } catch (e) {
      return none(e.message);
    }
  }
  const api = apiBilling(process.cwd());
  if (api) return none('API billing (' + api + ')');
  const token = readToken();
  if (!token) return none('no claude.ai login token');
  let c = readState();
  if (c.data && Date.now() - c.at < FRESH_MS && !c.failingSince) return result(c, 'ok');
  if (c.blockedUntil > Date.now()) return result(c);
  const lock = cachePath() + '.lock';
  const got = takeLock(lock);
  if (got) {
    let r;
    try {
      r = await fetchOnce(token, c);
    } finally {
      if (got === 'own') {
        try {
          fs.unlinkSync(lock);
        } catch (e) {}
      }
    }
    if (r.permanent) {
      const usable = !!r.c.data && Date.now() - r.c.at < STALE_MS;
      return result(r.c, usable ? 'ok' : 'unavailable', r.error);
    }
    return result(r.c, r.c.failingSince ? undefined : 'ok');
  }
  const before = rawState();
  const end = Date.now() + LOCK_WAIT_MS;
  while (Date.now() < end && rawState() === before) await new Promise((res) => setTimeout(res, 100));
  c = readState();
  if (c.failingSince) return result(c);
  if (c.data && Date.now() - c.at < STALE_MS) return result(c, 'ok');
  return result(c, 'limited', 'usage fetch in progress');
}

async function readUsage() {
  try {
    return (await usageState()).data;
  } catch (e) {
    return null;
  }
}

function hhmm(t) {
  return new Date(t).toLocaleString('sv').slice(11, 16);
}

function fmt(w) {
  if (!w || w.utilization == null) return 'n/a';
  const t = w.resets_at ? new Date(w.resets_at) : null;
  return Math.round(w.utilization) + '%' + (t && !isNaN(t) ? ' (resets ' + t.toLocaleString('sv').slice(5, 16) + ')' : '');
}

function fiveHourLine(d) {
  const full = forecast(d.five_hour);
  return '5h: ' + fmt(d.five_hour) + (full ? ', full about ' + hhmm(full) + ' at this pace' : '');
}

async function main(argv) {
  const s = await usageState();
  const d = s.data;
  if (!d) {
    let m = s.error || 'usage unavailable';
    if (s.kind === 'limited' && s.blockedUntil > Date.now()) {
      if (m === 'HTTP 429') m += ': rate-limited until ' + hhmm(s.blockedUntil);
      else m += (/^HTTP /.test(m) ? ': failing' : '') + ', retry after ' + hhmm(s.blockedUntil);
    }
    console.log(/^(HTTP |no claude|API billing)/.test(m) ? m : 'error: ' + m);
    const c = s.kind === 'limited' ? readState() : {};
    if (c.data) console.log('last reading ' + Math.round((Date.now() - c.at) / 60000) + ' min old: 5h: ' + fmt(c.data.five_hour) + ', 7d: ' + fmt(c.data.seven_day));
    return 1;
  }
  if (argv.includes('--json')) {
    console.log(JSON.stringify(d));
    return 0;
  }
  console.log(fiveHourLine(d));
  console.log('7d: ' + fmt(d.seven_day));
  return 0;
}

module.exports = { recordReading, readUsage, usageState, apiBilling, forecast, fiveHourLine, hhmm, main };
