const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { tmpRoot, tmpRepo, runRmt } = require('./helpers');
const shared = require('../lib/shared');

const RMT = path.resolve(__dirname, '..', 'bin', 'rmt');

function setup() {
  const sh = path.join(tmpRoot(), 'shared');
  const mk = (on, name) => {
    const repo = tmpRepo({ name });
    fs.writeFileSync(path.join(repo, '.remontoire.json'), JSON.stringify(on ? { coord: { multiRepo: true } } : {}) + '\n');
    return repo;
  };
  const run = (repo, who, args, extra = {}) =>
    runRmt(['coord', ...args], { cwd: repo, env: { RMT_SHARED_DIR: sh, COORD_DIR: '', COORD_WHO: who, COORD_POLL: '1', ...extra } });
  return { sh, mk, run };
}

test('device lock is shared across opted-in repos', () => {
  const { mk, run } = setup();
  const a = mk(true, 'appa');
  const b = mk(true, 'appb');
  assert.strictEqual(run(a, 'a1', ['claim', 'phone', 'x']).code, 0);
  const r = run(b, 'b1', ['claim', 'phone', 'y']);
  assert.strictEqual(r.code, 1);
  assert.match(r.stdout, /held phone by [^ ]+\/a1 /);
  assert.strictEqual(run(a, 'a1', ['release', 'phone']).code, 0);
  assert.strictEqual(run(b, 'b1', ['claim', 'phone', 'y']).code, 0);
});

test('wait on a shared lock is granted after the other repo releases', async () => {
  const { sh, mk, run } = setup();
  const a = mk(true, 'appa');
  const b = mk(true, 'appb');
  assert.strictEqual(run(a, 'a1', ['claim', 'emu-5554', 'x']).code, 0);
  const child = spawn('node', [RMT, 'coord', 'wait', 'emu-5554', '', '20'], {
    cwd: b,
    env: { ...process.env, RMT_SHARED_DIR: sh, COORD_DIR: '', COORD_WHO: 'b1', COORD_POLL: '1' },
  });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  const done = new Promise((res) => child.on('close', res));
  await new Promise((res) => setTimeout(res, 1500));
  assert.strictEqual(run(a, 'a1', ['release', 'emu-5554']).code, 0);
  assert.strictEqual(await done, 0);
  assert.match(out, /claimed emu-5554/);
});

test('task locks stay local to each repo', () => {
  const { mk, run } = setup();
  const a = mk(true, 'appa');
  const b = mk(true, 'appb');
  assert.strictEqual(run(a, 'a1', ['claim', 'task-1', 'x']).code, 0);
  assert.strictEqual(run(b, 'b1', ['claim', 'task-1', 'y']).code, 0);
});

test('locks outside coord.locks.shared stay per repo while device locks still block', () => {
  const { mk, run } = setup();
  const a = mk(true, 'appa');
  const b = mk(true, 'appb');
  assert.strictEqual(run(a, 'a1', ['claim', 'db-migrations', 'x']).code, 0);
  assert.strictEqual(run(b, 'b1', ['claim', 'db-migrations', 'y']).code, 0);
  assert.strictEqual(run(a, 'a1', ['claim', 'phone', 'x']).code, 0);
  assert.strictEqual(run(b, 'b1', ['claim', 'phone', 'y']).code, 1);
});

test('status merges shared locks and other repos sessions', () => {
  const { mk, run } = setup();
  const a = mk(true, 'appa');
  const b = mk(true, 'appb');
  run(a, 'a1', ['hello', 'doing a']);
  run(b, 'b1', ['hello', 'doing b']);
  assert.strictEqual(run(b, 'b1', ['claim', 'phone', 'y']).code, 0);
  const r = run(a, 'a1', ['status']);
  assert.match(r.stdout, /^LOCK phone appb\/b1 /m);
  assert.match(r.stdout, /^appb\/b1 \| doing b \| /m);
  assert.ok(!/^appa\/a1 \| /m.test(r.stdout));
  assert.match(r.stdout, /^a1 \| doing a \| /m);
});

test('an opted-out repo neither sees nor writes the shared directory', () => {
  const { sh, mk, run } = setup();
  const a = mk(true, 'appa');
  const c = mk(false, 'appc');
  assert.strictEqual(run(a, 'a1', ['claim', 'phone', 'x']).code, 0);
  const before = fs.readdirSync(path.join(sh, 'locks'));
  assert.strictEqual(run(c, 'c1', ['hello', 'x']).code, 0);
  assert.strictEqual(run(c, 'c1', ['claim', 'phone', 'y']).code, 0);
  assert.deepStrictEqual(fs.readdirSync(path.join(sh, 'locks')), before);
  assert.deepStrictEqual(fs.readdirSync(path.join(sh, 'sessions')), []);
});

test('mode off creates nothing under the shared directory', () => {
  const { sh, mk, run } = setup();
  const c = mk(false, 'appc');
  run(c, 'c1', ['hello', 'x']);
  run(c, 'c1', ['claim', 'phone', 'y']);
  run(c, 'c1', ['status']);
  run(c, 'c1', ['bye']);
  assert.ok(!fs.existsSync(sh));
});

test('bye drops this sessions shared entry, locks and tickets only', () => {
  const { sh, mk, run } = setup();
  const a = mk(true, 'appa');
  const b = mk(true, 'appb');
  run(a, 'a1', ['hello', 'x']);
  run(b, 'b1', ['hello', 'y']);
  assert.strictEqual(run(a, 'a1', ['claim', 'phone', 'x']).code, 0);
  assert.strictEqual(run(b, 'b1', ['claim', 'watch', 'y']).code, 0);
  const qa = shared.repoInfo(a).key + '--a1';
  const ticket = path.join(sh, 'queue', 'phone', `1-${qa}`);
  fs.mkdirSync(path.dirname(ticket), { recursive: true });
  fs.writeFileSync(ticket, '');
  assert.strictEqual(run(a, 'a1', ['bye']).code, 0);
  assert.ok(!fs.existsSync(path.join(sh, 'locks', 'phone')));
  assert.ok(!fs.existsSync(ticket));
  assert.ok(fs.existsSync(path.join(sh, 'locks', 'watch')));
  assert.deepStrictEqual(fs.readdirSync(path.join(sh, 'sessions')), [shared.repoInfo(b).key + '--b1.json']);
});

test('a local lock taken before the mode was switched on can still be released', () => {
  const { mk, run } = setup();
  const a = mk(false, 'appa');
  const cfg = path.join(a, '.remontoire.json');
  assert.strictEqual(run(a, 'a1', ['claim', 'watch', 'x']).code, 0);
  const lock = path.join(a, '.coord', 'locks', 'watch');
  assert.ok(fs.existsSync(lock));
  fs.writeFileSync(cfg, JSON.stringify({ coord: { multiRepo: true } }) + '\n');
  assert.strictEqual(run(a, 'a1', ['release', 'watch']).code, 0);
  assert.ok(!fs.existsSync(lock));
});
