const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { spawnSync, execFileSync } = require('child_process');
const { tmpRepo, runRmt } = require('./helpers');
const { loadConfig } = require('../lib/config');

const ROOT = path.resolve(__dirname, '..');
const NAMES = fs.readdirSync(path.join(ROOT, 'hooks')).filter((f) => f.endsWith('.js') && f !== '_io.js').map((f) => f.slice(0, -3));

function repoWith(cfg) {
  const repo = tmpRepo();
  fs.writeFileSync(path.join(repo, '.remontoire.json'), JSON.stringify(cfg));
  fs.writeFileSync(path.join(repo, 'STATUS.md'), 'IN_PROGRESS\nHANDOFF 2026-11-24 (x): brief me\n');
  return repo;
}

function run(hook, input, env = {}, args = []) {
  const r = spawnSync('node', [path.join(ROOT, 'hooks', hook + '.js'), ...args], {
    input: JSON.stringify(input),
    encoding: 'utf8',
    env: { ...process.env, COPILOT_CLI: '', RMT_DISABLED_HOOKS: '', ...env },
  });
  return { out: r.stdout, code: r.status };
}

const start = (repo) => ({ hook_event_name: 'SessionStart', session_id: 'dis1', cwd: repo });

test('hooks.disabled defaults to an empty list and loads from the config file', () => {
  assert.deepStrictEqual(loadConfig(tmpRepo()).config.hooks.disabled, []);
  assert.deepStrictEqual(loadConfig(repoWith({ hooks: { disabled: ['session-brief'] } })).config.hooks.disabled, ['session-brief']);
});

test('every hook script checks the off-switch', () => {
  for (const n of NAMES) {
    assert.match(fs.readFileSync(path.join(ROOT, 'hooks', n + '.js'), 'utf8'), /\bdisabled\(/, n);
  }
});

test('session-brief speaks until disabled by config or env', () => {
  const repo = repoWith({});
  assert.match(run('session-brief', start(repo)).out, /brief me/);
  const byCfg = run('session-brief', start(repoWith({ hooks: { disabled: ['session-brief'] } })));
  assert.strictEqual(byCfg.out, '');
  assert.strictEqual(byCfg.code, 0);
  const byEnv = run('session-brief', start(repo), { RMT_DISABLED_HOOKS: 'session-goal, session-brief' });
  assert.strictEqual(byEnv.out, '');
  assert.strictEqual(byEnv.code, 0);
});

test('the env list is merged with the config list and other hooks stay on', () => {
  const repo = repoWith({ hooks: { disabled: ['session-goal'] } });
  assert.strictEqual(run('session-goal', start(repo), { RMT_DISABLED_HOOKS: 'cache-keepalive' }).out, '');
  assert.match(run('session-brief', start(repo), { RMT_DISABLED_HOOKS: 'cache-keepalive' }).out, /brief me/);
});

test('a disabled guard allows what it would deny', () => {
  const repo = repoWith({ git: { mode: 'local' } });
  fs.writeFileSync(path.join(repo, 'Foo.kt'), 'x\n');
  execFileSync('git', ['-C', repo, 'add', 'Foo.kt']);
  const input = { tool_name: 'Bash', cwd: repo, tool_input: { command: 'git commit -m x' } };
  assert.match(run('guard-protected-commit', input).out, /deny/);
  assert.strictEqual(run('guard-protected-commit', input, { RMT_DISABLED_HOOKS: 'guard-protected-commit' }).out, '');
});

test('disabled hooks print the harmless no-op for Antigravity', () => {
  const repo = repoWith({});
  const env = { RMT_DISABLED_HOOKS: 'session-brief,guard-protected-commit' };
  assert.strictEqual(run('session-brief', { hookEventName: 'SessionStart', conversationId: 'a1', workspacePaths: [repo] }, env, ['--antigravity']).out, '{}');
  const pre = { hookEventName: 'PreToolUse', conversationId: 'a1', workspacePaths: [repo], toolCall: { args: { CommandLine: 'git commit -m x' } } };
  assert.strictEqual(run('guard-protected-commit', pre, env, ['--antigravity']).out, '{"decision":"allow"}');
});

test('rmt config validates hooks.disabled', () => {
  const repo = tmpRepo();
  const set = (v) => runRmt(['config', 'set', 'hooks.disabled', v], { cwd: repo });
  assert.strictEqual(set('cache-keepalive,broadcast-inbox').code, 0);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(repo, '.remontoire.json'), 'utf8')).hooks.disabled, ['cache-keepalive', 'broadcast-inbox']);
  const bad = set('[1,2]');
  assert.strictEqual(bad.code, 2);
  assert.match(bad.stderr, /hooks\.disabled must be an array of strings/);
});
