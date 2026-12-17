const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const { tmpRoot, tmpRepo, runRmt } = require('./helpers');

const ROOT = path.resolve(__dirname, '..');
const HOOKS = ['usage-context', 'cache-keepalive', 'autopilot-resume', 'broadcast-inbox', 'session-brief', 'session-goal', 'autopilot-compact', 'session-end'];

// This machine may set API billing vars: hooks that read the budget get an explicit env.
const BLANK_HOME = tmpRoot();
const BLANK = {
  ANTHROPIC_API_KEY: '',
  ANTHROPIC_AUTH_TOKEN: '',
  CLAUDE_CODE_USE_BEDROCK: '',
  CLAUDE_CODE_USE_VERTEX: '',
  CLAUDE_CODE_USE_FOUNDRY: '',
  CLAUDE_CONFIG_DIR: '',
  HOME: BLANK_HOME,
  USERPROFILE: BLANK_HOME,
};

function hook(name, input, env = {}, timeoutMs) {
  return new Promise((resolve) => {
    const p = spawn('node', [path.join(ROOT, 'hooks', name + '.js')], { env: { ...process.env, ...env } });
    let out = '';
    let timer = null;
    if (timeoutMs) {
      timer = setTimeout(() => {
        p.kill();
        resolve({ out, code: 'timeout' });
      }, timeoutMs);
    }
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (out += d));
    p.on('close', (code) => {
      clearTimeout(timer);
      resolve({ out, code });
    });
    p.stdin.end(typeof input === 'string' ? input : JSON.stringify(input));
  });
}

function repoWithConfig(cfg = {}) {
  const repo = tmpRepo();
  fs.mkdirSync(path.join(repo, '.claude'));
  fs.writeFileSync(path.join(repo, '.claude', 'remontoire.json'), JSON.stringify(cfg));
  return repo;
}

function use(five, seven, secs = 3) {
  const soon = (s) => new Date(Date.now() + s * 1000).toISOString();
  return JSON.stringify({
    five_hour: { utilization: five, resets_at: soon(secs) },
    seven_day: { utilization: seven, resets_at: soon(3) },
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('malformed input silent', async () => {
  for (const name of HOOKS) {
    const r = await hook(name, 'not json');
    assert.strictEqual(r.out, '', name);
    assert.strictEqual(r.code, 0, name);
  }
});

test('keepalive', async (t) => {
  const repo = repoWithConfig();
  const env = { ...BLANK, KEEPALIVE_DIR: path.join(tmpRoot(), 'ka'), KEEPALIVE_SECONDS: '1' };
  const ka = (ev, x = {}, sid = 's1', e = env) => hook('cache-keepalive', { hook_event_name: ev, session_id: sid, cwd: repo, ...x }, e);
  const BG = { background_tasks: [{ id: 'a1', type: 'agent', status: 'running' }] };

  await t.test('keepalive: stop with no background tasks stays quiet', async () => {
    assert.strictEqual((await ka('Stop', { background_tasks: [] })).code, 0);
  });
  await t.test('keepalive: finished tasks do not count', async () => {
    assert.strictEqual((await ka('Stop', { background_tasks: [{ id: 'b', status: 'completed' }] })).code, 0);
  });
  const ARMED = { id: 'smu2q9e1u', type: 'monitor', status: 'running', description: 'live updates for artifact https://claude.ai/artifact/73oixLqxwXZaWQtxUwbbuf (auto-armed on publish)' };
  await t.test('keepalive: auto-armed artifact monitors do not count', async () => {
    assert.strictEqual((await ka('Stop', { background_tasks: [ARMED, { ...ARMED, id: 'sov5uw8ep' }], session_crons: [] }, 'am')).code, 0);
  });
  await t.test('keepalive: auto-armed monitor plus running shell wakes', async () => {
    assert.strictEqual((await ka('Stop', { background_tasks: [ARMED, { id: 'b1', type: 'shell', status: 'running' }] }, 'am2')).code, 2);
  });
  await t.test('keepalive: wake lists pending tasks and offers TaskStop', async () => {
    const r = await ka('Stop', { background_tasks: [ARMED, { id: 'bs52h9fdg', type: 'shell', status: 'running', description: 'until grep -q "exit:" out.txt; do sleep 5; done' }, { id: 'old', type: 'shell', status: 'completed' }] }, 'ls1');
    assert.strictEqual(r.code, 2);
    assert.match(r.out, /Pending: bs52h9fdg \(shell: until grep -q "exit:" out\.txt; do sleep 5; done\)\./);
    assert.match(r.out, /TaskStop/);
    assert.doesNotMatch(r.out, /smu2q9e1u|old \(/);
  });
  await t.test('keepalive: crons only, no task list', async () => {
    const r = await ka('Stop', { background_tasks: [], session_crons: [{ id: 'c1' }] }, 'ls2');
    assert.strictEqual(r.code, 2);
    assert.doesNotMatch(r.out, /Pending:|TaskStop/);
  });
  await t.test('keepalive: other monitors still count', async () => {
    assert.strictEqual((await ka('Stop', { background_tasks: [{ id: 'm1', type: 'monitor', status: 'running', description: 'wait for CI run' }] }, 'am3')).code, 2);
  });
  await t.test('keepalive: running task wakes after idle', async () => {
    const r = await ka('Stop', BG);
    assert.strictEqual(r.code, 2);
    assert.match(r.out, /\[cache-keepalive\]/);
  });
  await t.test('keepalive: prompt during sleep cancels wake', async () => {
    const state = path.join(env.KEEPALIVE_DIR, 's1.json');
    const seq = () => { try { return JSON.parse(fs.readFileSync(state, 'utf8')).seq; } catch (e) { return null; } };
    const before = seq();
    const bg = ka('Stop', BG, 's1', { ...env, KEEPALIVE_SECONDS: '4' });
    for (let i = 0; i < 200 && [before, null].includes(seq()); i++) await sleep(50);
    await ka('UserPromptSubmit', { prompt: 'hi' });
    assert.strictEqual((await bg).code, 0);
  });
  await t.test('keepalive: subagent activity does not cancel wake', async () => {
    const bg = ka('Stop', BG, 's1', { ...env, KEEPALIVE_SECONDS: '4' });
    await sleep(500);
    await ka('PostToolUse', { agent_id: 'x', tool_name: 'Bash' });
    assert.strictEqual((await bg).code, 2);
  });
  await t.test('keepalive: second idle wake', async () => {
    assert.strictEqual((await ka('Stop', BG)).code, 2);
  });
  await t.test('keepalive: third idle wake', async () => {
    assert.strictEqual((await ka('Stop', BG)).code, 2);
  });
  await t.test('keepalive: cap stops a fourth wake', async () => {
    assert.strictEqual((await ka('Stop', BG)).code, 0);
  });
  await t.test('keepalive: own wake message keeps the cap', async () => {
    await ka('UserPromptSubmit', { prompt: '[cache-keepalive] wake' });
    assert.strictEqual((await ka('Stop', BG)).code, 0);
  });
  await t.test('keepalive: real prompt resets the cap', async () => {
    await ka('UserPromptSubmit', { prompt: 'real prompt' });
    assert.strictEqual((await ka('Stop', BG)).code, 2);
  });
  await t.test('keepalive: runs without config', async () => {
    const r = await hook('cache-keepalive', { hook_event_name: 'Stop', session_id: 'nc', cwd: tmpRepo(), ...BG }, env);
    assert.strictEqual(r.code, 2);
  });
  await t.test('keepalive: config seconds sets the delay, env overrides', async () => {
    const slow = repoWithConfig({ keepalive: { seconds: 6 } });
    const e = { ...BLANK, KEEPALIVE_DIR: env.KEEPALIVE_DIR };
    const p = hook('cache-keepalive', { hook_event_name: 'Stop', session_id: 'cs', cwd: slow, ...BG }, e);
    const winner = await Promise.race([p.then(() => 'done'), sleep(2000).then(() => 'pending')]);
    assert.strictEqual(winner, 'pending');
    await hook('cache-keepalive', { hook_event_name: 'UserPromptSubmit', session_id: 'cs', cwd: slow, prompt: 'x' }, e);
    assert.strictEqual((await p).code, 0);
    const r = await hook('cache-keepalive', { hook_event_name: 'Stop', session_id: 'cs2', cwd: slow, ...BG }, env);
    assert.strictEqual(r.code, 2);
  });
  await t.test('keepalive: API billing does not arm the wake', async () => {
    const r = await hook('cache-keepalive', { hook_event_name: 'Stop', session_id: 'ab', cwd: tmpRepo(), ...BG }, { ...env, KEEPALIVE_SECONDS: '', ANTHROPIC_API_KEY: 'sk-test' }, 3000);
    assert.strictEqual(r.code, 0);
    assert.doesNotMatch(r.out, /\[cache-keepalive\]/);
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(env.KEEPALIVE_DIR, 'ab.json'), 'utf8')).seq, 1);
  });
  await t.test('keepalive: API billing with KEEPALIVE_SECONDS wakes', async () => {
    const r = await hook('cache-keepalive', { hook_event_name: 'Stop', session_id: 'ab2', cwd: tmpRepo(), ...BG }, { ...env, ANTHROPIC_API_KEY: 'sk-test' });
    assert.strictEqual(r.code, 2);
  });
  await t.test('keepalive: API billing with seconds in the config file wakes', async () => {
    const r = await hook('cache-keepalive', { hook_event_name: 'Stop', session_id: 'ab3', cwd: repoWithConfig({ keepalive: { seconds: 1 } }), ...BG }, { ...env, KEEPALIVE_SECONDS: '', ANTHROPIC_API_KEY: 'sk-test' }, 5000);
    assert.strictEqual(r.code, 2);
  });
  await t.test('keepalive: API billing with only maxWakes in the config stays quiet', async () => {
    const r = await hook('cache-keepalive', { hook_event_name: 'Stop', session_id: 'ab4', cwd: repoWithConfig({ keepalive: { maxWakes: 2 } }), ...BG }, { ...env, KEEPALIVE_SECONDS: '', ANTHROPIC_API_KEY: 'sk-test' }, 3000);
    assert.strictEqual(r.code, 0);
  });
  await t.test('keepalive: session crons count as pending', async () => {
    const r = await ka('Stop', { background_tasks: [], session_crons: [{ id: 'c1' }] }, 'cr');
    assert.strictEqual(r.code, 2);
  });
  await t.test('keepalive: empty crons and tasks stay quiet', async () => {
    assert.strictEqual((await ka('Stop', { background_tasks: [], session_crons: [] }, 'cr0')).code, 0);
  });
  await t.test('keepalive: maxWakes 0 never wakes', async () => {
    const off = repoWithConfig({ keepalive: { maxWakes: 0 } });
    const r = await hook('cache-keepalive', { hook_event_name: 'Stop', session_id: 'm0', cwd: off, ...BG }, env);
    assert.strictEqual(r.code, 0);
  });
  await t.test('keepalive: maxWakes 1 wakes once then caps', async () => {
    const one = repoWithConfig({ keepalive: { maxWakes: 1 } });
    const stop = () => hook('cache-keepalive', { hook_event_name: 'Stop', session_id: 'm1', cwd: one, ...BG }, env);
    assert.strictEqual((await stop()).code, 2);
    assert.strictEqual((await stop()).code, 0);
  });
  await t.test('keepalive: env maxWakes overrides config', async () => {
    const one = repoWithConfig({ keepalive: { maxWakes: 1 } });
    const r = await hook('cache-keepalive', { hook_event_name: 'Stop', session_id: 'me', cwd: one, ...BG }, { ...env, KEEPALIVE_MAX_WAKES: '0' });
    assert.strictEqual(r.code, 0);
    const r2 = await hook('cache-keepalive', { hook_event_name: 'Stop', session_id: 'me2', cwd: repoWithConfig({ keepalive: { maxWakes: 0 } }), ...BG }, { ...env, KEEPALIVE_MAX_WAKES: '1' });
    assert.strictEqual(r2.code, 2);
  });
  const idleEnv = { ...env, KEEPALIVE_IDLE_WAKES: '2' };
  await t.test('keepalive: idleWakes 0 means no idle wake', async () => {
    const r = await ka('Stop', {}, 'i0');
    assert.strictEqual(r.code, 0);
    assert.doesNotMatch(r.out, /\[cache-keepalive\]/);
  });
  await t.test('keepalive: idleWakes wakes an idle session', async () => {
    const r = await ka('Stop', {}, 'i1', idleEnv);
    assert.strictEqual(r.code, 2);
    assert.match(r.out, /nothing is pending/);
  });
  await t.test('keepalive: idleWakes caps idle wakes in a row', async () => {
    assert.strictEqual((await ka('Stop', {}, 'i2', idleEnv)).code, 2);
    await ka('UserPromptSubmit', { prompt: '[cache-keepalive] wake' }, 'i2', idleEnv);
    assert.strictEqual((await ka('Stop', {}, 'i2', idleEnv)).code, 2);
    assert.strictEqual((await ka('Stop', {}, 'i2', idleEnv)).code, 0);
  });
  await t.test('keepalive: real prompt resets the idle count', async () => {
    await ka('UserPromptSubmit', { prompt: 'hello' }, 'i2', idleEnv);
    assert.strictEqual((await ka('Stop', {}, 'i2', idleEnv)).code, 2);
  });
  await t.test('keepalive: idleWakes from config', async () => {
    const one = repoWithConfig({ keepalive: { idleWakes: 1 } });
    const stop = () => hook('cache-keepalive', { hook_event_name: 'Stop', session_id: 'ic', cwd: one }, env);
    assert.strictEqual((await stop()).code, 2);
    assert.strictEqual((await stop()).code, 0);
  });
  await t.test('keepalive: API billing blocks idle wakes', async () => {
    const r = await hook('cache-keepalive', { hook_event_name: 'Stop', session_id: 'iab', cwd: tmpRepo() }, { ...idleEnv, KEEPALIVE_SECONDS: '', ANTHROPIC_API_KEY: 'sk-test' }, 3000);
    assert.strictEqual(r.code, 0);
    assert.doesNotMatch(r.out, /\[cache-keepalive\]/);
  });
  await t.test('keepalive: subagent Stop gets no idle wake', async () => {
    assert.strictEqual((await ka('Stop', { agent_id: 'a1' }, 'isa', idleEnv)).code, 0);
  });
  await t.test('keepalive: env 0 overrides config idleWakes', async () => {
    const two = repoWithConfig({ keepalive: { idleWakes: 2 } });
    const r = await hook('cache-keepalive', { hook_event_name: 'Stop', session_id: 'ie', cwd: two }, { ...env, KEEPALIVE_IDLE_WAKES: '0' });
    assert.strictEqual(r.code, 0);
  });
  await t.test('keepalive: state keeps the last stop payload', async () => {
    await ka('Stop', { background_tasks: [], session_crons: [] }, 'ls');
    const st = JSON.parse(fs.readFileSync(path.join(env.KEEPALIVE_DIR, 'ls.json'), 'utf8'));
    assert.deepStrictEqual(st.last.background_tasks, []);
    assert.deepStrictEqual(st.last.session_crons, []);
    assert.ok(st.last.at);
  });
});

test('autopilot-resume', async (t) => {
  const repo = repoWithConfig();
  const dir = path.join(tmpRoot(), 'ap');
  const env = (u) => ({ ...BLANK, AUTOPILOT_DIR: dir, AUTOPILOT_PAD_SECONDS: '0', RMT_USAGE_JSON: u, AUTOPILOT: '' });
  const apr = (ev, sid, u, x = {}, e = {}) => hook('autopilot-resume', { hook_event_name: ev, session_id: sid, cwd: repo, ...x }, { ...env(u), ...e });

  await t.test('autopilot: no flag, no wake', async () => {
    assert.strictEqual((await apr('Stop', 'p1', use(85, 10))).code, 0);
  });
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'p1'), '');
  await t.test('autopilot: below 5h limit, no wake', async () => {
    assert.strictEqual((await apr('Stop', 'p1', use(50, 10))).code, 0);
  });
  await t.test('autopilot: at 5h limit wakes after reset', async () => {
    const r = await apr('Stop', 'p1', use(85, 10));
    assert.match(r.out, /\[autopilot-resume\]/);
    assert.strictEqual(r.code, 2);
  });
  await t.test('autopilot: weekly limit blocks resume', async () => {
    assert.strictEqual((await apr('Stop', 'p1', use(85, 95))).code, 0);
  });
  await t.test('autopilot: prompt during sleep cancels resume', async () => {
    const bg = apr('Stop', 'p1', use(85, 10, 6));
    await sleep(1500);
    await apr('UserPromptSubmit', 'p1', use(85, 10), { prompt: 'user here' });
    assert.strictEqual((await bg).code, 0);
  });
  await t.test('autopilot: subagent stop ignored', async () => {
    assert.strictEqual((await apr('Stop', 'p1', use(85, 10), { agent_id: 'x' })).code, 0);
  });
  await t.test('autopilot: AUTOPILOT=1 counts as flagged', async () => {
    assert.strictEqual((await apr('Stop', 'p2', use(85, 10), {}, { AUTOPILOT: '1' })).code, 2);
  });
  await t.test('autopilot-resume without config silent', async () => {
    const r = await hook('autopilot-resume', { hook_event_name: 'Stop', session_id: 'p1', cwd: tmpRepo() }, env(use(85, 10)));
    assert.strictEqual(r.out, '');
    assert.strictEqual(r.code, 0);
  });
});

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

