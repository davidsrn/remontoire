const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { spawnSync, execFileSync } = require('child_process');
const { tmpRoot, tmpRepo, runRmt } = require('./helpers');

const ROOT = path.resolve(__dirname, '..');

function runAgyHook(name, input, env = {}) {
  const r = spawnSync('node', [path.join(ROOT, 'hooks', name + '.js'), '--antigravity'], {
    input: typeof input === 'string' ? input : JSON.stringify(input),
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
  return { stdout: r.stdout, stderr: r.stderr, code: r.status };
}

test('root plugin.json uses only allowed Antigravity fields and existing logo', () => {
  const p = JSON.parse(fs.readFileSync(path.join(ROOT, 'plugin.json'), 'utf8'));
  const allowed = new Set(['name', 'description', 'logo', 'suggestedPrompts', 'displayName', 'version', 'author', 'homepage', 'repository', 'disabled']);
  for (const k of Object.keys(p)) assert.ok(allowed.has(k), 'unexpected key: ' + k);
  assert.strictEqual(p.name, 'rmt');
  assert.ok(p.logo && fs.existsSync(path.join(ROOT, p.logo)), 'logo file missing');
});

test('root hooks.json follows Antigravity schema and references existing files', () => {
  const h = JSON.parse(fs.readFileSync(path.join(ROOT, 'hooks.json'), 'utf8'));
  const block = h.rmt;
  assert.ok(block && typeof block === 'object');
  for (const ev of ['PreToolUse', 'SessionStart', 'PreInvocation', 'Stop']) {
    assert.ok(Array.isArray(block[ev]), 'missing event ' + ev);
  }
  const cmds = [
    ...block.PreToolUse.flatMap((g) => g.hooks.map((x) => x.command)),
    ...block.SessionStart.map((x) => x.command),
    ...block.PreInvocation.map((x) => x.command),
    ...block.Stop.map((x) => x.command),
  ];
  for (const c of cmds) {
    const m = /^node (hooks\/[\w-]+\.js) --antigravity$/.exec(c);
    assert.ok(m, 'bad command: ' + c);
    assert.ok(fs.existsSync(path.join(ROOT, m[1])), 'missing ' + m[1]);
  }
});

test('guard-protected-commit --antigravity emits allow/deny JSON and fails open', () => {
  const repo = tmpRepo();
  fs.writeFileSync(path.join(repo, '.remontoire.json'), JSON.stringify({ git: { mode: 'pr', protected: ['main'], allowOnProtected: [] } }));
  fs.writeFileSync(path.join(repo, 'app.js'), 'x\n');
  execFileSync('git', ['-C', repo, 'add', 'app.js'], { stdio: 'ignore' });

  const deny = runAgyHook('guard-protected-commit', {
    hookEventName: 'PreToolUse',
    conversationId: 'c1',
    cwd: repo,
    toolCall: { name: 'run_command', args: { CommandLine: 'git commit -m test' } },
  });
  assert.strictEqual(deny.code, 0);
  const d = JSON.parse(deny.stdout);
  assert.strictEqual(d.decision, 'deny');
  assert.match(d.reason, /protected in \.remontoire\.json/);

  const allow = runAgyHook('guard-protected-commit', {
    hookEventName: 'PreToolUse',
    conversationId: 'c1',
    cwd: repo,
    toolCall: { name: 'run_command', args: { CommandLine: 'git status' } },
  });
  assert.strictEqual(allow.code, 0);
  assert.deepStrictEqual(JSON.parse(allow.stdout), { decision: 'allow' });

  const bad = runAgyHook('guard-protected-commit', '{not json');
  assert.strictEqual(bad.code, 0);
  assert.deepStrictEqual(JSON.parse(bad.stdout), { decision: 'allow' });
});

test('guard-protected-commit --antigravity uses PowerShell quoting on Windows', { skip: process.platform !== 'win32' }, () => {
  const repo = tmpRepo();
  fs.writeFileSync(path.join(repo, '.remontoire.json'), JSON.stringify({ git: { mode: 'pr', protected: ['main'], allowOnProtected: [] } }));
  execFileSync('git', ['-C', repo, 'add', '.remontoire.json'], { stdio: 'ignore' });
  execFileSync('git', ['-C', repo, 'commit', '-m', 'cfg'], { stdio: 'ignore' });
  const wt = path.join(path.dirname(repo), 'wt-ps');
  execFileSync('git', ['-C', repo, 'worktree', 'add', '-q', wt, '-b', 'feat', 'HEAD'], { stdio: 'ignore' });
  const run = (CommandLine) => runAgyHook('guard-protected-commit', {
    hookEventName: 'PreToolUse',
    conversationId: 'c1',
    cwd: wt,
    toolCall: { name: 'run_command', args: { CommandLine } },
  });

  for (const cmd of ['git commit `--no-verify -m x', 'cd "C:\\x\\"; git commit -n -m x']) {
    const r = run(cmd);
    assert.strictEqual(r.code, 0, cmd);
    const out = JSON.parse(r.stdout);
    assert.strictEqual(out.decision, 'deny', cmd);
    assert.match(out.reason, /must not be bypassed/, cmd);
  }
  for (const cmd of ['git commit -m "it`"s -n"', "git commit -m 'it''s -n'"]) {
    const r = run(cmd);
    assert.strictEqual(r.code, 0, cmd);
    assert.deepStrictEqual(JSON.parse(r.stdout), { decision: 'allow' }, cmd);
  }
});

test('session-brief --antigravity injects systemMessage or returns {}', () => {
  const repo = tmpRepo();
  fs.writeFileSync(path.join(repo, '.remontoire.json'), JSON.stringify({ git: { mode: 'local' } }));
  const empty = runAgyHook('session-brief', { hookEventName: 'SessionStart', conversationId: 'c1', workspacePaths: [repo] }, { COORD_DIR: '', BROADCAST_DIR: '' });
  assert.strictEqual(empty.code, 0);
  assert.deepStrictEqual(JSON.parse(empty.stdout), {});

  fs.writeFileSync(path.join(repo, 'STATUS.md'), 'IN_PROGRESS\nHANDOFF 2026-11-24: hi\n');
  fs.writeFileSync(path.join(repo, '.remontoire.json'), JSON.stringify({ version: 1, host: 'both', git: { mode: 'local' }, models: { forceEffort: 'low' } }));
  const brief = runAgyHook('session-brief', { hookEventName: 'SessionStart', conversationId: 'c1', workspacePaths: [repo] }, { COORD_DIR: '', BROADCAST_DIR: '' });
  assert.strictEqual(brief.code, 0);
  const msg = JSON.parse(brief.stdout).injectSteps[0].systemMessage.systemMessage;
  assert.match(msg, /STATUS line 1: IN_PROGRESS/);
  assert.match(msg, /Models: low=flash, medium=inherit, high=pro/);
  assert.match(msg, /OVERRIDE active: forceEffort=low \(all delegated tasks use flash\)/);
});

test('broadcast-inbox --antigravity delivers on PreInvocation and synchronously on Stop without looping', () => {
  const repo = tmpRepo();
  fs.writeFileSync(path.join(repo, '.remontoire.json'), JSON.stringify({ git: { mode: 'local' } }));
  const T = tmpRoot();
  const env = { BROADCAST_DIR: path.join(T, 'bc'), BROADCAST_STATE: path.join(T, 'bcs'), COORD_DIR: path.join(T, 'coord') };

  const s = runAgyHook('broadcast-inbox', { hookEventName: 'SessionStart', conversationId: 'ag1', cwd: repo }, env);
  assert.strictEqual(s.code, 0);
  assert.deepStrictEqual(JSON.parse(s.stdout), {});

  runRmt(['broadcast', 'say', 'hello agy'], { cwd: repo, env });
  const pre = runAgyHook('broadcast-inbox', { hookEventName: 'PreInvocation', conversationId: 'ag1', cwd: repo }, env);
  assert.strictEqual(pre.code, 0);
  assert.match(JSON.parse(pre.stdout).injectSteps[0].systemMessage.systemMessage, /hello agy/);

  const idle = runAgyHook('broadcast-inbox', { hookEventName: 'Stop', conversationId: 'ag1', cwd: repo, continuationActive: false }, env);
  assert.strictEqual(idle.code, 0);
  assert.deepStrictEqual(JSON.parse(idle.stdout), { decision: 'allow' });

  runRmt(['broadcast', 'say', 'wake agy'], { cwd: repo, env });
  const loopGuard = runAgyHook('broadcast-inbox', { hookEventName: 'Stop', conversationId: 'ag1', cwd: repo, continuationActive: true }, env);
  assert.strictEqual(loopGuard.code, 0);
  assert.deepStrictEqual(JSON.parse(loopGuard.stdout), { decision: 'allow' });

  const cont = runAgyHook('broadcast-inbox', { hookEventName: 'Stop', conversationId: 'ag1', cwd: repo, continuationActive: false }, env);
  assert.strictEqual(cont.code, 0);
  const c = JSON.parse(cont.stdout);
  assert.strictEqual(c.decision, 'continue');
  assert.match(c.reason, /wake agy/);
});

test('effort-override --antigravity rewrites Model when forceEffort is set and allows otherwise', () => {
  const repo = tmpRepo();
  const none = runAgyHook('effort-override', {
    hookEventName: 'PreToolUse',
    conversationId: 'c1',
    cwd: repo,
    toolCall: { name: 'invoke_subagent', args: { Model: 'pro', TypeName: 'research' } },
  });
  assert.strictEqual(none.code, 0);
  assert.deepStrictEqual(JSON.parse(none.stdout), { decision: 'allow' });

  fs.writeFileSync(path.join(repo, '.remontoire.json'), JSON.stringify({ models: { forceEffort: 'low' } }));
  const ov = runAgyHook('effort-override', {
    hookEventName: 'PreToolUse',
    conversationId: 'c1',
    cwd: repo,
    toolCall: { name: 'invoke_subagent', args: { Model: 'pro', TypeName: 'research' } },
  });
  assert.strictEqual(ov.code, 0);
  assert.deepStrictEqual(JSON.parse(ov.stdout), { decision: 'allow', overwrite: { Model: 'flash' } });

  fs.writeFileSync(path.join(repo, '.remontoire.json'), JSON.stringify({ models: { forceEffort: 'high', antigravity: { high: 'gemini-4-neon-high' } } }));
  const fallback = runAgyHook('effort-override', {
    hookEventName: 'PreToolUse',
    conversationId: 'c1',
    cwd: repo,
    toolCall: { name: 'invoke_subagent', args: { Model: 'flash', TypeName: 'research' } },
  });
  assert.strictEqual(fallback.code, 0);
  assert.deepStrictEqual(JSON.parse(fallback.stdout), { decision: 'allow', overwrite: { Model: 'pro' } });

  const bad = runAgyHook('effort-override', 'not-json');
  assert.strictEqual(bad.code, 0);
  assert.deepStrictEqual(JSON.parse(bad.stdout), { decision: 'allow' });
});

test('session-goal --antigravity injects the goal line or returns {}', () => {
  const dir = tmpRoot();
  const env = { AUTOPILOT_DIR: dir, ANTHROPIC_API_KEY: '', ANTHROPIC_AUTH_TOKEN: '', CLAUDE_CODE_USE_BEDROCK: '', CLAUDE_CODE_USE_VERTEX: '', CLAUDE_CODE_USE_FOUNDRY: '' };
  const repo = tmpRepo();
  fs.writeFileSync(path.join(repo, '.remontoire.json'), '{}');
  const input = (ev) => ({ hookEventName: ev, conversationId: 'c1', workspacePaths: [repo] });

  const none = runAgyHook('session-goal', input('PreInvocation'), env);
  assert.strictEqual(none.code, 0);
  assert.deepStrictEqual(JSON.parse(none.stdout), {});

  const start = runAgyHook('session-goal', input('SessionStart'), env);
  assert.match(JSON.parse(start.stdout).injectSteps[0].systemMessage.systemMessage, /^No session goal set\./);

  fs.writeFileSync(path.join(dir, 'c1.goal.json'), JSON.stringify({ text: 'fix login', task: 'Task 3', setAt: 1 }));
  const pre = runAgyHook('session-goal', input('PreInvocation'), env);
  assert.match(JSON.parse(pre.stdout).injectSteps[0].systemMessage.systemMessage, /^Session goal: fix login \(task: Task 3\)\./);

  const pre0 = runAgyHook('session-goal', { ...input('PreInvocation'), invocationNum: 0 }, env);
  assert.match(JSON.parse(pre0.stdout).injectSteps[0].systemMessage.systemMessage, /^Session goal: fix login \(task: Task 3\)\./);

  const pre1 = runAgyHook('session-goal', { ...input('PreInvocation'), invocationNum: 1 }, env);
  assert.strictEqual(pre1.code, 0);
  assert.deepStrictEqual(JSON.parse(pre1.stdout), {});

  fs.writeFileSync(path.join(dir, 'c1.goal.json'), JSON.stringify({ text: 'fix login', task: 'Task 3', setAt: 1, doneAt: '2026-12-16T00:00:00Z' }));
  const done0 = runAgyHook('session-goal', { ...input('PreInvocation'), invocationNum: 0 }, env);
  assert.match(JSON.parse(done0.stdout).injectSteps[0].systemMessage.systemMessage, /^Session goal done: fix login\./);

  const done2 = runAgyHook('session-goal', { ...input('PreInvocation'), invocationNum: 2 }, env);
  assert.strictEqual(done2.code, 0);
  assert.deepStrictEqual(JSON.parse(done2.stdout), {});

  const bad = runAgyHook('session-goal', 'not-json', env);
  assert.deepStrictEqual(JSON.parse(bad.stdout), {});
});

test('root hooks.json registers session-goal on SessionStart and PreInvocation', () => {
  const block = JSON.parse(fs.readFileSync(path.join(ROOT, 'hooks.json'), 'utf8')).rmt;
  for (const ev of ['SessionStart', 'PreInvocation']) {
    const h = block[ev].find((x) => x.command === 'node hooks/session-goal.js --antigravity');
    assert.ok(h, ev);
    assert.strictEqual(h.timeout, 10);
  }
});
