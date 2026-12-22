const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { tmpRoot, tmpRepo } = require('./helpers');
const { BLANK, hook, repoWithConfig, sleep } = require('./hook-helpers');

test('keepalive', async (t) => {
  const repo = repoWithConfig();
  const env = { ...BLANK, KEEPALIVE_DIR: path.join(tmpRoot(), 'ka'), KEEPALIVE_SECONDS: '1' };
  const ka = (ev, x = {}, sid = 's1', e = env) => hook('cache-keepalive', { hook_event_name: ev, session_id: sid, cwd: repo, ...x }, e);
  const BG = { background_tasks: [{ id: 'a1', type: 'agent', status: 'running' }] };

  await t.test('keepalive: stop with no background tasks stays quiet', async () => {
    assert.strictEqual((await ka('Stop', { background_tasks: [] })).code, 0);
  });
  await t.test('keepalive: does not wait in claude -p', async () => {
    assert.strictEqual((await ka('Stop', BG, 'pm', { ...env, CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' })).code, 0);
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
