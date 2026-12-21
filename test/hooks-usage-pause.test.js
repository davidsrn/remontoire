const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { tmpRoot } = require('./helpers');
const { BLANK, hook, repoWithConfig, use, sleep } = require('./hook-helpers');

test('usage lockout ladder', async (t) => {
  const repo = repoWithConfig();
  const home = tmpRoot();
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(home, '.claude', '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 't' } }));
  const dir = path.join(tmpRoot(), 'ap');
  fs.mkdirSync(dir, { recursive: true });
  const min = 60000;
  const run = (sid, c, { cwd = repo, ap = false, x = {} } = {}) => {
    const cache = path.join(tmpRoot(), 'usage-cache.json');
    const now = Date.now();
    if (c) fs.writeFileSync(cache, JSON.stringify({ at: now - c.at * min, data: c.data || null, failingSince: now - c.fail * min, blockedUntil: now + 120000, error: 'HTTP 429' }));
    if (ap) fs.writeFileSync(path.join(dir, sid), '');
    return hook('usage-context', { hook_event_name: 'PreToolUse', session_id: sid, cwd, tool_name: 'Agent', tool_input: { subagent_type: 'qa-runner' } }, {
      ...BLANK, HOME: home, USERPROFILE: home, RMT_NO_KEYCHAIN: '1', RMT_USAGE_JSON: '', AUTOPILOT_USAGE_JSON: '', RMT_USAGE_URL: 'http://127.0.0.1:9/', RMT_USAGE_CACHE: cache, AUTOPILOT_DIR: dir, AUTOPILOT: '', ...x,
    });
  };
  const out = (r) => JSON.parse(r.out).hookSpecificOutput;
  await t.test('soft: adds context without deny', async () => {
    const o = out(await run('l1', { at: 20, fail: 2 }));
    assert.strictEqual(o.permissionDecision, undefined);
    assert.match(o.additionalContext, /rate-limited until \d\d:\d\d.*short \(~5 min\)/);
  });
  await t.test('hard: denies after 5 min', async () => {
    const o = out(await run('l2', { at: 20, fail: 8 }));
    assert.strictEqual(o.permissionDecision, 'deny');
    assert.match(o.permissionDecisionReason, /launch no new subagents until it answers/);
  });
  await t.test('pause: autopilot after 15 min writes marker', async () => {
    const o = out(await run('l3', { at: 30, fail: 16 }, { ap: true }));
    assert.strictEqual(o.permissionDecision, 'deny');
    assert.match(o.permissionDecisionReason, /pause.*wakes you when the endpoint answers/);
    assert.ok(fs.existsSync(path.join(dir, 'l3.usage-paused')));
  });
  await t.test('no autopilot after 15 min stays hard without marker', async () => {
    const o = out(await run('l4', { at: 30, fail: 16 }));
    assert.strictEqual(o.permissionDecision, 'deny');
    assert.match(o.permissionDecisionReason, /launch no new subagents until it answers/);
    assert.ok(!fs.existsSync(path.join(dir, 'l4.usage-paused')));
  });
  await t.test('stale reading: threshold deny plus ladder line', async () => {
    const r80 = repoWithConfig({ usage: { denyAgentAt: 80 } });
    const o = out(await run('l5', { at: 5, fail: 2, data: { five_hour: { utilization: 85, resets_at: new Date(Date.now() + 3600000).toISOString() }, seven_day: { utilization: 10, resets_at: new Date(Date.now() + 3600000).toISOString() } } }, { cwd: r80 }));
    assert.strictEqual(o.permissionDecision, 'deny');
    assert.match(o.permissionDecisionReason, /Session usage 5h: 85%/);
    assert.match(o.permissionDecisionReason, /rate-limited until \d\d:\d\d, last reading 5 min old/);
  });
  await t.test('permanent: real reason in the stop message', async () => {
    fs.writeFileSync(path.join(dir, 'l6'), '');
    const o = out(await run('l6', null, { x: { ANTHROPIC_API_KEY: 'sk-test' } }));
    assert.strictEqual(o.permissionDecision, 'deny');
    assert.match(o.permissionDecisionReason, /usage unavailable \(API billing \(ANTHROPIC_API_KEY\)\).*rmt autopilot off/);
  });
  await t.test('wrapUpAt in rules text', async () => {
    const r100 = repoWithConfig({ usage: { wrapUpAt: 100 } });
    const o = out(await run('l7', null, { cwd: r100, x: { RMT_USAGE_JSON: use(30, 10) } }));
    assert.match(o.additionalContext, />=100% wrap up/);
  });
  await t.test('ok removes the paused marker', async () => {
    const m = path.join(dir, 'l8.usage-paused');
    fs.writeFileSync(m, 'x');
    await run('l8', null, { x: { RMT_USAGE_JSON: use(30, 10) } });
    assert.ok(!fs.existsSync(m));
  });
});

test('usage pause resume', async (t) => {
  const http = require('http');
  const repo = repoWithConfig();
  const home = tmpRoot();
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(home, '.claude', '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 't' } }));
  const dir = path.join(tmpRoot(), 'ap');
  fs.mkdirSync(dir, { recursive: true });
  let status = 200;
  let hits = 0;
  const server = http.createServer((req, res) => {
    hits++;
    res.statusCode = status;
    res.end(status === 200 ? use(30, 10) : '{}');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = 'http://127.0.0.1:' + server.address().port + '/';
  const min = 60000;
  const setup = (sid, { marker = true, blockMs = 1500 } = {}) => {
    const cache = path.join(tmpRoot(), 'usage-cache.json');
    const now = Date.now();
    fs.writeFileSync(cache, JSON.stringify({ at: now - 20 * min, data: { five_hour: { utilization: 30, resets_at: null }, seven_day: { utilization: 10, resets_at: null } }, failingSince: now - 16 * min, blockedUntil: now + blockMs, error: 'HTTP 429' }));
    fs.writeFileSync(path.join(dir, sid), '');
    const m = path.join(dir, sid + '.usage-paused');
    if (marker) fs.writeFileSync(m, 'x');
    return { cache, m };
  };
  const apr = (ev, sid, cache, x = {}, ms) => hook('autopilot-resume', { hook_event_name: ev, session_id: sid, cwd: repo, ...x }, {
    ...BLANK, HOME: home, USERPROFILE: home, RMT_NO_KEYCHAIN: '1', RMT_USAGE_JSON: '', AUTOPILOT_USAGE_JSON: '', RMT_USAGE_URL: url, RMT_USAGE_CACHE: cache, AUTOPILOT_DIR: dir, AUTOPILOT: '', AUTOPILOT_PAD_SECONDS: '0',
  }, ms);

  await t.test('resume: marker and endpoint answering wakes', async () => {
    status = 200;
    const { cache, m } = setup('u1');
    const r = await apr('Stop', 'u1', cache, {}, 15000);
    assert.strictEqual(r.code, 2);
    assert.match(r.out, /\[autopilot-resume\] Usage endpoint answering again/);
    assert.ok(!fs.existsSync(m));
  });
  await t.test('resume: no marker, limited, no wake and no fetch', async () => {
    const { cache } = setup('u2', { marker: false, blockMs: 60000 });
    hits = 0;
    const r = await apr('Stop', 'u2', cache, {}, 15000);
    assert.strictEqual(r.code, 0);
    assert.strictEqual(hits, 0);
  });
  await t.test('resume: permanent error after lockout, no wake', async () => {
    status = 401;
    const { cache } = setup('u3');
    const r = await apr('Stop', 'u3', cache, {}, 15000);
    assert.strictEqual(r.code, 0);
    assert.doesNotMatch(r.out, /autopilot-resume/);
  });
  await t.test('resume: prompt during the wait cancels', async () => {
    status = 200;
    const { cache } = setup('u4', { blockMs: 4000 });
    const bg = apr('Stop', 'u4', cache, {}, 15000);
    await sleep(1500);
    await apr('UserPromptSubmit', 'u4', cache, { prompt: 'user here' });
    const r = await bg;
    assert.strictEqual(r.code, 0);
    assert.doesNotMatch(r.out, /autopilot-resume/);
  });
  await t.test('resume: real prompt removes the marker, notification does not', async () => {
    const { cache, m } = setup('u5');
    await apr('UserPromptSubmit', 'u5', cache, { prompt: '<task-notification>done</task-notification>' });
    assert.ok(fs.existsSync(m));
    await apr('UserPromptSubmit', 'u5', cache, { prompt: '[autopilot-resume] wake' });
    assert.ok(fs.existsSync(m));
    await apr('UserPromptSubmit', 'u5', cache, { prompt: 'real prompt' });
    assert.ok(!fs.existsSync(m));
  });
  await t.test('resume: lockout at the 5h reset waits and wakes', async () => {
    status = 200;
    const cache = path.join(tmpRoot(), 'usage-cache.json');
    const now = Date.now();
    const data = { five_hour: { utilization: 90, resets_at: new Date(now + 6000).toISOString() }, seven_day: { utilization: 10, resets_at: null } };
    fs.writeFileSync(cache, JSON.stringify({ at: now, data, failingSince: now - 1000, blockedUntil: now + 7500, error: 'HTTP 429' }));
    fs.writeFileSync(path.join(dir, 'u6'), '');
    const r = await apr('Stop', 'u6', cache, {}, 20000);
    assert.strictEqual(r.code, 2);
    assert.match(r.out, /\[autopilot-resume\] Usage endpoint answering again/);
    assert.ok(!fs.existsSync(path.join(dir, 'u6.usage-paused')));
  });
  server.close();
});
