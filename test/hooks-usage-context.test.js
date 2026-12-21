const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { tmpRoot, tmpRepo } = require('./helpers');
const { BLANK, hook, repoWithConfig, use, sleep } = require('./hook-helpers');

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