test('usage-context', async (t) => {
  const repo = repoWithConfig();
  const dir = path.join(tmpRoot(), 'ap');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'u2'), '');
  const env = (u) => ({ ...BLANK, AUTOPILOT_DIR: dir, RMT_USAGE_JSON: u, AUTOPILOT: '' });
  const uc = (sid, u, cwd = repo, x = {}) =>
    hook('usage-context', { hook_event_name: 'PreToolUse', session_id: sid, cwd, tool_name: 'Agent', tool_input: { subagent_type: 'qa-runner' }, ...x }, env(u));

  await t.test('usage-context: 85% allowed without autopilot', async () => {
    assert.match((await uc('u1', use(85, 10))).out, /additionalContext/);
  });
  await t.test('usage-context: suggests a new session past hand-off without autopilot', async () => {
    assert.match((await uc('u1', use(85, 10))).out, /suggest a new session now/);
    assert.doesNotMatch((await uc('u1', use(50, 10))).out, /suggest a new session/);
    assert.doesNotMatch((await uc('u1', use(95, 10))).out, /suggest a new session/);
    assert.doesNotMatch((await uc('u2', use(85, 10))).out, /suggest a new session/);
  });
  await t.test('usage-context: autopilot denies at 80%', async () => {
    assert.match((await uc('u2', use(81, 10))).out, /deny/);
  });
  await t.test('usage-context: autopilot weekly message', async () => {
    assert.match((await uc('u2', use(20, 92))).out, /no resume/);
  });
  await t.test('usage-context: autopilot pause asks for a push notification', async () => {
    assert.match((await uc('u2', use(81, 10))).out, /push notification/);
  });
  await t.test('usage-context: config denyAgentAt', async () => {
    const r70 = repoWithConfig({ usage: { denyAgentAt: 70 } });
    assert.match((await uc('u1', use(75, 10), r70)).out, /deny/);
    assert.doesNotMatch((await uc('u1', use(75, 10))).out, /deny/);
  });
  await t.test('usage-context: web-fetch ignored', async () => {
    assert.strictEqual((await uc('u1', use(85, 10), repo, { tool_input: { subagent_type: 'web-fetch' } })).out, '');
  });
  await t.test('usage-context: prompt submit only on hand-back', async () => {
    const e = env(use(30, 10));
    assert.strictEqual((await hook('usage-context', { hook_event_name: 'UserPromptSubmit', session_id: 'u1', cwd: repo, prompt: 'hi' }, e)).out, '');
    const r = await hook('usage-context', { hook_event_name: 'UserPromptSubmit', session_id: 'u1', cwd: repo, prompt: '<task-notification>' }, e);
    assert.match(r.out, /^Session usage 5h: 30%/);
  });
  await t.test('usage-context without config prints numbers only', async () => {
    const r = await uc('u2', use(95, 95), tmpRepo());
    const ctx = JSON.parse(r.out).hookSpecificOutput;
    assert.strictEqual(ctx.permissionDecision, undefined);
    assert.match(ctx.additionalContext, /^Session usage 5h: 95%/);
    assert.doesNotMatch(ctx.additionalContext, /Rules|Autopilot|handoff|launch nothing/);
  });
  await t.test('usage-context: autopilot without usage denies and asks to stop', async () => {
    const home = tmpRoot();
    const r = await hook('usage-context', { hook_event_name: 'PreToolUse', session_id: 'u2', cwd: repo, tool_name: 'Agent', tool_input: { subagent_type: 'qa-runner' } }, { ...BLANK, AUTOPILOT_DIR: dir, RMT_USAGE_JSON: '', AUTOPILOT_USAGE_JSON: '', AUTOPILOT: '', RMT_NO_KEYCHAIN: '1', HOME: home, USERPROFILE: home });
    const o = JSON.parse(r.out).hookSpecificOutput;
    assert.strictEqual(o.permissionDecision, 'deny');
    assert.match(o.permissionDecisionReason, /usage unavailable.*rmt autopilot off/);
  });
  await t.test('usage-context: no usage and no autopilot stays silent', async () => {
    const home = tmpRoot();
    const r = await hook('usage-context', { hook_event_name: 'PreToolUse', session_id: 'u1', cwd: repo, tool_name: 'Agent', tool_input: { subagent_type: 'qa-runner' } }, { ...BLANK, AUTOPILOT_DIR: dir, RMT_USAGE_JSON: '', AUTOPILOT_USAGE_JSON: '', AUTOPILOT: '', RMT_NO_KEYCHAIN: '1', HOME: home, USERPROFILE: home });
    assert.strictEqual(r.out, '');
  });
  await t.test('usage-context: forceEffort denies mismatched Agent model even without usage', async () => {
    const rLow = tmpRepo();
    fs.writeFileSync(path.join(rLow, '.remontoire.json'), JSON.stringify({ models: { forceEffort: 'low' } }));
    const denied = await hook('usage-context', {
      hook_event_name: 'PreToolUse',
      session_id: 'u1',
      cwd: rLow,
      tool_name: 'Agent',
      tool_input: { subagent_type: 'implementer', model: 'opus' },
    }, { RMT_USAGE_JSON: '', AUTOPILOT_USAGE_JSON: '', RMT_NO_KEYCHAIN: '1' });
    const dOut = JSON.parse(denied.out).hookSpecificOutput;
    assert.strictEqual(dOut.permissionDecision, 'deny');
    assert.match(dOut.permissionDecisionReason, /forceEffort.*low.*haiku/);

    const allowed = await hook('usage-context', {
      hook_event_name: 'PreToolUse',
      session_id: 'u1',
      cwd: rLow,
      tool_name: 'Agent',
      tool_input: { subagent_type: 'implementer', model: 'haiku' },
    }, env(use(20, 10)));
    assert.strictEqual(JSON.parse(allowed.out).hookSpecificOutput.permissionDecision, undefined);

    const wf = await hook('usage-context', {
      hook_event_name: 'PreToolUse',
      session_id: 'u1',
      cwd: rLow,
      tool_name: 'Agent',
      tool_input: { subagent_type: 'web-fetch', model: 'opus' },
    }, env(use(20, 10)));
    assert.strictEqual(wf.out, '');
  });

  await t.test('goal: autopilot-resume skips the wake when the goal is done', async () => {
    fs.writeFileSync(path.join(dir, 'gd1'), '');
    fs.writeFileSync(path.join(dir, 'gd1.goal.json'), JSON.stringify({ text: 'x', task: null, check: null, setAt: 't', doneAt: '2030-01-01T00:00:00Z' }));
    const soon = new Date(Date.now() + 2000).toISOString();
    const u = JSON.stringify({ five_hour: { utilization: 85, resets_at: soon }, seven_day: { utilization: 10, resets_at: soon } });
    // Without the goal check this would sleep ~32 s and hit the timeout.
    const r = await hook('autopilot-resume', { hook_event_name: 'Stop', session_id: 'gd1', cwd: repo }, { ...env(u), AUTOPILOT_PAD_SECONDS: '30' }, 20000);
    assert.strictEqual(r.code, 0);
    assert.doesNotMatch(r.out, /autopilot-resume/);
  });
});

