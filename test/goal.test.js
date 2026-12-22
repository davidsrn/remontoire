const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const { tmpRepo, runRmt } = require('./helpers');

const BLANK = {
  ANTHROPIC_API_KEY: '',
  ANTHROPIC_AUTH_TOKEN: '',
  CLAUDE_CODE_USE_BEDROCK: '',
  CLAUDE_CODE_USE_VERTEX: '',
  CLAUDE_CODE_USE_FOUNDRY: '',
};

function setup(cfg = {}) {
  const repo = tmpRepo();
  fs.writeFileSync(path.join(repo, '.remontoire.json'), JSON.stringify({ version: 1, ...cfg }));
  fs.writeFileSync(path.join(repo, 'PLAN.md'), '# Plan\n- [x] Task 1 done\n- [ ] Task 3 login\n- [ ] Task 4 logout\n');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ap-'));
  const env = { ...BLANK, AUTOPILOT_DIR: dir, RMT_SESSION_ID: 's1', CLAUDE_CODE_SESSION_ID: '', ANTIGRAVITY_CONVERSATION_ID: '' };
  const goal = (args, opts = {}) => runRmt(['goal', ...args], { cwd: opts.cwd || repo, env: { ...env, ...(opts.env || {}) } });
  return { repo, dir, env, goal, file: path.join(dir, 's1.goal.json') };
}

test('set, status, clear', () => {
  const t = setup();
  const r = t.goal(['set', 'fix login', '--task', 'Task 3', '--check', 'node -e 0']);
  assert.strictEqual(r.code, 0);
  const g = JSON.parse(fs.readFileSync(t.file, 'utf8'));
  assert.strictEqual(g.text, 'fix login');
  assert.strictEqual(g.task, 'Task 3');
  assert.strictEqual(g.check, 'node -e 0');
  assert.strictEqual(g.doneAt, null);
  assert.ok(g.setAt);
  const s = t.goal(['status']).stdout;
  assert.match(s, /fix login/);
  assert.match(s, /Task 3/);
  assert.match(s, /node -e 0/);
  assert.strictEqual(t.goal(['clear']).code, 0);
  assert.match(t.goal(['status']).stdout, /no goal/);
});

test('done: failing check, passing check, no check', () => {
  const t = setup();
  t.goal(['set', 'x', '--check', 'node -e process.exit(1)']);
  let r = t.goal(['done']);
  assert.strictEqual(r.code, 1);
  assert.strictEqual(JSON.parse(fs.readFileSync(t.file, 'utf8')).doneAt, null);
  t.goal(['set', 'x', '--check', 'node -e 0']);
  r = t.goal(['done']);
  assert.strictEqual(r.code, 0);
  assert.ok(JSON.parse(fs.readFileSync(t.file, 'utf8')).doneAt);
  assert.match(r.stdout, /commit/);
  assert.match(r.stdout, /rmt goal set '/);
  t.goal(['set', 'y']);
  assert.strictEqual(t.goal(['done']).code, 0);
  assert.ok(JSON.parse(fs.readFileSync(t.file, 'utf8')).doneAt);
});

test('done: POSIX-style checks run under bash', () => {
  const t = setup();
  t.goal(['set', 'x', '--check', 'true && echo ok']);
  assert.strictEqual(t.goal(['done']).code, 0);
  fs.writeFileSync(path.join(t.repo, 'x.sh'), 'exit 0\n', { mode: 0o755 });
  t.goal(['set', 'x', '--check', './x.sh']);
  const r = t.goal(['done']);
  assert.strictEqual(r.code, 0, r.stdout + r.stderr);
});

test('done: failing check prints a header with exit code and command', () => {
  const t = setup();
  t.goal(['set', 'x', '--check', 'echo boom && exit 3']);
  const r = t.goal(['done']);
  assert.strictEqual(r.code, 1);
  assert.ok(r.stdout.startsWith('goal check failed (exit 3): echo boom && exit 3'), r.stdout);
  assert.match(r.stdout, /\nboom/);
});

test('done without goal', () => {
  const t = setup();
  const r = t.goal(['done']);
  assert.strictEqual(r.code, 1);
  assert.match(r.stdout + r.stderr, /no goal/);
});

test('check timeout returns promptly', () => {
  const t = setup({ goal: { checkTimeoutSeconds: 1 } });
  t.goal(['set', 'x', '--check', 'node -e "setInterval(()=>{},1000)"']);
  const r = t.goal(['done']);
  assert.strictEqual(r.code, 1);
  assert.match(r.stdout, /check timed out after 1s/);
});

test('runCheck kills a hung check within the timeout', async () => {
  const { runCheck } = require('../lib/goal');
  const start = Date.now();
  const r = await runCheck('node -e "setInterval(()=>{},1000)"', os.tmpdir(), 1000);
  assert.ok(Date.now() - start < 15000, 'took ' + (Date.now() - start));
  assert.deepStrictEqual(r, { ok: false, tail: 'check timed out after 1s' });
});

test('runCheck kills the whole process tree on timeout', async () => {
  const { runCheck } = require('../lib/goal');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rmt-pid-'));
  const pidFile = path.join(dir, 'pid').split(path.sep).join('/');
  let pid = null;
  try {
    const r = await runCheck(`node -e "require('fs').writeFileSync('${pidFile}', String(process.pid)); setInterval(()=>{},1000)"`, dir, 2000);
    assert.deepStrictEqual(r, { ok: false, tail: 'check timed out after 2s' });
    pid = Number(fs.readFileSync(pidFile, 'utf8'));
    assert.ok(pid > 0);
    let alive = true;
    for (let i = 0; i < 20 && alive; i++) {
      try {
        process.kill(pid, 0);
        await new Promise((res) => setTimeout(res, 100));
      } catch (e) {
        alive = false;
      }
    }
    assert.strictEqual(alive, false, 'check process ' + pid + ' still alive');
  } finally {
    if (!pid) {
      try {
        pid = Number(fs.readFileSync(pidFile, 'utf8'));
      } catch (e) {}
    }
    if (pid) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch (e) {}
    }
  }
});

