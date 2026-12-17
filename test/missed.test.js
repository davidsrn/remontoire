const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { tmpRepo, runRmt } = require('./helpers');
const { mergedList } = require('../lib/land');
const { loadConfig } = require('../lib/config');
const { prepare, planGroups, idleLeft, briefLine } = require('../lib/missed');

function g(dir, ...args) {
  return execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
}

const SHA = (c) => c.repeat(40);

function setup({ git = {}, origin = true, plan = null } = {}) {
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
  const log = path.join(path.dirname(repo), 'gh.log');
  const script = path.join(path.dirname(repo), 'fakegh.js');
  fs.writeFileSync(
    script,
    "const fs=require('fs');const a=process.argv.slice(2);fs.appendFileSync(process.env.FAKE_GH_LOG,a.join(' ')+'\\n');" +
      "if(a[0]==='pr'&&a[1]==='list'){if(process.env.FAKE_GH_FAIL)process.exit(1);const l=JSON.parse(process.env.FAKE_GH_PRS||'[]');" +
      "for(let i=0;i<Number(process.env.FAKE_GH_PAD||0);i++)l.push({headRefName:'pad-'+i,headRefOid:'0'.repeat(40),number:1000+i});console.log(JSON.stringify(l));}\n"
  );
  const env = { RMT_GH: script, FAKE_GH_LOG: log };
  const calls = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean) : []);
  const prs = (list) => {
    env.FAKE_GH_PRS = JSON.stringify(list);
  };
  const run = (args = ['missed']) => runRmt(['status', ...args], { cwd: repo, env });
  return { repo, env, calls, prs, run };
}

function addWt(repo, name) {
  const wt = path.join(repo, 'worktrees', name);
  g(repo, 'worktree', 'add', '-b', name, wt);
  fs.writeFileSync(path.join(wt, name + '.txt'), 'x\n');
  g(wt, 'add', '-A');
  g(wt, 'commit', '-m', name + ' work');
  return wt;
}

function branchAt(repo, name, daysAgo) {
  const date = new Date(Date.now() - daysAgo * 86400000).toISOString();
  const sha = execFileSync('git', ['-C', repo, 'commit-tree', 'main^{tree}', '-p', 'main', '-m', name], {
    encoding: 'utf8',
    env: { ...process.env, GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date },
  }).trim();
  g(repo, 'branch', name, sha);
  return sha;
}

const PLAN = [
  '- [ ] M1 milestone',
  '  - [ ] T2 other',
  '- [ ] M3 parent',
  '- [ ] M2 milestone',
  '  - [ ] T4 (merged 2026-12-02 PR #12; open: check on a real device) title',
  '- [x] M5 done',
  '',
].join('\n');

const PRS = [
  { headRefName: 'feature/M1-T2-x', headRefOid: SHA('a'), number: 12 },
  { headRefName: 'feature/M3-x', headRefOid: SHA('b'), number: 15 },
  { headRefName: 'feature/M3-y', headRefOid: SHA('c'), number: 18 },
  { headRefName: 'feature/M1-T9-x', headRefOid: SHA('d'), number: 20 },
  { headRefName: 'feature/M2-T4-z', headRefOid: SHA('e'), number: 21 },
  { headRefName: 'feature/M5-x', headRefOid: SHA('f'), number: 22 },
];

