const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { spawnSync, execFileSync } = require('child_process');
const { tmpRepo } = require('./helpers');

const ROOT = path.resolve(__dirname, '..');

function fixture(name, cwd) {
  const raw = fs.readFileSync(path.join(__dirname, 'fixtures', 'hosts', name + '.json'), 'utf8');
  return raw.replace('__CWD__', JSON.stringify(cwd).slice(1, -1));
}

function run(hook, input, args = [], env = {}) {
  const r = spawnSync('node', [path.join(ROOT, 'hooks', hook + '.js'), ...args], {
    input,
    encoding: 'utf8',
    env: { ...process.env, COORD_DIR: '', BROADCAST_DIR: '', COPILOT_CLI: '', ...env },
  });
  return { out: r.stdout, code: r.status };
}

function repoWithConfig(branch) {
  const repo = tmpRepo(branch ? { branch } : {});
  fs.mkdirSync(path.join(repo, '.claude'));
  fs.writeFileSync(path.join(repo, '.claude', 'remontoire.json'), '{}');
  fs.writeFileSync(path.join(repo, 'STATUS.md'), 'IN_PROGRESS\nHANDOFF 2026-11-24 (x): brief me\n');
  return repo;
}

const SHAPES = {
  codex: { flag: ['--host=codex'], fx: 'codex-session-start', inject: (o) => o, noop: '' },
  cursor: { flag: ['--host=cursor'], fx: 'cursor-session-start', inject: (o) => JSON.parse(o).additional_context, noop: '{}' },
  copilot: { flag: ['--host=copilot'], fx: 'copilot-session-start', inject: (o) => JSON.parse(o).additionalContext, noop: '' },
};

for (const [host, s] of Object.entries(SHAPES)) {
  test('io adapter: ' + host, async (t) => {
    const repo = repoWithConfig();
    await t.test('session-brief injects without model lines', () => {
      const r = run('session-brief', fixture(s.fx, repo), s.flag);
      assert.strictEqual(r.code, 0);
      const text = s.inject(r.out);
      assert.match(text, /STATUS line 1: IN_PROGRESS/);
      assert.doesNotMatch(text, /Models:|OVERRIDE active/);
    });
    await t.test('session-brief without config is noop', () => {
      const r = run('session-brief', fixture(s.fx, tmpRepo()), s.flag);
      assert.strictEqual(r.out, s.noop);
    });
    await t.test('session-goal injects the goal line', () => {
      const r = run('session-goal', fixture(s.fx, repo), s.flag);
      assert.match(s.inject(r.out), /No session goal set/);
    });
    await t.test('session-goal without config is noop', () => {
      const r = run('session-goal', fixture(s.fx, tmpRepo()), s.flag);
      assert.strictEqual(r.out, s.noop);
    });
  });
}

test('io adapter: claude keeps the model lines', () => {
  const repo = repoWithConfig();
  const r = run('session-brief', JSON.stringify({ hook_event_name: 'SessionStart', session_id: 's1', cwd: repo }));
  assert.match(r.out, /Models: low=/);
});

test('io adapter: copilot detected by COPILOT_CLI', async (t) => {
  const repo = repoWithConfig();
  await t.test('session-brief uses top level additionalContext', () => {
    const r = run('session-brief', fixture('copilot-session-start', repo), [], { COPILOT_CLI: '1' });
    assert.match(JSON.parse(r.out).additionalContext, /STATUS line 1/);
  });
  for (const h of ['usage-context', 'cache-keepalive', 'autopilot-resume', 'autopilot-compact']) {
    await t.test(h + ' is silent', () => {
      const r = run(h, fixture('copilot-session-start', repo), [], { COPILOT_CLI: '1' });
      assert.strictEqual(r.out, '');
      assert.strictEqual(r.code, 0);
    });
  }
  const main = tmpRepo();
  fs.mkdirSync(path.join(main, '.claude'));
  fs.writeFileSync(path.join(main, '.claude', 'remontoire.json'), JSON.stringify({ git: { mode: 'local' } }));
  fs.writeFileSync(path.join(main, 'Foo.kt'), 'x\n');
  execFileSync('git', ['-C', main, 'add', 'Foo.kt']);
  await t.test('guard deny is the flat shape', () => {
    const r = run('guard-protected-commit', fixture('copilot-pre-tool-use-bash', main), [], { COPILOT_CLI: '1' });
    const o = JSON.parse(r.out);
    assert.strictEqual(o.permissionDecision, 'deny');
    assert.ok(o.permissionDecisionReason);
    assert.strictEqual(o.hookSpecificOutput, undefined);
  });
  await t.test('guard allow prints nothing', () => {
    const input = fixture('copilot-pre-tool-use-bash', main).replace('git commit -m x', 'git status');
    const r = run('guard-protected-commit', input, [], { COPILOT_CLI: '1' });
    assert.strictEqual(r.out, '');
  });
});
