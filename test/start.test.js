const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { tmpRoot, tmpRepo, runRmt } = require('./helpers');
const plan = require('../lib/plan');

function baseEnv(dir, coordDir, extra = {}) {
  return {
    AUTOPILOT_DIR: dir,
    COORD_DIR: coordDir,
    RMT_SESSION_ID: '',
    CLAUDE_CODE_SESSION_ID: '',
    ANTIGRAVITY_CONVERSATION_ID: '',
    COORD_WHO: '',
    ...extra,
  };
}

function setup(cfg = {}, planText = null) {
  const repo = tmpRepo({ branch: cfg.base || 'main' });
  const conf = { version: 1, ...cfg };
  fs.writeFileSync(path.join(repo, '.remontoire.json'), JSON.stringify(conf));
  fs.writeFileSync(
    path.join(repo, 'PLAN.md'),
    planText ||
      [
        '# Plan',
        '- [x] Task 1 init',
        '- [ ] M2.1 [medium]: add invoice proration; gate `npm test`',
        '- [ ] M21.62: retries',
        '  - [ ] T1: add backoff jitter',
        '  - [ ] T2: cap max delay',
        '- [ ] Task 3 fix login flow',
        '',
      ].join('\n')
  );
  execFileSync('git', ['-C', repo, 'add', '.remontoire.json', 'PLAN.md'], { stdio: 'ignore' });
  execFileSync('git', ['-C', repo, 'commit', '-m', 'add config and plan'], { stdio: 'ignore' });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rmt-ap-'));
  const coordDir = path.join(tmpRoot(), 'coord');
  return { repo, dir, coordDir };
}

test('lib/plan parses top-level, nested subtasks, and Task N refs', () => {
  const ref1 = plan.parseTaskRef('M2.1');
  assert.deepStrictEqual(ref1, { id: 'M2.1', sub: null });
  assert.strictEqual(plan.lockNameFor(ref1), 'task-M2.1');
  assert.strictEqual(plan.canonTaskId(ref1), 'M2.1');

  const refSub = plan.parseTaskRef('feat/M21.62-T1-add-backoff-jitter');
  assert.deepStrictEqual(refSub, { id: 'M21.62', sub: 'T1' });
  assert.strictEqual(plan.lockNameFor(refSub), 'task-M21.62-T1');
  assert.strictEqual(plan.canonTaskId(refSub), 'M21.62-T1');

  const refTask = plan.parseTaskRef('Task 3');
  assert.deepStrictEqual(refTask, { id: 'Task 3', sub: null });
  assert.strictEqual(plan.lockNameFor(refTask), 'task-3');
  assert.strictEqual(plan.canonTaskId(refTask), 'Task 3');

  const text = [
    '- [x] Task 1 init',
    '- [ ] M21.62: retries',
    '  - [ ] T1: add backoff jitter',
    '  - [x] T2: cap max delay',
    '- [ ] Task 3 fix login flow',
  ].join('\n');

  const fSub = plan.findLine(text, refSub);
  assert.ok(fSub);
  assert.strictEqual(fSub.ticked, false);
  assert.strictEqual(fSub.text, 'M21.62 T1: add backoff jitter');
  assert.strictEqual(plan.slugifyTask(refSub, fSub.text), 'M21.62-T1-add-backoff-jitter');

  const fT2 = plan.findLine(text, plan.parseTaskRef('M21.62-T2'));
  assert.ok(fT2);
  assert.strictEqual(fT2.ticked, true);

  const f3 = plan.findLine(text, refTask);
  assert.ok(f3);
  assert.strictEqual(plan.slugifyTask(refTask, f3.text), 'task-3-fix-login-flow');
});

test('rmt goal done resolves nested subtask M21.62-T1 in PLAN.md', () => {
  const t = setup({}, '# Plan\n- [ ] M21.62: retries\n  - [ ] T1: add backoff jitter\n  - [ ] T2: cap max delay\n');
  const env = baseEnv(t.dir, t.coordDir, { RMT_SESSION_ID: 's-sub' });
  assert.strictEqual(runRmt(['goal', 'set', 'backoff jitter', '--task', 'M21.62-T1'], { cwd: t.repo, env }).code, 0);
  const done = runRmt(['goal', 'done'], { cwd: t.repo, env });
  assert.strictEqual(done.code, 0, done.stderr);
  assert.match(done.stdout, /PLAN line for this task is still unticked: "M21\.62 T1: add backoff jitter"/);
  assert.match(done.stdout, /--task 'M21\.62 T2: cap max delay'/);
});

