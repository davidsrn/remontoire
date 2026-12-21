const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { tmpRoot, tmpRepo, runRmt } = require('./helpers');
const { hook, repoWithConfig, sleep } = require('./hook-helpers');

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
  await t.test('broadcast: no listener in claude -p, messages still arrive on tool calls', async () => {
    const P = { CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' };
    assert.strictEqual((await hook('broadcast-inbox', { hook_event_name: 'Stop', session_id: 'b1', cwd: repo }, { ...env, ...P }, 10000)).code, 0);
    rmt(['say', 'print mode']);
    assert.match((await inbox('PostToolUse', 'b1', {}, P)).out, /print mode/);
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
