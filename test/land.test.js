const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { tmpRepo, runRmt } = require('./helpers');
const { isLocallyMerged } = require('../lib/land');

// Assembled here so that secret scanners do not flag this file.
const FAKE_KEY = 'ghp' + '_' + 'aB3dE5gH7jK9mN1pQ2sT4vW6yZ8bC0dF2hJ4';

function g(dir, ...args) {
  return execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
}

function addWt(repo, name) {
  const wt = path.join(repo, 'worktrees', name);
  g(repo, 'worktree', 'add', '-b', name, wt);
  fs.writeFileSync(path.join(wt, name + '.txt'), 'x\n');
  g(wt, 'add', '-A');
  g(wt, 'commit', '-m', name + ' work');
  return wt;
}

function setup({ git = {}, origin = true, plan = null, branch = 'feat' } = {}) {
  const repo = tmpRepo();
  fs.mkdirSync(path.join(repo, '.claude'));
  fs.writeFileSync(path.join(repo, '.claude', 'remontoire.json'), JSON.stringify({ git }));
  if (plan) fs.writeFileSync(path.join(repo, 'PLAN.md'), plan);
  g(repo, 'add', '-A');
  g(repo, 'commit', '-m', 'config');
  if (origin) {
    const bare = path.join(path.dirname(repo), 'origin.git');
    execFileSync('git', ['init', '--bare', '-b', 'main', bare], { stdio: 'ignore' });
    g(repo, 'remote', 'add', 'origin', bare);
  }
  const wt = path.join(repo, 'worktrees', 'feat');
  g(repo, 'worktree', 'add', '-b', branch, wt);
  fs.writeFileSync(path.join(wt, 'f.txt'), 'x\n');
  g(wt, 'add', '-A');
  g(wt, 'commit', '-m', 'feat work');
  const log = path.join(path.dirname(repo), 'gh.log');
  const script = path.join(path.dirname(repo), 'fakegh.js');
  fs.writeFileSync(
    script,
    "const fs=require('fs');const a=process.argv.slice(2);fs.appendFileSync(process.env.FAKE_GH_LOG,a.join(' ')+'\\n');" +
      "if(a[0]==='pr'&&a[1]==='view'){if(a.includes('state')){console.log(JSON.stringify({state:process.env.FAKE_GH_STATE||'OPEN'}));}" +
      "else if(process.env.FAKE_GH_PR_EXISTS){console.log('{\"number\":1}');}else{process.exit(1);}}" +
      "if(a[0]==='pr'&&a[1]==='list'){if(process.env.FAKE_GH_FAIL)process.exit(1);const l=JSON.parse(process.env.FAKE_GH_PRS||'[]');" +
      "for(let i=0;i<Number(process.env.FAKE_GH_PAD||0);i++)l.push({headRefName:'pad-'+i,headRefOid:'0'.repeat(40),number:1000+i});console.log(JSON.stringify(l));}\n"
  );
  const env = { RMT_GH: script, FAKE_GH_LOG: log };
  const calls = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean) : []);
  return { repo, wt, env, calls };
}