test('rmt start creates worktree and mode-aware branch prefix, respects overrides', () => {
  const t = setup();
  const env = baseEnv(t.dir, t.coordDir);

  const r1 = runRmt(['start', 'M2.1'], { cwd: t.repo, env });
  assert.strictEqual(r1.code, 0, r1.stderr);
  assert.match(r1.stdout, /worktree worktrees\/M2\.1-add-invoice-proration \(branch feat\/M2\.1-add-invoice-proration from main\)/);
  assert.ok(fs.existsSync(path.join(t.repo, 'worktrees', 'M2.1-add-invoice-proration', '.git')));

  const r2 = runRmt(['start', 'M21.62-T1', '--branch', 'custom/my-branch'], { cwd: t.repo, env });
  assert.strictEqual(r2.code, 0, r2.stderr);
  assert.match(r2.stdout, /\(branch custom\/my-branch from main\)/);

  const dup = runRmt(['start', 'M2.1'], { cwd: t.repo, env });
  assert.strictEqual(dup.code, 1);
  assert.match(dup.stderr, /worktree already exists/);

  const ticked = runRmt(['start', 'Task 1'], { cwd: t.repo, env });
  assert.strictEqual(ticked.code, 1);
  assert.match(ticked.stderr, /already completed/);

  const missing = runRmt(['start', 'M99.9'], { cwd: t.repo, env });
  assert.strictEqual(missing.code, 1);
  assert.match(missing.stderr, /task not found/);
});

test('rmt start uses feature/ in gitflow mode and honors git.branchPrefix', () => {
  const gf = setup({ git: { mode: 'gitflow', base: 'develop', protected: ['develop', 'main'] } });
  execFileSync('git', ['-C', gf.repo, 'checkout', '-b', 'develop'], { stdio: 'ignore' });
  const r1 = runRmt(['start', 'M2.1'], { cwd: gf.repo, env: baseEnv(gf.dir, gf.coordDir) });
  assert.strictEqual(r1.code, 0, r1.stderr);
  assert.match(r1.stdout, /\(branch feature\/M2\.1-add-invoice-proration from develop\)/);

  const cust = setup({ git: { branchPrefix: 'work/' } });
  const r2 = runRmt(['start', 'M2.1'], { cwd: cust.repo, env: baseEnv(cust.dir, cust.coordDir) });
  assert.strictEqual(r2.code, 0, r2.stderr);
  assert.match(r2.stdout, /\(branch work\/M2\.1-add-invoice-proration from main\)/);
});

test('rmt start with coord.enabled claims task lock, pins session, and refuses contention', () => {
  const t = setup({ coord: { enabled: true }, goal: { check: 'npm test' } });
  const envA = baseEnv(t.dir, t.coordDir, { RMT_SESSION_ID: 'sess-a' });
  const envB = baseEnv(t.dir, t.coordDir, { RMT_SESSION_ID: 'sess-b' });

  const rA = runRmt(['start', 'M2.1'], { cwd: t.repo, env: envA });
  assert.strictEqual(rA.code, 0, rA.stderr);
  assert.match(rA.stdout, /claimed task-M2\.1/);
  assert.match(rA.stdout, /goal: .* \[check: npm test\]/);

  const g = JSON.parse(fs.readFileSync(path.join(t.dir, 'sess-a.goal.json'), 'utf8'));
  assert.strictEqual(g.task, 'M2.1');
  assert.strictEqual(g.check, 'npm test');

  assert.strictEqual(runRmt(['coord', 'claim', 'task-3', 'held manually'], { cwd: t.repo, env: envA }).code, 0);
  const rB = runRmt(['start', 'Task 3'], { cwd: t.repo, env: envB });
  assert.strictEqual(rB.code, 1);
  assert.match(rB.stderr, /task lock task-3 is already held/);
  assert.strictEqual(fs.existsSync(path.join(t.repo, 'worktrees', 'task-3-fix-login-flow')), false);
});

test('rmt start respects --check and --no-check overrides', () => {
  const t = setup({ goal: { check: 'npm test' } });
  const env = baseEnv(t.dir, t.coordDir, { RMT_SESSION_ID: 'sess-g' });

  const r1 = runRmt(['start', 'M2.1', '--no-check'], { cwd: t.repo, env });
  assert.strictEqual(r1.code, 0, r1.stderr);
  let g = JSON.parse(fs.readFileSync(path.join(t.dir, 'sess-g.goal.json'), 'utf8'));
  assert.strictEqual(g.check, null);

  const r2 = runRmt(['start', 'Task 3', '--check', 'node -e 0'], { cwd: t.repo, env });
  assert.strictEqual(r2.code, 0, r2.stderr);
  g = JSON.parse(fs.readFileSync(path.join(t.dir, 'sess-g.goal.json'), 'utf8'));
  assert.strictEqual(g.task, 'Task 3');
  assert.strictEqual(g.check, 'node -e 0');
});