test('check runs in topLevel', () => {
  const t = setup();
  const sub = path.join(t.repo, 'sub');
  fs.mkdirSync(sub);
  t.goal(['set', 'x', '--check', `node -e "require('fs').writeFileSync('ran','')"`], { cwd: sub });
  assert.strictEqual(t.goal(['done'], { cwd: sub }).code, 0);
  assert.ok(fs.existsSync(path.join(t.repo, 'ran')));
});

test('done from the main checkout runs the check in the worktree of the task', () => {
  const t = setup();
  const git = (...a) => execFileSync('git', ['-C', t.repo, ...a], { stdio: 'ignore' });
  const wt = path.join(t.repo, 'worktrees', 'task-3-login');
  git('worktree', 'add', wt, '-b', 'feat/task-3-login');
  fs.writeFileSync(path.join(wt, 'only-here.txt'), 'x');
  const check = ['--check', 'test -f only-here.txt'];

  t.goal(['set', 'login', '--task', 'Task 3', ...check]);
  let r = t.goal(['done']);
  assert.strictEqual(r.code, 0, r.stdout);
  assert.match(r.stdout, /^running the check in .*task-3-login$/m);

  t.goal(['set', 'login', ...check], { cwd: wt });
  assert.strictEqual(t.goal(['done']).code, 0, 'set in the worktree, no task');
  assert.doesNotMatch(t.goal(['done'], { cwd: wt }).stdout, /running the check/);

  t.goal(['set', 'logout', '--task', 'Task 4', ...check]);
  assert.strictEqual(t.goal(['done']).code, 1, 'no worktree for this task');

  t.goal(['set', 'login', '--check', 'test -f README.md'], { cwd: wt });
  git('worktree', 'remove', '--force', wt);
  assert.strictEqual(t.goal(['done']).code, 0, 'worktree removed after landing');
});

test('check runs in cwd outside a git repo', () => {
  const t = setup();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rmt-norepo-'));
  t.goal(['set', 'x', '--check', `node -e "require('fs').writeFileSync('ran','')"`], { cwd: dir });
  const r = t.goal(['done'], { cwd: dir });
  assert.strictEqual(r.code, 0, r.stdout + r.stderr);
  assert.ok(fs.existsSync(path.join(dir, 'ran')));
});

test('done: wrap-up names the unticked PLAN line of the goal task', () => {
  const t = setup();
  t.goal(['set', 'fix login', '--task', 'Task 3']);
  let r = t.goal(['done']);
  assert.match(r.stdout, /PLAN line for this task is still unticked: "Task 3 login"\. Tick it once the merge is on main\./);
  fs.writeFileSync(path.join(t.repo, 'PLAN.md'), '# Plan\n- [x] Task 3 login\n- [ ] Task 4 logout\n');
  r = t.goal(['done']);
  assert.doesNotMatch(r.stdout, /still unticked/);
});

test('done: wrap-up suggests a new session with a continuation prompt', () => {
  const t = setup();
  t.goal(['set', 'fix login']);
  const r = t.goal(['done']);
  assert.match(r.stdout, /4. Start a new session for the next task: give the user a self-contained continuation prompt/);
  assert.doesNotMatch(r.stdout, /Next session: set the next goal/);
});

test('goal done wrap-up names rmt status add', () => {
  const t = setup();
  t.goal(['set', 'fix login']);
  const r = t.goal(['done']);
  assert.match(r.stdout, /2\. Record it with `rmt status add "<what finished, what is next>"`/);
  assert.match(r.stdout, /3\. .*`rmt handoff "<summary>"`.*`rmt handoff --done "<summary>"`/);
});

test('wrapUp prompt line round-trips through bash', (ctx) => {
  const probe = spawnSync('bash', ['-c', 'true']);
  if (probe.error || probe.status !== 0) return ctx.skip('no bash');
  const { wrapUp } = require('../lib/goal');
  const repo = tmpRepo();
  fs.writeFileSync(path.join(repo, 'PLAN.md'), `- [ ] it's "$HOME"\n`);
  const out = wrapUp({ text: 'x', task: null, check: null }, repo);
  const line = out.split('\n').find((l) => l.includes('rmt goal set '));
  assert.ok(line);
  const cmd = line.slice(line.indexOf('rmt goal set ')).replace(/^rmt goal set /, '');
  const r = spawnSync('bash', ['-c', `printf '%s\n' ${cmd}`], { encoding: 'utf8' });
  const lines = r.stdout.split('\n');
  assert.strictEqual(lines[0], `it's "$HOME"`);
  assert.strictEqual(lines[1], '--task');
  assert.strictEqual(lines[2], `it's "$HOME"`);
});

