const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { tmpRoot, tmpRepo, runHook, runRmt } = require('./helpers');

function setup() {
  const sh = path.join(tmpRoot(), 'shared');
  const mk = (name, cfg) => {
    const repo = tmpRepo({ name });
    fs.writeFileSync(path.join(repo, '.remontoire.json'), JSON.stringify(cfg || {}) + '\n');
    return repo;
  };
  const run = (repo, who, args, extra = {}) =>
    runRmt(['coord', ...args], { cwd: repo, env: { RMT_SHARED_DIR: sh, COORD_DIR: '', COORD_WHO: who, COORD_POLL: '1', COORD_TTL: '', ...extra } });
  const bc = (repo, args) =>
    runRmt(['broadcast', ...args], { cwd: repo, env: { RMT_SHARED_DIR: sh, COORD_DIR: '', COORD_WHO: 'me', BROADCAST_POLL_SECONDS: '1' } });
  return { sh, mk, run, bc };
}

function age(file, seconds) {
  const t = new Date(Date.now() - seconds * 1000);
  fs.utimesSync(file, t, t);
}

const H = 3600;

test('stale session is marked in status, unless staleHours is 0', () => {
  const { mk, run } = setup();
  const a = mk('appa');
  const z = mk('appz', { coord: { staleHours: 0 } });
  for (const repo of [a, z]) {
    run(repo, 's1', ['hello', 'work']);
    age(path.join(repo, '.coord', 'sessions', 's1'), 13 * H);
  }
  assert.match(run(a, 's1', ['status']).stdout, /s1 \| work \|.*\[STALE 13h\]\n/);
  assert.doesNotMatch(run(z, 's1', ['status']).stdout, /STALE/);
});

test('broadcast status --wait does not wait for a stale session', () => {
  const { mk, run, bc } = setup();
  const a = mk('appa');
  run(a, 's1', ['hello', 'work']);
  age(path.join(a, '.coord', 'sessions', 's1'), 13 * H);
  bc(a, ['report']);
  const t = Date.now();
  const r = bc(a, ['status', '--wait', '30']);
  assert.strictEqual(r.code, 0);
  assert.ok(Date.now() - t < 20000);
  assert.match(r.stdout, /^ {2}stale {3}s1 \(13h since hello\)$/m);
  assert.doesNotMatch(r.stdout, /pending/);
});

test('global broadcast status lists a stale registry entry as stale', () => {
  const { sh, mk, run, bc } = setup();
  const a = mk('appa', { coord: { multiRepo: true } });
  run(a, 's1', ['hello', 'work']);
  fs.mkdirSync(path.join(sh, 'sessions'), { recursive: true });
  fs.writeFileSync(
    path.join(sh, 'sessions', 'other-aaaaaa--x.json'),
    JSON.stringify({ key: 'other-aaaaaa', name: 'other', root: '/o', who: 'x', what: 'w', cwd: '/o', at: new Date(Date.now() - 20 * H * 1000).toISOString() }) + '\n'
  );
  bc(a, ['report', '--all']);
  const r = bc(a, ['status', '--wait', '1']);
  assert.match(r.stdout, /^ {2}stale {3}other\/x \(20h since hello\)$/m);
  assert.match(r.stdout, /pending appa\/s1/);
});

test('prune removes stale sessions with their locks and keeps fresh ones', () => {
  const { sh, mk, run } = setup();
  const a = mk('appa', { coord: { multiRepo: true } });
  run(a, 's1', ['hello', 'old']);
  run(a, 's2', ['hello', 'new']);
  run(a, 's1', ['claim', 'db', 'x']);
  run(a, 's2', ['claim', 'cache', 'y']);
  age(path.join(a, '.coord', 'sessions', 's1'), 13 * H);
  fs.mkdirSync(path.join(sh, 'locks', 'phone'), { recursive: true });
  fs.writeFileSync(path.join(sh, 'locks', 'phone', 'owner'), `other-aaaaaa--x\nwhy\n/o\n${Math.floor(Date.now() / 1000)}\n`);
  fs.writeFileSync(
    path.join(sh, 'sessions', 'other-aaaaaa--x.json'),
    JSON.stringify({ key: 'other-aaaaaa', name: 'other', root: '/o', who: 'x', what: 'w', cwd: '/o', at: new Date(Date.now() - 20 * H * 1000).toISOString() }) + '\n'
  );
  const r = run(a, 's2', ['prune']);
  assert.strictEqual(r.code, 0);
  assert.match(r.stdout, /^pruned s1$/m);
  assert.match(r.stdout, /^pruned other\/x$/m);
  assert.ok(!fs.existsSync(path.join(a, '.coord', 'sessions', 's1')));
  assert.ok(!fs.existsSync(path.join(a, '.coord', 'locks', 'db')));
  assert.ok(!fs.existsSync(path.join(sh, 'sessions', 'other-aaaaaa--x.json')));
  assert.ok(!fs.existsSync(path.join(sh, 'locks', 'phone')));
  assert.ok(fs.existsSync(path.join(a, '.coord', 'sessions', 's2')));
  assert.ok(fs.existsSync(path.join(a, '.coord', 'locks', 'cache')));
  assert.strictEqual(run(a, 's2', ['prune']).stdout, 'pruned nothing\n');
});

