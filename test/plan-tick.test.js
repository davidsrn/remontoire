const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { tmpRoot, tmpRepo, runRmt } = require('./helpers');

const PLAN = [
  '- [ ] M1 First milestone',
  '  - [ ] T14 [low] alpha work',
  '  - [ ] T15 [low] beta work',
  '- [ ] M2 Second milestone',
  '  - [ ] T14 [low] gamma work',
  '  - [x] T20 [low] done work',
  '- [ ] M3 Third milestone',
  '  - [ ] T30 [low] unique work',
  '',
].join('\n');

function setup(cfg = {}, plan = PLAN) {
  const repo = tmpRepo();
  fs.writeFileSync(path.join(repo, '.remontoire.json'), JSON.stringify({ version: 1, git: { mode: 'pr', base: 'main', protected: ['main'], allowOnProtected: ['PLAN.md'] }, ...cfg }));
  fs.writeFileSync(path.join(repo, 'PLAN.md'), plan);
  execFileSync('git', ['-C', repo, 'add', '-A'], { stdio: 'ignore' });
  execFileSync('git', ['-C', repo, 'commit', '-m', 'add plan'], { stdio: 'ignore' });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rmt-ap-'));
  const coordDir = path.join(tmpRoot(), 'coord');
  const env = {
    AUTOPILOT_DIR: dir,
    COORD_DIR: coordDir,
    RMT_SESSION_ID: '',
    CLAUDE_CODE_SESSION_ID: '',
    ANTIGRAVITY_CONVERSATION_ID: '',
    COORD_WHO: '',
    RMT_USAGE_CACHE: path.join(dir, 'usage-cache.json'),
    ANTHROPIC_API_KEY: 'sk-test-dummy',
  };
  return { repo, env, plan: path.join(repo, 'PLAN.md') };
}

function lastSubject(repo) {
  return execFileSync('git', ['-C', repo, 'log', '-1', '--format=%s'], { encoding: 'utf8' }).trim();
}

test('rmt plan tick ticks the one open line for a plain id and commits', () => {
  const t = setup();
  const r = runRmt(['plan', 'tick', 'T30'], { cwd: t.repo, env: t.env });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.match(r.stdout, /^ticked T30 \[low\] unique work/m);
  assert.match(fs.readFileSync(t.plan, 'utf8'), /^ {2}- \[x\] T30 \[low\] unique work$/m);
  assert.strictEqual(lastSubject(t.repo), 'docs(plan): tick T30');
  assert.match(r.stdout, /committed docs\(plan\): tick T30/);
});

test('rmt plan tick uses the milestone to pick between repeated task ids', () => {
  const t = setup();
  const r = runRmt(['plan', 'tick', 'M2-T14'], { cwd: t.repo, env: t.env });
  assert.strictEqual(r.code, 0, r.stderr);
  const lines = fs.readFileSync(t.plan, 'utf8').split('\n');
  assert.strictEqual(lines[1], '  - [ ] T14 [low] alpha work');
  assert.strictEqual(lines[4], '  - [x] T14 [low] gamma work');
  assert.strictEqual(lastSubject(t.repo), 'docs(plan): tick M2-T14');
  const branch = runRmt(['plan', 'tick', 'feature/M1-T14-alpha'], { cwd: t.repo, env: t.env });
  assert.strictEqual(branch.code, 0, branch.stderr);
  assert.strictEqual(fs.readFileSync(t.plan, 'utf8').split('\n')[1], '  - [x] T14 [low] alpha work');
  const spaced = runRmt(['plan', 'tick', 'M1', 'T15'], { cwd: t.repo, env: t.env });
  assert.strictEqual(spaced.code, 0, spaced.stderr);
  assert.strictEqual(fs.readFileSync(t.plan, 'utf8').split('\n')[2], '  - [x] T15 [low] beta work');
});

