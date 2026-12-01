const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { tmpRoot, tmpRepo, runRmt } = require('./helpers');

const RMT = path.resolve(__dirname, '..', 'bin', 'rmt');

function freshDir() {
  const d = path.join(tmpRoot(), 'coord');
  fs.mkdirSync(d);
  return d;
}

function coord(D, who, args, extra = {}) {
  return runRmt(['coord', ...args], {
    cwd: D,
    env: { COORD_DIR: D, COORD_TTL: '5', COORD_POLL: '1', COORD_WHO: who, ...extra },
  });
}

function coordAsync(D, who, args, extra = {}) {
  return new Promise((resolve) => {
    const p = spawn('node', [RMT, 'coord', ...args], {
      cwd: D,
      env: { ...process.env, COORD_DIR: D, COORD_TTL: '5', COORD_POLL: '1', COORD_WHO: who, ...extra },
    });
    let stdout = '';
    let stderr = '';
    p.stdout.on('data', (b) => (stdout += b));
    p.stderr.on('data', (b) => (stderr += b));
    p.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

test('with runs command cleanly without claimed/released chatter and frees lock', () => {
  const D = freshDir();
  const r = coord(D, 'A', ['with', 'phone', 'test', '--', 'echo', 'hello']);
  assert.strictEqual(r.code, 0, r.stderr);
  assert.strictEqual(r.stdout.trim(), 'hello');
  assert.doesNotMatch(r.stdout, /claimed|released/);
  assert.strictEqual(r.stderr, '');
  assert.strictEqual(fs.existsSync(path.join(D, 'locks', 'phone')), false);
});

test('with passes through child exit codes 0, 1, and 2', () => {
  const D = freshDir();
  for (const code of [0, 1, 2]) {
    const r = coord(D, 'A', ['with', 'phone', '--', 'node', '-e', `process.exit(${code})`]);
    assert.strictEqual(r.code, code, `expected ${code}, stderr: ${r.stderr}`);
    assert.strictEqual(fs.existsSync(path.join(D, 'locks', 'phone')), false);
  }
});

test('with --no-wait exits 125 when lock is held', () => {
  const D = freshDir();
  assert.strictEqual(coord(D, 'A', ['claim', 'phone', 'busy']).code, 0);
  const r = coord(D, 'B', ['with', 'phone', 'try', '--no-wait', '--', 'echo', 'nope']);
  assert.strictEqual(r.code, 125);
  assert.strictEqual(r.stdout, '');
  assert.match(r.stderr, /^\[rmt coord with\] held phone by A /);
});

test('with --wait 1 exits 124 on timeout and cleans queue ticket', () => {
  const D = freshDir();
  assert.strictEqual(coord(D, 'A', ['claim', 'phone', 'busy'], { COORD_TTL: '600' }).code, 0);
  const r = coord(D, 'B', ['with', 'phone', 'try', '--wait', '1', '--', 'echo', 'nope'], { COORD_TTL: '600' });
  assert.strictEqual(r.code, 124);
  assert.strictEqual(r.stdout, '');
  assert.match(r.stderr, /^\[rmt coord with\] timed out after 1s waiting for phone/);
  assert.deepStrictEqual(fs.readdirSync(path.join(D, 'queue', 'phone')), []);
});

test('with bad usage exits 64 with [rmt coord with] on stderr', () => {
  const D = freshDir();
  const cases = [
    ['with', 'phone', 'why'],
    ['with', 'phone', 'why', '--'],
    ['with', 'phone', 'why', '--wait', '1', '--no-wait', '--', 'echo', 'hi'],
    ['with', 'a/b', 'why', '--', 'echo', 'hi'],
    ['with', 'phone', 'why', '--wait', '-1', '--', 'echo', 'hi'],
    ['with', 'phone', 'why', '--bogus', '--', 'echo', 'hi'],
  ];
  for (const args of cases) {
    const r = coord(D, 'A', args);
    assert.strictEqual(r.code, 64, `args: ${args.join(' ')}`);
    assert.match(r.stderr, /^\[rmt coord with\] /);
  }
});

test('with on unpinned main without COORD_WHO exits 125', () => {
  const repo = tmpRepo({ branch: 'main' });
  const D = freshDir();
  const r = runRmt(['coord', 'with', 'phone', 'x', '--', 'echo', 'hi'], {
    cwd: repo,
    env: { COORD_DIR: D, COORD_WHO: undefined, RMT_SESSION_ID: undefined, CLAUDE_CODE_SESSION_ID: undefined },
  });
  assert.strictEqual(r.code, 125);
  assert.match(r.stderr, /^\[rmt coord with\] on main: set a unique name/);
});

test('with auto-heartbeat keeps lock fresh and releases on exit', async () => {
  const D = freshDir();
  const ownerFile = path.join(D, 'locks', 'phone', 'owner');
  const job = coordAsync(D, 'A', ['with', 'phone', 'long', '--', 'node', '-e', 'setTimeout(() => process.exit(0), 2500)'], { COORD_TTL: '3' });
  for (let i = 0; i < 60 && !fs.existsSync(ownerFile); i++) {
    await new Promise((res) => setTimeout(res, 50));
  }
  assert.ok(fs.existsSync(ownerFile), 'lock should be acquired');
  const mtime0 = fs.statSync(ownerFile).mtimeMs;
  await new Promise((res) => setTimeout(res, 1600));
  assert.ok(fs.existsSync(ownerFile), 'lock should still be held');
  const mtime1 = fs.statSync(ownerFile).mtimeMs;
  assert.ok(mtime1 > mtime0, `expected heartbeat mtime (${mtime1}) > initial (${mtime0})`);
  const claimDuring = coord(D, 'B', ['claim', 'phone', 'steal'], { COORD_TTL: '3' });
  assert.strictEqual(claimDuring.code, 1, 'heartbeat must prevent stale takeover');
  const r = await job;
  assert.strictEqual(r.code, 0, r.stderr);
  assert.strictEqual(fs.existsSync(path.join(D, 'locks', 'phone')), false);
});

test('with quotes multi-arg commands and allows omitted why', () => {
  const D = freshDir();
  const r = coord(D, 'A', ['with', 'phone', '--', 'node', '-e', 'console.log(process.argv[1])', "it's a test"]);
  assert.strictEqual(r.code, 0, r.stderr);
  assert.strictEqual(r.stdout.trim(), "it's a test");
  assert.strictEqual(fs.existsSync(path.join(D, 'locks', 'phone')), false);
});

test('with waits for lock release then runs command', async () => {
  const D = freshDir();
  assert.strictEqual(coord(D, 'A', ['claim', 'phone', 'busy']).code, 0);
  const job = coordAsync(D, 'B', ['with', 'phone', 'after', '--wait', '5', '--', 'echo', 'acquired']);
  await new Promise((res) => setTimeout(res, 600));
  assert.strictEqual(coord(D, 'A', ['release', 'phone']).code, 0);
  const r = await job;
  assert.strictEqual(r.code, 0, r.stderr);
  assert.strictEqual(r.stdout.trim(), 'acquired');
  assert.strictEqual(fs.existsSync(path.join(D, 'locks', 'phone')), false);
});
