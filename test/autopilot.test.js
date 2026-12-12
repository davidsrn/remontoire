const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { tmpRoot, tmpRepo, runRmt } = require('./helpers');

// This machine may set API billing vars and a real session id: make every gate env explicit.
const HOME = tmpRoot();
const BLANK = {
  ANTHROPIC_API_KEY: '',
  ANTHROPIC_AUTH_TOKEN: '',
  CLAUDE_CODE_USE_BEDROCK: '',
  CLAUDE_CODE_USE_VERTEX: '',
  CLAUDE_CODE_USE_FOUNDRY: '',
  CLAUDE_CONFIG_DIR: '',
  RMT_SESSION_ID: '',
  CLAUDE_CODE_SESSION_ID: '',
  ANTIGRAVITY_CONVERSATION_ID: '',
  HOME,
  USERPROFILE: HOME,
};

function use(five, seven, secs = 3600) {
  const soon = (s) => new Date(Date.now() + s * 1000).toISOString();
  return JSON.stringify({
    five_hour: { utilization: five, resets_at: soon(secs) },
    seven_day: { utilization: seven, resets_at: soon(3600) },
  });
}

function gate(json, env = {}, cwd) {
  const r = runRmt(['autopilot', 'gate'], { cwd, env: { ...BLANK, RMT_USAGE_JSON: json, ...env } });
  assert.strictEqual(r.code, 0);
  return r.stdout.trim();
}

test('autopilot gate: weekly stop', () => {
  assert.strictEqual(gate(use(85, 95)), 'stop');
});

test('autopilot gate: proceed', () => {
  assert.strictEqual(gate(use(50, 10)), '0');
});

test('autopilot gate: sleep seconds', () => {
  assert.ok(Number(gate(use(85, 10, 60))) > 0);
});

test('autopilot gate: legacy AUTOPILOT_USAGE_JSON', () => {
  assert.strictEqual(gate('', { AUTOPILOT_USAGE_JSON: use(85, 95) }), 'stop');
});

test('autopilot gate: unreadable usage stops', () => {
  assert.strictEqual(gate('not json', { RMT_NO_KEYCHAIN: '1', HOME: tmpRepo(), USERPROFILE: tmpRepo() }), 'stop');
});

test('config pause5h 70 pauses at 72%', () => {
  const repo = tmpRepo();
  fs.mkdirSync(path.join(repo, '.claude'));
  fs.writeFileSync(path.join(repo, '.claude', 'remontoire.json'), JSON.stringify({ autopilot: { pause5h: 70 } }));
  assert.ok(Number(gate(use(72, 10, 60), {}, repo)) > 0);
  assert.strictEqual(gate(use(72, 10, 60), {}, tmpRepo()), '0');
});

test('env overrides config', () => {
  const repo = tmpRepo();
  fs.mkdirSync(path.join(repo, '.claude'));
  fs.writeFileSync(path.join(repo, '.claude', 'remontoire.json'), JSON.stringify({ autopilot: { pause5h: 70 } }));
  assert.strictEqual(gate(use(72, 10, 60), { AUTOPILOT_5H: '90' }, repo), '0');
});

test('gate stops on a spent session budget', () => {
  const repo = tmpRepo();
  fs.writeFileSync(path.join(repo, '.remontoire.json'), JSON.stringify({ usage: { sessionPct: 10 } }));
  const dir = path.join(tmpRoot(), 'ap');
  fs.mkdirSync(dir, { recursive: true });
  const r = '2030-01-01T00:00:00Z';
  fs.writeFileSync(path.join(dir, 'g-1.budget.json'), JSON.stringify({ start: 30, last: 30, resetsAt: r, carried: 0 }));
  const u = JSON.stringify({ five_hour: { utilization: 41, resets_at: r }, seven_day: { utilization: 10, resets_at: r } });
  assert.strictEqual(gate(u, { AUTOPILOT_DIR: dir, RMT_SESSION_ID: 'g-1' }, repo), 'stop');
  // No session id: the budget is not checked, existing behavior.
  assert.strictEqual(gate(u, { AUTOPILOT_DIR: dir }, repo), '0');
  // Budget not yet spent: proceed.
  fs.writeFileSync(path.join(dir, 'g-2.budget.json'), JSON.stringify({ start: 35, last: 35, resetsAt: r, carried: 0 }));
  assert.strictEqual(gate(u, { AUTOPILOT_DIR: dir, RMT_SESSION_ID: 'g-2' }, repo), '0');
});

