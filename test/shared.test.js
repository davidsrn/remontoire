const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { tmpRoot, tmpRepo, runRmt } = require('./helpers');
const shared = require('../lib/shared');

function configure(repo, obj) {
  fs.writeFileSync(path.join(repo, '.remontoire.json'), JSON.stringify(obj, null, 2) + '\n');
}

function withShared(fn) {
  const dir = path.join(tmpRoot(), 'shared');
  const prev = process.env.RMT_SHARED_DIR;
  process.env.RMT_SHARED_DIR = dir;
  try {
    return fn(dir);
  } finally {
    if (prev === undefined) delete process.env.RMT_SHARED_DIR;
    else process.env.RMT_SHARED_DIR = prev;
  }
}

test('sharedDir honours RMT_SHARED_DIR and defaults under the home directory', () => {
  assert.strictEqual(shared.sharedDir({ RMT_SHARED_DIR: '/x/y' }), '/x/y');
  assert.strictEqual(shared.sharedDir({}), path.join(os.homedir(), '.remontoire', 'coord'));
});

test('multiRepoOn is false without config and with {}', () => {
  const repo = tmpRepo();
  assert.strictEqual(shared.multiRepoOn(repo), false);
  configure(repo, {});
  assert.strictEqual(shared.multiRepoOn(repo), false);
  assert.strictEqual(shared.multiRepoOn(tmpRoot()), false);
});

test('multiRepoOn is true when set, also from a worktree without its own config', () => {
  const repo = tmpRepo();
  configure(repo, { coord: { multiRepo: true } });
  assert.strictEqual(shared.multiRepoOn(repo), true);
  const wt = path.join(path.dirname(repo), 'wt');
  execFileSync('git', ['-C', repo, 'worktree', 'add', '-b', 'feat', wt], { stdio: 'ignore' });
  assert.ok(!fs.existsSync(path.join(wt, '.remontoire.json')));
  assert.strictEqual(shared.multiRepoOn(wt), true);
  assert.strictEqual(shared.mainRoot(wt), shared.mainRoot(repo));
});

test('same folder name in different parents: same name, different key', () => {
  const a = tmpRepo({ name: 'app' });
  const b = tmpRepo({ name: 'app' });
  const ia = shared.repoInfo(a);
  const ib = shared.repoInfo(b);
  assert.strictEqual(ia.name, 'app');
  assert.strictEqual(ib.name, 'app');
  assert.notStrictEqual(ia.key, ib.key);
  assert.match(ia.key, /^app-[0-9a-f]{6}$/);
  assert.strictEqual(ia.root, shared.mainRoot(a));
});

test('isShared defaults to phone, watch and emu-*; task-*, status-md and others are local', () => {
  const repo = tmpRepo();
  assert.strictEqual(shared.isShared('phone', repo), true);
  assert.strictEqual(shared.isShared('emu-5554', repo), true);
  assert.strictEqual(shared.isShared('task-3', repo), false);
  assert.strictEqual(shared.isShared('status-md', repo), false);
  assert.strictEqual(shared.isShared('db-migrations', repo), false);
  assert.strictEqual(shared.isShared('phone'), true);
  assert.strictEqual(shared.isShared('db-migrations'), false);
});

test('isShared follows coord.locks.shared from the config', () => {
  const repo = tmpRepo();
  configure(repo, { coord: { multiRepo: true, locks: { shared: ['pixel-*'] } } });
  assert.strictEqual(shared.isShared('pixel-8', repo), true);
  assert.strictEqual(shared.isShared('phone', repo), false);
});

test('task-* and status-md stay local even when listed in coord.locks.shared', () => {
  const repo = tmpRepo();
  configure(repo, { coord: { multiRepo: true, locks: { shared: ['task-*', 'status-md', 'phone'] } } });
  assert.strictEqual(shared.isShared('task-1', repo), false);
  assert.strictEqual(shared.isShared('status-md', repo), false);
  assert.strictEqual(shared.isShared('phone', repo), true);
});

test('qualify and display', () => {
  const repo = tmpRepo({ name: 'my-app' });
  const q = shared.qualify(repo, 'a1');
  assert.strictEqual(q, shared.repoInfo(repo).key + '--a1');
  assert.strictEqual(shared.display(q), 'my-app/a1');
});

