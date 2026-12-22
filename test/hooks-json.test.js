const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const json = JSON.parse(fs.readFileSync(path.join(ROOT, 'hooks', 'hooks.json'), 'utf8'));
const entries = [];
for (const ev of Object.keys(json.hooks)) {
  for (const m of json.hooks[ev]) for (const h of m.hooks) entries.push({ ev, matcher: m.matcher, ...h });
}

test('every command references an existing file under hooks/', () => {
  assert.ok(entries.length > 0);
  for (const e of entries) {
    const m = /^node "\$\{CLAUDE_PLUGIN_ROOT\}\/hooks\/([\w-]+\.js)"$/.exec(e.command);
    assert.ok(m, e.command);
    assert.ok(fs.existsSync(path.join(ROOT, 'hooks', m[1])), m[1]);
  }
});

test('async Stop entries have asyncRewake and the source timeouts', () => {
  const stop = json.hooks.Stop[0].hooks;
  const want = { 'cache-keepalive': 3600, 'autopilot-resume': 19800, 'broadcast-inbox': 43200 };
  assert.strictEqual(stop.length, 3);
  for (const h of stop) {
    const name = /hooks\/([\w-]+)\.js/.exec(h.command)[1];
    assert.strictEqual(h.asyncRewake, true, name);
    assert.strictEqual(h.timeout, want[name], name);
  }
});

test('guard entry points at guard-protected-commit.js on Bash and PowerShell', () => {
  const g = json.hooks.PreToolUse.find((m) => m.matcher === 'Bash|PowerShell');
  assert.match(g.hooks[0].command, /hooks\/guard-protected-commit\.js"$/);
});

test('no entry mentions adb', () => {
  assert.doesNotMatch(JSON.stringify(json), /adb/);
});

test('session-goal is registered on UserPromptSubmit and SessionStart with timeout 10', () => {
  for (const ev of ['UserPromptSubmit', 'SessionStart']) {
    const e = entries.find((x) => x.ev === ev && /hooks\/session-goal\.js"$/.test(x.command));
    assert.ok(e, ev);
    assert.strictEqual(e.timeout, 10);
  }
});

test('stop-notify is registered on StopFailure, and is the only hook there', () => {
  const e = entries.filter((x) => x.ev === 'StopFailure');
  assert.strictEqual(e.length, 1);
  assert.match(e[0].command, /hooks\/stop-notify\.js"$/);
});

test('session-end is registered on SessionEnd with timeout 10', () => {
  const e = entries.find((x) => x.ev === 'SessionEnd' && /hooks\/session-end\.js"$/.test(x.command));
  assert.ok(e);
  assert.strictEqual(e.timeout, 10);
});

test('autopilot-compact is registered on PreCompact and SessionStart with timeout 10', () => {
  for (const ev of ['PreCompact', 'SessionStart']) {
    const e = entries.find((x) => x.ev === ev && /hooks\/autopilot-compact\.js"$/.test(x.command));
    assert.ok(e, ev);
    assert.strictEqual(e.timeout, 10);
  }
  assert.ok(!fs.readFileSync(path.join(ROOT, 'hooks.json'), 'utf8').includes('autopilot-compact'));
});

test('usage-context runs before Agent and SendMessage', () => {
  const e = entries.find((x) => x.ev === 'PreToolUse' && /hooks\/usage-context\.js"$/.test(x.command));
  assert.deepStrictEqual(e.matcher.split('|').sort(), ['Agent', 'SendMessage']);
});
