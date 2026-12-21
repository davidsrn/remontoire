const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { tmpRoot, tmpRepo, runRmt } = require('./helpers');
const { BLANK, hook, repoWithConfig } = require('./hook-helpers');

test('session-brief', async (t) => {
  const env = { COORD_DIR: '', BROADCAST_DIR: '' };
  const brief = (cwd, e = {}) => hook('session-brief', { hook_event_name: 'SessionStart', session_id: 's9', cwd }, { ...env, ...e });

  await t.test('session-brief without STATUS.md silent', async () => {
    const r = await brief(repoWithConfig());
    assert.strictEqual(r.out, '');
    assert.strictEqual(r.code, 0);
  });

  const repo = repoWithConfig();
  fs.writeFileSync(path.join(repo, 'STATUS.md'), 'IN_PROGRESS\nHANDOFF 2026-11-24 (x): brief me\n');
  const coord = path.join(repo, '.coord');
  fs.mkdirSync(path.join(coord, 'sessions'), { recursive: true });
  fs.writeFileSync(path.join(coord, 'sessions', 'tester'), 'tester | t\n');

  await t.test('session-brief: STATUS line 1', async () => {
    assert.match((await brief(repo)).out, /STATUS line 1: IN_PROGRESS/);
  });
  await t.test('session-brief: latest handoff', async () => {
    assert.match((await brief(repo)).out, /brief me/);
  });
  await t.test('session-brief: archived handoffs line after the latest handoffs', async () => {
    const r9 = repoWithConfig();
    fs.writeFileSync(path.join(r9, 'STATUS.md'), 'IN_PROGRESS\nHANDOFF me 2026-12-03: kept\n');
    fs.mkdirSync(path.join(r9, '.coord'), { recursive: true });
    fs.writeFileSync(path.join(r9, '.coord', 'handoffs.json'), JSON.stringify({ archived: [{ name: 'a', date: '2026-12-01' }], at: new Date().toISOString() }));
    const out = (await brief(r9)).out;
    assert.match(out, /Archived 1 old handoff on \d{4}-\d{2}-\d{2}: a \(bring one back with rmt handoff --restore <name>\)/);
    assert.ok(out.indexOf('Latest handoffs') < out.indexOf('Archived 1 old handoff'));
    fs.writeFileSync(path.join(r9, '.claude', 'remontoire.json'), JSON.stringify({ state: { supersedeHandoffs: false } }));
    assert.doesNotMatch((await brief(r9)).out, /Archived/);
  });
  await t.test('session-brief shows legacy - HANDOFF lines', async () => {
    const r7 = repoWithConfig();
    fs.writeFileSync(path.join(r7, 'STATUS.md'), 'IN_PROGRESS\n- HANDOFF 2026-12-09 (x): legacy form\n');
    assert.match((await brief(r7)).out, /HANDOFF 2026-12-09 \(x\): legacy form/);
  });
  await t.test('session brief warns when STATUS needs tidying', async () => {
    const r8 = repoWithConfig();
    fs.writeFileSync(path.join(r8, 'STATUS.md'), 'IN_PROGRESS\n- HANDOFF 2026-12-09 (x): legacy form\n');
    assert.match((await brief(r8)).out, /STATUS\.md needs tidying \(1 legacy handoff lines\): run rmt status tidy/);
    assert.doesNotMatch((await brief(repo)).out, /needs tidying/);
  });
  await t.test('session-brief: coord board', async () => {
    assert.match((await brief(repo)).out, /tester/);
  });
  await t.test('session-brief: lists lock names with defaults', async () => {
    assert.match((await brief(repo)).out, /^Lock names: devices phone, watch, emu-\*; task-<M> per task\. Claim a device before installing to it\.$/m);
  });
  await t.test('session-brief: lock names with multi-repo and local names', async () => {
    const r6 = repoWithConfig({ coord: { multiRepo: true, locks: { shared: ['pixel-*'], local: ['db-migrations'] } } });
    fs.writeFileSync(path.join(r6, 'STATUS.md'), 'IN_PROGRESS\n');
    const out = (await brief(r6, { RMT_SHARED_DIR: path.join(path.dirname(r6), 'shared') })).out;
    assert.match(out, /^Lock names: shared pixel-\* \(cross repos\), local db-migrations; task-<M> per task\./m);
  });
  await t.test('session-brief: custom state.status file', async () => {
    const r2 = repoWithConfig({ state: { status: 'docs/STATE.md' } });
    fs.mkdirSync(path.join(r2, 'docs'));
    fs.writeFileSync(path.join(r2, 'docs', 'STATE.md'), 'BLOCKED\n');
    assert.match((await brief(r2)).out, /STATUS line 1: BLOCKED/);
  });
  await t.test('session-brief: a usage endpoint that never answers does not hold the brief', async () => {
    const http = require('http');
    const server = http.createServer(() => {}); // never responds
    await new Promise((res) => server.listen(0, '127.0.0.1', res));
    try {
      const home = tmpRoot();
      fs.mkdirSync(path.join(home, '.claude'));
      fs.writeFileSync(path.join(home, '.claude', '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 't' } }));
      const r5 = repoWithConfig({ usage: { sessionPct: 10 } });
      fs.writeFileSync(path.join(r5, 'STATUS.md'), 'IN_PROGRESS\n');
      const start = Date.now();
      const r = await hook(
        'session-brief',
        { hook_event_name: 'SessionStart', session_id: 's10', cwd: r5 },
        {
          ...env,
          ...BLANK,
          HOME: home,
          USERPROFILE: home,
          AUTOPILOT_DIR: path.join(home, 'ap'),
          RMT_USAGE_JSON: '',
          AUTOPILOT_USAGE_JSON: '',
          RMT_NO_KEYCHAIN: '1',
          RMT_USAGE_CACHE: path.join(home, 'cache.json'),
          RMT_USAGE_URL: 'http://127.0.0.1:' + server.address().port + '/usage',
        },
        14000
      );
      const took = Date.now() - start;
      assert.match(r.out, /STATUS line 1: IN_PROGRESS/);
      assert.strictEqual(r.code, 0);
      assert.ok(took < 8000, 'took ' + took + ' ms');
    } finally {
      if (server.closeAllConnections) server.closeAllConnections();
      await new Promise((res) => server.close(res));
    }
  });
  await t.test('session-brief: subagent silent', async () => {
    const r = await hook('session-brief', { hook_event_name: 'SessionStart', session_id: 's9', cwd: repo, agent_id: 'w' }, env);
    assert.strictEqual(r.out, '');
  });
  await t.test('session-brief: without config silent', async () => {
    const r3 = tmpRepo();
    fs.writeFileSync(path.join(r3, 'STATUS.md'), 'IN_PROGRESS\n');
    assert.strictEqual((await brief(r3)).out, '');
  });
  await t.test('session-brief: land without mergedWorktrees adds nothing', async () => {
    assert.doesNotMatch((await brief(repo)).out, /Merged PRs/);
  });
  await t.test('session-brief: lists merged worktrees', async () => {
    const r4 = repoWithConfig();
    fs.writeFileSync(path.join(r4, 'STATUS.md'), 'IN_PROGRESS\n');
    execFileSync('git', ['-C', r4, 'worktree', 'add', '-b', 'feat-x', path.join(r4, 'worktrees', 'feat-x')], { stdio: 'ignore' });
    const sha = execFileSync('git', ['-C', r4, 'rev-parse', 'feat-x'], { encoding: 'utf8' }).trim();
    const script = path.join(path.dirname(r4), 'fakegh.js');
    fs.writeFileSync(script, 'console.log(JSON.stringify([{ headRefName: "feat-x", headRefOid: "' + sha + '", number: 1 }]));\n');
    assert.match((await brief(r4, { RMT_GH: script })).out, /Merged PRs with worktrees: feat-x; run rmt land --cleanup/);
  });
  const manyWorktrees = (n, cfg) => {
    const r = repoWithConfig(cfg);
    fs.writeFileSync(path.join(r, 'STATUS.md'), 'IN_PROGRESS\n');
    const gr = (...a) => execFileSync('git', ['-C', r, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    const prs = [];
    for (let i = 0; i < n; i++) {
      const sha = gr('commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', 'work ' + i);
      gr('worktree', 'add', '--no-checkout', '-b', 'feat-' + i, path.join(r, 'worktrees', 'feat-' + i), sha);
      prs.push({ headRefName: 'feat-' + i, headRefOid: sha, number: i + 1 });
    }
    const dir = path.dirname(r);
    const log = path.join(dir, 'gh.log');
    const script = path.join(dir, 'slowgh.js');
    fs.writeFileSync(
      script,
      "const fs=require('fs');const a=process.argv.slice(2);fs.appendFileSync(process.env.FAKE_GH_LOG,a.join(' ')+'\\n');" +
        "if(process.env.FAKE_GH_PID)fs.writeFileSync(process.env.FAKE_GH_PID,String(process.pid));" +
        "if(process.env.FAKE_GH_FAIL)process.exit(1);" +
        "Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,Number(process.env.FAKE_GH_MS||1500));" +
        "if(process.env.FAKE_GH_JUNK){console.log('not json');process.exit(0);}" +
        "if(a[1]==='view'){console.log(JSON.stringify({state:'MERGED'}));}else{console.log(process.env.FAKE_GH_PRS);}\n"
    );
    const calls = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean) : []);
    return { r, prs, e: { RMT_GH: script, FAKE_GH_LOG: log, FAKE_GH_PRS: JSON.stringify(prs) }, calls };
  };
  const SKIPPED = /^Merged-worktree check skipped \(.+\); run rmt land --cleanup to check again$/gm;

  await t.test('session-brief: many worktrees and a slow gh still give the full brief, with one gh call', async () => {
    const small = manyWorktrees(3);
    await brief(small.r, small.e);
    assert.strictEqual(small.calls().length, 1, small.calls().join('|'));
    const big = manyWorktrees(12);
    const start = Date.now();
    const out = (await brief(big.r, big.e)).out;
    const took = Date.now() - start;
    assert.match(out, /STATUS line 1: IN_PROGRESS/);
    assert.match(out, /Merged PRs with worktrees: feat-\d+(, feat-\d+){11}; run rmt land --cleanup/);
    assert.doesNotMatch(out, /skipped/);
    assert.strictEqual(big.calls().length, 1, big.calls().join('|'));
    assert.ok(took < 10000, 'took ' + took + ' ms');
  });
  await t.test('session-brief: a hanging gh is interrupted and the brief says the check was skipped', async () => {
    const m = manyWorktrees(4);
    const pidFile = path.join(path.dirname(m.r), 'gh.pid');
    const start = Date.now();
    const r = await hook('session-brief', { hook_event_name: 'SessionStart', session_id: 's9', cwd: m.r }, { ...env, ...m.e, FAKE_GH_MS: '30000', FAKE_GH_PID: pidFile }, 14000);
    const took = Date.now() - start;
    assert.strictEqual(r.code, 0);
    assert.match(r.out, /STATUS line 1: IN_PROGRESS/);
    assert.strictEqual((r.out.match(SKIPPED) || []).length, 1, r.out);
    assert.match(r.out, /skipped \(gh timed out after 4 s\)/);
    assert.doesNotMatch(r.out, /Merged PRs with worktrees/);
    assert.ok(took < 9000, 'took ' + took + ' ms');
    const pid = Number(fs.readFileSync(pidFile, 'utf8'));
    let alive = true;
    try {
      process.kill(pid, 0);
    } catch (e) {
      alive = false;
    }
    assert.ok(!alive, 'gh stub ' + pid + ' still running');
  });
  await t.test('session-brief: gh missing, failing or printing junk still gives the brief and one skipped line', async () => {
    const cases = [
      [{ RMT_GH: 'no-such-gh-here' }, /gh not found/],
      [{ FAKE_GH_FAIL: '1' }, /gh failed \(exit 1\)/],
      [{ FAKE_GH_JUNK: '1', FAKE_GH_MS: '1' }, /gh returned unreadable output/],
    ];
    for (const [extra, re] of cases) {
      const m = manyWorktrees(2);
      const out = (await brief(m.r, { ...m.e, ...extra })).out;
      assert.match(out, /STATUS line 1: IN_PROGRESS/);
      assert.strictEqual((out.match(SKIPPED) || []).length, 1, out);
      assert.match(out, re);
      assert.doesNotMatch(out, /Merged PRs with worktrees/);
    }
  });
  await t.test('session-brief: a reused branch name is not listed as merged', async () => {
    const m = manyWorktrees(2);
    const prs = [
      { headRefName: 'feat-0', headRefOid: 'a'.repeat(40), number: 1 },
      { headRefName: 'feat-1', headRefOid: 'b'.repeat(40), number: 2 },
      { headRefName: 'feat-1', headRefOid: m.prs[1].headRefOid, number: 3 },
    ];
    const out = (await brief(m.r, { ...m.e, FAKE_GH_MS: '1', FAKE_GH_PRS: JSON.stringify(prs) })).out;
    assert.match(out, /^Merged PRs with worktrees: feat-1; run rmt land --cleanup$/m);
    assert.doesNotMatch(out, /skipped/);
  });
  const PLAN_OPEN = '- [ ] M1 milestone\n  - [ ] T2 other\n- [ ] M3 parent\n';
  const MISSED_PR = [{ headRefName: 'feature/M1-T2-x', headRefOid: 'a'.repeat(40), number: 12 }];
  const missedRepo = ({ plan = null, idle = 0, cfg = {}, origin = true, prs = MISSED_PR, ms = '1' } = {}) => {
    const m = manyWorktrees(0, cfg);
    const gr = (...a) => execFileSync('git', ['-C', m.r, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    if (plan) fs.writeFileSync(path.join(m.r, 'PLAN.md'), plan);
    gr('add', '-A');
    gr('commit', '-m', 'files');
    if (origin) {
      const bare = path.join(path.dirname(m.r), 'origin.git');
      execFileSync('git', ['init', '--bare', bare], { stdio: 'ignore' });
      gr('remote', 'add', 'origin', bare);
    }
    for (let i = 0; i < idle; i++) {
      const date = new Date(Date.now() - 30 * 86400000).toISOString();
      const sha = execFileSync('git', ['-C', m.r, 'commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', 'old ' + i], { encoding: 'utf8', env: { ...process.env, GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date } }).trim();
      gr('branch', 'old-' + i, sha);
    }
    return { ...m, e: { ...m.e, FAKE_GH_MS: ms, FAKE_GH_PRS: JSON.stringify(prs) } };
  };
  const MISSED = /^Missed work: .*$/gm;
  const MISSED_SKIPPED = /^Missed-work check skipped \(.+\); run rmt status missed to check$/gm;

  await t.test('session-brief: missed-work line with both counts, with one, with none', async () => {
    const both = missedRepo({ plan: PLAN_OPEN, idle: 2 });
    const out = (await brief(both.r, both.e)).out;
    assert.match(out, /^Missed work: 1 PLAN item with merged work, not ticked, 2 branches idle 7\+ days; run rmt status missed$/m);
    assert.strictEqual(both.calls().length, 1, both.calls().join('|'));
    assert.doesNotMatch(out, /skipped/);
    const idleOnly = missedRepo({ plan: PLAN_OPEN, idle: 1, prs: [] });
    assert.match((await brief(idleOnly.r, idleOnly.e)).out, /^Missed work: 1 branch idle 7\+ days; run rmt status missed$/m);
    const planOnly = missedRepo({ plan: PLAN_OPEN });
    assert.match((await brief(planOnly.r, planOnly.e)).out, /^Missed work: 1 PLAN item with merged work, not ticked; run rmt status missed$/m);
    const none = missedRepo({ plan: PLAN_OPEN, prs: [] });
    const o = (await brief(none.r, none.e)).out;
    assert.strictEqual((o.match(MISSED) || []).length, 0, o);
    assert.strictEqual(none.calls().length, 1);
  });
  await t.test('session-brief: missed-work line keeps the merged-worktree line as it was', async () => {
    const m = missedRepo({ plan: PLAN_OPEN, idle: 1 });
    const gr = (...a) => execFileSync('git', ['-C', m.r, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    gr('worktree', 'add', '-b', 'feat-w', path.join(m.r, 'worktrees', 'feat-w'));
    const prs = [...MISSED_PR, { headRefName: 'feat-w', headRefOid: gr('rev-parse', 'feat-w'), number: 13 }];
    const out = (await brief(m.r, { ...m.e, FAKE_GH_PRS: JSON.stringify(prs) })).out;
    assert.match(out, /^Merged PRs with worktrees: feat-w; run rmt land --cleanup$/m);
    assert.match(out, /^Missed work: 1 PLAN item with merged work, not ticked, 1 branch idle 7\+ days; run rmt status missed$/m);
    assert.strictEqual(m.calls().length, 1, m.calls().join('|'));
  });
  await t.test('session-brief: nothing to check means no gh call and no extra line', async () => {
    const m = missedRepo();
    const out = (await brief(m.r, m.e)).out;
    assert.strictEqual(m.calls().length, 0);
    assert.doesNotMatch(out, /Missed work|Missed-work|skipped/);
  });
  await t.test('session-brief: a hanging gh keeps the brief, the idle count and one skipped line', async () => {
    const m = missedRepo({ plan: PLAN_OPEN, idle: 1, ms: '30000' });
    const start = Date.now();
    const r = await hook('session-brief', { hook_event_name: 'SessionStart', session_id: 's9', cwd: m.r }, { ...env, ...m.e }, 14000);
    assert.strictEqual(r.code, 0);
    assert.match(r.out, /STATUS line 1: IN_PROGRESS/);
    assert.match(r.out, /^Missed work: 1 branch idle 7\+ days; run rmt status missed$/m);
    assert.strictEqual((r.out.match(MISSED_SKIPPED) || []).length, 1, r.out);
    assert.match(r.out, /skipped \(gh timed out after 4 s\)/);
    assert.doesNotMatch(r.out, /Merged-worktree check skipped/);
    assert.strictEqual(m.calls().length, 1);
    assert.ok(Date.now() - start < 9000);
  });
  await t.test('session-brief: no origin means no gh call and no skipped line', async () => {
    const m = missedRepo({ plan: PLAN_OPEN, idle: 1, origin: false });
    const out = (await brief(m.r, m.e)).out;
    assert.strictEqual(m.calls().length, 0);
    assert.match(out, /^Missed work: 1 branch idle 7\+ days; run rmt status missed$/m);
    assert.doesNotMatch(out, /skipped/);
  });
  await t.test('session-brief: gh missing or failing adds no line when no worktree needed it', async () => {
    const m = missedRepo({ plan: PLAN_OPEN, idle: 1 });
    const failing = path.join(path.dirname(m.r), 'failgh.js');
    fs.writeFileSync(failing, 'process.exit(1);\n');
    for (const gh of ['no-such-gh-here', failing]) {
      const out = (await brief(m.r, { ...m.e, RMT_GH: gh })).out;
      assert.match(out, /^Missed work: 1 branch idle 7\+ days; run rmt status missed$/m);
      assert.doesNotMatch(out, /skipped/);
    }
  });
  await t.test('session-brief: local mode shows the idle count only', async () => {
    const m = missedRepo({ plan: PLAN_OPEN, idle: 1, cfg: { git: { mode: 'local' } } });
    const out = (await brief(m.r, m.e)).out;
    assert.strictEqual(m.calls().length, 0);
    assert.match(out, /^Missed work: 1 branch idle 7\+ days; run rmt status missed$/m);
    assert.doesNotMatch(out, /skipped/);
  });
  await t.test('session-brief: shows Models line and forceEffort override', async () => {
    const r5 = tmpRepo();
    fs.writeFileSync(path.join(r5, '.remontoire.json'), JSON.stringify({ models: { forceEffort: 'low' } }));
    fs.writeFileSync(path.join(r5, 'STATUS.md'), 'IN_PROGRESS\n');
    const out = (await brief(r5)).out;
    assert.match(out, /Models: low=haiku, medium=sonnet, high=opus/);
    assert.match(out, /OVERRIDE active: forceEffort=low/);
  });
  await t.test('session-brief: prunes stale sessions and sessionless locks', async () => {
    const r7 = repoWithConfig();
    fs.writeFileSync(path.join(r7, 'STATUS.md'), 'IN_PROGRESS\n');
    const c = { COORD_DIR: '', COORD_WHO: 'live' };
    runRmt(['coord', 'hello', 'w'], { cwd: r7, env: { ...c, COORD_WHO: 'ghost' } });
    runRmt(['coord', 'claim', 'task-X', 'x'], { cwd: r7, env: { ...c, COORD_WHO: 'gone' } });
    const old = new Date(Date.now() - 13 * 3600 * 1000);
    fs.utimesSync(path.join(r7, '.coord', 'sessions', 'ghost'), old, old);
    fs.utimesSync(path.join(r7, '.coord', 'locks', 'task-X', 'owner'), old, old);
    const out = (await brief(r7)).out;
    assert.match(out, /^Pruned from coord board \(stale for coord\.staleHours\): ghost, lock task-X \(gone\)$/m);
    assert.ok(!fs.existsSync(path.join(r7, '.coord', 'sessions', 'ghost')));
    assert.ok(!fs.existsSync(path.join(r7, '.coord', 'locks', 'task-X')));
    assert.doesNotMatch((await brief(r7)).out, /Pruned/);
  });
});