test('gate stops on a done goal, open or corrupt goal proceeds', () => {
  const dir = path.join(tmpRoot(), 'ap');
  fs.mkdirSync(dir, { recursive: true });
  const u = use(10, 10);
  const goal = (sid, doneAt) => fs.writeFileSync(path.join(dir, sid + '.goal.json'), JSON.stringify({ text: 'x', task: null, check: null, setAt: 't', doneAt }));
  goal('d-1', '2030-01-01T00:00:00Z');
  goal('d-2', null);
  fs.writeFileSync(path.join(dir, 'd-3.goal.json'), '{not json');
  assert.strictEqual(gate(u, { AUTOPILOT_DIR: dir, RMT_SESSION_ID: 'd-1' }), 'stop');
  assert.strictEqual(gate(u, { AUTOPILOT_DIR: dir, RMT_SESSION_ID: 'd-2' }), '0');
  assert.strictEqual(gate(u, { AUTOPILOT_DIR: dir, RMT_SESSION_ID: 'd-3' }), '0');
  // No session id: the goal is not checked.
  assert.strictEqual(gate(u, { AUTOPILOT_DIR: dir }), '0');
});

test('on, status and off use the session flag', () => {
  const dir = path.join(tmpRepo(), 'flags');
  const env = { AUTOPILOT_DIR: dir, CLAUDE_CODE_SESSION_ID: 's-1', RMT_USAGE_JSON: use(10, 10) };
  assert.match(runRmt(['autopilot', 'on'], { env }).stdout, /^autopilot on \(pause at 5h >= 80%, no resume at 7d >= 90%\)/);
  assert.ok(fs.existsSync(path.join(dir, 's-1')));
  assert.match(runRmt(['autopilot', 'status'], { env }).stdout, /^autopilot on/);
  assert.match(runRmt(['autopilot', 'off'], { env }).stdout, /^autopilot off/);
  assert.ok(!fs.existsSync(path.join(dir, 's-1')));
});

test('on without session id fails', () => {
  const r = runRmt(['autopilot', 'on'], { env: { RMT_SESSION_ID: '', CLAUDE_CODE_SESSION_ID: '', ANTIGRAVITY_CONVERSATION_ID: '' } });
  assert.strictEqual(r.code, 1);
  assert.strictEqual(r.stdout.trim(), 'no CLAUDE_CODE_SESSION_ID');
});

test('on accepts ANTIGRAVITY_CONVERSATION_ID and RMT_SESSION_ID', () => {
  const dir = path.join(tmpRepo(), 'flags');
  const r = runRmt(['autopilot', 'on'], { env: { AUTOPILOT_DIR: dir, CLAUDE_CODE_SESSION_ID: '', ANTIGRAVITY_CONVERSATION_ID: 'ag-1', RMT_USAGE_JSON: use(10, 10) } });
  assert.strictEqual(r.code, 0);
  assert.ok(fs.existsSync(path.join(dir, 'ag-1')));
  const r2 = runRmt(['autopilot', 'on'], { env: { AUTOPILOT_DIR: dir, CLAUDE_CODE_SESSION_ID: '', ANTIGRAVITY_CONVERSATION_ID: '', RMT_SESSION_ID: 'rmt-1', RMT_USAGE_JSON: use(10, 10) } });
  assert.strictEqual(r2.code, 0);
  assert.ok(fs.existsSync(path.join(dir, 'rmt-1')));
});

test('on refuses when usage is unavailable', () => {
  const dir = path.join(tmpRepo(), 'flags');
  const home = tmpRepo();
  const r = runRmt(['autopilot', 'on'], { env: { AUTOPILOT_DIR: dir, CLAUDE_CODE_SESSION_ID: 's-2', RMT_USAGE_JSON: '', AUTOPILOT_USAGE_JSON: '', RMT_NO_KEYCHAIN: '1', HOME: home, USERPROFILE: home } });
  assert.strictEqual(r.code, 1);
  assert.match(r.stdout, /usage unavailable/);
  assert.ok(!fs.existsSync(path.join(dir, 's-2')));
});