test('no session id, bad json', () => {
  const t = setup();
  const r = t.goal(['status'], { env: { RMT_SESSION_ID: '' } });
  assert.strictEqual(r.code, 1);
  assert.match(r.stdout + r.stderr, /no session id/);
  assert.deepStrictEqual(fs.readdirSync(t.dir), []);
  fs.writeFileSync(t.file, '{');
  assert.match(t.goal(['status']).stdout, /no goal/);
});

function gateSetup(cfg = {}) {
  const t = setup(cfg);
  t.coord = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-coord-'));
  for (const d of ['sessions', 'locks', 'queue', 'stale']) fs.mkdirSync(path.join(t.coord, d));
  t.env = { ...t.env, COORD_DIR: t.coord, COORD_WHO: 'worker', COORD_POLL: '1' };
  t.goal = (args, opts = {}) => runRmt(['goal', ...args], { cwd: opts.cwd || t.repo, env: { ...t.env, ...(opts.env || {}) } });
  t.lock = path.join(t.coord, 'locks', 'gate');
  return t;
}

const SEES_LOCK = "node -e \"process.exit(require('fs').existsSync(process.env.COORD_DIR+'/locks/gate/owner')?0:1)\"";

test('done: gate lock is held during the check and released after', () => {
  const t = gateSetup();
  t.goal(['set', 'x', '--check', SEES_LOCK]);
  const r = t.goal(['done']);
  assert.strictEqual(r.code, 0, r.stdout + r.stderr);
  assert.ok(!fs.existsSync(t.lock));
});

test('done: gate lock is released after a failing check', () => {
  const t = gateSetup();
  t.goal(['set', 'x', '--check', 'node -e process.exit(1)']);
  assert.strictEqual(t.goal(['done']).code, 1);
  assert.ok(!fs.existsSync(t.lock));
});

test('done: waits for a held gate lock and says who holds it', () => {
  const t = gateSetup();
  t.goal(['set', 'x', '--check', 'node -e 0']);
  fs.mkdirSync(t.lock);
  fs.writeFileSync(path.join(t.lock, 'owner'), 'other\nfull suite\n/x\n' + Math.floor(Date.now() / 1000) + '\n6\n');
  const r = t.goal(['done']);
  assert.strictEqual(r.code, 0, r.stdout + r.stderr);
  assert.match(r.stderr, /waiting for gate lock held by other \(full suite\)/);
  assert.ok(!fs.existsSync(t.lock));
});

test('done: gate.parallel skips the gate lock', () => {
  const t = gateSetup({ gate: { parallel: true } });
  t.goal(['set', 'x', '--check', 'node -e "process.exit(require(\'fs\').existsSync(process.env.COORD_DIR+\'/locks/gate\')?1:0)"']);
  const r = t.goal(['done']);
  assert.strictEqual(r.code, 0, r.stdout + r.stderr);
});

test('done: without a coord directory there is no gate lock', () => {
  const t = setup();
  t.goal(['set', 'x', '--check', 'node -e 0']);
  assert.strictEqual(t.goal(['done']).code, 0);
});

test('status shows the gate lock holder', () => {
  const t = gateSetup();
  fs.mkdirSync(t.lock);
  fs.writeFileSync(path.join(t.lock, 'owner'), 'other\nfull suite\n/x\n' + Math.floor(Date.now() / 1000) + '\n600\n');
  const r = runRmt(['status'], { cwd: t.repo, env: t.env });
  assert.match(r.stdout, /LOCK gate other .* full suite/);
});

test('gate.parallel is settable', () => {
  const t = setup();
  const r = runRmt(['config', 'set', 'gate.parallel', 'true'], { cwd: t.repo, env: t.env });
  assert.strictEqual(r.code, 0, r.stdout + r.stderr);
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(t.repo, '.remontoire.json'), 'utf8')).gate.parallel, true);
});

test('suffixed subtasks: goal done reports the T3d line and nextTask keeps T3d and T4b apart', () => {
  const t = setup();
  fs.writeFileSync(path.join(t.repo, 'PLAN.md'), '# Plan\n- [ ] M1 parent\n  - [ ] T3d c\n  - [ ] T4b d\n');
  t.goal(['set', 'do c', '--task', 'M1-T3d']);
  const r = t.goal(['done']);
  assert.match(r.stdout, /PLAN line for this task is still unticked: "M1 T3d c"/);
  const { nextTask } = require('../lib/goal');
  assert.strictEqual(nextTask(t.repo, 'M1-T3d'), 'M1 T4b d');
  assert.strictEqual(nextTask(t.repo, 'M1-T4b'), 'M1 T3d c');
});
