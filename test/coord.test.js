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

function env(D, who, extra = {}) {
  return { COORD_DIR: D, COORD_TTL: '5', COORD_POLL: '1', COORD_WHO: who, ...extra };
}

function as(D, who, args, extra) {
  return runRmt(['coord', ...args], { cwd: D, env: env(D, who, extra) });
}

function asAsync(D, who, args, extra) {
  return new Promise((resolve) => {
    const p = spawn('node', [RMT, 'coord', ...args], { cwd: D, env: { ...process.env, ...env(D, who, extra) } });
    let stdout = '';
    p.stdout.on('data', (b) => (stdout += b));
    p.on('close', (code) => resolve({ code, stdout }));
  });
}

function age(file, seconds) {
  const t = new Date(Date.now() - seconds * 1000);
  fs.utimesSync(file, t, t);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('1 parallel claim', async () => {
  const D = freshDir();
  const rs = await Promise.all(Array.from({ length: 10 }, (_, i) => asAsync(D, 'w' + (i + 1), ['claim', 'phone', 't' + (i + 1)])));
  assert.strictEqual(rs.filter((r) => r.code === 0).length, 1);
});

test('2 non-owner refused, owner ok', () => {
  const D = freshDir();
  as(D, 'A', ['claim', 'phone', 'x']);
  const r1 = as(D, 'B', ['release', 'phone']).code;
  const r2 = as(D, 'B', ['beat', 'phone']).code;
  const r3 = as(D, 'A', ['beat', 'phone']).code;
  const r4 = as(D, 'A', ['release', 'phone']).code;
  assert.strictEqual(`${r1}${r2}${r3}${r4}`, '1100');
});

test('3a stale takeover', () => {
  const D = freshDir();
  as(D, 'A', ['claim', 'phone', 'x']);
  age(path.join(D, 'locks', 'phone', 'owner'), 3600);
  const out = as(D, 'B', ['claim', 'phone', 'y']).stdout.trim();
  assert.strictEqual(out, 'claimed phone (took over stale lock from A)');
});

test('3b 5 parallel takers', async () => {
  const D = freshDir();
  as(D, 'A', ['claim', 'phone', 'x']);
  age(path.join(D, 'locks', 'phone', 'owner'), 3600);
  const rs = await Promise.all([1, 2, 3, 4, 5].map((i) => asAsync(D, 't' + i, ['claim', 'phone', 'y'])));
  assert.strictEqual(rs.filter((r) => r.code === 0).length, 1);
});

test('4 task lock never expires', () => {
  const D = freshDir();
  as(D, 'A', ['claim', 'task-M1', 'x']);
  age(path.join(D, 'locks', 'task-M1', 'owner'), 3600);
  assert.strictEqual(as(D, 'B', ['claim', 'task-M1', 'y']).code, 1);
});

test('5 FIFO order', async () => {
  const D = freshDir();
  as(D, 'A', ['claim', 'phone', 'x']);
  const order = [];
  const jobs = [];
  for (const w of ['B', 'C', 'D']) {
    jobs.push(
      asAsync(D, w, ['wait', 'phone', 'y']).then((r) => {
        if (r.code === 0) order.push(w);
        return asAsync(D, w, ['release', 'phone']);
      })
    );
    const qdir = path.join(D, 'queue', 'phone');
    const queued = () => fs.existsSync(qdir) && fs.readdirSync(qdir).some((n) => n.endsWith('-' + w));
    for (let i = 0; i < 200 && !queued(); i++) await sleep(50);
  }
  await sleep(1000);
  as(D, 'A', ['release', 'phone']);
  await Promise.all(jobs);
  assert.strictEqual(order.join(''), 'BCD');
});

test('6 dead ticket purged', async () => {
  const D = freshDir();
  as(D, 'A', ['claim', 'phone', 'x']);
  const qd = path.join(D, 'queue', 'phone');
  fs.mkdirSync(qd, { recursive: true });
  const ghost = path.join(qd, '0000000000000000000-ghost');
  fs.writeFileSync(ghost, '');
  age(ghost, 7200);
  const job = asAsync(D, 'B', ['wait', 'phone', 'y']);
  await sleep(1500);
  as(D, 'A', ['release', 'phone']);
  const r = await job;
  assert.strictEqual(`${r.code}${fs.readdirSync(qd).length}`, '00');
});

test('7 bye releases all', () => {
  const D = freshDir();
  as(D, 'A', ['hello', 'work']);
  as(D, 'A', ['claim', 'phone', 'x']);
  as(D, 'A', ['claim', 'task-M2', 'x']);
  as(D, 'B', ['claim', 'watch', 'x']);
  as(D, 'A', ['bye']);
  const left = fs.readdirSync(path.join(D, 'locks')).join(' ');
  assert.strictEqual(`${left} ${fs.readdirSync(path.join(D, 'sessions')).length}`, 'watch 0');
});

test('8 wait timeout', () => {
  const D = freshDir();
  as(D, 'A', ['claim', 'phone', 'x'], { COORD_TTL: '600' });
  const rc = as(D, 'B', ['wait', 'phone', 'y', '2'], { COORD_TTL: '600' }).code;
  assert.strictEqual(`${rc}${fs.readdirSync(path.join(D, 'queue', 'phone')).length}`, '20');
});

test('9 claim respects queue', () => {
  const D = freshDir();
  as(D, 'A', ['claim', 'phone', 'x']);
  const qd = path.join(D, 'queue', 'phone');
  fs.mkdirSync(qd, { recursive: true });
  fs.writeFileSync(path.join(qd, `${Math.floor(Date.now() / 1000)}000000000-B`), '');
  const r1 = as(D, 'C', ['claim', 'phone', 'z']);
  as(D, 'A', ['release', 'phone']);
  const r2 = as(D, 'C', ['claim', 'phone', 'z']);
  assert.strictEqual(`${r1.code}${r2.code}`, '11');
  assert.match(r1.stdout, /^queued phone: B; use wait\n$/);
});

test('10 main needs COORD_WHO', () => {
  const repo = tmpRepo({ branch: 'main' });
  const D = freshDir();
  const r = runRmt(['coord', 'claim', 'phone', 'x'], { cwd: repo, env: { COORD_DIR: D, COORD_WHO: undefined, RMT_SESSION_ID: undefined, CLAUDE_CODE_SESSION_ID: undefined } });
  assert.strictEqual(r.code, 3);
});

test('refuses on main without COORD_WHO', () => {
  const repo = tmpRepo({ branch: 'main' });
  const r = runRmt(['coord', 'claim', 'phone', 'x'], { cwd: repo, env: { COORD_DIR: undefined, COORD_WHO: undefined, RMT_SESSION_ID: undefined, CLAUDE_CODE_SESSION_ID: undefined } });
  assert.strictEqual(r.code, 3);
  assert.match(r.stderr, /^on main: set a unique name, e\.g\. COORD_WHO=<tool>-<topic> rmt coord claim \.\.\./);
  assert.ok(!fs.existsSync(path.join(repo, '.coord')) || fs.readdirSync(path.join(repo, '.coord')).length === 0);
});

test('outside a git repo without COORD_DIR exits 3 with message', () => {
  const r = runRmt(['coord', 'claim', 'phone', 'x'], { cwd: tmpRoot(), env: { COORD_DIR: undefined, COORD_WHO: 'A' } });
  assert.strictEqual(r.code, 3);
  assert.match(r.stderr, /not in a git repo and COORD_DIR unset/);
});

test('reads CRLF owner file', () => {
  const D = freshDir();
  as(D, 'A', ['claim', 'phone', 'x']);
  fs.writeFileSync(path.join(D, 'locks', 'phone', 'owner'), `A\r\nx\r\n${D}\r\n${Math.floor(Date.now() / 1000)}\r\n`);
  const r = as(D, 'A', ['release', 'phone']);
  assert.strictEqual(r.code, 0);
  assert.strictEqual(r.stdout, 'released phone\n');
});

test('owner file has five LF lines and status shows LOCK', () => {
  const D = freshDir();
  as(D, 'A', ['claim', 'phone', 'why me']);
  const lines = fs.readFileSync(path.join(D, 'locks', 'phone', 'owner'), 'utf8').split('\n');
  assert.strictEqual(lines.length, 6);
  assert.strictEqual(lines[0], 'A');
  assert.strictEqual(lines[1], 'why me');
  assert.match(lines[3], /^\d+$/);
  assert.strictEqual(lines[4], '5');
  assert.match(as(D, 'A', ['status']).stdout, /^LOCK phone A \d+s \d+s why me\n$/);
});

test('status empty and queue lines', () => {
  const D = freshDir();
  assert.strictEqual(as(D, 'A', ['status']).stdout, 'empty\n');
  fs.mkdirSync(path.join(D, 'queue', 'phone'), { recursive: true });
  fs.writeFileSync(path.join(D, 'queue', 'phone', '1-B'), '');
  fs.writeFileSync(path.join(D, 'queue', 'phone', '2-C-x'), '');
  assert.strictEqual(as(D, 'A', ['status']).stdout, 'QUEUE phone: B, C-x\n');
});

test('force release of task lock and bad resource', () => {
  const D = freshDir();
  as(D, 'A', ['claim', 'task-M1', 'x']);
  assert.strictEqual(as(D, 'B', ['release', 'task-M1', '--force']).stdout, 'released task-M1 (forced)\n');
  assert.ok(fs.existsSync(path.join(D, 'stale', 'force.log')));
  assert.strictEqual(as(D, 'B', ['release', 'task-M1']).stdout, 'free task-M1\n');
  assert.strictEqual(as(D, 'B', ['claim', 'a/b', 'x']).code, 3);
});

test('help text and unknown command', () => {
  const D = freshDir();
  const h = as(D, 'A', ['help']);
  assert.strictEqual(h.code, 0);
  assert.match(h.stdout, /^rmt coord <cmd>/);
  assert.strictEqual(as(D, 'A', ['bogus']).code, 3);
});
