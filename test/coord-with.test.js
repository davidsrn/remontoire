const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { tmpRoot, tmpRepo, runRmt } = require('./helpers');
const { exitCodeFor } = require('../lib/coord');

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

function coordProc(D, who, args, extra = {}) {
  const p = spawn('node', [RMT, 'coord', ...args], {
    cwd: D,
    env: { ...process.env, COORD_DIR: D, COORD_TTL: '5', COORD_POLL: '1', COORD_WHO: who, ...extra },
  });
  let stdout = '';
  let stderr = '';
  p.stdout.on('data', (b) => (stdout += b));
  p.stderr.on('data', (b) => (stderr += b));
  const done = new Promise((resolve) => p.on('close', (code) => resolve({ code, stdout, stderr })));
  return { p, done };
}

function coordAsync(D, who, args, extra = {}) {
  return coordProc(D, who, args, extra).done;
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

test('exitCodeFor maps exit codes and signals to 128 + signal', () => {
  assert.strictEqual(exitCodeFor(0, null), 0);
  assert.strictEqual(exitCodeFor(1, null), 1);
  assert.strictEqual(exitCodeFor(2, null), 2);
  assert.strictEqual(exitCodeFor(null, 'SIGINT'), 130);
  assert.strictEqual(exitCodeFor(null, 'SIGKILL'), 137);
  assert.strictEqual(exitCodeFor(null, 'SIGTERM'), 143);
  assert.strictEqual(exitCodeFor(null, 'NO_SUCH_SIGNAL'), 1);
  assert.strictEqual(exitCodeFor(null, null), 1);
  assert.strictEqual(exitCodeFor(undefined, undefined), 1);
});

test('with returns 137 and releases lock when child dies from SIGKILL', { skip: process.platform === 'win32' }, () => {
  const D = freshDir();
  const r = coord(D, 'A', ['with', 'phone', 'sig', '--', 'kill -9 $$']);
  assert.strictEqual(r.code, 137, r.stderr);
  assert.strictEqual(fs.existsSync(path.join(D, 'locks', 'phone')), false);
});

test('with warns once on stderr when heartbeat fails and preserves child exit code', async () => {
  const D = freshDir();
  const ready = path.join(D, 'ready');
  const stop = path.join(D, 'stop');
  fs.writeFileSync(
    path.join(D, 'child.js'),
    "const fs = require('fs'); fs.writeFileSync('ready', '1'); setInterval(() => { if (fs.existsSync('stop')) process.exit(7); }, 50);\n"
  );
  const { p, done } = coordProc(D, 'A', ['with', 'phone', 'long', '--', 'node', 'child.js'], { COORD_TTL: '3' });
  let errBuf = '';
  p.stderr.on('data', (b) => (errBuf += b));
  for (let i = 0; i < 100 && !fs.existsSync(ready); i++) {
    await new Promise((res) => setTimeout(res, 50));
  }
  assert.ok(fs.existsSync(ready), 'child should be running with heartbeat armed');
  fs.rmSync(path.join(D, 'locks', 'phone'), { recursive: true, force: true });
  for (let i = 0; i < 100 && !errBuf.includes('[rmt coord with] warning: heartbeat failed for phone'); i++) {
    await new Promise((res) => setTimeout(res, 50));
  }
  assert.match(errBuf, /\[rmt coord with\] warning: heartbeat failed for phone/);
  await new Promise((res) => setTimeout(res, 1200));
  fs.writeFileSync(stop, '1');
  const r = await done;
  assert.strictEqual(r.code, 7, r.stderr);
  const warnings = r.stderr.match(/\[rmt coord with\] warning: heartbeat failed for phone/g) || [];
  assert.strictEqual(warnings.length, 1, r.stderr);
  assert.strictEqual(fs.existsSync(path.join(D, 'locks', 'phone')), false);
});

test('with forwards SIGTERM and lets trapping child exit cleanly', { skip: process.platform === 'win32' }, async () => {
  const D = freshDir();
  const ready = path.join(D, 'ready');
  const cleaned = path.join(D, 'cleaned');
  const script = "const fs = require('fs'); process.on('SIGTERM', () => { fs.writeFileSync(process.argv[2], 'ok'); process.exit(0); }); fs.writeFileSync(process.argv[1], '1'); setInterval(() => {}, 1000);";
  const { p, done } = coordProc(D, 'A', ['with', 'phone', 'trap', '--', 'exec', 'node', '-e', script, ready, cleaned]);
  for (let i = 0; i < 60 && !fs.existsSync(ready); i++) {
    await new Promise((res) => setTimeout(res, 50));
  }
  assert.ok(fs.existsSync(ready), 'child should be ready');
  p.kill('SIGTERM');
  const r = await done;
  assert.strictEqual(r.code, 0, r.stderr);
  assert.strictEqual(fs.readFileSync(cleaned, 'utf8'), 'ok');
  assert.strictEqual(fs.existsSync(path.join(D, 'locks', 'phone')), false);
});

test('with kills child ignoring SIGTERM after grace period and exits 143', { skip: process.platform === 'win32' }, async () => {
  const D = freshDir();
  const ready = path.join(D, 'ready');
  const script = "const fs = require('fs'); process.on('SIGTERM', () => {}); fs.writeFileSync(process.argv[1], '1'); setInterval(() => {}, 1000);";
  const { p, done } = coordProc(D, 'A', ['with', 'phone', 'ignore', '--', 'exec', 'node', '-e', script, ready], { COORD_KILL_GRACE_MS: '200' });
  for (let i = 0; i < 60 && !fs.existsSync(ready); i++) {
    await new Promise((res) => setTimeout(res, 50));
  }
  assert.ok(fs.existsSync(ready), 'child should be ready');
  p.kill('SIGTERM');
  const r = await done;
  assert.strictEqual(r.code, 143, r.stderr);
  assert.strictEqual(fs.existsSync(path.join(D, 'locks', 'phone')), false);
});

test('with forced kill terminates a depth-2 background grandchild', { skip: process.platform === 'win32' }, async () => {
  const D = freshDir();
  const ready = path.join(D, 'ready');
  const grandchildPidFile = path.join(D, 'grandchild.pid');
  const shellCmd = '( node -e "process.on(\'SIGTERM\', () => {}); setInterval(() => {}, 1000)" & echo $! > "$GC_PID_FILE"; wait ) & trap "" TERM; echo 1 > "$READY_FILE"; while :; do sleep 1; done';
  const { p, done } = coordProc(D, 'A', ['with', 'phone', 'tree', '--', shellCmd], {
    COORD_KILL_GRACE_MS: '200',
    READY_FILE: ready,
    GC_PID_FILE: grandchildPidFile,
  });
  let grandchildPid = 0;
  for (let i = 0; i < 60; i++) {
    if (fs.existsSync(ready) && fs.existsSync(grandchildPidFile)) {
      const pid = Number(fs.readFileSync(grandchildPidFile, 'utf8').trim());
      if (Number.isFinite(pid) && pid > 0) {
        try {
          process.kill(pid, 0);
          grandchildPid = pid;
          break;
        } catch (e) {}
      }
    }
    await new Promise((res) => setTimeout(res, 50));
  }
  assert.ok(grandchildPid > 0, 'grandchild should be running');
  p.kill('SIGTERM');
  const r = await done;
  assert.strictEqual(r.code, 143, r.stderr);
  assert.strictEqual(fs.existsSync(path.join(D, 'locks', 'phone')), false);
  let dead = false;
  for (let i = 0; i < 20; i++) {
    try {
      process.kill(grandchildPid, 0);
    } catch (e) {
      if (e.code === 'ESRCH') {
        dead = true;
        break;
      }
    }
    await new Promise((res) => setTimeout(res, 50));
  }
  assert.ok(dead, `grandchild ${grandchildPid} should be terminated`);
});

test('with does not re-send SIGINT to the child process', { skip: process.platform === 'win32' }, async () => {
  const D = freshDir();
  const childPidFile = path.join(D, 'child.pid');
  const ready = path.join(D, 'ready');
  const countFile = path.join(D, 'count');
  const script = "const fs = require('fs'); let count = 0; let exiting = false; process.on('SIGINT', () => { count++; if (!exiting) { exiting = true; setTimeout(() => { fs.writeFileSync(process.argv[3], String(count)); process.exit(0); }, 200); } }); fs.writeFileSync(process.argv[1], String(process.pid)); fs.writeFileSync(process.argv[2], '1'); setInterval(() => {}, 1000);";
  const { p, done } = coordProc(D, 'A', ['with', 'phone', 'sigint', '--', 'exec', 'node', '-e', script, childPidFile, ready, countFile]);
  let childPid = 0;
  for (let i = 0; i < 60; i++) {
    if (fs.existsSync(ready) && fs.existsSync(childPidFile)) {
      const pid = Number(fs.readFileSync(childPidFile, 'utf8').trim());
      if (Number.isFinite(pid) && pid > 0) {
        childPid = pid;
        break;
      }
    }
    await new Promise((res) => setTimeout(res, 50));
  }
  assert.ok(childPid > 0, 'child should be ready');
  p.kill('SIGINT');
  process.kill(childPid, 'SIGINT');
  const r = await done;
  assert.strictEqual(r.code, 0, r.stderr);
  assert.strictEqual(fs.existsSync(path.join(D, 'locks', 'phone')), false);
  assert.strictEqual(fs.readFileSync(countFile, 'utf8').trim(), '1');
});
