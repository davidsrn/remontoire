const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const { tmpRoot, tmpRepo, runRmt } = require('./helpers');

const ROOT = path.resolve(__dirname, '..');
const STOP_HOOK = path.join(ROOT, 'hooks', 'stop-notify.js');

function hookCmd(envVar) {
  return `node -e 'require("fs").appendFileSync(process.env.${envVar}, JSON.stringify({reason:process.env.RMT_STOP_REASON,repo:process.env.RMT_REPO,sid:process.env.RMT_SESSION_ID,dirty:process.env.RMT_DIRTY,others:process.env.RMT_OTHER_SESSIONS})+"\\n")'`;
}

function readRecords(file) {
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, 'utf8')
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)
    .map((l) => JSON.parse(l));
}

function runStopHook(payload, env, extraArgs = []) {
  const r = spawnSync('node', [STOP_HOOK, ...extraArgs], {
    input: JSON.stringify(payload),
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}

function setup(cfg = {}, statusText = 'ALL_DONE\n') {
  const root = tmpRoot();
  const origin = path.join(root, 'origin.git');
  execFileSync('git', ['init', '--bare', origin], { stdio: 'ignore' });
  const repo = tmpRepo();
  fs.writeFileSync(path.join(repo, '.remontoire.json'), JSON.stringify({ version: 1, hosts: ['claude', 'antigravity'], ...cfg }));
  fs.writeFileSync(path.join(repo, '.gitignore'), '.remontoire.local.json\nworktrees/\n.coord/\n');
  fs.writeFileSync(path.join(repo, 'STATUS.md'), statusText);
  execFileSync('git', ['-C', repo, 'add', '-A'], { stdio: 'ignore' });
  execFileSync('git', ['-C', repo, 'commit', '-m', 'add state'], { stdio: 'ignore' });
  execFileSync('git', ['-C', repo, 'remote', 'add', 'origin', origin], { stdio: 'ignore' });
  execFileSync('git', ['-C', repo, 'push', '-u', 'origin', 'main'], { stdio: 'ignore' });

  const apDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rmt-ap-'));
  const home = path.join(root, 'home');
  fs.mkdirSync(home, { recursive: true });
  const coordDir = path.join(root, 'coord');
  const notifyLog = path.join(root, 'notify.jsonl');
  const stopLog = path.join(root, 'stop.jsonl');

  const env = {
    AUTOPILOT_DIR: apDir,
    COORD_DIR: coordDir,
    HOME: home,
    USERPROFILE: home,
    RMT_USAGE_CACHE: path.join(apDir, 'usage-cache.json'),
    RMT_SESSION_ID: '',
    CLAUDE_CODE_SESSION_ID: '',
    ANTIGRAVITY_CONVERSATION_ID: '',
    RMT_ON_NOTIFY: '',
    RMT_ON_STOP: '',
    RMT_TEST_NOTIFY_LOG: notifyLog,
    RMT_TEST_STOP_LOG: stopLog,
  };
  return { root, origin, repo, apDir, home, coordDir, notifyLog, stopLog, env };
}

test('hook resolution precedence and subagent suppression', () => {
  const t = setup();
  const userCfgDir = path.join(t.home, '.remontoire');
  fs.mkdirSync(userCfgDir, { recursive: true });
  fs.writeFileSync(path.join(userCfgDir, 'config.json'), JSON.stringify({ onNotify: hookCmd('RMT_TEST_NOTIFY_LOG') }));
  fs.writeFileSync(path.join(t.repo, '.remontoire.local.json'), JSON.stringify({ onNotify: hookCmd('RMT_TEST_STOP_LOG'), onStop: hookCmd('RMT_TEST_STOP_LOG') }));

  // Subagent stops must never trigger either hook
  const sub = runStopHook({ cwd: t.repo, session_id: 's1', agent_id: 'worker-1' }, t.env);
  assert.strictEqual(sub.code, 0);
  assert.strictEqual(readRecords(t.notifyLog).length, 0);
  assert.strictEqual(readRecords(t.stopLog).length, 0);

  // RMT_ON_NOTIFY overrides .remontoire.local.json (which overrode ~/.remontoire/config.json)
  const mainRun = runStopHook({ cwd: t.repo, session_id: 's1' }, { ...t.env, RMT_ON_NOTIFY: hookCmd('RMT_TEST_NOTIFY_LOG') });
  assert.strictEqual(mainRun.code, 0);
  assert.strictEqual(readRecords(t.notifyLog).length, 1);
  assert.strictEqual(readRecords(t.stopLog).length, 1);
});

test('onNotify fires with env even when dirty/busy, while onStop enforces all 4 gates and independent dedupe', () => {
  const t = setup();
  fs.writeFileSync(
    path.join(t.repo, '.remontoire.local.json'),
    JSON.stringify({ onNotify: hookCmd('RMT_TEST_NOTIFY_LOG'), onStop: hookCmd('RMT_TEST_STOP_LOG') })
  );

  // Gate 4a: dirty working tree blocks onStop, but onNotify still fires with RMT_DIRTY=1
  fs.writeFileSync(path.join(t.repo, 'dirty.txt'), 'wip\n');
  runStopHook({ cwd: t.repo, session_id: 's1' }, t.env);
  let notifies = readRecords(t.notifyLog);
  let stops = readRecords(t.stopLog);
  assert.strictEqual(notifies.length, 1);
  assert.strictEqual(notifies[0].reason, 'all_done');
  assert.strictEqual(notifies[0].dirty, '1');
  assert.strictEqual(notifies[0].sid, 's1');
  assert.strictEqual(stops.length, 0);

  // Gate 4b: committed but unpushed commit blocks onStop; onNotify does not duplicate for same STATUS hash
  execFileSync('git', ['-C', t.repo, 'add', 'dirty.txt'], { stdio: 'ignore' });
  execFileSync('git', ['-C', t.repo, 'commit', '-m', 'unpushed commit'], { stdio: 'ignore' });
  runStopHook({ cwd: t.repo, session_id: 's1' }, t.env);
  assert.strictEqual(readRecords(t.notifyLog).length, 1);
  assert.strictEqual(readRecords(t.stopLog).length, 0);

  // Push commits -> clean & pushed, now test Gate 2 (background_tasks / session_crons)
  execFileSync('git', ['-C', t.repo, 'push', 'origin', 'main'], { stdio: 'ignore' });
  runStopHook({ cwd: t.repo, session_id: 's1', background_tasks: [{ status: 'running' }] }, t.env);
  runStopHook({ cwd: t.repo, session_id: 's1', session_crons: [{ id: 'c1' }] }, t.env);
  runStopHook({ cwd: t.repo, conversationId: 's1', workspacePaths: [t.repo], fullyIdle: false }, t.env, ['--antigravity']);
  assert.strictEqual(readRecords(t.stopLog).length, 0);

  // Gate 3: another non-stale session on coord board blocks onStop
  fs.mkdirSync(path.join(t.coordDir, 'sessions'), { recursive: true });
  fs.writeFileSync(path.join(t.coordDir, 'sessions', 'other-sess'), 'other-sess | work | /tmp | now\n');
  runStopHook({ cwd: t.repo, session_id: 's1' }, t.env);
  assert.strictEqual(readRecords(t.stopLog).length, 0);
  fs.unlinkSync(path.join(t.coordDir, 'sessions', 'other-sess'));

  // Now all 4 gates clear -> onStop finally fires once, while onNotify stayed deduped!
  runStopHook({ cwd: t.repo, session_id: 's1' }, t.env);
  stops = readRecords(t.stopLog);
  assert.strictEqual(stops.length, 1);
  assert.strictEqual(stops[0].reason, 'all_done');
  assert.strictEqual(readRecords(t.notifyLog).length, 1);

  // Repeat clean stop must not re-fire onStop
  runStopHook({ cwd: t.repo, session_id: 's1' }, t.env);
  assert.strictEqual(readRecords(t.stopLog).length, 1);
});

test('onStop checks linked worktrees for dirty and unpushed commits', () => {
  const t = setup();
  fs.writeFileSync(path.join(t.repo, '.remontoire.local.json'), JSON.stringify({ onStop: hookCmd('RMT_TEST_STOP_LOG') }));
  const wt = path.join(t.repo, 'worktrees', 'feat-test');
  execFileSync('git', ['-C', t.repo, 'worktree', 'add', wt, '-b', 'feat/test', 'main'], { stdio: 'ignore' });
  fs.writeFileSync(path.join(wt, 'task.txt'), 'change\n');
  execFileSync('git', ['-C', wt, 'add', 'task.txt'], { stdio: 'ignore' });
  execFileSync('git', ['-C', wt, 'commit', '-m', 'wt unpushed'], { stdio: 'ignore' });

  runStopHook({ cwd: t.repo, session_id: 's1' }, t.env);
  assert.strictEqual(readRecords(t.stopLog).length, 0);

  execFileSync('git', ['-C', wt, 'push', 'origin', 'feat/test'], { stdio: 'ignore' });
  runStopHook({ cwd: t.repo, session_id: 's1' }, t.env);
  assert.strictEqual(readRecords(t.stopLog).length, 1);
});

test('rmt broadcast status --wait triggers byebye onNotify and onStop when all sessions acked', () => {
  const t = setup({}, 'IN_PROGRESS\n');
  fs.writeFileSync(
    path.join(t.repo, '.remontoire.local.json'),
    JSON.stringify({ onNotify: hookCmd('RMT_TEST_NOTIFY_LOG'), onStop: hookCmd('RMT_TEST_STOP_LOG') })
  );
  const env = { ...t.env, COORD_WHO: 'alpha', RMT_SESSION_ID: 's-bye', BROADCAST_DIR: path.join(t.coordDir, 'broadcast') };
  assert.strictEqual(runRmt(['coord', 'hello', 'working'], { cwd: t.repo, env }).code, 0);
  const send = runRmt(['broadcast', 'byebye', '5'], { cwd: t.repo, env });
  assert.strictEqual(send.code, 0, send.stderr);
  const id = /broadcast (\d+) byebye/.exec(send.stdout)[1];
  assert.strictEqual(runRmt(['broadcast', 'ack', id, 'ready'], { cwd: t.repo, env }).code, 0);

  const waitRes = runRmt(['broadcast', 'status', '--wait', id], { cwd: t.repo, env });
  assert.strictEqual(waitRes.code, 0, waitRes.stderr);

  const notifies = readRecords(t.notifyLog);
  const stops = readRecords(t.stopLog);
  assert.strictEqual(notifies.length, 1);
  assert.strictEqual(notifies[0].reason, 'byebye');
  assert.strictEqual(stops.length, 1);
  assert.strictEqual(stops[0].reason, 'byebye');
});

test('rmt doctor reports onNotify and onStop configuration sources', () => {
  const t = setup({ hosts: ['antigravity'], git: { mode: 'local', base: 'main' } });
  const none = runRmt(['doctor'], { cwd: t.repo, env: t.env });
  assert.doesNotMatch(none.stdout, /onNotify:/);
  assert.doesNotMatch(none.stdout, /onStop:/);

  fs.writeFileSync(path.join(t.repo, '.remontoire.local.json'), JSON.stringify({ onNotify: 'echo hi' }));
  const some = runRmt(['doctor'], { cwd: t.repo, env: { ...t.env, RMT_ON_STOP: 'echo stop' } });
  assert.match(some.stdout, /OK\s+onNotify: configured \(\.remontoire\.local\.json\)/);
  assert.match(some.stdout, /OK\s+onStop: configured \(RMT_ON_STOP\)/);
});

test('tracked or unignored .remontoire.local.json is blocked by resolveHook and flagged by rmt doctor', () => {
  const tTracked = setup();
  fs.writeFileSync(path.join(tTracked.repo, '.gitignore'), 'worktrees/\n.coord/\n');
  fs.writeFileSync(
    path.join(tTracked.repo, '.remontoire.local.json'),
    JSON.stringify({ onNotify: hookCmd('RMT_TEST_NOTIFY_LOG'), onStop: hookCmd('RMT_TEST_STOP_LOG') })
  );
  execFileSync('git', ['-C', tTracked.repo, 'add', '-f', '.gitignore', '.remontoire.local.json'], { stdio: 'ignore' });
  execFileSync('git', ['-C', tTracked.repo, 'commit', '-m', 'tracked local hook'], { stdio: 'ignore' });
  execFileSync('git', ['-C', tTracked.repo, 'push', 'origin', 'main'], { stdio: 'ignore' });

  runStopHook({ cwd: tTracked.repo, session_id: 's1' }, tTracked.env);
  assert.strictEqual(readRecords(tTracked.notifyLog).length, 0);
  assert.strictEqual(readRecords(tTracked.stopLog).length, 0);

  const docTracked = runRmt(['doctor'], { cwd: tTracked.repo, env: tTracked.env });
  assert.match(docTracked.stdout, /FAIL\s+local hooks: .*tracked in git/);

  const tUnignored = setup();
  fs.writeFileSync(path.join(tUnignored.repo, '.gitignore'), 'worktrees/\n.coord/\n');
  execFileSync('git', ['-C', tUnignored.repo, 'add', '.gitignore'], { stdio: 'ignore' });
  execFileSync('git', ['-C', tUnignored.repo, 'commit', '-m', 'drop local from gitignore'], { stdio: 'ignore' });
  execFileSync('git', ['-C', tUnignored.repo, 'push', 'origin', 'main'], { stdio: 'ignore' });
  fs.writeFileSync(
    path.join(tUnignored.repo, '.remontoire.local.json'),
    JSON.stringify({ onNotify: hookCmd('RMT_TEST_NOTIFY_LOG'), onStop: hookCmd('RMT_TEST_STOP_LOG') })
  );

  runStopHook({ cwd: tUnignored.repo, session_id: 's1' }, tUnignored.env);
  assert.strictEqual(readRecords(tUnignored.notifyLog).length, 0);
  assert.strictEqual(readRecords(tUnignored.stopLog).length, 0);

  const docUnignored = runRmt(['doctor'], { cwd: tUnignored.repo, env: tUnignored.env });
  assert.match(docUnignored.stdout, /FAIL\s+local hooks: .*not git-ignored/);
});

test('onStop blocks when another session is active via hook tracking without coord, and unblocks on Stop', () => {
  const t = setup();
  fs.writeFileSync(
    path.join(t.repo, '.remontoire.local.json'),
    JSON.stringify({ onNotify: hookCmd('RMT_TEST_NOTIFY_LOG'), onStop: hookCmd('RMT_TEST_STOP_LOG') })
  );
  const bcInbox = path.join(ROOT, 'hooks', 'broadcast-inbox.js');

  spawnSync('node', [bcInbox], {
    input: JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: 's-other', cwd: t.repo, prompt: 'hi' }),
    encoding: 'utf8',
    env: { ...process.env, ...t.env },
  });

  runStopHook({ cwd: t.repo, session_id: 's1' }, t.env);
  const notifies = readRecords(t.notifyLog);
  assert.strictEqual(notifies.length, 1);
  assert.strictEqual(notifies[0].others, '1');
  assert.strictEqual(readRecords(t.stopLog).length, 0);

  runStopHook({ cwd: t.repo, session_id: 's-other' }, { ...t.env, RMT_ON_NOTIFY: '', RMT_ON_STOP: '' });
  runStopHook({ cwd: t.repo, session_id: 's1' }, t.env);
  assert.strictEqual(readRecords(t.stopLog).length, 1);
});