test('rmt plan tick refuses an ambiguous id, lists candidates and changes nothing', () => {
  const t = setup();
  const before = fs.readFileSync(t.plan, 'utf8');
  const head = execFileSync('git', ['-C', t.repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' });
  const r = runRmt(['plan', 'tick', 'T14'], { cwd: t.repo, env: t.env });
  assert.strictEqual(r.code, 1);
  const out = r.stdout + r.stderr;
  assert.match(out, /2 open PLAN lines match T14/);
  assert.match(out, /^\s*2: .*alpha work/m);
  assert.match(out, /^\s*5: .*gamma work/m);
  assert.match(out, /pass the milestone, e\.g\. rmt plan tick M21\.62-T30/);
  assert.strictEqual(fs.readFileSync(t.plan, 'utf8'), before);
  assert.strictEqual(execFileSync('git', ['-C', t.repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }), head);
});

test('rmt plan tick on an already ticked line exits 0 and changes nothing', () => {
  const t = setup();
  const before = fs.readFileSync(t.plan, 'utf8');
  const r = runRmt(['plan', 'tick', 'M2-T20'], { cwd: t.repo, env: t.env });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.match(r.stdout, /^already ticked: M2 T20 \[low\] done work/m);
  assert.strictEqual(fs.readFileSync(t.plan, 'utf8'), before);
});

test('rmt plan tick with no matching line exits 1', () => {
  const t = setup();
  const r = runRmt(['plan', 'tick', 'T99'], { cwd: t.repo, env: t.env });
  assert.strictEqual(r.code, 1);
  assert.match(r.stdout + r.stderr, /no open PLAN line for T99/);
  assert.strictEqual(fs.readFileSync(t.plan, 'utf8'), PLAN);
});

test('rmt plan tick --note appends the note in parentheses', () => {
  const t = setup();
  const r = runRmt(['plan', 'tick', 'T30', '--note', 'merged PR #7'], { cwd: t.repo, env: t.env });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.match(fs.readFileSync(t.plan, 'utf8'), /^ {2}- \[x\] T30 \[low\] unique work \(merged PR #7\)$/m);
});

test('rmt plan tick writes a git-ignored PLAN without committing', () => {
  const t = setup();
  execFileSync('git', ['-C', t.repo, 'rm', '--cached', '-q', 'PLAN.md']);
  execFileSync('git', ['-C', t.repo, 'commit', '-q', '-m', 'untrack plan']);
  fs.appendFileSync(path.join(t.repo, '.git', 'info', 'exclude'), '\nPLAN.md\n');
  const head = execFileSync('git', ['-C', t.repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' });
  const r = runRmt(['plan', 'tick', 'T30'], { cwd: t.repo, env: t.env });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.match(r.stdout, /PLAN file is git-ignored; commit skipped/);
  assert.match(fs.readFileSync(t.plan, 'utf8'), /\[x\] T30/);
  assert.strictEqual(execFileSync('git', ['-C', t.repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }), head);
});

test('rmt plan tick skips the commit on a protected branch outside git.allowOnProtected, and with --no-commit', () => {
  const prot = setup({ git: { mode: 'pr', base: 'main', protected: ['main'], allowOnProtected: [] } });
  const head = execFileSync('git', ['-C', prot.repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' });
  const r = runRmt(['plan', 'tick', 'T30'], { cwd: prot.repo, env: prot.env });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.match(r.stdout, /on protected branch main and not in git\.allowOnProtected; commit skipped/);
  assert.match(fs.readFileSync(prot.plan, 'utf8'), /\[x\] T30/);
  assert.strictEqual(execFileSync('git', ['-C', prot.repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }), head);

  const nc = setup();
  const r2 = runRmt(['plan', 'tick', 'T30', '--no-commit'], { cwd: nc.repo, env: nc.env });
  assert.strictEqual(r2.code, 0, r2.stderr);
  assert.match(r2.stdout, /commit skipped: --no-commit/);
  assert.strictEqual(lastSubject(nc.repo), 'add plan');
});

test('rmt plan --help prints usage', () => {
  const r = runRmt(['plan', '--help']);
  assert.strictEqual(r.code, 0);
  assert.match(r.stdout, /Usage: rmt plan tick <id>/);
});

test('rmt plan tick refuses a parent with open subtasks and ticks it once they are done', () => {
  const t = setup();
  const r = runRmt(['plan', 'tick', 'M1'], { cwd: t.repo, env: t.env });
  assert.strictEqual(r.code, 1);
  assert.match(r.stderr, /PLAN OPEN: M1 has 2 open subtasks; tick them first/);
  assert.match(r.stderr, /^\s*2: .*alpha work/m);
  assert.match(r.stderr, /^\s*3: .*beta work/m);
  assert.strictEqual(fs.readFileSync(t.plan, 'utf8'), PLAN);
  const done = setup({}, '- [ ] M1 First\n  - [x] T1 a\n');
  const ok = runRmt(['plan', 'tick', 'M1'], { cwd: done.repo, env: done.env });
  assert.strictEqual(ok.code, 0, ok.stderr);
  assert.match(fs.readFileSync(done.plan, 'utf8'), /^- \[x\] M1 First$/m);
});