test('rmt status missed', async (t) => {
  await t.test('PLAN sections from merged PRs whose local branch is gone', () => {
    const s = setup({ plan: PLAN });
    s.prs(PRS);
    const r = s.run();
    assert.strictEqual(r.code, 0, r.stderr);
    assert.match(r.stdout, /^PLAN items with merged work, not ticked \(2\)$/m);
    assert.match(r.stdout, /^ {2}M1 T2 other {2}feature\/M1-T2-x \(PR #12\)$/m);
    assert.match(r.stdout, /^ {2}M3 parent {2,}feature\/M3-x \(PR #15\), feature\/M3-y \(PR #18\)$/m);
    assert.match(r.stdout, /^Merged branches with no PLAN line \(1\)$/m);
    assert.match(r.stdout, /^ {2}M1 T9 {2}feature\/M1-T9-x \(PR #20\)$/m);
    assert.match(r.stdout, /^Waiting for a manual check \(1\)$/m);
    assert.match(r.stdout, /^ {2}M2 T4 {2}check on a real device$/m);
    assert.doesNotMatch(r.stdout, /M5/);
    assert.doesNotMatch(r.stdout, /Partial|nothing missed|Unmerged|cleanup keeps/);
    assert.strictEqual(s.calls().length, 1);
  });

  await t.test('nothing missed', () => {
    const s = setup({ plan: PLAN });
    s.prs([]);
    const r = s.run();
    assert.strictEqual(r.code, 0);
    assert.strictEqual(r.stdout.trim(), 'nothing missed');
  });

  await t.test('extra arguments are a usage error', () => {
    const s = setup();
    const r = s.run(['missed', 'x']);
    assert.strictEqual(r.code, 2);
    assert.match(r.stderr, /usage: rmt status missed/);
  });

  await t.test('gh failing gives the partial note', () => {
    const s = setup({ plan: PLAN });
    s.prs(PRS);
    s.env.FAKE_GH_FAIL = '1';
    const r = s.run();
    assert.strictEqual(r.code, 0);
    assert.match(r.stdout, /^Partial list \(gh failed \(exit 1\)\): only branches that git proves merged were checked$/m);
    assert.match(r.stdout, /nothing missed/);
  });

  await t.test('gh missing gives the partial note', () => {
    const s = setup();
    s.env.RMT_GH = 'rmt-no-such-gh-command';
    const r = s.run();
    assert.match(r.stdout, /^Partial list \(gh not found\)/m);
  });

  await t.test('local mode checks branches git proves merged', () => {
    const s = setup({ git: { mode: 'local' }, plan: PLAN });
    const wt = addWt(s.repo, 'M1-T2-x');
    g(s.repo, 'merge', '--no-ff', '-m', 'merge', 'M1-T2-x');
    assert.ok(wt);
    const r = s.run();
    assert.match(r.stdout, /^Partial list \(local mode\): only branches that git proves merged were checked$/m);
    assert.match(r.stdout, /^ {2}M1 T2 other {2}M1-T2-x$/m);
    assert.strictEqual(s.calls().length, 0);
  });

  await t.test('no origin remote gives the partial note and no gh call', () => {
    const s = setup({ origin: false });
    const r = s.run();
    assert.match(r.stdout, /^Partial list \(no origin remote\)/m);
    assert.strictEqual(s.calls().length, 0);
  });

  await t.test('the 200 limit note', () => {
    const s = setup();
    s.env.FAKE_GH_PAD = '200';
    const r = s.run();
    assert.match(r.stdout, /^Only the 200 most recent merged PRs were checked\.$/m);
  });

  await t.test('handoffs of merged tagged branches are listed', () => {
    const s = setup({ git: { mode: 'local' } });
    addWt(s.repo, 'wx');
    addWt(s.repo, 'wy');
    g(s.repo, 'branch', '-m', 'wx', 'feature/x');
    g(s.repo, 'branch', '-m', 'wy', 'feature/y');
    g(s.repo, 'merge', '--no-ff', '-m', 'merge', 'feature/x');
    fs.writeFileSync(path.join(s.repo, 'STATUS.md'), 'IN_PROGRESS\n\nHANDOFF x 2026-12-01 [feature/x]: done\nHANDOFF y 2026-12-01 [feature/y]: going\nHANDOFF z 2026-12-01: untagged\n');
    const r = s.run();
    assert.strictEqual(r.code, 0, r.stderr);
    assert.match(r.stdout, /^Handoffs for merged branches \(1\)$/m);
    assert.match(r.stdout, /^ {2}x {2}feature\/x$/m);
    assert.doesNotMatch(r.stdout, /feature\/y|nothing missed/);
  });

  await t.test('handoffs of merged PR branches show the PR', () => {
    const s = setup();
    fs.writeFileSync(path.join(s.repo, 'STATUS.md'), 'IN_PROGRESS\n\nHANDOFF x 2026-12-01 [feature/x]: done\n');
    s.prs([{ headRefName: 'feature/x', headRefOid: SHA('a'), number: 7, mergedAt: '2026-12-02T10:00:00Z' }]);
    const r = s.run();
    assert.match(r.stdout, /^ {2}x {2}feature\/x \(PR #7\)$/m);
    assert.strictEqual(s.calls().length, 1);
  });

  await t.test('a reused branch name with an old merged PR is not listed', () => {
    const s = setup();
    const wt = addWt(s.repo, 'wx');
    g(s.repo, 'branch', '-m', 'wx', 'feature/x');
    assert.ok(wt);
    fs.writeFileSync(path.join(s.repo, 'STATUS.md'), 'IN_PROGRESS\n\nHANDOFF x 2026-12-01 [feature/x]: going\n');
    s.prs([{ headRefName: 'feature/x', headRefOid: SHA('a'), number: 3, mergedAt: '2026-11-01T00:00:00Z' }]);
    const r = s.run();
    assert.doesNotMatch(r.stdout, /Handoffs for merged branches/);
  });

  await t.test('a deleted branch whose PR merged before the handoff is not listed', () => {
    const s = setup();
    fs.writeFileSync(path.join(s.repo, 'STATUS.md'), 'IN_PROGRESS\n\nHANDOFF x 2026-12-01 [feature/x]: going\n');
    s.prs([{ headRefName: 'feature/x', headRefOid: SHA('a'), number: 3, mergedAt: '2026-11-01T00:00:00Z' }]);
    const r = s.run();
    assert.doesNotMatch(r.stdout, /Handoffs for merged branches/);
  });

  await t.test('a branch at the tip of its merged PR is listed', () => {
    const s = setup();
    addWt(s.repo, 'wx');
    g(s.repo, 'branch', '-m', 'wx', 'feature/x');
    fs.writeFileSync(path.join(s.repo, 'STATUS.md'), 'IN_PROGRESS\n\nHANDOFF x 2026-12-01 [feature/x]: done\n');
    s.prs([{ headRefName: 'feature/x', headRefOid: g(s.repo, 'rev-parse', 'feature/x'), number: 3, mergedAt: '2026-11-01T00:00:00Z' }]);
    const r = s.run();
    assert.match(r.stdout, /^ {2}x {2}feature\/x \(PR #3\)$/m);
  });

  await t.test('a branch behind the tip of its merged PR is listed', () => {
    const s = setup();
    addWt(s.repo, 'wx');
    g(s.repo, 'branch', '-m', 'wx', 'feature/x');
    const tip = g(s.repo, 'rev-parse', 'feature/x');
    const head = g(s.repo, 'commit-tree', 'feature/x^{tree}', '-p', tip, '-m', 'later');
    fs.writeFileSync(path.join(s.repo, 'STATUS.md'), 'IN_PROGRESS\n\nHANDOFF x 2026-12-01 [feature/x]: done\n');
    s.prs([{ headRefName: 'feature/x', headRefOid: head, number: 3, mergedAt: '2026-11-01T00:00:00Z' }]);
    const r = s.run();
    assert.match(r.stdout, /^ {2}x {2}feature\/x \(PR #3\)$/m);
  });

  await t.test('a branch ahead of its merged PR head is not listed', () => {
    const s = setup();
    addWt(s.repo, 'wx');
    g(s.repo, 'branch', '-m', 'wx', 'feature/x');
    const tip = g(s.repo, 'rev-parse', 'feature/x');
    const behind = g(s.repo, 'rev-parse', tip + '^');
    fs.writeFileSync(path.join(s.repo, 'STATUS.md'), 'IN_PROGRESS\n\nHANDOFF x 2026-12-01 [feature/x]: going\n');
    s.prs([{ headRefName: 'feature/x', headRefOid: behind, number: 3, mergedAt: '2026-12-02T00:00:00Z' }]);
    const r = s.run();
    assert.doesNotMatch(r.stdout, /Handoffs for merged branches/);
  });

  await t.test('a deleted branch whose PR merged on or after the handoff date is listed', () => {
    const s = setup();
    fs.writeFileSync(path.join(s.repo, 'STATUS.md'), 'IN_PROGRESS\n\nHANDOFF x 2026-12-01 [feature/x]: done\n');
    s.prs([{ headRefName: 'feature/x', headRefOid: SHA('a'), number: 3, mergedAt: '2026-12-01T09:00:00Z' }]);
    const r = s.run();
    assert.match(r.stdout, /^ {2}x {2}feature\/x \(PR #3\)$/m);
  });

  await t.test('idle branches', () => {
    const s = setup({ git: { protected: ['main', 'develop'] }, plan: PLAN });
    branchAt(s.repo, 'old-one', 30);
    branchAt(s.repo, 'develop', 30);
    branchAt(s.repo, 'fresh', 1);
    const squashed = branchAt(s.repo, 'squashed', 30);
    g(s.repo, 'branch', 'atbase', 'main');
    const wtBase = addWt(s.repo, 'withwt');
    assert.ok(wtBase);
    g(s.repo, 'commit-tree', 'main^{tree}', '-p', 'main', '-m', 'x');
    s.prs([{ headRefName: 'squashed', headRefOid: squashed, number: 30 }]);
    const r = s.run();
    assert.match(r.stdout, /^Unmerged branches idle for 7\+ days \(1\)$/m);
    assert.match(r.stdout, /^ {2}old-one {2}last commit \d{4}-\d\d-\d\d$/m);
    assert.doesNotMatch(r.stdout, /develop|fresh|squashed|atbase|withwt/);
  });

  await t.test('idle branch with a worktree says so', () => {
    const s = setup();
    const sha = branchAt(s.repo, 'oldwt', 30);
    g(s.repo, 'worktree', 'add', path.join(s.repo, 'worktrees', 'oldwt'), 'oldwt');
    assert.ok(sha);
    s.prs([]);
    const r = s.run();
    assert.match(r.stdout, /^ {2}oldwt {2}last commit \d{4}-\d\d-\d\d, has a worktree$/m);
  });

  await t.test('idleBranchDays 0 turns the section off', () => {
    const s = setup({ git: { idleBranchDays: 0 } });
    branchAt(s.repo, 'old-one', 30);
    const r = s.run();
    assert.strictEqual(r.stdout.trim(), 'nothing missed');
  });

  await t.test('merged worktrees that cleanup keeps', () => {
    const s = setup();
    const wt = addWt(s.repo, 'dirty');
    fs.writeFileSync(path.join(wt, 'dirty.txt'), 'changed\n');
    fs.writeFileSync(path.join(wt, 'new file.txt'), 'u\n');
    g(wt, 'mv', 'README.md', 'moved.md');
    const clean = addWt(s.repo, 'clean');
    const lock = addWt(s.repo, 'lockme');
    g(s.repo, 'worktree', 'lock', lock);
    const gone = addWt(s.repo, 'gone');
    fs.rmSync(gone, { recursive: true, force: true });
    const many = addWt(s.repo, 'many');
    for (let i = 1; i <= 7; i++) fs.writeFileSync(path.join(many, 'f' + i + '.log'), 'x\n');
    assert.ok(clean);
    s.prs(['dirty', 'clean', 'lockme', 'gone', 'many'].map((n, i) => ({ headRefName: n, headRefOid: g(s.repo, 'rev-parse', n), number: 40 + i })));
    const r = s.run();
    assert.match(r.stdout, /^Merged worktrees that cleanup keeps \(3\)$/m);
    assert.match(r.stdout, /^ {2}dirty {2,}3 files: dirty\.txt, moved\.md, new file\.txt$/m);
    assert.match(r.stdout, /^ {2}lockme {2,}locked$/m);
    assert.match(r.stdout, /^ {2}many {2,}7 files: f1\.log, f2\.log, f3\.log, f4\.log, f5\.log \+2 more$/m);
    assert.doesNotMatch(r.stdout, /^ {2}(clean|gone) /m);
    assert.doesNotMatch(r.stdout, /README/);
  });

  await t.test('a merged worktree whose status cannot be read is shown', () => {
    const s = setup();
    const wt = addWt(s.repo, 'broken');
    s.prs([{ headRefName: 'broken', headRefOid: g(s.repo, 'rev-parse', 'broken'), number: 45 }]);
    fs.rmSync(path.join(wt, '.git'), { force: true });
    fs.writeFileSync(path.join(wt, '.git'), 'garbage\n');
    const r = s.run();
    assert.match(r.stdout, /^Merged worktrees that cleanup keeps \(1\)$/m);
    assert.match(r.stdout, /^ {2}broken {2,}git status failed$/m);
  });

  await t.test('the index of a dirty worktree is not rewritten', () => {
    const s = setup();
    const wt = addWt(s.repo, 'dirty');
    const tracked = path.join(wt, 'dirty.txt');
    fs.writeFileSync(tracked, 'x\n');
    fs.utimesSync(tracked, new Date('2020-01-01'), new Date('2020-01-01'));
    const idx = path.resolve(wt, g(wt, 'rev-parse', '--git-path', 'index'));
    const before = fs.readFileSync(idx);
    s.prs([{ headRefName: 'dirty', headRefOid: g(s.repo, 'rev-parse', 'dirty'), number: 50 }]);
    fs.writeFileSync(path.join(wt, 'untracked.txt'), 'u\n');
    const r = s.run();
    assert.match(r.stdout, /cleanup keeps \(1\)/);
    assert.ok(before.equals(fs.readFileSync(idx)));
  });

  await t.test('one gh call per report', () => {
    const s = setup({ plan: PLAN });
    const wt = addWt(s.repo, 'M1-T2-x');
    assert.ok(wt);
    s.prs([{ headRefName: 'M1-T2-x', headRefOid: g(s.repo, 'rev-parse', 'M1-T2-x'), number: 60 }]);
    const r = s.run();
    assert.match(r.stdout, /^ {2}M1 T2 other {2}M1-T2-x \(PR #60\)$/m);
    assert.strictEqual(s.calls().length, 1);
  });
});

test('mergedList lookup', async (t) => {
  async function withEnv(s, fn) {
    const saved = { ...process.env };
    Object.assign(process.env, s.env);
    try {
      return await fn();
    } finally {
      for (const k of Object.keys(s.env)) {
        if (k in saved) process.env[k] = saved[k];
        else delete process.env[k];
      }
    }
  }

  await t.test('without wantPrs no gh call when no worktree needs it, with wantPrs one', async () => {
    const s = setup();
    addWt(s.repo, 'feat');
    g(s.repo, 'merge', '--no-ff', '-m', 'merge', 'feat');
    const a = await withEnv(s, () => mergedList(s.repo, 20000, false));
    assert.strictEqual(s.calls().length, 0);
    assert.strictEqual(a.prs, null);
    assert.strictEqual(a.merged.length, 1);
    const b = await withEnv(s, () => mergedList(s.repo, 20000, false, true));
    assert.strictEqual(s.calls().length, 1);
    assert.deepStrictEqual(b.prs, []);
    assert.strictEqual(b.merged.length, 1);
  });

  await t.test('a worktree that needs the lookup shares the one call', async () => {
    const s = setup();
    const wt = addWt(s.repo, 'feat');
    assert.ok(wt);
    s.prs([{ headRefName: 'feat', headRefOid: g(s.repo, 'rev-parse', 'feat'), number: 1 }]);
    const a = await withEnv(s, () => mergedList(s.repo, 20000, false));
    assert.strictEqual(s.calls().length, 1);
    const b = await withEnv(s, () => mergedList(s.repo, 20000, false, true));
    assert.strictEqual(s.calls().length, 2);
    assert.strictEqual(a.merged.length, 1);
    assert.strictEqual(b.merged.length, 1);
    assert.strictEqual(b.prs.length, 1);
    assert.strictEqual(b.checked, true);
  });

  await t.test('a deadline that passes inside the worktree loop still says checked', async () => {
    const s = setup();
    addWt(s.repo, 'feat');
    g(s.repo, 'merge', '--no-ff', '-m', 'merge', 'feat');
    const a = await withEnv(s, () => mergedList(s.repo, -1, true));
    assert.match(a.skipped, /timed out/);
    assert.strictEqual(a.checked, true);
  });

  await t.test('no origin: wantPrs makes no call', async () => {
    const s = setup({ origin: false });
    const b = await withEnv(s, () => mergedList(s.repo, 20000, false, true));
    assert.strictEqual(s.calls().length, 0);
    assert.strictEqual(b.prs, null);
  });
});

test('missed helpers', async (t) => {
  await t.test('briefLine counts and singulars', () => {
    const s = setup({ plan: PLAN });
    branchAt(s.repo, 'old-one', 30);
    const { config } = loadConfig(s.repo);
    const prep = prepare(s.repo, config);
    assert.strictEqual(briefLine(prep, PRS), 'Missed work: 2 PLAN items with merged work, not ticked, 1 branch idle 7+ days; run rmt status missed');
    assert.strictEqual(briefLine(prep, [PRS[0]]), 'Missed work: 1 PLAN item with merged work, not ticked, 1 branch idle 7+ days; run rmt status missed');
    assert.strictEqual(briefLine(prep, null), 'Missed work: 1 branch idle 7+ days; run rmt status missed');
    assert.strictEqual(briefLine({ ...prep, idle: [] }, []), null);
    assert.strictEqual(briefLine({ ...prep, plan: null, idle: [] }, PRS), null);
  });

  await t.test('prepare leaves the plan out when no box is open', () => {
    const s = setup({ plan: '- [x] M1 done\n' });
    const { config } = loadConfig(s.repo);
    assert.strictEqual(prepare(s.repo, config).plan, null);
  });

  await t.test('planGroups ignores base and protected branches', () => {
    const s = setup({ plan: PLAN });
    const { config } = loadConfig(s.repo);
    const prep = prepare(s.repo, config);
    const merged = [{ name: 'M3-x', pr: 1 }, { name: 'main', pr: 2 }];
    assert.strictEqual(planGroups(prep.plan, merged, prep.skip).tick.length, 1);
    assert.strictEqual(planGroups(prep.plan, [{ name: 'M3-x', pr: 1 }], new Set(['M3-x'])).tick.length, 0);
  });

  await t.test('idleLeft drops a branch at the head of a merged PR of the same name', () => {
    const idle = [{ branch: 'a', sha: SHA('1'), time: 0 }, { branch: 'b', sha: SHA('2'), time: 0 }];
    const left = idleLeft(idle, [{ headRefName: 'a', headRefOid: SHA('1'), number: 1 }, { headRefName: 'b', headRefOid: SHA('3'), number: 2 }]);
    assert.deepStrictEqual(left.map((b) => b.branch), ['b']);
  });
});
