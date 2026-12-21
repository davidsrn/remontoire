const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { tmpRoot, tmpRepo } = require('./helpers');
const { BLANK, hook, repoWithConfig, use, sleep } = require('./hook-helpers');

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

test('autopilot-resume: stops waking a session that makes no progress', async (t) => {
  const repo = repoWithConfig();
  const dir = path.join(tmpRoot(), 'ap');
  fs.mkdirSync(dir, { recursive: true });
  const log = path.join(tmpRoot(), 'notify.txt');
  const env = { ...BLANK, AUTOPILOT_DIR: dir, AUTOPILOT_PAD_SECONDS: '0', AUTOPILOT: '', LOG: log.replace(/\\/g, '/'), RMT_ON_NOTIFY: 'echo "$RMT_STOP_REASON" >> "$LOG"' };
  const run = (ev, sid, x = {}) => hook('autopilot-resume', { hook_event_name: ev, session_id: sid, cwd: repo, ...x }, { ...env, RMT_USAGE_JSON: use(85, 10, 1) });
  const evs = (sid) => fs.readFileSync(path.join(dir, sid + '.events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l).ev);
  const WARN = /Nothing in the repo changed since the last wake/;
  fs.writeFileSync(path.join(dir, 's1'), '');
  fs.writeFileSync(path.join(dir, 's2'), '');

  await t.test('first wake has no warning', async () => {
    const r = await run('Stop', 's1');
    assert.strictEqual(r.code, 2);
    assert.doesNotMatch(r.out, WARN);
  });
  await t.test('second wake without a change warns, a new handoff does not count', async () => {
    fs.writeFileSync(path.join(repo, 'STATUS.md'), 'IN_PROGRESS\nHANDOFF: still paused\n');
    const r = await run('Stop', 's1');
    assert.strictEqual(r.code, 2);
    assert.match(r.out, WARN);
  });
  await t.test('third time it does not wake, logs and notifies', async () => {
    const r = await run('Stop', 's1');
    assert.strictEqual(r.code, 0, r.out);
    assert.strictEqual(evs('s1').pop(), 'stalled');
    assert.strictEqual(fs.readFileSync(log, 'utf8').trim(), 'stalled');
    assert.match(JSON.parse(fs.readFileSync(path.join(dir, 's1.wake'), 'utf8')).reason, /no progress/);
  });
  await t.test('a prompt from the user starts over', async () => {
    await run('UserPromptSubmit', 's1', { prompt: 'go on' });
    const r = await run('Stop', 's1');
    assert.strictEqual(r.code, 2);
    assert.doesNotMatch(r.out, WARN);
  });
  await t.test('its own wake message and a keepalive do not start over', async () => {
    await run('UserPromptSubmit', 's1', { prompt: '[autopilot-resume] The 5h usage window has reset.' });
    await run('UserPromptSubmit', 's1', { prompt: '[cache-keepalive] reply ok' });
    assert.match((await run('Stop', 's1')).out, WARN);
  });
  await t.test('an edited file counts as progress', async () => {
    fs.writeFileSync(path.join(repo, 'README.md'), 'changed\n');
    const r = await run('Stop', 's1');
    assert.strictEqual(r.code, 2);
    assert.doesNotMatch(r.out, WARN);
  });
  await t.test('running background tasks count as progress', async () => {
    const x = { background_tasks: [{ id: 'a', status: 'running' }] };
    await run('Stop', 's2', x);
    assert.doesNotMatch((await run('Stop', 's2', x)).out, WARN);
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
