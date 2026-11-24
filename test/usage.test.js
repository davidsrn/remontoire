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
