const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { tmpRoot } = require('./helpers');

const ROOT = path.resolve(__dirname, '..');
const IO = JSON.stringify(path.join(ROOT, 'hooks', '_io.js'));
const hooksJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'hooks', 'hooks.json'), 'utf8'));

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
};

test('watchdog exits when the parent process is gone', async () => {
  const T = tmpRoot();
  const pidFile = path.join(T, 'child.pid');
  const child = path.join(T, 'child.js');
  fs.writeFileSync(child, 'require(' + IO + ').watchdog(3600, 100);\nsetInterval(() => {}, 1000);\nrequire("fs").writeFileSync(' + JSON.stringify(pidFile) + ', String(process.pid));\n');
  const parent = path.join(T, 'parent.js');
  fs.writeFileSync(parent, 'const c = require("child_process").spawn(process.execPath, [' + JSON.stringify(child) + '], { stdio: "ignore", detached: true });\nc.unref();\nconst t = setInterval(() => { if (require("fs").existsSync(' + JSON.stringify(pidFile) + ')) process.exit(0); }, 20);\n');
  spawnSync('node', [parent], { timeout: 10000 });
  const pid = Number(fs.readFileSync(pidFile, 'utf8'));
  let gone = false;
  for (let i = 0; i < 60 && !gone; i++) {
    await new Promise((r) => setTimeout(r, 100));
    gone = !alive(pid);
  }
  if (!gone) process.kill(pid);
  assert.ok(gone);
});

test('watchdog exits 0 at the deadline while the parent is alive', () => {
  const r = spawnSync('node', ['-e', 'require(' + IO + ').watchdog(0.3, 50); setInterval(() => {}, 1000);'], { timeout: 10000 });
  assert.strictEqual(r.status, 0);
});

test('watchdog does not change output or keep the process alive', () => {
  const r = spawnSync('node', ['-e', 'require(' + IO + ').watchdog(3600, 50); process.stdout.write("hi");'], { encoding: 'utf8', timeout: 5000 });
  assert.strictEqual(r.status, 0);
  assert.strictEqual(r.stdout, 'hi');
});

test('the long-wait Stop hooks start a watchdog under their timeout', () => {
  for (const h of hooksJson.hooks.Stop[0].hooks) {
    const name = /hooks\/([\w-]+)\.js/.exec(h.command)[1];
    const src = fs.readFileSync(path.join(ROOT, 'hooks', name + '.js'), 'utf8');
    const m = /watchdog\((\d+)\)/.exec(src);
    assert.ok(m, name);
    assert.ok(Number(m[1]) < h.timeout && Number(m[1]) > h.timeout - 60, name);
  }
});