test('lock lines are marked stale when the owner session is stale or missing', () => {
  const { mk, run } = setup();
  const a = mk('appa');
  const owner = (r) => path.join(a, '.coord', 'locks', r, 'owner');
  run(a, 'old', ['hello', 'w']);
  run(a, 'new', ['hello', 'w']);
  run(a, 'old', ['claim', 'task-A', 'x']);
  run(a, 'new', ['claim', 'task-B', 'x']);
  run(a, 'gone', ['claim', 'task-C', 'x']);
  run(a, 'gone', ['claim', 'task-D', 'x']);
  age(path.join(a, '.coord', 'sessions', 'old'), 71 * H);
  age(owner('task-C'), 20 * H);
  const out = run(a, 'new', ['status']).stdout;
  assert.match(out, /^LOCK task-A old .*\[STALE 71h\]$/m);
  assert.match(out, /^LOCK task-B new .* x$/m);
  assert.match(out, /^LOCK task-C gone .*\[STALE 20h\]$/m);
  assert.match(out, /^LOCK task-D gone .* x$/m);
});

test('prune drops locks with no session once they pass staleHours', () => {
  const { mk, run } = setup();
  const a = mk('appa');
  const lock = (r) => path.join(a, '.coord', 'locks', r);
  run(a, 'new', ['hello', 'w']);
  run(a, 'new', ['claim', 'task-B', 'x']);
  run(a, 'gone', ['claim', 'task-C', 'x']);
  run(a, 'gone', ['claim', 'task-D', 'x']);
  age(path.join(lock('task-B'), 'owner'), 20 * H);
  age(path.join(lock('task-C'), 'owner'), 20 * H);
  const r = run(a, 'new', ['prune']);
  assert.strictEqual(r.stdout, 'pruned lock task-C (gone)\n');
  assert.ok(fs.existsSync(lock('task-B')));
  assert.ok(!fs.existsSync(lock('task-C')));
  assert.ok(fs.existsSync(lock('task-D')));
});

test('beat refreshes the session file', () => {
  const { mk, run } = setup();
  const a = mk('appa');
  run(a, 's1', ['hello', 'work']);
  run(a, 's1', ['claim', 'phone', 'x']);
  const f = path.join(a, '.coord', 'sessions', 's1');
  age(f, 5 * H);
  assert.strictEqual(run(a, 's1', ['beat', 'phone']).code, 0);
  assert.ok(Date.now() - fs.statSync(f).mtimeMs < 60000);
});

test('locks.ttl: 0 never expires, a number sets the expiry', () => {
  const { mk, run } = setup();
  const a = mk('appa', { coord: { locks: { ttl: { 'db-*': 0, 'emu-*': 60 } } } });
  const owner = (r) => path.join(a, '.coord', 'locks', r, 'owner');
  for (const r of ['db-migrations', 'phone', 'emu-5554']) assert.strictEqual(run(a, 's1', ['claim', r, 'x']).code, 0);
  age(owner('db-migrations'), 20 * 60);
  age(owner('phone'), 20 * 60);
  age(owner('emu-5554'), 120);
  assert.strictEqual(run(a, 's2', ['claim', 'db-migrations', 'y']).code, 1);
  assert.match(run(a, 's2', ['claim', 'phone', 'y']).stdout, /took over stale lock from s1/);
  assert.match(run(a, 's2', ['claim', 'emu-5554', 'y']).stdout, /took over stale lock from s1/);
});

test('a shared lock keeps the ttl of the repo that claimed it', () => {
  const { sh, mk, run } = setup();
  const a = mk('appa', { coord: { multiRepo: true, locks: { ttl: { phone: 0 } } } });
  const b = mk('appb', { coord: { multiRepo: true } });
  assert.strictEqual(run(a, 'a1', ['claim', 'phone', 'x']).code, 0);
  age(path.join(sh, 'locks', 'phone', 'owner'), 20 * 60);
  assert.strictEqual(run(b, 'b1', ['claim', 'phone', 'y']).code, 1);
});

test('claim, wait and with refresh the session, so prune keeps its locks', () => {
  const { mk, run } = setup();
  for (const args of [['claim', 'task-M1', 'work'], ['wait', 'task-M1', 'work', '1'], ['with', 'phone', '--no-wait', '--', 'true']]) {
    const a = mk('appa');
    const f = path.join(a, '.coord', 'sessions', 's1');
    run(a, 's1', ['hello', 'work']);
    age(f, 13 * H);
    assert.strictEqual(run(a, 's1', args).code, 0, args[0]);
    assert.strictEqual(run(a, 's2', ['prune']).stdout, 'pruned nothing\n', args[0]);
    assert.ok(fs.existsSync(f), args[0]);
  }
});

test('a tool call refreshes the session at most once a minute, and no device lock', () => {
  const { mk, run } = setup();
  const a = mk('appa');
  const sid = 'beat-' + process.pid;
  const f = path.join(a, '.coord', 'sessions', 's1');
  const lock = path.join(a, '.coord', 'locks', 'phone', 'owner');
  const state = tmpRoot();
  const tool = (extra = {}) => runHook('broadcast-inbox', { hook_event_name: 'PostToolUse', session_id: sid, cwd: a, ...extra }, { BROADCAST_STATE: state, COORD_DIR: '', COORD_WHO: '' });
  const ageOf = (p) => (Date.now() - fs.statSync(p).mtimeMs) / 1000;
  run(a, 's1', ['hello', 'work'], { RMT_SESSION_ID: sid });
  run(a, 's1', ['claim', 'phone', 'x'], { RMT_SESSION_ID: sid });
  age(lock, 600);
  age(f, 30);
  tool();
  assert.ok(ageOf(f) > 25);
  age(f, 13 * H);
  tool();
  assert.ok(ageOf(f) < 25);
  assert.ok(ageOf(lock) > 500);
  age(f, 13 * H);
  tool({ agent_id: 'w1' });
  assert.ok(ageOf(f) < 25);
});
