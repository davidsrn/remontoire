const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { tmpRoot, tmpRepo, runRmt } = require('./helpers');
const { hook, repoWithConfig } = require('./hook-helpers');

const HOOKS = ['usage-context', 'cache-keepalive', 'autopilot-resume', 'broadcast-inbox', 'session-brief', 'session-goal', 'autopilot-compact', 'session-end'];

test('malformed input silent', async () => {
  for (const name of HOOKS) {
    const r = await hook(name, 'not json');
    assert.strictEqual(r.out, '', name);
    assert.strictEqual(r.code, 0, name);
  }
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