test('register, entries, unregister, corrupt file skipped', () => {
  withShared((dir) => {
    const repo = tmpRepo({ name: 'app' });
    shared.register(repo, 'a1', 'doing x');
    fs.writeFileSync(path.join(dir, 'sessions', 'bad--x.json'), '{nope');
    const list = shared.entries();
    assert.strictEqual(list.length, 1);
    const e = list[0];
    assert.strictEqual(e.key, shared.repoInfo(repo).key);
    assert.strictEqual(e.name, 'app');
    assert.strictEqual(e.root, shared.mainRoot(repo));
    assert.strictEqual(e.who, 'a1');
    assert.strictEqual(e.what, 'doing x');
    assert.strictEqual(e.cwd, repo);
    assert.ok(e.at);
    shared.unregister(repo, 'a1');
    assert.deepStrictEqual(shared.entries(), []);
  });
});

test('rmt coord multirepo on/off/status keeps the rest of the config', () => {
  const repo = tmpRepo();
  const env = { RMT_SHARED_DIR: path.join(tmpRoot(), 'sh'), COORD_DIR: '' };
  configure(repo, { git: { mode: 'local' } });
  let r = runRmt(['coord', 'multirepo', 'on'], { cwd: repo, env });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.match(r.stdout, /^multi-repo on \(.*\.remontoire\.json; shared dir .*sh\)$/m);
  const file = path.join(repo, '.remontoire.json');
  let j = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.strictEqual(j.git.mode, 'local');
  assert.strictEqual(j.coord.multiRepo, true);
  assert.strictEqual(fs.readFileSync(file, 'utf8'), JSON.stringify(j, null, 2) + '\n');
  r = runRmt(['coord', 'multirepo', 'status'], { cwd: repo, env });
  assert.match(r.stdout, /^multi-repo on /);
  r = runRmt(['coord', 'multirepo', 'off'], { cwd: repo, env });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.match(r.stdout, /^multi-repo off /);
  j = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.strictEqual(j.coord.multiRepo, false);
  assert.strictEqual(j.git.mode, 'local');
});

test('rmt coord multirepo uses .claude/remontoire.json when that is the config', () => {
  const repo = tmpRepo();
  fs.mkdirSync(path.join(repo, '.claude'));
  fs.writeFileSync(path.join(repo, '.claude', 'remontoire.json'), '{"version":1}\n');
  const r = runRmt(['coord', 'multirepo', 'on'], { cwd: repo, env: { RMT_SHARED_DIR: path.join(tmpRoot(), 'sh') } });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(repo, '.claude', 'remontoire.json'), 'utf8')).coord.multiRepo, true);
  assert.ok(!fs.existsSync(path.join(repo, '.remontoire.json')));
});

test('rmt coord multirepo without config exits 1', () => {
  const repo = tmpRepo();
  const r = runRmt(['coord', 'multirepo', 'on'], { cwd: repo, env: { RMT_SHARED_DIR: path.join(tmpRoot(), 'sh') } });
  assert.strictEqual(r.code, 1);
  assert.match(r.stderr, /no config: run \/workflow-init/);
});

test('rmt coord multirepo on warns about local device locks', () => {
  const repo = tmpRepo();
  configure(repo, {});
  const env = { RMT_SHARED_DIR: path.join(tmpRoot(), 'sh'), COORD_DIR: '', COORD_WHO: 'a1' };
  assert.strictEqual(runRmt(['coord', 'claim', 'phone', 'x'], { cwd: repo, env }).code, 0);
  assert.strictEqual(runRmt(['coord', 'claim', 'task-1', 'x'], { cwd: repo, env }).code, 0);
  const r = runRmt(['coord', 'multirepo', 'on'], { cwd: repo, env });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.match(r.stdout + r.stderr, /warning: device locks held on the local board stay there until released: phone$/m);
});

test('rmt coord multirepo off warns about shared locks of this repo', () => {
  const repo = tmpRepo();
  configure(repo, { coord: { multiRepo: true } });
  const sh = path.join(tmpRoot(), 'sh');
  const lock = path.join(sh, 'locks', 'phone');
  fs.mkdirSync(lock, { recursive: true });
  fs.writeFileSync(path.join(lock, 'owner'), shared.repoInfo(repo).key + '--a1\nwhy\n' + repo + '\n1\n');
  const other = path.join(sh, 'locks', 'watch');
  fs.mkdirSync(other, { recursive: true });
  fs.writeFileSync(path.join(other, 'owner'), 'other-abcdef--a1\nwhy\n/x\n1\n');
  const r = runRmt(['coord', 'multirepo', 'off'], { cwd: repo, env: { RMT_SHARED_DIR: sh } });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.match(r.stdout + r.stderr, /warning: device locks held on the local board stay there until released: phone$/m);
});

test('rmt coord multirepo with a bad argument prints help', () => {
  const repo = tmpRepo();
  configure(repo, {});
  assert.strictEqual(runRmt(['coord', 'multirepo', 'maybe'], { cwd: repo }).code, 3);
});
