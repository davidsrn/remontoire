const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { tmpRepo, runRmt } = require('./helpers');

function use(five, seven, secs = 3600) {
  const soon = (s) => new Date(Date.now() + s * 1000).toISOString();
  return JSON.stringify({
    five_hour: { utilization: five, resets_at: soon(secs) },
    seven_day: { utilization: seven, resets_at: soon(3600) },
  });
}

function gate(json, env = {}, cwd) {
  const r = runRmt(['autopilot', 'gate'], { cwd, env: { RMT_USAGE_JSON: json, ...env } });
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