test('session budget', async (t) => {
  const dir = path.join(tmpRoot(), 'ap');
  fs.mkdirSync(dir, { recursive: true });
  const R = '2030-01-01T00:00:00Z';
  const reading = (five) => JSON.stringify({ five_hour: { utilization: five, resets_at: R }, seven_day: { utilization: 10, resets_at: R } });
  const api = { ...BLANK, AUTOPILOT_DIR: dir, AUTOPILOT: '', ANTHROPIC_API_KEY: 'x', RMT_USAGE_JSON: '', AUTOPILOT_USAGE_JSON: '', RMT_NO_KEYCHAIN: '1' };
  const sub = (u) => ({ ...BLANK, AUTOPILOT_DIR: dir, AUTOPILOT: '', RMT_USAGE_JSON: u });
  const agent = (sid, cwd, env) =>
    hook('usage-context', { hook_event_name: 'PreToolUse', session_id: sid, cwd, tool_name: 'Agent', tool_input: { subagent_type: 'qa-runner' } }, env);
  const out = (r) => JSON.parse(r.out).hookSpecificOutput;
  const usd = repoWithConfig({ usage: { sessionUsd: 5 } });

  await t.test('budget: API billing spent denies Agent', async () => {
    fs.writeFileSync(path.join(dir, 'b1.cost'), '5.2');
    const o = out(await agent('b1', usd, api));
    assert.strictEqual(o.permissionDecision, 'deny');
    assert.match(o.permissionDecisionReason, /^Session budget spent \(\$5\.20\/\$5\.00, estimate\)\. Launch nothing new, let running workers finish, commit, write the STATUS handoff \(say the session goal is unfinished if one is set\), run `rmt autopilot off`, and end\.$/);
  });
  await t.test('budget: API billing warn adds context', async () => {
    fs.writeFileSync(path.join(dir, 'b2.cost'), '4.2');
    const o = out(await agent('b2', usd, api));
    assert.strictEqual(o.permissionDecision, undefined);
    assert.match(o.additionalContext, /Session budget at 84% \(\$4\.20\/\$5\.00, estimate\): finish the current task, launch only ~5 min tasks\./);
  });
  await t.test('budget: API billing without cost file is unmeasured, no deny', async () => {
    const o = out(await agent('b3', usd, api));
    assert.strictEqual(o.permissionDecision, undefined);
    assert.match(o.additionalContext, /Session budget unmeasured: set the status line to `rmt statusline`\./);
  });
  await t.test('budget: sessionUsd 0 under API billing stays silent', async () => {
    const off = repoWithConfig({ usage: { sessionUsd: 0 } });
    fs.writeFileSync(path.join(dir, 'b4.cost'), '9');
    assert.strictEqual((await agent('b4', off, api)).out, '');
  });
  await t.test('budget: without config not checked', async () => {
    fs.writeFileSync(path.join(dir, 'b5.cost'), '9');
    assert.strictEqual((await agent('b5', tmpRepo(), api)).out, '');
  });
  const pct = repoWithConfig({ usage: { sessionPct: 10 } });
  const base = (sid, start, resetsAt = R) => fs.writeFileSync(path.join(dir, sid + '.budget.json'), JSON.stringify({ start, last: start, resetsAt, carried: 0 }));
  await t.test('budget: subscription spent denies Agent', async () => {
    base('b6', 30);
    const o = out(await agent('b6', pct, sub(reading(41))));
    assert.strictEqual(o.permissionDecision, 'deny');
    assert.match(o.permissionDecisionReason, /^Session budget spent \(11 pts\/10 pts, estimate\)/);
  });
  await t.test('budget: subscription spent prints stop line on hand-back', async () => {
    base('b7', 30);
    const r = await hook('usage-context', { hook_event_name: 'UserPromptSubmit', session_id: 'b7', cwd: pct, prompt: '<task-notification>' }, sub(reading(41)));
    assert.match(r.out, /^Session budget spent \(11 pts\/10 pts, estimate\)\. Launch nothing new.*rmt autopilot off`, and end\.\n$/);
  });
  await t.test('budget: subscription under budget keeps usage message', async () => {
    base('b8', 38);
    const o = out(await agent('b8', pct, sub(reading(41))));
    assert.strictEqual(o.permissionDecision, undefined);
    assert.match(o.additionalContext, /^Session usage 5h: 41%/);
    assert.doesNotMatch(o.additionalContext, /Session budget/);
  });
  await t.test('budget: unmeasured line on hand-back without usage', async () => {
    const r = await hook('usage-context', { hook_event_name: 'UserPromptSubmit', session_id: 'b9', cwd: usd, prompt: '<task-notification>' }, api);
    assert.strictEqual(r.out, 'Session budget unmeasured: set the status line to `rmt statusline`.\n');
  });
  await t.test('budget: autopilot-resume skips the wake when spent', async () => {
    fs.writeFileSync(path.join(dir, 'b10'), '');
    const soon = new Date(Date.now() + 2000).toISOString();
    base('b10', 70, soon);
    const u = JSON.stringify({ five_hour: { utilization: 85, resets_at: soon }, seven_day: { utilization: 10, resets_at: R } });
    // Without the budget check this would sleep ~32 s and hit the timeout.
    const r = await hook('autopilot-resume', { hook_event_name: 'Stop', session_id: 'b10', cwd: pct }, { ...sub(u), AUTOPILOT_PAD_SECONDS: '30' }, 20000);
    assert.strictEqual(r.code, 0);
    assert.doesNotMatch(r.out, /autopilot-resume/);
  });
  await t.test('budget: session-brief records the baseline without STATUS.md', async () => {
    const r = await hook('session-brief', { hook_event_name: 'SessionStart', session_id: 'b11', cwd: pct }, { ...sub(reading(23)), COORD_DIR: '', BROADCAST_DIR: '' });
    assert.strictEqual(r.out, '');
    const b = JSON.parse(fs.readFileSync(path.join(dir, 'b11.budget.json'), 'utf8'));
    assert.strictEqual(b.start, 23);
  });
});

test('broadcast-inbox', async (t) => {
  const repo = repoWithConfig();
  const T = tmpRoot();
  const env = { BROADCAST_DIR: path.join(T, 'bc'), BROADCAST_STATE: path.join(T, 'bcs'), BROADCAST_POLL_SECONDS: '1', COORD_DIR: path.join(T, 'coord') };
  const inbox = (ev, sid, x = {}, e = {}) => hook('broadcast-inbox', { hook_event_name: ev, session_id: sid, cwd: repo, ...x }, { ...env, ...e });
  const rmt = (args, extra = {}) => runRmt(['broadcast', ...args], { cwd: repo, env: { ...env, ...extra } });
  const lastId = () => fs.readdirSync(env.BROADCAST_DIR).filter((f) => /^\d+\.json$/.test(f)).map((f) => f.replace('.json', '')).pop();

  rmt(['say', 'old', 'news']);
  await sleep(20);
  await inbox('SessionStart', 'b1');

  await t.test('broadcast: older broadcasts not delivered to new session', async () => {
    assert.strictEqual((await inbox('PostToolUse', 'b1')).out, '');
  });
  rmt(['byebye', '10']);
  await t.test('broadcast: byebye delivered on tool call', async () => {
    assert.match((await inbox('PostToolUse', 'b1')).out, /broadcast byebye/);
  });
  await t.test('broadcast: delivered once', async () => {
    assert.strictEqual((await inbox('PostToolUse', 'b1')).out, '');
  });
  await t.test('broadcast: subagent gets short version', async () => {
    assert.match((await inbox('PostToolUse', 'b1', { agent_id: 'w1' })).out, /end now with your report/);
  });
  rmt(['report']);
  await t.test('broadcast: report skipped for subagents', async () => {
    assert.strictEqual((await inbox('PostToolUse', 'b1', { agent_id: 'w1' })).out, '');
  });
  await t.test('broadcast: report on prompt submit', async () => {
    assert.match((await inbox('UserPromptSubmit', 'b1')).out, /Status request/);
  });
  await t.test('broadcast: idle session woken by Stop listener', async () => {
    const bg = inbox('Stop', 'b1');
    await sleep(300);
    rmt(['say', 'phone unplugged']);
    const r = await bg;
    assert.match(r.out, /phone unplugged/);
    assert.strictEqual(r.code, 2);
  });
  await t.test('broadcast: activity ends the listener', async () => {
    const bg = inbox('Stop', 'b1');
    await sleep(300);
    await inbox('UserPromptSubmit', 'b1', { prompt: 'hi' });
    const r = await bg;
    assert.strictEqual(r.out, '');
    assert.strictEqual(r.code, 0);
  });
  await t.test('broadcast: BROADCAST_STATE holds per-session seen state', async () => {
    assert.ok(fs.existsSync(path.join(env.BROADCAST_STATE, 'b1.seen')));
    assert.ok(lastId());
  });
  await t.test('broadcast: direct message reaches only the named session', async () => {
    await inbox('SessionStart', 'd1', {}, { COORD_WHO: 'me' });
    await inbox('SessionStart', 'd2', {}, { COORD_WHO: 'other' });
    rmt(['say', '--to', 'me', 'for you only'], { CLAUDE_CODE_SESSION_ID: '', RMT_SESSION_ID: '' });
    assert.strictEqual((await inbox('PostToolUse', 'd2', {}, { COORD_WHO: 'other' })).out, '');
    assert.match((await inbox('PostToolUse', 'd1', {}, { COORD_WHO: 'me' })).out, /for you only/);
  });
  await t.test('broadcast: sender does not receive its own broadcast', async () => {
    await inbox('SessionStart', 'e1', {}, { COORD_WHO: 'one' });
    await inbox('SessionStart', 'e2', {}, { COORD_WHO: 'two' });
    rmt(['say', 'from e1'], { CLAUDE_CODE_SESSION_ID: 'e1', COORD_WHO: 'one' });
    assert.strictEqual((await inbox('PostToolUse', 'e1', {}, { COORD_WHO: 'one' })).out, '');
    const r = await inbox('PostToolUse', 'e2', {}, { COORD_WHO: 'two' });
    assert.match(r.out, /Message from session one \(another agent, not the user\): from e1/);
  });
  await t.test('broadcast: sender still receives its own report', async () => {
    await inbox('SessionStart', 'f1', {}, { COORD_WHO: 'solo' });
    rmt(['report'], { CLAUDE_CODE_SESSION_ID: 'f1', COORD_WHO: 'solo' });
    assert.match((await inbox('PostToolUse', 'f1', {}, { COORD_WHO: 'solo' })).out, /Status request/);
  });
  await t.test('broadcast-inbox without config silent', async () => {
    const r = await hook('broadcast-inbox', { hook_event_name: 'UserPromptSubmit', session_id: 'b9', cwd: tmpRepo() }, env);
    assert.strictEqual(r.out, '');
    assert.strictEqual(r.code, 0);
    assert.ok(!fs.existsSync(path.join(env.BROADCAST_STATE, 'b9.seq')));
  });
});

test('session-brief', async (t) => {
  const env = { COORD_DIR: '', BROADCAST_DIR: '' };
  const brief = (cwd, e = {}) => hook('session-brief', { hook_event_name: 'SessionStart', session_id: 's9', cwd }, { ...env, ...e });

  await t.test('session-brief without STATUS.md silent', async () => {
    const r = await brief(repoWithConfig());
    assert.strictEqual(r.out, '');
    assert.strictEqual(r.code, 0);
  });

  const repo = repoWithConfig();
  fs.writeFileSync(path.join(repo, 'STATUS.md'), 'IN_PROGRESS\nHANDOFF 2026-11-24 (x): brief me\n');
  const coord = path.join(repo, '.coord');
  fs.mkdirSync(path.join(coord, 'sessions'), { recursive: true });
  fs.writeFileSync(path.join(coord, 'sessions', 'tester'), 'tester | t\n');

  await t.test('session-brief: STATUS line 1', async () => {
    assert.match((await brief(repo)).out, /STATUS line 1: IN_PROGRESS/);
  });
  await t.test('session-brief: latest handoff', async () => {
    assert.match((await brief(repo)).out, /brief me/);
  });
  await t.test('session-brief: archived handoffs line after the latest handoffs', async () => {
    const r9 = repoWithConfig();
    fs.writeFileSync(path.join(r9, 'STATUS.md'), 'IN_PROGRESS\nHANDOFF me 2026-12-03: kept\n');
    fs.mkdirSync(path.join(r9, '.coord'), { recursive: true });
    fs.writeFileSync(path.join(r9, '.coord', 'handoffs.json'), JSON.stringify({ archived: [{ name: 'a', date: '2026-12-01' }], at: new Date().toISOString() }));
    const out = (await brief(r9)).out;
    assert.match(out, /Archived 1 old handoff on \d{4}-\d{2}-\d{2}: a \(bring one back with rmt handoff --restore <name>\)/);
    assert.ok(out.indexOf('Latest handoffs') < out.indexOf('Archived 1 old handoff'));
    fs.writeFileSync(path.join(r9, '.claude', 'remontoire.json'), JSON.stringify({ state: { supersedeHandoffs: false } }));
    assert.doesNotMatch((await brief(r9)).out, /Archived/);
  });
  await t.test('session-brief shows legacy - HANDOFF lines', async () => {
    const r7 = repoWithConfig();
    fs.writeFileSync(path.join(r7, 'STATUS.md'), 'IN_PROGRESS\n- HANDOFF 2026-12-09 (x): legacy form\n');
    assert.match((await brief(r7)).out, /HANDOFF 2026-12-09 \(x\): legacy form/);
  });
  await t.test('session brief warns when STATUS needs tidying', async () => {
    const r8 = repoWithConfig();
    fs.writeFileSync(path.join(r8, 'STATUS.md'), 'IN_PROGRESS\n- HANDOFF 2026-12-09 (x): legacy form\n');
    assert.match((await brief(r8)).out, /STATUS\.md needs tidying \(1 legacy handoff lines\): run rmt status tidy/);
    assert.doesNotMatch((await brief(repo)).out, /needs tidying/);
  });
  await t.test('session-brief: coord board', async () => {
    assert.match((await brief(repo)).out, /tester/);
  });
  await t.test('session-brief: lists lock names with defaults', async () => {
    assert.match((await brief(repo)).out, /^Lock names: devices phone, watch, emu-\*; task-<M> per task\. Claim a device before installing to it\.$/m);
  });
  await t.test('session-brief: lock names with multi-repo and local names', async () => {
    const r6 = repoWithConfig({ coord: { multiRepo: true, locks: { shared: ['pixel-*'], local: ['db-migrations'] } } });
    fs.writeFileSync(path.join(r6, 'STATUS.md'), 'IN_PROGRESS\n');
    const out = (await brief(r6, { RMT_SHARED_DIR: path.join(path.dirname(r6), 'shared') })).out;
    assert.match(out, /^Lock names: shared pixel-\* \(cross repos\), local db-migrations; task-<M> per task\./m);
  });
  await t.test('session-brief: custom state.status file', async () => {
    const r2 = repoWithConfig({ state: { status: 'docs/STATE.md' } });
    fs.mkdirSync(path.join(r2, 'docs'));
    fs.writeFileSync(path.join(r2, 'docs', 'STATE.md'), 'BLOCKED\n');
    assert.match((await brief(r2)).out, /STATUS line 1: BLOCKED/);
  });
  await t.test('session-brief: a usage endpoint that never answers does not hold the brief', async () => {
    const http = require('http');
    const server = http.createServer(() => {}); // never responds
    await new Promise((res) => server.listen(0, '127.0.0.1', res));
    try {
      const home = tmpRoot();
      fs.mkdirSync(path.join(home, '.claude'));
      fs.writeFileSync(path.join(home, '.claude', '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 't' } }));
      const r5 = repoWithConfig({ usage: { sessionPct: 10 } });
      fs.writeFileSync(path.join(r5, 'STATUS.md'), 'IN_PROGRESS\n');
      const start = Date.now();
      const r = await hook(
        'session-brief',
        { hook_event_name: 'SessionStart', session_id: 's10', cwd: r5 },
        {
          ...env,
          ...BLANK,
          HOME: home,
          USERPROFILE: home,
          AUTOPILOT_DIR: path.join(home, 'ap'),
          RMT_USAGE_JSON: '',
          AUTOPILOT_USAGE_JSON: '',
          RMT_NO_KEYCHAIN: '1',
          RMT_USAGE_CACHE: path.join(home, 'cache.json'),
          RMT_USAGE_URL: 'http://127.0.0.1:' + server.address().port + '/usage',
        },
        14000
      );
      const took = Date.now() - start;
      assert.match(r.out, /STATUS line 1: IN_PROGRESS/);
      assert.strictEqual(r.code, 0);
      assert.ok(took < 8000, 'took ' + took + ' ms');
    } finally {
      if (server.closeAllConnections) server.closeAllConnections();
      await new Promise((res) => server.close(res));
    }
  });
  await t.test('session-brief: subagent silent', async () => {
    const r = await hook('session-brief', { hook_event_name: 'SessionStart', session_id: 's9', cwd: repo, agent_id: 'w' }, env);
    assert.strictEqual(r.out, '');
  });
  await t.test('session-brief: without config silent', async () => {
    const r3 = tmpRepo();
    fs.writeFileSync(path.join(r3, 'STATUS.md'), 'IN_PROGRESS\n');
    assert.strictEqual((await brief(r3)).out, '');
  });
  await t.test('session-brief: land without mergedWorktrees adds nothing', async () => {
    assert.doesNotMatch((await brief(repo)).out, /Merged PRs/);
  });
  await t.test('session-brief: lists merged worktrees', async () => {
    const r4 = repoWithConfig();
    fs.writeFileSync(path.join(r4, 'STATUS.md'), 'IN_PROGRESS\n');
    execFileSync('git', ['-C', r4, 'worktree', 'add', '-b', 'feat-x', path.join(r4, 'worktrees', 'feat-x')], { stdio: 'ignore' });
    const sha = execFileSync('git', ['-C', r4, 'rev-parse', 'feat-x'], { encoding: 'utf8' }).trim();
    const script = path.join(path.dirname(r4), 'fakegh.js');
    fs.writeFileSync(script, 'console.log(JSON.stringify([{ headRefName: "feat-x", headRefOid: "' + sha + '", number: 1 }]));\n');
    assert.match((await brief(r4, { RMT_GH: script })).out, /Merged PRs with worktrees: feat-x; run rmt land --cleanup/);
  });
  const manyWorktrees = (n, cfg) => {
    const r = repoWithConfig(cfg);
    fs.writeFileSync(path.join(r, 'STATUS.md'), 'IN_PROGRESS\n');
    const gr = (...a) => execFileSync('git', ['-C', r, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    const prs = [];
    for (let i = 0; i < n; i++) {
      const sha = gr('commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', 'work ' + i);
      gr('worktree', 'add', '--no-checkout', '-b', 'feat-' + i, path.join(r, 'worktrees', 'feat-' + i), sha);
      prs.push({ headRefName: 'feat-' + i, headRefOid: sha, number: i + 1 });
    }
    const dir = path.dirname(r);
    const log = path.join(dir, 'gh.log');
    const script = path.join(dir, 'slowgh.js');
    fs.writeFileSync(
      script,
      "const fs=require('fs');const a=process.argv.slice(2);fs.appendFileSync(process.env.FAKE_GH_LOG,a.join(' ')+'\\n');" +
        "if(process.env.FAKE_GH_PID)fs.writeFileSync(process.env.FAKE_GH_PID,String(process.pid));" +
        "if(process.env.FAKE_GH_FAIL)process.exit(1);" +
        "Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,Number(process.env.FAKE_GH_MS||1500));" +
        "if(process.env.FAKE_GH_JUNK){console.log('not json');process.exit(0);}" +
        "if(a[1]==='view'){console.log(JSON.stringify({state:'MERGED'}));}else{console.log(process.env.FAKE_GH_PRS);}\n"
    );
    const calls = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean) : []);
    return { r, prs, e: { RMT_GH: script, FAKE_GH_LOG: log, FAKE_GH_PRS: JSON.stringify(prs) }, calls };
  };
  const SKIPPED = /^Merged-worktree check skipped \(.+\); run rmt land --cleanup to check again$/gm;

  await t.test('session-brief: many worktrees and a slow gh still give the full brief, with one gh call', async () => {
    const small = manyWorktrees(3);
    await brief(small.r, small.e);
    assert.strictEqual(small.calls().length, 1, small.calls().join('|'));
    const big = manyWorktrees(12);
    const start = Date.now();
    const out = (await brief(big.r, big.e)).out;
    const took = Date.now() - start;
    assert.match(out, /STATUS line 1: IN_PROGRESS/);
    assert.match(out, /Merged PRs with worktrees: feat-\d+(, feat-\d+){11}; run rmt land --cleanup/);
    assert.doesNotMatch(out, /skipped/);
    assert.strictEqual(big.calls().length, 1, big.calls().join('|'));
    assert.ok(took < 10000, 'took ' + took + ' ms');
  });
  await t.test('session-brief: a hanging gh is interrupted and the brief says the check was skipped', async () => {
    const m = manyWorktrees(4);
    const pidFile = path.join(path.dirname(m.r), 'gh.pid');
    const start = Date.now();
    const r = await hook('session-brief', { hook_event_name: 'SessionStart', session_id: 's9', cwd: m.r }, { ...env, ...m.e, FAKE_GH_MS: '30000', FAKE_GH_PID: pidFile }, 14000);
    const took = Date.now() - start;
    assert.strictEqual(r.code, 0);
    assert.match(r.out, /STATUS line 1: IN_PROGRESS/);
    assert.strictEqual((r.out.match(SKIPPED) || []).length, 1, r.out);
    assert.match(r.out, /skipped \(gh timed out after 4 s\)/);
    assert.doesNotMatch(r.out, /Merged PRs with worktrees/);
    assert.ok(took < 9000, 'took ' + took + ' ms');
    const pid = Number(fs.readFileSync(pidFile, 'utf8'));
    let alive = true;
    try {
      process.kill(pid, 0);
    } catch (e) {
      alive = false;
    }
    assert.ok(!alive, 'gh stub ' + pid + ' still running');
  });
  await t.test('session-brief: gh missing, failing or printing junk still gives the brief and one skipped line', async () => {
    const cases = [
      [{ RMT_GH: 'no-such-gh-here' }, /gh not found/],
      [{ FAKE_GH_FAIL: '1' }, /gh failed \(exit 1\)/],
      [{ FAKE_GH_JUNK: '1', FAKE_GH_MS: '1' }, /gh returned unreadable output/],
    ];
    for (const [extra, re] of cases) {
      const m = manyWorktrees(2);
      const out = (await brief(m.r, { ...m.e, ...extra })).out;
      assert.match(out, /STATUS line 1: IN_PROGRESS/);
      assert.strictEqual((out.match(SKIPPED) || []).length, 1, out);
      assert.match(out, re);
      assert.doesNotMatch(out, /Merged PRs with worktrees/);
    }
  });
  await t.test('session-brief: a reused branch name is not listed as merged', async () => {
    const m = manyWorktrees(2);
    const prs = [
      { headRefName: 'feat-0', headRefOid: 'a'.repeat(40), number: 1 },
      { headRefName: 'feat-1', headRefOid: 'b'.repeat(40), number: 2 },
      { headRefName: 'feat-1', headRefOid: m.prs[1].headRefOid, number: 3 },
    ];
    const out = (await brief(m.r, { ...m.e, FAKE_GH_MS: '1', FAKE_GH_PRS: JSON.stringify(prs) })).out;
    assert.match(out, /^Merged PRs with worktrees: feat-1; run rmt land --cleanup$/m);
    assert.doesNotMatch(out, /skipped/);
  });
  const PLAN_OPEN = '- [ ] M1 milestone\n  - [ ] T2 other\n- [ ] M3 parent\n';
  const MISSED_PR = [{ headRefName: 'feature/M1-T2-x', headRefOid: 'a'.repeat(40), number: 12 }];
  const missedRepo = ({ plan = null, idle = 0, cfg = {}, origin = true, prs = MISSED_PR, ms = '1' } = {}) => {
    const m = manyWorktrees(0, cfg);
    const gr = (...a) => execFileSync('git', ['-C', m.r, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    if (plan) fs.writeFileSync(path.join(m.r, 'PLAN.md'), plan);
    gr('add', '-A');
    gr('commit', '-m', 'files');
    if (origin) {
      const bare = path.join(path.dirname(m.r), 'origin.git');
      execFileSync('git', ['init', '--bare', bare], { stdio: 'ignore' });
      gr('remote', 'add', 'origin', bare);
    }
    for (let i = 0; i < idle; i++) {
      const date = new Date(Date.now() - 30 * 86400000).toISOString();
      const sha = execFileSync('git', ['-C', m.r, 'commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', 'old ' + i], { encoding: 'utf8', env: { ...process.env, GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date } }).trim();
      gr('branch', 'old-' + i, sha);
    }
    return { ...m, e: { ...m.e, FAKE_GH_MS: ms, FAKE_GH_PRS: JSON.stringify(prs) } };
  };
  const MISSED = /^Missed work: .*$/gm;
  const MISSED_SKIPPED = /^Missed-work check skipped \(.+\); run rmt status missed to check$/gm;

  await t.test('session-brief: missed-work line with both counts, with one, with none', async () => {
    const both = missedRepo({ plan: PLAN_OPEN, idle: 2 });
    const out = (await brief(both.r, both.e)).out;
    assert.match(out, /^Missed work: 1 PLAN item with merged work, not ticked, 2 branches idle 7\+ days; run rmt status missed$/m);
    assert.strictEqual(both.calls().length, 1, both.calls().join('|'));
    assert.doesNotMatch(out, /skipped/);
    const idleOnly = missedRepo({ plan: PLAN_OPEN, idle: 1, prs: [] });
    assert.match((await brief(idleOnly.r, idleOnly.e)).out, /^Missed work: 1 branch idle 7\+ days; run rmt status missed$/m);
    const planOnly = missedRepo({ plan: PLAN_OPEN });
    assert.match((await brief(planOnly.r, planOnly.e)).out, /^Missed work: 1 PLAN item with merged work, not ticked; run rmt status missed$/m);
    const none = missedRepo({ plan: PLAN_OPEN, prs: [] });
    const o = (await brief(none.r, none.e)).out;
    assert.strictEqual((o.match(MISSED) || []).length, 0, o);
    assert.strictEqual(none.calls().length, 1);
  });
  await t.test('session-brief: missed-work line keeps the merged-worktree line as it was', async () => {
    const m = missedRepo({ plan: PLAN_OPEN, idle: 1 });
    const gr = (...a) => execFileSync('git', ['-C', m.r, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    gr('worktree', 'add', '-b', 'feat-w', path.join(m.r, 'worktrees', 'feat-w'));
    const prs = [...MISSED_PR, { headRefName: 'feat-w', headRefOid: gr('rev-parse', 'feat-w'), number: 13 }];
    const out = (await brief(m.r, { ...m.e, FAKE_GH_PRS: JSON.stringify(prs) })).out;
    assert.match(out, /^Merged PRs with worktrees: feat-w; run rmt land --cleanup$/m);
    assert.match(out, /^Missed work: 1 PLAN item with merged work, not ticked, 1 branch idle 7\+ days; run rmt status missed$/m);
    assert.strictEqual(m.calls().length, 1, m.calls().join('|'));
  });
  await t.test('session-brief: nothing to check means no gh call and no extra line', async () => {
    const m = missedRepo();
    const out = (await brief(m.r, m.e)).out;
    assert.strictEqual(m.calls().length, 0);
    assert.doesNotMatch(out, /Missed work|Missed-work|skipped/);
  });
  await t.test('session-brief: a hanging gh keeps the brief, the idle count and one skipped line', async () => {
    const m = missedRepo({ plan: PLAN_OPEN, idle: 1, ms: '30000' });
    const start = Date.now();
    const r = await hook('session-brief', { hook_event_name: 'SessionStart', session_id: 's9', cwd: m.r }, { ...env, ...m.e }, 14000);
    assert.strictEqual(r.code, 0);
    assert.match(r.out, /STATUS line 1: IN_PROGRESS/);
    assert.match(r.out, /^Missed work: 1 branch idle 7\+ days; run rmt status missed$/m);
    assert.strictEqual((r.out.match(MISSED_SKIPPED) || []).length, 1, r.out);
    assert.match(r.out, /skipped \(gh timed out after 4 s\)/);
    assert.doesNotMatch(r.out, /Merged-worktree check skipped/);
    assert.strictEqual(m.calls().length, 1);
    assert.ok(Date.now() - start < 9000);
  });
  await t.test('session-brief: no origin means no gh call and no skipped line', async () => {
    const m = missedRepo({ plan: PLAN_OPEN, idle: 1, origin: false });
    const out = (await brief(m.r, m.e)).out;
    assert.strictEqual(m.calls().length, 0);
    assert.match(out, /^Missed work: 1 branch idle 7\+ days; run rmt status missed$/m);
    assert.doesNotMatch(out, /skipped/);
  });
  await t.test('session-brief: gh missing or failing adds no line when no worktree needed it', async () => {
    const m = missedRepo({ plan: PLAN_OPEN, idle: 1 });
    const failing = path.join(path.dirname(m.r), 'failgh.js');
    fs.writeFileSync(failing, 'process.exit(1);\n');
    for (const gh of ['no-such-gh-here', failing]) {
      const out = (await brief(m.r, { ...m.e, RMT_GH: gh })).out;
      assert.match(out, /^Missed work: 1 branch idle 7\+ days; run rmt status missed$/m);
      assert.doesNotMatch(out, /skipped/);
    }
  });
  await t.test('session-brief: local mode shows the idle count only', async () => {
    const m = missedRepo({ plan: PLAN_OPEN, idle: 1, cfg: { git: { mode: 'local' } } });
    const out = (await brief(m.r, m.e)).out;
    assert.strictEqual(m.calls().length, 0);
    assert.match(out, /^Missed work: 1 branch idle 7\+ days; run rmt status missed$/m);
    assert.doesNotMatch(out, /skipped/);
  });
  await t.test('session-brief: shows Models line and forceEffort override', async () => {
    const r5 = tmpRepo();
    fs.writeFileSync(path.join(r5, '.remontoire.json'), JSON.stringify({ models: { forceEffort: 'low' } }));
    fs.writeFileSync(path.join(r5, 'STATUS.md'), 'IN_PROGRESS\n');
    const out = (await brief(r5)).out;
    assert.match(out, /Models: low=haiku, medium=sonnet, high=opus/);
    assert.match(out, /OVERRIDE active: forceEffort=low/);
  });
  await t.test('session-brief: prunes stale sessions and sessionless locks', async () => {
    const r7 = repoWithConfig();
    fs.writeFileSync(path.join(r7, 'STATUS.md'), 'IN_PROGRESS\n');
    const c = { COORD_DIR: '', COORD_WHO: 'live' };
    runRmt(['coord', 'hello', 'w'], { cwd: r7, env: { ...c, COORD_WHO: 'ghost' } });
    runRmt(['coord', 'claim', 'task-X', 'x'], { cwd: r7, env: { ...c, COORD_WHO: 'gone' } });
    const old = new Date(Date.now() - 13 * 3600 * 1000);
    fs.utimesSync(path.join(r7, '.coord', 'sessions', 'ghost'), old, old);
    fs.utimesSync(path.join(r7, '.coord', 'locks', 'task-X', 'owner'), old, old);
    const out = (await brief(r7)).out;
    assert.match(out, /^Pruned from coord board \(stale for coord\.staleHours\): ghost, lock task-X \(gone\)$/m);
    assert.ok(!fs.existsSync(path.join(r7, '.coord', 'sessions', 'ghost')));
    assert.ok(!fs.existsSync(path.join(r7, '.coord', 'locks', 'task-X')));
    assert.doesNotMatch((await brief(r7)).out, /Pruned/);
  });
});

test('session-end', async (t) => {
  const setup = () => {
    const repo = repoWithConfig();
    const env = { COORD_DIR: '', COORD_WHO: 'w1', RMT_SESSION_ID: 'sid1' };
    runRmt(['coord', 'hello', 'w'], { cwd: repo, env });
    runRmt(['coord', 'claim', 'task-X', 'x'], { cwd: repo, env });
    return repo;
  };
  const end = (repo, sid, reason) =>
    hook('session-end', { hook_event_name: 'SessionEnd', session_id: sid, cwd: repo, reason }, { COORD_DIR: '', COORD_WHO: '', RMT_SESSION_ID: '', CLAUDE_CODE_SESSION_ID: '' });
  const has = (repo, ...p) => fs.existsSync(path.join(repo, '.coord', ...p));

  await t.test('says bye as the pinned name', async () => {
    const repo = setup();
    const r = await end(repo, 'sid1', 'prompt_input_exit');
    assert.strictEqual(r.out, '');
    assert.strictEqual(r.code, 0);
    assert.ok(!has(repo, 'sessions', 'w1'));
    assert.ok(!has(repo, 'locks', 'task-X'));
    assert.ok(!has(repo, 'sids', 'sid1'));
  });
  await t.test('keeps the session on clear and resume', async () => {
    const repo = setup();
    for (const reason of ['clear', 'resume']) await end(repo, 'sid1', reason);
    assert.ok(has(repo, 'sessions', 'w1'));
    assert.ok(has(repo, 'locks', 'task-X'));
  });
  await t.test('does nothing without a pin for the session', async () => {
    const repo = setup();
    runRmt(['coord', 'hello', 'w'], { cwd: repo, env: { COORD_DIR: '', COORD_WHO: 'main', RMT_SESSION_ID: '' } });
    await end(repo, 'other', 'logout');
    assert.ok(has(repo, 'sessions', 'w1'));
    assert.ok(has(repo, 'sessions', 'main'));
    assert.ok(has(repo, 'locks', 'task-X'));
  });
});

test('session-goal', async (t) => {
  const dir = tmpRoot();
  const env = { AUTOPILOT_DIR: dir, ANTHROPIC_API_KEY: '', ANTHROPIC_AUTH_TOKEN: '', CLAUDE_CODE_USE_BEDROCK: '', CLAUDE_CODE_USE_VERTEX: '', CLAUDE_CODE_USE_FOUNDRY: '' };
  const repo = repoWithConfig();
  const put = (sid, g) => fs.writeFileSync(path.join(dir, sid + '.goal.json'), typeof g === 'string' ? g : JSON.stringify(g));
  const run = (ev, sid, cwd = repo, x = {}) => hook('session-goal', { hook_event_name: ev, session_id: sid, cwd, ...x }, env);

  await t.test('session-goal: set goal on UserPromptSubmit', async () => {
    put('g1', { text: 'fix login', task: 'Task 3', check: 'npm test', setAt: 1, doneAt: null });
    const r = await run('UserPromptSubmit', 'g1');
    assert.strictEqual(r.out.trim(), 'Session goal: fix login (task: Task 3) (check: npm test). Stay on it; for unrelated requests, suggest a new session.');
  });
  await t.test('session-goal: text only', async () => {
    put('g1b', { text: 'fix login', setAt: 1 });
    assert.strictEqual((await run('UserPromptSubmit', 'g1b')).out.trim(), 'Session goal: fix login. Stay on it; for unrelated requests, suggest a new session.');
  });
  await t.test('session-goal: done goal', async () => {
    put('g2', { text: 'fix login', setAt: 1, doneAt: 2 });
    assert.strictEqual((await run('UserPromptSubmit', 'g2')).out.trim(), 'Session goal done: fix login. Wrap up: commit, STATUS line and handoff, suggest the next session, and end.');
  });
  await t.test('session-goal: no goal on UserPromptSubmit silent', async () => {
    assert.strictEqual((await run('UserPromptSubmit', 'none')).out, '');
  });
  await t.test('session-goal: no goal on SessionStart', async () => {
    assert.match((await run('SessionStart', 'none')).out, /^No session goal set\. Set one with rmt goal set "<text>" \[--task \.\.\.\] \[--check \.\.\.\] once the task is picked\./);
  });
  await t.test('session-goal: goal on SessionStart', async () => {
    assert.match((await run('SessionStart', 'g1')).out, /^Session goal: fix login/);
  });
  await t.test('session-goal: whitespace collapsed and fields cut to 200 chars', async () => {
    put('g3', { text: 'line one\n\n  line two\tend', task: 'T'.repeat(300), check: 'npm\ntest', setAt: 1, doneAt: null });
    const out = (await run('UserPromptSubmit', 'g3')).out.trim();
    assert.strictEqual(out.split('\n').length, 1, out);
    assert.ok(out.startsWith('Session goal: line one line two end (task: ' + 'T'.repeat(197) + '...) (check: npm test).'), out);
    put('g4', { text: 'a\nb', setAt: 1, doneAt: 2 });
    assert.match((await run('UserPromptSubmit', 'g4')).out.trim(), /^Session goal done: a b\. Wrap up/);
  });
  await t.test('session-goal: subagent silent', async () => {
    assert.strictEqual((await run('UserPromptSubmit', 'g1', repo, { agent_id: 'w' })).out, '');
  });
  await t.test('session-goal: without config silent', async () => {
    assert.strictEqual((await run('UserPromptSubmit', 'g1', tmpRepo())).out, '');
  });
  await t.test('session-goal: corrupt goal file treated as none', async () => {
    put('bad', '{nope');
    assert.strictEqual((await run('UserPromptSubmit', 'bad')).out, '');
    assert.match((await run('SessionStart', 'bad')).out, /No session goal set/);
  });
});

test('autopilot-compact', async (t) => {
  const dir = path.join(tmpRoot(), 'ap');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'c1'), '');
  const env = (u) => ({ ...BLANK, AUTOPILOT_DIR: dir, RMT_USAGE_JSON: u || use(30, 10), AUTOPILOT: '' });
  const ctx = (sid, pct, age = 0) => fs.writeFileSync(path.join(dir, sid + '.context'), JSON.stringify({ pct, at: Date.now() - age }));
  const uc = (sid, cwd, x = {}) =>
    hook('usage-context', { hook_event_name: 'PreToolUse', session_id: sid, cwd, tool_name: 'Agent', tool_input: { subagent_type: 'qa-runner' }, ...x }, env());
  const repo = repoWithConfig();
  fs.writeFileSync(path.join(repo, 'STATUS.md'), 'IN_PROGRESS\nHANDOFF 2026-11-26 (x): resume here\n');

  await t.test('checkpoint context at 65% with autopilot, once', async () => {
    ctx('c1', 65);
    const r = await uc('c1', repo);
    assert.match(JSON.parse(r.out).hookSpecificOutput.additionalContext, /Context 65% full: at the next step boundary write the STATUS handoff/);
    assert.ok(fs.existsSync(path.join(dir, 'c1.checkpoint')));
    assert.doesNotMatch((await uc('c1', repo)).out, /Context 65%/);
  });
  await t.test('no checkpoint at 50%', async () => {
    ctx('c1', 50);
    fs.rmSync(path.join(dir, 'c1.checkpoint'), { force: true });
    assert.doesNotMatch((await uc('c1', repo)).out, /Context \d+% full/);
  });
  await t.test('no checkpoint from an old context file', async () => {
    ctx('c1', 90, 11 * 60000);
    assert.doesNotMatch((await uc('c1', repo)).out, /Context \d+% full/);
  });
  await t.test('no checkpoint without autopilot', async () => {
    ctx('c2', 90);
    assert.doesNotMatch((await uc('c2', repo)).out, /Context \d+% full/);
  });
  await t.test('no checkpoint for a subagent', async () => {
    ctx('c1', 90);
    assert.doesNotMatch((await uc('c1', repo, { agent_id: 'w' })).out, /Context \d+% full/);
  });
  await t.test('no checkpoint with compactAt 0', async () => {
    ctx('c1', 90);
    assert.doesNotMatch((await uc('c1', repoWithConfig({ autopilot: { compactAt: 0 } }))).out, /Context \d+% full/);
  });
  await t.test('checkpoint never turns an allow into a deny', async () => {
    ctx('c1', 90);
    fs.rmSync(path.join(dir, 'c1.checkpoint'), { force: true });
    const r = await uc('c1', repo);
    assert.doesNotMatch(r.out, /deny/);
  });
  await t.test('checkpoint rides on a hand-back prompt', async () => {
    ctx('c1', 90);
    fs.rmSync(path.join(dir, 'c1.checkpoint'), { force: true });
    const r = await hook('usage-context', { hook_event_name: 'UserPromptSubmit', session_id: 'c1', cwd: repo, prompt: '<task-notification>' }, env());
    assert.match(r.out, /^Session usage 5h: 30%.*Context 90% full/);
  });

  const pre = (sid, cwd, x = {}) => hook('autopilot-compact', { hook_event_name: 'PreCompact', trigger: 'auto', session_id: sid, cwd, ...x }, env());
  await t.test('PreCompact prints the summary instructions with autopilot', async () => {
    const r = await pre('c1', repo);
    assert.match(r.out, /latest STATUS handoff line verbatim/);
    assert.match(r.out, /last commit SHA/);
  });
  await t.test('PreCompact silent without autopilot, for a subagent, without config', async () => {
    assert.strictEqual((await pre('c2', repo)).out, '');
    assert.strictEqual((await pre('c1', repo, { agent_id: 'w' })).out, '');
    assert.strictEqual((await pre('c1', tmpRepo())).out, '');
  });
  const start = (sid, source, cwd = repo) => hook('autopilot-compact', { hook_event_name: 'SessionStart', source, session_id: sid, cwd }, env());
  await t.test('SessionStart compact prints the reload text and removes the marker', async () => {
    fs.writeFileSync(path.join(dir, 'c1.checkpoint'), '');
    const r = await start('c1', 'compact');
    assert.match(r.out, /Context was compacted during autopilot\. Re-read the STATUS\.md handoff, run rmt goal status and rmt coord status, check running workers, then continue the plan\./);
    assert.match(r.out, /IN_PROGRESS/);
    assert.match(r.out, /resume here/);
    assert.ok(!fs.existsSync(path.join(dir, 'c1.checkpoint')));
  });
  await t.test('SessionStart startup, or compact without autopilot, prints nothing', async () => {
    assert.strictEqual((await start('c1', 'startup')).out, '');
    assert.strictEqual((await start('c2', 'compact')).out, '');
  });
});

test('autopilot pause record', async (t) => {
  const repo = repoWithConfig();
  const dir = path.join(tmpRoot(), 'ap');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'k1'), '');
  const env = (u) => ({ ...BLANK, AUTOPILOT_DIR: dir, AUTOPILOT_PAD_SECONDS: '0', RMT_USAGE_JSON: u, AUTOPILOT: '' });
  const prompt = (sid, u, p = 'hi') => hook('usage-context', { hook_event_name: 'UserPromptSubmit', session_id: sid, cwd: repo, prompt: p }, env(u));
  const pauseFile = (sid) => path.join(dir, sid + '.pause');
  const writeExpired = (sid) => fs.writeFileSync(pauseFile(sid), JSON.stringify({ kind: '5h', until: new Date(Date.now() - 1000).toISOString(), at: new Date().toISOString(), pct: 97 }));

  await t.test('user prompt with autopilot on gets the usage line', async () => {
    assert.match((await prompt('k1', use(30, 10, 3600))).out, /^Session usage 5h: 30%/);
  });
  await t.test('user prompt without autopilot and no pause stays silent', async () => {
    assert.strictEqual((await prompt('k0', use(30, 10, 3600))).out, '');
  });
  await t.test('pause is stored with its expiry in the message', async () => {
    const r = await prompt('k1', use(97, 10, 3600));
    assert.match(r.out, /paused until \d\d:\d\d; after that time this pause no longer applies: run `rmt usage` before obeying it/);
    const p = JSON.parse(fs.readFileSync(pauseFile('k1'), 'utf8'));
    assert.strictEqual(p.kind, '5h');
    assert.strictEqual(p.pct, 97);
    assert.ok(p.until && p.at);
  });
  await t.test('after the reset with low usage the resume is announced once', async () => {
    writeExpired('k1');
    const r = await prompt('k1', use(10, 10, -60));
    assert.match(r.out, /5h reset passed \(now 10%\)\. Autopilot resumed: the earlier pause no longer applies; continue from the STATUS handoff\./);
    assert.ok(!fs.existsSync(pauseFile('k1')));
    assert.doesNotMatch((await prompt('k1', use(10, 10, 3600))).out, /reset passed/);
  });
  await t.test('after the reset with high usage the pause is not lifted', async () => {
    writeExpired('k1');
    const r = await prompt('k1', use(96, 10, -60));
    assert.match(r.out, /reset passed but usage is still 96%/);
    assert.doesNotMatch(r.out, /Autopilot resumed/);
  });
  await t.test('after the reset with stale usage the pause is called expired', async () => {
    const home = tmpRoot();
    writeExpired('k8');
    const r = await hook('usage-context', { hook_event_name: 'UserPromptSubmit', session_id: 'k8', cwd: repo, prompt: 'hi' }, { ...BLANK, AUTOPILOT_DIR: dir, RMT_USAGE_JSON: '', AUTOPILOT_USAGE_JSON: '', AUTOPILOT: '', RMT_NO_KEYCHAIN: '1', HOME: home, USERPROFILE: home });
    assert.match(r.out, /pause expired at \d\d:\d\d.*run `rmt usage` before obeying it/);
  });
  await t.test('PreToolUse also announces the resume', async () => {
    writeExpired('k1');
    const r = await hook('usage-context', { hook_event_name: 'PreToolUse', session_id: 'k1', cwd: repo, tool_name: 'Agent', tool_input: { subagent_type: 'qa-runner' } }, env(use(10, 10, 3600)));
    assert.match(r.out, /Autopilot resumed/);
    assert.ok(!fs.existsSync(pauseFile('k1')));
  });
  await t.test('weekly stop is stored as its own kind', async () => {
    await prompt('k1', use(20, 95, 3600));
    assert.strictEqual(JSON.parse(fs.readFileSync(pauseFile('k1'), 'utf8')).kind, '7d');
  });
  await t.test('a pause record makes user prompts speak even with autopilot off', async () => {
    fs.writeFileSync(pauseFile('k9'), JSON.stringify({ kind: '5h', until: new Date(Date.now() + 3600000).toISOString(), at: new Date().toISOString(), pct: 97 }));
    assert.match((await prompt('k9', use(30, 10, 3600))).out, /^Session usage 5h: 30%/);
  });
  await t.test('wake fire is logged and clears the pause', async () => {
    fs.writeFileSync(path.join(dir, 'k2'), '');
    fs.writeFileSync(pauseFile('k2'), JSON.stringify({ kind: '5h', until: new Date().toISOString(), at: new Date().toISOString(), pct: 97 }));
    const r = await hook('autopilot-resume', { hook_event_name: 'Stop', session_id: 'k2', cwd: repo }, env(use(85, 10, 3)));
    assert.strictEqual(r.code, 2);
    const w = JSON.parse(fs.readFileSync(path.join(dir, 'k2.wake'), 'utf8'));
    assert.ok(w.scheduledAt && w.fireAt && w.firedAt);
    assert.ok(!fs.existsSync(pauseFile('k2')));
  });
  await t.test('a Stop while the pause is pending reschedules the wake from the pause', async () => {
    fs.writeFileSync(path.join(dir, 'k4'), '');
    fs.writeFileSync(pauseFile('k4'), JSON.stringify({ kind: '5h', until: new Date(Date.now() + 2000).toISOString(), at: new Date().toISOString(), pct: 97 }));
    const r = await hook('autopilot-resume', { hook_event_name: 'Stop', session_id: 'k4', cwd: repo }, env(use(20, 10, 3600)));
    assert.strictEqual(r.code, 2);
    const w = JSON.parse(fs.readFileSync(path.join(dir, 'k4.wake'), 'utf8'));
    assert.ok(w.scheduledAt && w.firedAt);
    assert.ok(!fs.existsSync(pauseFile('k4')));
  });
  await t.test('a cancelled wake is logged', async () => {
    fs.writeFileSync(path.join(dir, 'k3'), '');
    const bg = hook('autopilot-resume', { hook_event_name: 'Stop', session_id: 'k3', cwd: repo }, env(use(85, 10, 8)));
    for (let i = 0; i < 40 && !fs.existsSync(path.join(dir, 'k3.wake')); i++) await sleep(100);
    const w0 = JSON.parse(fs.readFileSync(path.join(dir, 'k3.wake'), 'utf8'));
    assert.ok(w0.scheduledAt && w0.fireAt && !w0.firedAt);
    await hook('autopilot-resume', { hook_event_name: 'UserPromptSubmit', session_id: 'k3', cwd: repo, prompt: 'user' }, env(use(85, 10, 8)));
    assert.strictEqual((await bg).code, 0);
    const w = JSON.parse(fs.readFileSync(path.join(dir, 'k3.wake'), 'utf8'));
    assert.ok(w.cancelledAt && w.reason && !w.firedAt);
  });
});

test('usage-context: thresholds on ordinary prompts', async (t) => {
  const repo = repoWithConfig();
  const dir = path.join(tmpRoot(), 'ap');
  fs.mkdirSync(dir, { recursive: true });
  const env = (u) => ({ ...BLANK, AUTOPILOT_DIR: dir, RMT_USAGE_JSON: u, AUTOPILOT: '' });
  const prompt = (sid, u, cwd = repo, p = 'hi') => hook('usage-context', { hook_event_name: 'UserPromptSubmit', session_id: sid, cwd, prompt: p }, env(u));

  await t.test('silent below the hand-off threshold', async () => {
    assert.strictEqual((await prompt('t1', use(79, 10, 3600))).out, '');
  });
  await t.test('one line per threshold crossed', async () => {
    assert.match((await prompt('t2', use(82, 10, 3600))).out, /^Session usage 5h: 82%/);
    assert.strictEqual((await prompt('t2', use(85, 10, 3600))).out, '');
    assert.match((await prompt('t2', use(91, 10, 3600))).out, /^Session usage 5h: 91%/);
    assert.strictEqual((await prompt('t2', use(93, 10, 3600))).out, '');
    assert.match((await prompt('t2', use(96, 10, 3600))).out, /^Session usage 5h: 96%/);
    assert.strictEqual((await prompt('t2', use(97, 10, 3600))).out, '');
  });
  await t.test('a jump past several thresholds prints once', async () => {
    assert.match((await prompt('t3', use(92, 10, 3600))).out, /^Session usage 5h: 92%/);
    assert.strictEqual((await prompt('t3', use(93, 10, 3600))).out, '');
  });
  await t.test('a new 5h window starts again', async () => {
    assert.match((await prompt('t4', use(85, 10, -60))).out, /^Session usage 5h: 85%/);
    assert.match((await prompt('t4', use(85, 10, 3600))).out, /^Session usage 5h: 85%/);
  });
  await t.test('thresholds come from config', async () => {
    const r = repoWithConfig({ usage: { contextAt: [50, 70, 85] } });
    assert.match((await prompt('t5', use(72, 10, 3600), r)).out, /^Session usage 5h: 72%/);
    assert.strictEqual((await prompt('t5', use(80, 10, 3600), r)).out, '');
  });
  await t.test('sessions are tracked apart', async () => {
    assert.match((await prompt('t6', use(85, 10, 3600))).out, /^Session usage 5h: 85%/);
    assert.match((await prompt('t7', use(85, 10, 3600))).out, /^Session usage 5h: 85%/);
  });
  await t.test('no usage reading stays silent', async () => {
    const home = tmpRoot();
    const r = await hook('usage-context', { hook_event_name: 'UserPromptSubmit', session_id: 't8', cwd: repo, prompt: 'hi' }, { ...BLANK, AUTOPILOT_DIR: dir, RMT_USAGE_JSON: '', AUTOPILOT_USAGE_JSON: '', AUTOPILOT: '', RMT_NO_KEYCHAIN: '1', HOME: home, USERPROFILE: home });
    assert.strictEqual(r.out, '');
  });
  await t.test('hand-back still prints every time', async () => {
    assert.match((await prompt('t9', use(30, 10, 3600), repo, '<task-notification>')).out, /^Session usage 5h: 30%/);
    assert.match((await prompt('t9', use(30, 10, 3600), repo, '<task-notification>')).out, /^Session usage 5h: 30%/);
  });
  await t.test('autopilot prints on every prompt', async () => {
    fs.writeFileSync(path.join(dir, 't10'), '');
    assert.match((await prompt('t10', use(30, 10, 3600))).out, /^Session usage 5h: 30%/);
    assert.match((await prompt('t10', use(30, 10, 3600))).out, /^Session usage 5h: 30%/);
  });
});

test('usage-context: SendMessage', async (t) => {
  const repo = repoWithConfig();
  const dir = path.join(tmpRoot(), 'ap');
  fs.mkdirSync(dir, { recursive: true });
  const env = (u) => ({ ...BLANK, AUTOPILOT_DIR: dir, RMT_USAGE_JSON: u, AUTOPILOT: '' });
  const send = (sid, e, cwd = repo, to = 'a1b2c3') =>
    hook('usage-context', { hook_event_name: 'PreToolUse', session_id: sid, cwd, tool_name: 'SendMessage', tool_input: { to, message: 'continue' } }, e);
  const out = (r) => JSON.parse(r.out).hookSpecificOutput;

  await t.test('warns at 95% and never denies', async () => {
    const o = out(await send('s1', env(use(95, 10))));
    assert.strictEqual(o.permissionDecision, undefined);
    assert.match(o.additionalContext, /^Session usage 5h: 95%/);
  });
  await t.test('autopilot limit warns instead of denying', async () => {
    fs.writeFileSync(path.join(dir, 's2'), '');
    const o = out(await send('s2', env(use(85, 10))));
    assert.strictEqual(o.permissionDecision, undefined);
    assert.match(o.additionalContext, /pause/);
  });
  await t.test('forceEffort is not checked', async () => {
    const rLow = tmpRepo();
    fs.writeFileSync(path.join(rLow, '.remontoire.json'), JSON.stringify({ models: { forceEffort: 'low' } }));
    const o = out(await send('s3', env(use(20, 10)), rLow));
    assert.strictEqual(o.permissionDecision, undefined);
    assert.match(o.additionalContext, /^Session usage 5h: 20%/);
  });
  await t.test('spent budget warns instead of denying', async () => {
    const usd = repoWithConfig({ usage: { sessionUsd: 5 } });
    fs.writeFileSync(path.join(dir, 's4.cost'), '5.2');
    const api = { ...BLANK, AUTOPILOT_DIR: dir, AUTOPILOT: '', ANTHROPIC_API_KEY: 'x', RMT_USAGE_JSON: '', AUTOPILOT_USAGE_JSON: '', RMT_NO_KEYCHAIN: '1' };
    const o = out(await send('s4', api, usd));
    assert.strictEqual(o.permissionDecision, undefined);
    assert.match(o.additionalContext, /^Session budget spent/);
  });
  await t.test('autopilot without usage warns instead of denying', async () => {
    const home = tmpRoot();
    fs.writeFileSync(path.join(dir, 's5'), '');
    const o = out(await send('s5', { ...BLANK, AUTOPILOT_DIR: dir, RMT_USAGE_JSON: '', AUTOPILOT_USAGE_JSON: '', AUTOPILOT: '', RMT_NO_KEYCHAIN: '1', HOME: home, USERPROFILE: home }));
    assert.strictEqual(o.permissionDecision, undefined);
    assert.match(o.additionalContext, /usage unavailable/);
  });
  await t.test('messages to other sessions stay silent', async () => {
    assert.strictEqual((await send('s6', env(use(95, 10)), repo, 'local_3be8ff60-a1fb')).out, '');
  });
});