function lockedHome(blockedMs) {
  const home = tmpRoot();
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(home, '.claude', '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 't' } }));
  const cache = path.join(home, 'cache.json');
  const data = { five_hour: { utilization: 42, resets_at: null }, seven_day: { utilization: 7, resets_at: null } };
  const now = Date.now();
  fs.writeFileSync(cache, JSON.stringify({ at: now - 20 * 60000, data, failingSince: now - 60000, blockedUntil: now + blockedMs, error: 'HTTP 429' }));
  return { HOME: home, USERPROFILE: home, RMT_NO_KEYCHAIN: '1', AUTOPILOT_USAGE_JSON: '', RMT_USAGE_URL: 'http://127.0.0.1:9/', RMT_USAGE_CACHE: cache };
}

test('on enables autopilot during a lockout', () => {
  const dir = path.join(tmpRepo(), 'flags');
  const r = runRmt(['autopilot', 'on'], { env: { AUTOPILOT_DIR: dir, CLAUDE_CODE_SESSION_ID: 's-3', RMT_USAGE_JSON: '', ...lockedHome(120000) } });
  assert.strictEqual(r.code, 0, r.stdout);
  assert.ok(fs.existsSync(path.join(dir, 's-3')));
  assert.match(r.stdout, /^autopilot on /m);
  assert.match(r.stdout, /^usage endpoint failing \(HTTP 429\): autopilot paces itself once it answers$/m);
});

test('on refusal names the real reason', () => {
  const dir = path.join(tmpRepo(), 'flags');
  const r = runRmt(['autopilot', 'on'], { env: { AUTOPILOT_DIR: dir, CLAUDE_CODE_SESSION_ID: 's-4', RMT_USAGE_JSON: '', AUTOPILOT_USAGE_JSON: '', ANTHROPIC_API_KEY: 'sk-test' } });
  assert.strictEqual(r.code, 1);
  assert.match(r.stdout, /usage unavailable \(API billing \(ANTHROPIC_API_KEY\)\).*not enabled/);
});

test('gate prints the seconds until blockedUntil while limited', () => {
  const n = Number(gate('', lockedHome(120000)));
  assert.ok(n >= 110 && n <= 120, String(n));
});

test('gate stops on API billing even with a lockout cached', () => {
  assert.strictEqual(gate('', { ...lockedHome(120000), ANTHROPIC_API_KEY: 'sk-test' }), 'stop');
});

test('status shows the pause and the wake log', () => {
  const dir = path.join(tmpRepo(), 'flags');
  const env = { AUTOPILOT_DIR: dir, CLAUDE_CODE_SESSION_ID: 's-2', RMT_USAGE_JSON: use(10, 10) };
  runRmt(['autopilot', 'on'], { env });
  let out = runRmt(['autopilot', 'status'], { env }).stdout;
  assert.match(out, /^pause: none$/m);
  assert.match(out, /^next wake: none$/m);
  assert.match(out, /^last wake: none$/m);
  const until = new Date(Date.now() + 3600000).toISOString();
  fs.writeFileSync(path.join(dir, 's-2.pause'), JSON.stringify({ kind: '5h', until, at: new Date().toISOString(), pct: 97 }));
  fs.writeFileSync(path.join(dir, 's-2.wake'), JSON.stringify({ scheduledAt: new Date().toISOString(), fireAt: until }));
  out = runRmt(['autopilot', 'status'], { env }).stdout;
  assert.match(out, /^pause: 5h until \d\d:\d\d/m);
  assert.match(out, /^next wake: \d\d:\d\d/m);
  fs.writeFileSync(path.join(dir, 's-2.wake'), JSON.stringify({ scheduledAt: new Date().toISOString(), fireAt: until, firedAt: new Date().toISOString() }));
  out = runRmt(['autopilot', 'status'], { env }).stdout;
  assert.match(out, /^next wake: none$/m);
  assert.match(out, /^last wake: \d\d:\d\d/m);
  runRmt(['autopilot', 'off'], { env });
  assert.ok(!fs.existsSync(path.join(dir, 's-2.pause')));
});