test('rmt start and rmt goal done ignore prose mentions of later task IDs in earlier PLAN lines', () => {
  const t = setup({}, '# Plan\n- [x] F8 done, unblocks F9\n- [ ] F9: launch plugin\n');
  const env = baseEnv(t.dir, t.coordDir, { RMT_SESSION_ID: 's-f9' });

  const r = runRmt(['start', 'F9'], { cwd: t.repo, env });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.match(r.stdout, /worktree worktrees\/F9-launch-plugin \(branch feat\/F9-launch-plugin from main\)/);

  const g = JSON.parse(fs.readFileSync(path.join(t.dir, 's-f9.goal.json'), 'utf8'));
  assert.strictEqual(g.task, 'F9');
  assert.strictEqual(g.text, 'F9: launch plugin');

  const done = runRmt(['goal', 'done'], { cwd: t.repo, env });
  assert.strictEqual(done.code, 0, done.stderr);
  assert.match(done.stdout, /PLAN line for this task is still unticked: "F9: launch plugin"/);
});

test('rmt start from an existing feature worktree uses its own identity instead of main checkout branch', () => {
  const t = setup({ coord: { enabled: true }, git: { mode: 'gitflow', base: 'develop', protected: ['develop', 'main'] } });
  execFileSync('git', ['-C', t.repo, 'checkout', '-b', 'develop'], { stdio: 'ignore' });
  const rA = runRmt(['start', 'M2.1'], { cwd: t.repo, env: baseEnv(t.dir, t.coordDir, { RMT_SESSION_ID: 'sa' }) });
  assert.strictEqual(rA.code, 0, rA.stderr);

  const existingWt = path.join(t.repo, 'worktrees', 'M2.1-add-invoice-proration');
  const rB = runRmt(['start', 'Task 3'], { cwd: existingWt, env: baseEnv(t.dir, t.coordDir, { RMT_SESSION_ID: 'sb' }) });
  assert.strictEqual(rB.code, 0, rB.stderr);
  assert.match(rB.stdout, /claimed task-3/);

  const board = runRmt(['coord', 'status'], { cwd: t.repo, env: baseEnv(t.dir, t.coordDir) }).stdout;
  assert.match(board, /LOCK task-3 feature-task-3-fix-login-flow/);
  assert.doesNotMatch(board, /LOCK task-3 develop/);
});

test('rmt start rolls back claimed task lock if worktree directory creation fails', () => {
  const t = setup({ coord: { enabled: true }, git: { worktreeDir: 'not-a-dir' } });
  fs.writeFileSync(path.join(t.repo, 'not-a-dir'), 'blocker\n');
  const env = baseEnv(t.dir, t.coordDir, { RMT_SESSION_ID: 's-fail' });

  const r = runRmt(['start', 'M2.1'], { cwd: t.repo, env });
  assert.strictEqual(r.code, 1);
  assert.match(r.stderr, /git worktree add failed/);
  assert.strictEqual(fs.existsSync(path.join(t.coordDir, 'locks', 'task-M2.1')), false);
});

test('rmt start resolves flat and suffixed subtasks with their own lock names', () => {
  const t = setup({ coord: { enabled: true } }, '# Plan\n- [ ] M1 parent\n  - [ ] T1 a\n- [ ] T2 b\n  - [ ] T3d c\n- [ ] M2 next\n  - [ ] T2 other\n');
  const env = baseEnv(t.dir, t.coordDir, { RMT_SESSION_ID: 'sess-sfx' });

  const r1 = runRmt(['start', 'M1-T3d'], { cwd: t.repo, env });
  assert.strictEqual(r1.code, 0, r1.stderr);
  assert.match(r1.stdout, /claimed task-M1-T3d/);
  assert.match(r1.stdout, /worktree worktrees\/M1-T3d-c /);

  const r2 = runRmt(['start', 'M1-T2'], { cwd: t.repo, env });
  assert.strictEqual(r2.code, 0, r2.stderr);
  assert.match(r2.stdout, /worktree worktrees\/M1-T2-b /);

  const r3 = runRmt(['start', 'M1-T9'], { cwd: t.repo, env });
  assert.strictEqual(r3.code, 1);
  assert.match(r3.stderr, /task not found/);
});