test('rmt land', async (t) => {
  await t.test('local prints merge steps', () => {
    const s = setup({ git: { mode: 'local' } });
    const r = runRmt(['land'], { cwd: s.wt, env: s.env });
    assert.strictEqual(r.code, 0, r.stderr);
    assert.match(r.stdout, /merge --no-ff feat/);
    assert.doesNotMatch(r.stdout, /push/);
    assert.match(r.stdout, /worktree remove/);
    assert.doesNotMatch(r.stdout, /Task landed/);
    assert.strictEqual(g(s.repo, 'branch', '--merged', 'main').includes('feat'), false);
  });

  await t.test('local on base branch refuses', () => {
    const s = setup({ git: { mode: 'local' } });
    const r = runRmt(['land'], { cwd: s.repo, env: s.env });
    assert.strictEqual(r.code, 1);
  });

  await t.test('local --run merges into base', () => {
    const s = setup({ git: { mode: 'local' } });
    const r = runRmt(['land', '--run'], { cwd: s.wt, env: s.env });
    assert.strictEqual(r.code, 0, r.stderr);
    assert.ok(g(s.repo, 'log', 'main', '--format=%s').includes('feat work'));
    assert.ok(!fs.existsSync(s.wt));
    assert.match(r.stdout, /Task landed \(no STATUS\.md, nothing retired\)/);
  });

  await t.test('local --run warns but succeeds when worktree remove fails after merge', () => {
    const s = setup({ git: { mode: 'local' }, branch: 'feature/M21.62-T1-x', plan: '- [ ] M21.62 Build\n  - [ ] T1 [medium] going train\n' });
    fs.writeFileSync(path.join(s.wt, 'scratch.txt'), 'uncommitted\n');
    const r = runRmt(['land', '--run'], { cwd: s.wt, env: s.env });
    assert.strictEqual(r.code, 0, r.stderr);
    assert.match(r.stderr, /rmt land: merged, but could not remove worktree .*feat.* \(in use\?\); remove it later with rmt land --cleanup or by hand/);
    assert.match(r.stdout, /PLAN TICK MISSING/);
    assert.match(r.stdout, /Task landed/);
    assert.ok(g(s.repo, 'log', 'main', '--format=%s').includes('feat work'));
    assert.ok(fs.existsSync(path.join(s.wt, 'scratch.txt')));
  });

  await t.test('local --run still fails when the merge fails', () => {
    const s = setup({ git: { mode: 'local' } });
    fs.writeFileSync(path.join(s.repo, 'f.txt'), 'conflict\n');
    g(s.repo, 'add', '-A');
    g(s.repo, 'commit', '-m', 'conflicting');
    const r = runRmt(['land', '--run'], { cwd: s.wt, env: s.env });
    assert.strictEqual(r.code, 1);
    assert.match(r.stderr, /nothing was merged, feat conflicts with main in: f\.txt/);
    assert.strictEqual(g(s.repo, 'status', '--porcelain', '--untracked-files=no'), '');
    assert.ok(!fs.existsSync(path.join(s.repo, '.git', 'MERGE_HEAD')));
    assert.ok(fs.existsSync(s.wt));
  });

  await t.test('local --run aborts a merge that a hook refuses', () => {
    const s = setup({ git: { mode: 'local' } });
    fs.writeFileSync(path.join(s.repo, '.git', 'hooks', 'commit-msg'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    const r = runRmt(['land', '--run'], { cwd: s.wt, env: s.env });
    assert.strictEqual(r.code, 1);
    assert.match(r.stderr, /rmt land: failed: git merge/);
    assert.match(r.stderr, /The merge was aborted/);
    assert.ok(!fs.existsSync(path.join(s.repo, '.git', 'MERGE_HEAD')));
    assert.ok(!fs.existsSync(path.join(s.repo, 'f.txt')));
  });

  await t.test('a secret anywhere in the branch history stops the landing', () => {
    for (const mode of ['local', 'pr']) {
      const s = setup({ git: { mode } });
      fs.writeFileSync(path.join(s.wt, 'k.js'), 'const k = "' + FAKE_KEY + '";\n');
      g(s.wt, 'add', '-A');
      g(s.wt, 'commit', '-m', 'key');
      const sha = g(s.wt, 'rev-parse', '--short', 'HEAD');
      g(s.wt, 'rm', 'k.js');
      g(s.wt, 'commit', '-m', 'remove key');
      const r = runRmt(['land', '--run'], { cwd: s.wt, env: s.env });
      assert.strictEqual(r.code, 1, mode);
      assert.ok(r.stderr.includes('k.js:1 GitHub token (commit ' + sha + ')'), r.stderr);
      assert.ok(!(r.stdout + r.stderr).includes(FAKE_KEY));
      assert.ok(!g(s.repo, 'log', 'main', '--format=%s').includes('key'));
      assert.strictEqual(g(s.repo, 'ls-remote', 'origin'), '');
      assert.deepStrictEqual(s.calls().filter((c) => c.startsWith('pr')), []);
    }
  });

  await t.test('pr mode reports conflicts, a stale base and test changes, and still pushes', () => {
    const s = setup();
    fs.mkdirSync(path.join(s.repo, 'test'));
    fs.writeFileSync(path.join(s.repo, 'test', 'a.test.js'), "test('one', f);\ntest('two', f);\n");
    g(s.repo, 'add', '-A');
    g(s.repo, 'commit', '-m', 'tests');
    g(s.wt, 'merge', 'main');
    fs.writeFileSync(path.join(s.wt, 'test', 'a.test.js'), "test.skip('one', f);\n");
    g(s.wt, 'commit', '-am', 'fewer tests');
    fs.writeFileSync(path.join(s.repo, 'f.txt'), 'other\n');
    g(s.repo, 'add', '-A');
    g(s.repo, 'commit', '-m', 'conflicting');
    g(s.repo, 'push', 'origin', 'main');
    const r = runRmt(['land'], { cwd: s.wt, env: s.env });
    assert.strictEqual(r.code, 0, r.stderr);
    assert.match(r.stdout, /CONFLICTS: feat conflicts with origin\/main in: f\.txt/);
    assert.match(r.stdout, /BEHIND BASE: origin\/main has 1 commit that feat does not/);
    assert.match(r.stdout, /TESTS SKIPPED: feat adds skip or only markers at test\/a\.test\.js:1/);
    assert.match(r.stdout, /FEWER TESTS: feat removes 1 more test than it adds/);
    assert.match(r.stdout, /pushed feat/);
  });

  await t.test('a clean branch prints no warnings', () => {
    const s = setup();
    g(s.repo, 'push', 'origin', 'main');
    const r = runRmt(['land'], { cwd: s.wt, env: s.env });
    assert.strictEqual(r.code, 0, r.stderr);
    assert.doesNotMatch(r.stdout + r.stderr, /CONFLICTS|BEHIND|TESTS|skipped|did not run/);
  });

  await t.test('local --run waits for the land lock and releases its own', () => {
    const s = setup({ git: { mode: 'local' } });
    const env = { ...s.env, COORD_DIR: '', COORD_POLL: '1', RMT_LAND_WAIT: '1', RMT_SESSION_ID: '', CLAUDE_CODE_SESSION_ID: '' };
    runRmt(['coord', 'claim', 'land', 'x'], { cwd: s.repo, env: { ...env, COORD_WHO: 'other' } });
    const busy = runRmt(['land', '--run'], { cwd: s.wt, env });
    assert.strictEqual(busy.code, 1);
    assert.match(busy.stderr, /timed out waiting for the land lock/);
    runRmt(['coord', 'release', 'land'], { cwd: s.repo, env: { ...env, COORD_WHO: 'other' } });
    const r = runRmt(['land', '--run'], { cwd: s.wt, env });
    assert.strictEqual(r.code, 0, r.stderr);
    assert.ok(!fs.existsSync(path.join(s.repo, '.coord', 'locks', 'land')));
  });

  await t.test('local --run leaves a merge someone else started alone', () => {
    const s = setup({ git: { mode: 'local' } });
    g(s.repo, 'checkout', '-b', 'other');
    fs.writeFileSync(path.join(s.repo, 'o.txt'), 'o\n');
    g(s.repo, 'add', '-A');
    g(s.repo, 'commit', '-m', 'other');
    g(s.repo, 'checkout', 'main');
    g(s.repo, 'merge', '--no-ff', '--no-commit', 'other');
    const r = runRmt(['land', '--run'], { cwd: s.wt, env: s.env });
    assert.strictEqual(r.code, 1);
    assert.ok(fs.existsSync(path.join(s.repo, '.git', 'MERGE_HEAD')));
    assert.ok(fs.existsSync(path.join(s.repo, 'o.txt')));
  });

  await t.test('local --run never pushes to origin', () => {
    const s = setup({ git: { mode: 'local' } });
    g(s.repo, 'push', 'origin', 'main');
    const before = g(s.repo, 'rev-parse', 'origin/main');
    const bare = g(s.repo, 'remote', 'get-url', 'origin');
    const r = runRmt(['land', '--run'], { cwd: s.wt, env: s.env });
    assert.strictEqual(r.code, 0, r.stderr);
    assert.doesNotMatch(r.stdout, /push/);
    assert.strictEqual(g(bare, 'rev-parse', 'main'), before);
    assert.notStrictEqual(g(s.repo, 'rev-parse', 'main'), before);
  });

  await t.test('local --run refuses when main checkout is not on base', () => {
    const s = setup({ git: { mode: 'local' } });
    g(s.repo, 'checkout', '-b', 'other');
    const r = runRmt(['land', '--run'], { cwd: s.wt, env: s.env });
    assert.strictEqual(r.code, 1);
    assert.match(r.stderr, /main checkout is on other, not main; check out main first/);
    assert.doesNotMatch(r.stdout, /Task landed/);
    assert.ok(fs.existsSync(s.wt));
    assert.ok(!g(s.repo, 'log', 'other', '--format=%s').includes('feat work'));
  });

  await t.test('gh timeout counts as not merged', () => {
    const s = setup();
    const slow = path.join(path.dirname(s.repo), 'slowgh.js');
    fs.writeFileSync(slow, "Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,5000);console.log(JSON.stringify({state:'MERGED'}));\n");
    const r = runRmt(['land', '--cleanup'], { cwd: s.repo, env: { RMT_GH: slow, RMT_GH_TIMEOUT_MS: '300' } });
    assert.strictEqual(r.code, 0, r.stderr);
    assert.doesNotMatch(r.stdout, /removed/);
    assert.match(r.stdout, /GitHub check skipped \(gh timed out after 0\.3 s\)/);
    assert.ok(fs.existsSync(s.wt));
  });

  await t.test('missing gh exits 1 with steps', () => {
    const s = setup();
    const r = runRmt(['land'], { cwd: s.wt, env: { RMT_GH: path.join(path.dirname(s.repo), 'no-such-gh') } });
    assert.strictEqual(r.code, 1);
    assert.match(r.stdout, /gh pr create --base main --fill/);
  });

  await t.test('pr creates PR via gh', () => {
    const s = setup();
    const r = runRmt(['land'], { cwd: s.wt, env: s.env });
    assert.strictEqual(r.code, 0, r.stderr);
    assert.ok(s.calls().includes('pr create --base main --fill'), s.calls().join('|'));
    assert.ok(g(s.repo, 'branch', '-r').includes('origin/feat'));
  });

  await t.test('pr skips create when PR exists', () => {
    const s = setup();
    const r = runRmt(['land'], { cwd: s.wt, env: { ...s.env, FAKE_GH_PR_EXISTS: '1' } });
    assert.strictEqual(r.code, 0, r.stderr);
    assert.ok(s.calls().some((c) => c.startsWith('pr view')));
    assert.ok(!s.calls().some((c) => c.startsWith('pr create')));
  });

  await t.test('pr without origin exits 1 with steps', () => {
    const s = setup({ origin: false });
    const r = runRmt(['land'], { cwd: s.wt, env: s.env });
    assert.strictEqual(r.code, 1);
    assert.match(r.stdout, /git push -u origin feat/);
    assert.match(r.stdout, /gh pr create --base main --fill/);
  });

  await t.test('auto prints review-then-merge steps and does not call gh pr merge', () => {
    const s = setup({ git: { merge: 'auto' } });
    const r = runRmt(['land'], { cwd: s.wt, env: s.env });
    assert.strictEqual(r.code, 0, r.stderr);
    assert.match(r.stdout, /gh pr comment/);
    assert.match(r.stdout, /gh pr checks/);
    assert.match(r.stdout, /gh pr merge --merge --delete-branch/);
    assert.ok(!s.calls().some((c) => c.startsWith('pr merge')));
  });

  await t.test('auto falls back to general-purpose agent when reviewer is not on base', () => {
    const s = setup({ git: { merge: 'auto' } });
    fs.mkdirSync(path.join(s.wt, '.claude', 'agents'), { recursive: true });
    fs.writeFileSync(path.join(s.wt, '.claude', 'agents', 'reviewer.md'), 'Review.\n');
    g(s.wt, 'add', '-A');
    g(s.wt, 'commit', '-m', 'add reviewer');
    const r = runRmt(['land'], { cwd: s.wt, env: s.env });
    assert.strictEqual(r.code, 0, r.stderr);
    assert.match(r.stdout, /reviewer agent is not on main yet.*general-purpose agent.*reviewer\.md/);
  });

  await t.test('auto keeps reviewer step when reviewer is on base', () => {
    const s = setup({ git: { merge: 'auto' } });
    fs.mkdirSync(path.join(s.repo, '.claude', 'agents'), { recursive: true });
    fs.writeFileSync(path.join(s.repo, '.claude', 'agents', 'reviewer.md'), 'Review.\n');
    g(s.repo, 'add', '-A');
    g(s.repo, 'commit', '-m', 'add reviewer');
    const r = runRmt(['land'], { cwd: s.wt, env: s.env });
    assert.strictEqual(r.code, 0, r.stderr);
    assert.match(r.stdout, /A delegated reviewer reviews the diff/);
    assert.doesNotMatch(r.stdout, /not on main yet/);
  });

  await t.test('cleanup removes merged worktree', () => {
    const s = setup();
    g(s.repo, 'merge', '--no-ff', '-m', 'merge feat', 'feat');
    const r = runRmt(['land', '--cleanup'], { cwd: s.repo, env: { ...s.env, FAKE_GH_STATE: 'MERGED' } });
    assert.strictEqual(r.code, 0, r.stderr);
    assert.match(r.stdout, /removed feat/);
    assert.strictEqual(r.stdout.split('Task landed').length - 1, 1);
    assert.ok(!fs.existsSync(s.wt));
    assert.strictEqual(g(s.repo, 'branch', '--list', 'feat'), '');
  });

  await t.test('cleanup reminds when the merged task is unticked on base', () => {
    const s = setup({ branch: 'feature/M21.62-T1-x', plan: '- [ ] M21.62 Build\n  - [ ] T1 [medium] going train\n' });
    g(s.repo, 'merge', '--no-ff', '-m', 'merge feat', 'feature/M21.62-T1-x');
    const r = runRmt(['land', '--cleanup'], { cwd: s.repo, env: { ...s.env, FAKE_GH_STATE: 'MERGED' } });
    assert.strictEqual(r.code, 0, r.stderr);
    assert.match(r.stdout, /PLAN TICK MISSING: PLAN\.md on main still has "M21\.62 T1 \[medium\] going train"/);
    assert.match(r.stdout, /removed feature\/M21\.62-T1-x/);
  });

  await t.test('cleanup is quiet when the merged task is ticked on base', () => {
    const s = setup({ branch: 'feature/M21.62-T1-x', plan: '- [ ] M21.62 Build\n  - [x] T1 [medium] going train\n' });
    g(s.repo, 'merge', '--no-ff', '-m', 'merge feat', 'feature/M21.62-T1-x');
    const r = runRmt(['land', '--cleanup'], { cwd: s.repo, env: { ...s.env, FAKE_GH_STATE: 'MERGED' } });
    assert.strictEqual(r.code, 0, r.stderr);
    assert.doesNotMatch(r.stdout, /PLAN TICK MISSING/);
  });

  await t.test('cleanup is quiet when the merged task is marked as waiting for a check', () => {
    const s = setup({ branch: 'feature/M21.62-T1-x', plan: '- [ ] M21.62 Build\n  - [ ] T1 (merged 2026-12-02 PR #12; open: check on a device) going train\n' });
    g(s.repo, 'merge', '--no-ff', '-m', 'merge feat', 'feature/M21.62-T1-x');
    const r = runRmt(['land', '--cleanup'], { cwd: s.repo, env: { ...s.env, FAKE_GH_STATE: 'MERGED' } });
    assert.strictEqual(r.code, 0, r.stderr);
    assert.doesNotMatch(r.stdout, /PLAN TICK MISSING/);
    assert.match(r.stdout, /removed feature\/M21\.62-T1-x/);
  });

  await t.test('cleanup leaves open worktrees alone', () => {
    const s = setup();
    const r = runRmt(['land', '--cleanup'], { cwd: s.repo, env: s.env });
    assert.strictEqual(r.code, 0, r.stderr);
    assert.doesNotMatch(r.stdout, /removed/);
    assert.ok(fs.existsSync(s.wt));
  });

  await t.test('local cleanup removes merged worktree and prints plan reminder without gh', () => {
    const s = setup({ git: { mode: 'local' }, branch: 'feature/M21.62-T1-x', plan: '- [ ] M21.62 Build\n  - [ ] T1 [medium] going train\n' });
    g(s.repo, 'merge', '--no-ff', '-m', 'merge feat', 'feature/M21.62-T1-x');
    const r = runRmt(['land', '--cleanup'], { cwd: s.repo, env: s.env });
    assert.strictEqual(r.code, 0, r.stderr);
    assert.match(r.stdout, /PLAN TICK MISSING: PLAN\.md on main still has "M21\.62 T1 \[medium\] going train"/);
    assert.match(r.stdout, /removed feature\/M21\.62-T1-x/);
    assert.ok(!fs.existsSync(s.wt));
    assert.strictEqual(g(s.repo, 'branch', '--list', 'feature/M21.62-T1-x'), '');
    assert.strictEqual(s.calls().length, 0);
  });

  await t.test('local cleanup skips 0-commit worktree sitting at base', () => {
    const s = setup({ git: { mode: 'local' } });
    const wt2 = path.join(s.repo, 'worktrees', 'fresh');
    g(s.repo, 'worktree', 'add', '-b', 'fresh', wt2);
    const r = runRmt(['land', '--cleanup'], { cwd: s.repo, env: s.env });
    assert.strictEqual(r.code, 0, r.stderr);
    assert.doesNotMatch(r.stdout, /removed fresh/);
    assert.ok(fs.existsSync(wt2));
    assert.strictEqual(s.calls().length, 0);
  });

  await t.test('pr cleanup removes locally merged worktree when gh is missing', () => {
    const s = setup();
    g(s.repo, 'merge', '--no-ff', '-m', 'merge feat', 'feat');
    const r = runRmt(['land', '--cleanup'], { cwd: s.repo, env: { RMT_GH: 'no-such-gh' } });
    assert.strictEqual(r.code, 0, r.stderr);
    assert.match(r.stdout, /removed feat/);
    assert.ok(!fs.existsSync(s.wt));
  });

  await t.test('cleanup removes empty orphan dir under worktrees', () => {
    const s = setup({ git: { mode: 'local' } });
    const orphan = path.join(s.repo, 'worktrees', 'empty-orphan');
    fs.mkdirSync(orphan, { recursive: true });
    const r = runRmt(['land', '--cleanup'], { cwd: s.repo, env: s.env });
    assert.strictEqual(r.code, 0, r.stderr);
    assert.match(r.stdout, /removed orphan dir worktrees\/empty-orphan/);
    assert.ok(!fs.existsSync(orphan));
  });

  await t.test('cleanup removes orphan dir with dead gitdir pointer', () => {
    const s = setup({ git: { mode: 'local' } });
    const orphan = path.join(s.repo, 'worktrees', 'dead-ptr');
    fs.mkdirSync(orphan, { recursive: true });
    fs.writeFileSync(path.join(orphan, '.git'), 'gitdir: ' + path.join(s.repo, '.git', 'worktrees', 'gone') + '\n');
    const r = runRmt(['land', '--cleanup'], { cwd: s.repo, env: s.env });
    assert.strictEqual(r.code, 0, r.stderr);
    assert.match(r.stdout, /removed orphan dir worktrees\/dead-ptr/);
    assert.ok(!fs.existsSync(orphan));
  });

  await t.test('cleanup keeps non-empty unregistered dir under worktrees', () => {
    const s = setup({ git: { mode: 'local' } });
    const stray = path.join(s.repo, 'worktrees', 'stray');
    fs.mkdirSync(stray, { recursive: true });
    fs.writeFileSync(path.join(stray, 'notes.txt'), 'keep\n');
    const r = runRmt(['land', '--cleanup'], { cwd: s.repo, env: s.env });
    assert.strictEqual(r.code, 0, r.stderr);
    assert.match(r.stdout, /unregistered worktree dir worktrees\/stray \(non-empty, kept\)/);
    assert.ok(fs.existsSync(stray));
  });

  await t.test('cleanup does not treat detached-HEAD worktree as orphan', () => {
    const s = setup({ git: { mode: 'local' } });
    const det = path.join(s.repo, 'worktrees', 'detached');
    g(s.repo, 'worktree', 'add', '--detach', det);
    const r = runRmt(['land', '--cleanup'], { cwd: s.repo, env: s.env });
    assert.strictEqual(r.code, 0, r.stderr);
    assert.doesNotMatch(r.stdout, /orphan|unregistered/);
    assert.ok(fs.existsSync(det));
  });

  await t.test('cleanup keeps 0-commit branch after base advances (local and pr)', () => {
    for (const mode of ['local', 'pr']) {
      const repo = tmpRepo({ branch: 'develop' });
      fs.mkdirSync(path.join(repo, '.claude'));
      fs.writeFileSync(path.join(repo, '.claude', 'remontoire.json'), JSON.stringify({ git: { mode, base: 'develop' } }));
      g(repo, 'add', '-A');
      g(repo, 'commit', '-m', 'a');
      const wt = path.join(repo, 'worktrees', 'feat-fresh');
      g(repo, 'worktree', 'add', '-b', 'feat/fresh', wt);
      fs.writeFileSync(path.join(repo, 'b.txt'), 'b\n');
      g(repo, 'add', '-A');
      g(repo, 'commit', '-m', 'b');
      assert.strictEqual(isLocallyMerged(repo, 'feat/fresh', 'develop'), false);
      const r = runRmt(['land', '--cleanup'], { cwd: repo, env: { RMT_GH: 'no-such-gh' } });
      assert.strictEqual(r.code, 0, r.stderr);
      assert.doesNotMatch(r.stdout, /removed feat\/fresh/);
      assert.ok(fs.existsSync(wt));
      assert.ok(g(repo, 'branch', '--list', 'feat/fresh').includes('feat/fresh'));
    }
  });

  await t.test('cleanup keeps 0-commit branch after base advances even without reflog', () => {
    const repo = tmpRepo({ branch: 'develop' });
    fs.mkdirSync(path.join(repo, '.claude'));
    fs.writeFileSync(path.join(repo, '.claude', 'remontoire.json'), JSON.stringify({ git: { mode: 'local', base: 'develop' } }));
    g(repo, 'add', '-A');
    g(repo, 'commit', '-m', 'a');
    const wt = path.join(repo, 'worktrees', 'feat-fresh');
    g(repo, 'worktree', 'add', '-b', 'feat/fresh', wt);
    fs.writeFileSync(path.join(repo, 'b.txt'), 'b\n');
    g(repo, 'add', '-A');
    g(repo, 'commit', '-m', 'b');
    fs.rmSync(path.join(repo, '.git', 'logs', 'refs', 'heads', 'feat', 'fresh'), { force: true });
    assert.strictEqual(isLocallyMerged(repo, 'feat/fresh', 'develop'), false);
    const r = runRmt(['land', '--cleanup'], { cwd: repo });
    assert.strictEqual(r.code, 0, r.stderr);
    assert.doesNotMatch(r.stdout, /removed feat\/fresh/);
    assert.ok(fs.existsSync(wt));
    assert.ok(g(repo, 'branch', '--list', 'feat/fresh').includes('feat/fresh'));
  });

  await t.test('isLocallyMerged and cleanup detect --no-ff merged branch with and without reflog', () => {
    const repo = tmpRepo({ branch: 'develop' });
    fs.mkdirSync(path.join(repo, '.claude'));
    fs.writeFileSync(path.join(repo, '.claude', 'remontoire.json'), JSON.stringify({ git: { mode: 'local', base: 'develop' } }));
    g(repo, 'add', '-A');
    g(repo, 'commit', '-m', 'a');
    const wt = path.join(repo, 'worktrees', 'feat-merged');
    g(repo, 'worktree', 'add', '-b', 'feat/merged', wt);
    fs.writeFileSync(path.join(wt, 'm.txt'), 'm\n');
    g(wt, 'add', '-A');
    g(wt, 'commit', '-m', 'm');
    g(repo, 'merge', '--no-ff', '-m', 'merge feat/merged', 'feat/merged');
    assert.strictEqual(isLocallyMerged(repo, 'feat/merged', 'develop'), true);
    fs.rmSync(path.join(repo, '.git', 'logs', 'refs', 'heads', 'feat', 'merged'), { force: true });
    assert.strictEqual(isLocallyMerged(repo, 'feat/merged', 'develop'), true);
    const r = runRmt(['land', '--cleanup'], { cwd: repo });
    assert.strictEqual(r.code, 0, r.stderr);
    assert.match(r.stdout, /removed feat\/merged/);
    assert.ok(!fs.existsSync(wt));
    assert.strictEqual(g(repo, 'branch', '--list', 'feat/merged'), '');
  });

  await t.test('isLocallyMerged and cleanup detect fast-forward merged branches', () => {
    const repo = tmpRepo({ branch: 'develop' });
    fs.mkdirSync(path.join(repo, '.claude'));
    fs.writeFileSync(path.join(repo, '.claude', 'remontoire.json'), JSON.stringify({ git: { mode: 'local', base: 'develop' } }));
    g(repo, 'add', '-A');
    g(repo, 'commit', '-m', 'a');

    const wt1 = path.join(repo, 'worktrees', 'feat-ff1');
    g(repo, 'worktree', 'add', '-b', 'feat/ff1', wt1);
    fs.writeFileSync(path.join(wt1, 'ff1.txt'), 'ff1\n');
    g(wt1, 'add', '-A');
    g(wt1, 'commit', '-m', 'ff1');
    g(repo, 'merge', '--ff-only', 'feat/ff1');
    assert.strictEqual(isLocallyMerged(repo, 'feat/ff1', 'develop'), true);
    const r1 = runRmt(['land', '--cleanup'], { cwd: repo });
    assert.strictEqual(r1.code, 0, r1.stderr);
    assert.match(r1.stdout, /removed feat\/ff1/);
    assert.ok(!fs.existsSync(wt1));
    assert.strictEqual(g(repo, 'branch', '--list', 'feat/ff1'), '');

    const wt2 = path.join(repo, 'worktrees', 'feat-ff2');
    g(repo, 'worktree', 'add', '-b', 'feat/ff2', wt2);
    fs.writeFileSync(path.join(wt2, 'ff2.txt'), 'ff2\n');
    g(wt2, 'add', '-A');
    g(wt2, 'commit', '-m', 'ff2');
    g(repo, 'merge', '--ff-only', 'feat/ff2');
    fs.writeFileSync(path.join(repo, 'after.txt'), 'after\n');
    g(repo, 'add', '-A');
    g(repo, 'commit', '-m', 'after');
    assert.strictEqual(isLocallyMerged(repo, 'feat/ff2', 'develop'), true);
    const r2 = runRmt(['land', '--cleanup'], { cwd: repo });
    assert.strictEqual(r2.code, 0, r2.stderr);
    assert.match(r2.stdout, /removed feat\/ff2/);
    assert.ok(!fs.existsSync(wt2));
    assert.strictEqual(g(repo, 'branch', '--list', 'feat/ff2'), '');
  });

  await t.test('cleanup keeps branch caught up via merge --ff-only from base', () => {
    const repo = tmpRepo({ branch: 'develop' });
    fs.mkdirSync(path.join(repo, '.claude'));
    fs.writeFileSync(path.join(repo, '.claude', 'remontoire.json'), JSON.stringify({ git: { mode: 'local', base: 'develop', worktreeDir: 'wt' } }));
    g(repo, 'add', '-A');
    g(repo, 'commit', '-m', 'config');
    const wt = path.join(repo, 'wt', 'ffcatch');
    g(repo, 'worktree', 'add', '-b', 'feat/ffcatch', wt, 'develop');
    fs.writeFileSync(path.join(repo, 'd1.txt'), 'd1\n');
    g(repo, 'add', '-A');
    g(repo, 'commit', '-m', 'd1');
    g(wt, 'merge', '--ff-only', 'develop');
    assert.strictEqual(isLocallyMerged(repo, 'feat/ffcatch', 'develop'), false);
    fs.writeFileSync(path.join(repo, 'd2.txt'), 'd2\n');
    g(repo, 'add', '-A');
    g(repo, 'commit', '-m', 'd2');
    assert.strictEqual(isLocallyMerged(repo, 'feat/ffcatch', 'develop'), false);
    const r = runRmt(['land', '--cleanup'], { cwd: repo });
    assert.strictEqual(r.code, 0, r.stderr);
    assert.doesNotMatch(r.stdout, /removed feat\/ffcatch/);
    assert.ok(fs.existsSync(wt));
    assert.ok(g(repo, 'branch', '--list', 'feat/ffcatch').includes('feat/ffcatch'));
  });

  await t.test('isLocallyMerged returns false when branch only moved via reset --hard', () => {
    const repo = tmpRepo({ branch: 'develop' });
    fs.mkdirSync(path.join(repo, '.claude'));
    fs.writeFileSync(path.join(repo, '.claude', 'remontoire.json'), JSON.stringify({ git: { mode: 'local', base: 'develop' } }));
    g(repo, 'add', '-A');
    g(repo, 'commit', '-m', 'config');
    const wt = path.join(repo, 'worktrees', 'resetcatch');
    g(repo, 'worktree', 'add', '-b', 'feat/resetcatch', wt, 'develop');
    fs.writeFileSync(path.join(repo, 'd1.txt'), 'd1\n');
    g(repo, 'add', '-A');
    g(repo, 'commit', '-m', 'd1');
    g(wt, 'reset', '--hard', 'develop');
    assert.strictEqual(isLocallyMerged(repo, 'feat/resetcatch', 'develop'), false);
    fs.writeFileSync(path.join(repo, 'd2.txt'), 'd2\n');
    g(repo, 'add', '-A');
    g(repo, 'commit', '-m', 'd2');
    assert.strictEqual(isLocallyMerged(repo, 'feat/resetcatch', 'develop'), false);
    const r = runRmt(['land', '--cleanup'], { cwd: repo });
    assert.strictEqual(r.code, 0, r.stderr);
    assert.doesNotMatch(r.stdout, /removed feat\/resetcatch/);
    assert.ok(fs.existsSync(wt));
    assert.ok(g(repo, 'branch', '--list', 'feat/resetcatch').includes('feat/resetcatch'));
  });

  await t.test('isLocallyMerged and cleanup detect cherry-pick and commit --amend branches merged into base', () => {
    const repo = tmpRepo({ branch: 'develop' });
    fs.mkdirSync(path.join(repo, '.claude'));
    fs.writeFileSync(path.join(repo, '.claude', 'remontoire.json'), JSON.stringify({ git: { mode: 'local', base: 'develop' } }));
    g(repo, 'add', '-A');
    g(repo, 'commit', '-m', 'config');

    g(repo, 'checkout', '-b', 'source');
    fs.writeFileSync(path.join(repo, 'cp.txt'), 'cp\n');
    g(repo, 'add', '-A');
    g(repo, 'commit', '-m', 'cp source');
    const cpSha = g(repo, 'rev-parse', 'HEAD');
    g(repo, 'checkout', 'develop');

    const wtCp = path.join(repo, 'worktrees', 'feat-cp');
    g(repo, 'worktree', 'add', '-b', 'feat/cp', wtCp, 'develop');
    g(wtCp, 'cherry-pick', cpSha);
    g(repo, 'merge', '--no-ff', '-m', 'merge feat/cp', 'feat/cp');
    assert.strictEqual(isLocallyMerged(repo, 'feat/cp', 'develop'), true);

    const wtAmend = path.join(repo, 'worktrees', 'feat-amend');
    g(repo, 'worktree', 'add', '-b', 'feat/amend', wtAmend, 'develop');
    fs.writeFileSync(path.join(wtAmend, 'am.txt'), 'am\n');
    g(wtAmend, 'add', '-A');
    g(wtAmend, 'commit', '-m', 'initial');
    fs.writeFileSync(path.join(wtAmend, 'am.txt'), 'amended\n');
    g(wtAmend, 'add', '-A');
    g(wtAmend, 'commit', '--amend', '-m', 'amended');
    g(repo, 'merge', '--no-ff', '-m', 'merge feat/amend', 'feat/amend');
    assert.strictEqual(isLocallyMerged(repo, 'feat/amend', 'develop'), true);

    const r = runRmt(['land', '--cleanup'], { cwd: repo });
    assert.strictEqual(r.code, 0, r.stderr);
    assert.match(r.stdout, /removed feat\/cp/);
    assert.match(r.stdout, /removed feat\/amend/);
    assert.ok(!fs.existsSync(wtCp));
    assert.ok(!fs.existsSync(wtAmend));
    assert.strictEqual(g(repo, 'branch', '--list', 'feat/cp'), '');
    assert.strictEqual(g(repo, 'branch', '--list', 'feat/amend'), '');
  });

  const statusFiles = (repo, text, ignored) => {
    if (ignored) {
      fs.writeFileSync(path.join(repo, '.gitignore'), 'STATUS.md\ndocs/STATUS_ARCHIVE.md\n');
      g(repo, 'add', '-A');
      g(repo, 'commit', '-m', 'ignore status');
    }
    fs.writeFileSync(path.join(repo, 'STATUS.md'), text);
    if (!ignored) {
      g(repo, 'add', 'STATUS.md');
      g(repo, 'commit', '-m', 'add status');
    }
  };

  await t.test('land --run retires the tagged handoff and adds a dated line', () => {
    const s = setup({ git: { mode: 'local' } });
    statusFiles(s.repo, 'IN_PROGRESS\n\nHANDOFF w 2026-12-01 [feat]: doing it\n', true);
    const r = runRmt(['land', '--run'], { cwd: s.wt, env: s.env });
    assert.strictEqual(r.code, 0, r.stderr);
    assert.match(r.stdout, /Task landed: its STATUS handoff was retired and a dated line added/);
    const status = fs.readFileSync(path.join(s.repo, 'STATUS.md'), 'utf8');
    assert.doesNotMatch(status, /HANDOFF w/);
    assert.match(status, /^- \d{4}-\d\d-\d\d: feat landed: feat work$/m);
    assert.match(fs.readFileSync(path.join(s.repo, 'docs', 'STATUS_ARCHIVE.md'), 'utf8'), /HANDOFF w 2026-12-01 \[feat\]: doing it/);
  });

  await t.test('land --run writes the tip commit subject in the dated line', () => {
    const s = setup({ git: { mode: 'local' }, branch: 'feature/x' });
    statusFiles(s.repo, 'IN_PROGRESS\n\nHANDOFF w 2026-12-01 [feature/x]: doing it\n', true);
    const r = runRmt(['land', '--run'], { cwd: s.wt, env: s.env });
    assert.strictEqual(r.code, 0, r.stderr);
    assert.match(fs.readFileSync(path.join(s.repo, 'STATUS.md'), 'utf8'), /^- \d{4}-\d\d-\d\d: feature\/x landed: feat work$/m);
  });

  await t.test('land --cleanup writes one Landed line naming every merged worktree', () => {
    const s = setup({ git: { mode: 'local' } });
    const wt2 = addWt(s.repo, 'other');
    assert.ok(wt2);
    statusFiles(s.repo, 'IN_PROGRESS\n\n- 2026-12-01: older note\n', true);
    g(s.repo, 'merge', '--no-ff', '-m', 'merge feat', 'feat');
    g(s.repo, 'merge', '--no-ff', '-m', 'merge other', 'other');
    const r = runRmt(['land', '--cleanup'], { cwd: s.repo, env: s.env });
    assert.strictEqual(r.code, 0, r.stderr);
    const status = fs.readFileSync(path.join(s.repo, 'STATUS.md'), 'utf8');
    assert.match(status, /^- \d{4}-\d\d-\d\d: Landed: (feat \(feat work\), other \(other work\)|other \(other work\), feat \(feat work\))$/m);
    assert.strictEqual(status.split('\n').filter((l) => /landed/i.test(l)).length, 1);
  });

  await t.test('land --cleanup uses the merged PR title and cuts it to 120 characters', () => {
    const s = setup();
    const tip = g(s.repo, 'rev-parse', 'feat');
    const title = 'x'.repeat(150);
    s.env.FAKE_GH_PRS = JSON.stringify([{ headRefName: 'feat', headRefOid: tip, number: 4, mergedAt: '2026-11-01T00:00:00Z', title }]);
    statusFiles(s.repo, 'IN_PROGRESS\n', true);
    const r = runRmt(['land', '--cleanup'], { cwd: s.repo, env: s.env });
    assert.strictEqual(r.code, 0, r.stderr);
    const status = fs.readFileSync(path.join(s.repo, 'STATUS.md'), 'utf8');
    assert.match(status, /: feat landed: x{120}$/m);
    assert.ok(s.calls().some((c) => /headRefName,headRefOid,number,mergedAt,title/.test(c)));
  });

  await t.test('a branch already named by a dated line gets no new landed line', () => {
    const s = setup({ git: { mode: 'local' } });
    statusFiles(s.repo, 'IN_PROGRESS\n\n- 2026-12-01: feat landed: earlier\n', true);
    const r = runRmt(['land', '--run'], { cwd: s.wt, env: s.env });
    assert.strictEqual(r.code, 0, r.stderr);
    const status = fs.readFileSync(path.join(s.repo, 'STATUS.md'), 'utf8');
    assert.strictEqual(status.split('\n').filter((l) => /feat landed/.test(l)).length, 1);
  });

  await t.test('land supersedes untagged handoffs', () => {
    const s = setup({ git: { mode: 'local' } });
    statusFiles(s.repo, 'IN_PROGRESS\n\nHANDOFF other 2026-12-01: stale\nHANDOFF w 2026-12-02 [feat]: doing it\n', true);
    const r = runRmt(['land', '--run'], { cwd: s.wt, env: s.env });
    assert.strictEqual(r.code, 0, r.stderr);
    const status = fs.readFileSync(path.join(s.repo, 'STATUS.md'), 'utf8');
    assert.doesNotMatch(status, /HANDOFF other/);
    assert.match(fs.readFileSync(path.join(s.repo, 'docs', 'STATUS_ARCHIVE.md'), 'utf8'), /HANDOFF other 2026-12-01: stale/);
  });

  await t.test('land --cleanup retires handoffs of merged branches only', () => {
    const s = setup({ git: { mode: 'local' } });
    const wt2 = path.join(s.repo, 'worktrees', 'other');
    g(s.repo, 'worktree', 'add', '-b', 'other', wt2);
    fs.writeFileSync(path.join(wt2, 'o.txt'), 'o\n');
    g(wt2, 'add', '-A');
    g(wt2, 'commit', '-m', 'other work');
    statusFiles(s.repo, 'IN_PROGRESS\n\nHANDOFF a 2026-12-01 [feat]: one\nHANDOFF b 2026-12-01 [other]: two\n', true);
    g(s.repo, 'merge', '--no-ff', '-m', 'merge feat', 'feat');
    const r = runRmt(['land', '--cleanup'], { cwd: s.repo, env: s.env });
    assert.strictEqual(r.code, 0, r.stderr);
    const status = fs.readFileSync(path.join(s.repo, 'STATUS.md'), 'utf8');
    assert.doesNotMatch(status, /HANDOFF a/);
    assert.match(status, /HANDOFF b 2026-12-01 \[other\]: two/);
    assert.match(status, /: feat landed: feat work$/m);
    assert.doesNotMatch(status, /other landed/);
  });

  await t.test('land --cleanup retires the handoff of a merged branch with no worktree', () => {
    const s = setup({ git: { mode: 'local' } });
    const gw = path.join(s.repo, 'worktrees', 'gone');
    g(s.repo, 'worktree', 'add', '-b', 'gone', gw);
    fs.writeFileSync(path.join(gw, 'g.txt'), 'g\n');
    g(gw, 'add', '-A');
    g(gw, 'commit', '-m', 'gone work');
    g(s.repo, 'merge', '--no-ff', '-m', 'merge gone', 'gone');
    g(s.repo, 'worktree', 'remove', gw);
    statusFiles(s.repo, 'IN_PROGRESS\n\nHANDOFF a 2026-12-01 [gone]: one\nHANDOFF b 2026-12-01 [feat]: two\n', true);
    const r = runRmt(['land', '--cleanup'], { cwd: s.repo, env: s.env });
    assert.strictEqual(r.code, 0, r.stderr);
    const status = fs.readFileSync(path.join(s.repo, 'STATUS.md'), 'utf8');
    assert.doesNotMatch(status, /HANDOFF a/);
    assert.match(status, /HANDOFF b 2026-12-01 \[feat\]: two/);
    assert.match(status, /: gone landed$/m);
    assert.match(fs.readFileSync(path.join(s.repo, 'docs', 'STATUS_ARCHIVE.md'), 'utf8'), /HANDOFF a 2026-12-01 \[gone\]: one/);
  });

  await t.test('land --cleanup retires the handoff of a branch behind the tip of its merged PR', () => {
    const s = setup();
    const tip = g(s.repo, 'rev-parse', 'feat');
    const head = g(s.repo, 'commit-tree', 'feat^{tree}', '-p', tip, '-m', 'later');
    s.env.FAKE_GH_PRS = JSON.stringify([{ headRefName: 'feat', headRefOid: head, number: 5, mergedAt: '2026-11-01T00:00:00Z', title: 'Ship feat' }]);
    statusFiles(s.repo, 'IN_PROGRESS\n\nHANDOFF a 2026-12-01 [feat]: one\n', true);
    const r = runRmt(['land', '--cleanup'], { cwd: s.repo, env: s.env });
    assert.strictEqual(r.code, 0, r.stderr);
    const status = fs.readFileSync(path.join(s.repo, 'STATUS.md'), 'utf8');
    assert.doesNotMatch(status, /HANDOFF a/);
    assert.match(status, /: feat landed: Ship feat$/m);
  });

  await t.test('land --cleanup retires the handoff of a deleted branch whose PR merged after the handoff date', () => {
    const s = setup();
    g(s.repo, 'worktree', 'remove', '--force', s.wt);
    g(s.repo, 'branch', '-D', 'feat');
    s.env.FAKE_GH_PRS = JSON.stringify([{ headRefName: 'feat', headRefOid: 'a'.repeat(40), number: 5, mergedAt: '2026-12-02T00:00:00Z', title: 'Ship feat' }]);
    statusFiles(s.repo, 'IN_PROGRESS\n\nHANDOFF a 2026-12-01 [feat]: one\n', true);
    const r = runRmt(['land', '--cleanup'], { cwd: s.repo, env: s.env });
    assert.strictEqual(r.code, 0, r.stderr);
    const status = fs.readFileSync(path.join(s.repo, 'STATUS.md'), 'utf8');
    assert.doesNotMatch(status, /HANDOFF a/);
    assert.match(status, /: feat landed: Ship feat$/m);
  });

  await t.test('land --cleanup keeps a handoff whose branch name only matches an old merged PR', () => {
    const s = setup();
    g(s.repo, 'branch', 'again', 'feat');
    g(s.repo, 'branch', 'fresh', 'feat');
    const tip = g(s.repo, 'rev-parse', 'fresh');
    s.env.FAKE_GH_PRS = JSON.stringify([
      { headRefName: 'again', headRefOid: 'a'.repeat(40), number: 3, mergedAt: '2026-11-01T00:00:00Z' },
      { headRefName: 'fresh', headRefOid: tip, number: 4, mergedAt: '2026-11-01T00:00:00Z' },
      { headRefName: 'gone', headRefOid: 'b'.repeat(40), number: 5, mergedAt: '2026-11-01T00:00:00Z' },
    ]);
    statusFiles(s.repo, 'IN_PROGRESS\n\nHANDOFF a 2026-12-01 [again]: one\nHANDOFF b 2026-12-01 [fresh]: two\nHANDOFF c 2026-12-01 [gone]: three\n', true);
    const r = runRmt(['land', '--cleanup'], { cwd: s.repo, env: s.env });
    assert.strictEqual(r.code, 0, r.stderr);
    const status = fs.readFileSync(path.join(s.repo, 'STATUS.md'), 'utf8');
    assert.match(status, /HANDOFF a 2026-12-01 \[again\]: one/);
    assert.doesNotMatch(status, /HANDOFF b/);
    assert.match(status, /HANDOFF c 2026-12-01 \[gone\]: three/);
  });

  await t.test('land retires a legacy handoff whose who is the sanitised branch', () => {
    const s = setup({ git: { mode: 'local' }, branch: 'feature/x' });
    statusFiles(s.repo, 'IN_PROGRESS\n\nHANDOFF feature-x 2026-12-01: legacy\n', true);
    const r = runRmt(['land', '--run'], { cwd: s.wt, env: s.env });
    assert.strictEqual(r.code, 0, r.stderr);
    const status = fs.readFileSync(path.join(s.repo, 'STATUS.md'), 'utf8');
    assert.doesNotMatch(status, /HANDOFF feature-x/);
    assert.match(status, /: feature\/x landed: feat work$/m);
  });

  await t.test('land on protected base with tracked STATUS.md leaves the checkout clean and prints the hint', () => {
    const s = setup({ git: { mode: 'local' } });
    statusFiles(s.repo, 'IN_PROGRESS\n\nHANDOFF w 2026-12-01 [feat]: doing it\n', false);
    const before = fs.readFileSync(path.join(s.repo, 'STATUS.md'), 'utf8');
    const r = runRmt(['land', '--run'], { cwd: s.wt, env: s.env });
    assert.strictEqual(r.code, 0, r.stderr);
    assert.strictEqual(g(s.repo, 'status', '--porcelain'), '');
    assert.strictEqual(fs.readFileSync(path.join(s.repo, 'STATUS.md'), 'utf8'), before);
    assert.match(r.stdout, /rmt handoff --done/);
    assert.match(r.stdout, /w/);
  });

  const allow = { mode: 'local', allowOnProtected: ['STATUS.md', 'docs/STATUS_ARCHIVE.md'] };

  await t.test('land --run commits the STATUS retirement locally without pushing', () => {
    const s = setup({ git: allow });
    statusFiles(s.repo, 'IN_PROGRESS\n\nHANDOFF w 2026-12-01 [feat]: doing it\n', false);
    const r = runRmt(['land', '--run'], { cwd: s.wt, env: s.env });
    assert.strictEqual(r.code, 0, r.stderr);
    assert.match(g(s.repo, 'log', 'main', '--format=%s'), /retire landed handoffs/);
    assert.strictEqual(g(s.repo, 'ls-remote', 'origin'), '');
  });

  await t.test('land --cleanup commits STATUS, does not push, and prints no push hint in local mode', () => {
    const s = setup({ git: allow });
    statusFiles(s.repo, 'IN_PROGRESS\n\nHANDOFF w 2026-12-01 [feat]: doing it\n', false);
    g(s.repo, 'merge', '--no-ff', '-m', 'merge feat', 'feat');
    g(s.repo, 'push', 'origin', 'main');
    const r = runRmt(['land', '--cleanup'], { cwd: s.repo, env: s.env });
    assert.strictEqual(r.code, 0, r.stderr);
    assert.match(g(s.repo, 'log', 'main', '--format=%s'), /retire landed handoffs/);
    assert.notStrictEqual(g(s.repo, 'rev-parse', 'main'), g(s.repo, 'rev-parse', 'origin/main'));
    assert.doesNotMatch(r.stdout, /push/);
  });

  await t.test('land --run survives a failing STATUS commit', () => {
    const s = setup({ git: allow });
    statusFiles(s.repo, 'IN_PROGRESS\n\nHANDOFF w 2026-12-01 [feat]: doing it\n', false);
    const hook = path.join(s.repo, '.git', 'hooks', 'pre-commit');
    fs.writeFileSync(hook, '#!/bin/sh\necho nope >&2\nexit 1\n', { mode: 0o755 });
    const r = runRmt(['land', '--run'], { cwd: s.wt, env: s.env });
    assert.strictEqual(r.code, 0, r.stderr);
    assert.ok(g(s.repo, 'log', 'main', '--format=%s').includes('feat work'));
    assert.match(r.stdout, /Task landed, but STATUS\.md was not updated \(the STATUS commit failed: /);
  });

  await t.test('land --cleanup keeps pruning orphans when the STATUS commit fails', () => {
    const s = setup({ git: allow });
    statusFiles(s.repo, 'IN_PROGRESS\n\nHANDOFF w 2026-12-01 [feat]: doing it\n', false);
    g(s.repo, 'merge', '--no-ff', '-m', 'merge feat', 'feat');
    fs.writeFileSync(path.join(s.repo, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    const orphan = path.join(s.repo, 'worktrees', 'empty-orphan');
    fs.mkdirSync(orphan, { recursive: true });
    const r = runRmt(['land', '--cleanup'], { cwd: s.repo, env: s.env });
    assert.strictEqual(r.code, 0, r.stderr);
    assert.match(r.stdout, /the STATUS commit failed/);
    assert.match(r.stdout, /removed orphan dir worktrees\/empty-orphan/);
    assert.ok(!fs.existsSync(orphan));
  });

  await t.test('land --run adds the dated line when only a longer branch name is mentioned', () => {
    const s = setup({ git: { mode: 'local' }, branch: 'task-1' });
    statusFiles(s.repo, 'IN_PROGRESS\n\n- 2026-12-01: task-10 landed\n', true);
    const r = runRmt(['land', '--run'], { cwd: s.wt, env: s.env });
    assert.strictEqual(r.code, 0, r.stderr);
    assert.match(fs.readFileSync(path.join(s.repo, 'STATUS.md'), 'utf8'), /: task-1 landed: feat work$/m);
  });

  await t.test('land --run says nothing was retired when STATUS.md does not exist', () => {
    const s = setup({ git: { mode: 'local' } });
    const r = runRmt(['land', '--run'], { cwd: s.wt, env: s.env });
    assert.strictEqual(r.code, 0, r.stderr);
    assert.match(r.stdout, /Task landed \(no STATUS\.md, nothing retired\)/);
    assert.doesNotMatch(r.stdout, /was retired and a dated line added/);
  });

  const privateRepo = (s) => {
    const answers = path.join(path.dirname(s.repo), 'answers.json');
    fs.writeFileSync(answers, JSON.stringify({ project: 'p', testCommand: 'npm test', mode: 'local', base: 'main', merge: 'human', privateNotes: true }));
    const r = runRmt(['init', answers, '--apply'], { cwd: s.repo });
    assert.strictEqual(r.code, 0, r.stderr);
  };

  await t.test('land --run on a privateNotes repo retires into STATUS and the archive without committing', () => {
    const s = setup({ git: { mode: 'local', protected: ['main'] }, branch: 'feat' });
    privateRepo(s);
    fs.writeFileSync(path.join(s.repo, 'STATUS.md'), 'IN_PROGRESS\n\nHANDOFF w 2026-12-01 [feat]: doing it\n');
    const r = runRmt(['land', '--run'], { cwd: s.wt, env: s.env });
    assert.strictEqual(r.code, 0, r.stderr);
    assert.match(r.stdout, /Task landed: its STATUS handoff was retired and a dated line added/);
    assert.doesNotMatch(g(s.repo, 'log', 'main', '--format=%s'), /retire landed handoffs/);
    assert.match(fs.readFileSync(path.join(s.repo, 'STATUS.md'), 'utf8'), /: feat landed: feat work$/m);
    assert.match(fs.readFileSync(path.join(s.repo, 'docs', 'STATUS_ARCHIVE.md'), 'utf8'), /HANDOFF w 2026-12-01 \[feat\]: doing it/);
    assert.strictEqual(g(s.repo, 'ls-files', 'STATUS.md', 'docs/STATUS_ARCHIVE.md'), '');
  });

  await t.test('land --run on a privateNotes repo reads PLAN from the main checkout', () => {
    const s = setup({ git: { mode: 'local' }, branch: 'feature/M21.62-T1-x' });
    privateRepo(s);
    fs.writeFileSync(path.join(s.repo, 'PLAN.md'), '- [ ] M21.62 Build\n  - [ ] T1 [medium] going train\n');
    const r = runRmt(['land', '--run'], { cwd: s.wt, env: s.env });
    assert.strictEqual(r.code, 0, r.stderr);
    assert.match(r.stdout, /PLAN TICK MISSING: PLAN\.md \(not tracked\) still has "M21\.62 T1 \[medium\] going train".*rmt plan tick M21.62-T1/);
  });

  await t.test('cleanup removes a squash-merged worktree found by one batched gh lookup', () => {
    const s = setup();
    const sha = g(s.wt, 'rev-parse', 'HEAD');
    const w2 = addWt(s.repo, 'feat-2');
    const prs = JSON.stringify([{ headRefName: 'feat', headRefOid: sha, number: 7 }]);
    const r = runRmt(['land', '--cleanup'], { cwd: s.repo, env: { ...s.env, FAKE_GH_PRS: prs } });
    assert.strictEqual(r.code, 0, r.stderr);
    assert.match(r.stdout, /removed feat/);
    assert.ok(!fs.existsSync(s.wt));
    assert.ok(fs.existsSync(w2));
    assert.deepStrictEqual(s.calls(), ['pr list --state merged --limit 200 --json headRefName,headRefOid,number,mergedAt,title']);
  });

  await t.test('cleanup does not treat a reused branch name as merged', () => {
    const s = setup();
    const prs = JSON.stringify([{ headRefName: 'feat', headRefOid: 'a'.repeat(40), number: 7 }]);
    const r = runRmt(['land', '--cleanup'], { cwd: s.repo, env: { ...s.env, FAKE_GH_PRS: prs } });
    assert.strictEqual(r.code, 0, r.stderr);
    assert.doesNotMatch(r.stdout, /removed/);
    assert.ok(fs.existsSync(s.wt));
  });

  await t.test('cleanup finds the matching PR among several that share the branch name', () => {
    const s = setup();
    const sha = g(s.wt, 'rev-parse', 'HEAD');
    const prs = JSON.stringify([
      { headRefName: 'feat', headRefOid: 'a'.repeat(40), number: 6 },
      { headRefName: 'feat', headRefOid: sha, number: 7 },
    ]);
    const r = runRmt(['land', '--cleanup'], { cwd: s.repo, env: { ...s.env, FAKE_GH_PRS: prs } });
    assert.strictEqual(r.code, 0, r.stderr);
    assert.match(r.stdout, /removed feat/);
    assert.ok(!fs.existsSync(s.wt));
  });

  await t.test('cleanup with a failed lookup removes only git-proven merged worktrees', () => {
    const s = setup();
    const wt2 = addWt(s.repo, 'feat-2');
    g(s.repo, 'merge', '--no-ff', '-m', 'merge feat-2', 'feat-2');
    const r = runRmt(['land', '--cleanup'], { cwd: s.repo, env: { ...s.env, FAKE_GH_FAIL: '1' } });
    assert.strictEqual(r.code, 0, r.stderr);
    assert.match(r.stdout, /GitHub check skipped \(gh failed \(exit 1\)\): only worktrees merged locally were considered/);
    assert.match(r.stdout, /removed feat-2/);
    assert.ok(!fs.existsSync(wt2));
    assert.ok(fs.existsSync(s.wt));
  });

  await t.test('cleanup says so when gh is missing', () => {
    const s = setup();
    const r = runRmt(['land', '--cleanup'], { cwd: s.repo, env: { RMT_GH: path.join(path.dirname(s.repo), 'no-such-gh') } });
    assert.strictEqual(r.code, 0, r.stderr);
    assert.match(r.stdout, /GitHub check skipped \(gh not found\)/);
    assert.ok(fs.existsSync(s.wt));
  });

  await t.test('cleanup says so when only the 200 most recent merged PRs were checked', () => {
    const s = setup();
    const r = runRmt(['land', '--cleanup'], { cwd: s.repo, env: { ...s.env, FAKE_GH_PAD: '200' } });
    assert.strictEqual(r.code, 0, r.stderr);
    assert.match(r.stdout, /Only the 200 most recent merged PRs were checked/);
    assert.ok(fs.existsSync(s.wt));
  });

  await t.test('gh calls do not grow with the number of worktrees', () => {
    const s = setup();
    for (let i = 0; i < 6; i++) addWt(s.repo, 'more-' + i);
    const r = runRmt(['land', '--cleanup'], { cwd: s.repo, env: s.env });
    assert.strictEqual(r.code, 0, r.stderr);
    assert.strictEqual(s.calls().length, 1, s.calls().join('|'));
  });

  await t.test('local mode never calls gh', () => {
    const s = setup({ git: { mode: 'local' } });
    const r = runRmt(['land', '--cleanup'], { cwd: s.repo, env: s.env });
    assert.strictEqual(r.code, 0, r.stderr);
    assert.deepStrictEqual(s.calls(), []);
    assert.doesNotMatch(r.stdout, /GitHub check skipped/);
  });


  await t.test('outside git exits 3', () => {
    const r = runRmt(['land'], { cwd: path.dirname(tmpRepo()) });
    assert.strictEqual(r.code, 3);
  });
});
