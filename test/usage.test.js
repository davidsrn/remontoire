const test = require('node:test');
const assert = require('node:assert');
const { tmpRoot, runRmt } = require('./helpers');

const FAKE = JSON.stringify({
  five_hour: { utilization: 42.4, resets_at: '2030-01-02T03:04:05Z' },
  seven_day: { utilization: 7, resets_at: null },
});

test('fake JSON prints 5h and 7d lines', () => {
  const r = runRmt(['usage'], { env: { RMT_USAGE_JSON: FAKE } });
  assert.strictEqual(r.code, 0);
  const lines = r.stdout.trim().split('\n');
  assert.strictEqual(lines.length, 2);
  assert.match(lines[0], /^5h: 42% \(resets \d\d-\d\d \d\d:\d\d\)$/);
  assert.strictEqual(lines[1], '7d: 7%');
});

test('legacy AUTOPILOT_USAGE_JSON is honoured', () => {
  const r = runRmt(['usage'], { env: { RMT_USAGE_JSON: '', AUTOPILOT_USAGE_JSON: FAKE } });
  assert.strictEqual(r.code, 0);
  assert.match(r.stdout, /^5h: 42%/);
});

test('--json passes through', () => {
  const r = runRmt(['usage', '--json'], { env: { RMT_USAGE_JSON: FAKE } });
  assert.strictEqual(r.code, 0);
  assert.deepStrictEqual(JSON.parse(r.stdout), JSON.parse(FAKE));
});

test('missing credentials returns 1 and prints one line', () => {
  const home = tmpRoot();
  const r = runRmt(['usage'], {
    env: { HOME: home, USERPROFILE: home, RMT_USAGE_JSON: '', AUTOPILOT_USAGE_JSON: '', RMT_NO_KEYCHAIN: '1' },
  });
  assert.strictEqual(r.code, 1);
  assert.strictEqual(r.stdout.trim().split('\n').length, 1);
  assert.notStrictEqual(r.stdout.trim(), '');
});

const fs = require('fs');
const path = require('path');
const { tmpRepo } = require('./helpers');

const BLANK = {
  ANTHROPIC_API_KEY: '',
  ANTHROPIC_AUTH_TOKEN: '',
  CLAUDE_CODE_USE_BEDROCK: '',
  CLAUDE_CODE_USE_VERTEX: '',
  CLAUDE_CODE_USE_FOUNDRY: '',
  CLAUDE_CONFIG_DIR: '',
  RMT_USAGE_JSON: '',
  AUTOPILOT_USAGE_JSON: '',
  RMT_NO_KEYCHAIN: '1',
};

function writeSettings(dir, name, obj) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), typeof obj === 'string' ? obj : JSON.stringify(obj));
}

function billingEnv(home, extra = {}) {
  return { ...BLANK, HOME: home, USERPROFILE: home, ...extra };
}