test('onStop ignores deleted-but-unpruned worktrees and Stop hook timeout covers both commands', () => {
  const t = setup();
  fs.writeFileSync(path.join(t.repo, '.remontoire.local.json'), JSON.stringify({ onStop: hookCmd('RMT_TEST_STOP_LOG') }));
  const wt = path.join(t.repo, 'worktrees', 'feat-gone');
  execFileSync('git', ['-C', t.repo, 'worktree', 'add', wt, '-b', 'feat/gone', 'main'], { stdio: 'ignore' });
  execFileSync('git', ['-C', wt, 'push', 'origin', 'feat/gone'], { stdio: 'ignore' });
  fs.rmSync(wt, { recursive: true, force: true });

  runStopHook({ cwd: t.repo, session_id: 's1' }, t.env);
  assert.strictEqual(readRecords(t.stopLog).length, 1);

  const claudeHooks = JSON.parse(fs.readFileSync(path.join(ROOT, 'hooks', 'hooks.json'), 'utf8'));
  const agyHooks = JSON.parse(fs.readFileSync(path.join(ROOT, 'hooks.json'), 'utf8'));
  const claudeStopNotify = claudeHooks.hooks.Stop.flatMap((g) => g.hooks).find((h) => h.command.includes('stop-notify.js'));
  const agyStopNotify = agyHooks.rmt.Stop.find((h) => h.command.includes('stop-notify.js'));
  assert.ok(claudeStopNotify && claudeStopNotify.timeout >= 70);
  assert.ok(agyStopNotify && agyStopNotify.timeout >= 70);
});

test('a turn that ends on an API error runs onNotify once an hour per error, and never onStop', () => {
  const t = setup();
  fs.writeFileSync(
    path.join(t.repo, '.remontoire.local.json'),
    JSON.stringify({ onNotify: hookCmd('RMT_TEST_NOTIFY_LOG'), onStop: hookCmd('RMT_TEST_STOP_LOG') })
  );
  const fail = (x) => runStopHook({ hook_event_name: 'StopFailure', cwd: t.repo, session_id: 's1', error: 'server_error', ...x }, t.env);
  fail({ agent_id: 'w' });
  assert.strictEqual(readRecords(t.notifyLog).length, 0);
  assert.strictEqual(fail({}).code, 0);
  fail({ error: 'billing_error' });
  const recs = readRecords(t.notifyLog);
  assert.deepStrictEqual(recs.map((r) => r.reason), ['error', 'error']);
  assert.strictEqual(recs[0].sid, 's1');
  assert.strictEqual(readRecords(t.stopLog).length, 0);
  const evs = readRecords(path.join(t.apDir, 's1.events.jsonl'));
  assert.deepStrictEqual(evs.map((e) => e.ev + ':' + e.error), ['error:server_error', 'error:billing_error']);
});