function apiBillingIn(cwd, env) {
  const saved = {};
  for (const k of Object.keys(env)) {
    saved[k] = process.env[k];
    process.env[k] = env[k];
  }
  try {
    return require('../lib/usage').apiBilling(cwd);
  } finally {
    for (const k of Object.keys(saved)) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
}

test('apiKeyHelper in user settings counts as API billing', () => {
  const home = tmpRoot();
  const repo = tmpRepo();
  writeSettings(path.join(home, '.claude'), 'settings.json', { apiKeyHelper: 'echo k' });
  assert.strictEqual(apiBillingIn(repo, billingEnv(home)), 'apiKeyHelper');
});

test('apiKeyHelper honours CLAUDE_CONFIG_DIR', () => {
  const home = tmpRoot();
  const cfg = tmpRoot();
  const repo = tmpRepo();
  writeSettings(cfg, 'settings.json', { apiKeyHelper: 'echo k' });
  assert.strictEqual(apiBillingIn(repo, billingEnv(home, { CLAUDE_CONFIG_DIR: cfg })), 'apiKeyHelper');
});

test('apiKeyHelper in project settings counts as API billing', () => {
  const repo = tmpRepo();
  writeSettings(path.join(repo, '.claude'), 'settings.json', { apiKeyHelper: 'echo k' });
  assert.strictEqual(apiBillingIn(repo, billingEnv(tmpRoot())), 'apiKeyHelper');
});

test('apiKeyHelper in local settings counts as API billing', () => {
  const repo = tmpRepo();
  writeSettings(path.join(repo, '.claude'), 'settings.local.json', { apiKeyHelper: 'echo k' });
  assert.strictEqual(apiBillingIn(repo, billingEnv(tmpRoot())), 'apiKeyHelper');
});

test('env var wins over apiKeyHelper', () => {
  const repo = tmpRepo();
  writeSettings(path.join(repo, '.claude'), 'settings.json', { apiKeyHelper: 'echo k' });
  assert.strictEqual(apiBillingIn(repo, billingEnv(tmpRoot(), { ANTHROPIC_API_KEY: 'x' })), 'ANTHROPIC_API_KEY');
});

test('empty apiKeyHelper is not API billing', () => {
  const repo = tmpRepo();
  writeSettings(path.join(repo, '.claude'), 'settings.json', { apiKeyHelper: '' });
  assert.strictEqual(apiBillingIn(repo, billingEnv(tmpRoot())), null);
});

test('malformed settings file does not throw', () => {
  const repo = tmpRepo();
  writeSettings(path.join(repo, '.claude'), 'settings.json', '{not json');
  assert.strictEqual(apiBillingIn(repo, billingEnv(tmpRoot())), null);
});

test('apiBilling falls back to cwd outside a git repo', () => {
  const dir = tmpRoot();
  writeSettings(path.join(dir, '.claude'), 'settings.json', { apiKeyHelper: 'echo k' });
  assert.strictEqual(apiBillingIn(dir, billingEnv(tmpRoot())), 'apiKeyHelper');
});

test('rmt usage with apiKeyHelper reports API billing', () => {
  const home = tmpRoot();
  writeSettings(path.join(home, '.claude'), 'settings.json', { apiKeyHelper: 'echo k' });
  const r = runRmt(['usage'], { cwd: tmpRepo(), env: billingEnv(home) });
  assert.strictEqual(r.code, 1);
  assert.strictEqual(r.stdout.trim(), 'API billing (apiKeyHelper)');
});

function lockedEnv(ageMin, extra = {}) {
  const home = tmpRoot();
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(home, '.claude', '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 't' } }));
  const cache = path.join(home, 'cache.json');
  const data = { five_hour: { utilization: 42, resets_at: null }, seven_day: { utilization: 7, resets_at: null } };
  const now = Date.now();
  fs.writeFileSync(cache, JSON.stringify({ at: now - ageMin * 60000, data, failingSince: now - 60000, blockedUntil: now + 120000, error: 'HTTP 429', ...extra }));
  return { ...BLANK, HOME: home, USERPROFILE: home, RMT_USAGE_URL: 'http://127.0.0.1:9/', RMT_USAGE_CACHE: cache };
}

test('usage while limited prints the lockout and the last reading', () => {
  const r = runRmt(['usage'], { cwd: tmpRepo(), env: lockedEnv(20) });
  assert.strictEqual(r.code, 1);
  const lines = r.stdout.trim().split('\n');
  assert.match(lines[0], /^HTTP 429: rate-limited until \d\d:\d\d$/);
  assert.match(lines[1], /^last reading 20 min old: 5h: 42%/);
});

test('usage while stale prints the cached reading', () => {
  const r = runRmt(['usage'], { cwd: tmpRepo(), env: lockedEnv(5) });
  assert.strictEqual(r.code, 0);
  const lines = r.stdout.trim().split('\n');
  assert.strictEqual(lines.length, 2);
  assert.match(lines[0], /^5h: 42%/);
  assert.strictEqual(lines[1], '7d: 7%');
});
