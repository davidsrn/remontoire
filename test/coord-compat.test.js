const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { tmpRoot, runRmt } = require('./helpers');

const SH = process.env.RMT_COMPAT_COORD_SH;
const hasBash = spawnSync('bash', ['--version'], { stdio: 'ignore' }).status === 0;
const skip = !(SH && hasBash && fs.existsSync(SH)) && 'needs bash and RMT_COMPAT_COORD_SH';

function freshDir() {
  const d = path.join(tmpRoot(), 'coord');
  fs.mkdirSync(d);
  return d;
}

function bash(D, who, args) {
  const r = spawnSync('bash', [SH, ...args], {
    cwd: D,
    encoding: 'utf8',
    env: { ...process.env, COORD_DIR: D, COORD_WHO: who },
  });
  return { stdout: r.stdout, code: r.status };
}

function node(D, who, args) {
  return runRmt(['coord', ...args], { cwd: D, env: { COORD_DIR: D, COORD_WHO: who } });
}

test('bash claim is visible to node status and blocks node claim', { skip }, () => {
  const D = freshDir();
  assert.strictEqual(bash(D, 'A', ['claim', 'phone', 'x']).stdout, 'claimed phone\n');
  assert.match(node(D, 'A', ['status']).stdout, /^LOCK phone A \d+s \d+s x$/m);
  const r = node(D, 'B', ['claim', 'phone', 'y']);
  assert.strictEqual(r.code, 1);
  assert.match(r.stdout, /^held phone by A for \d+s \(x\)\n$/);
});

test('node claim can be released by bash owner', { skip }, () => {
  const D = freshDir();
  assert.strictEqual(node(D, 'A', ['claim', 'phone', 'x']).stdout, 'claimed phone\n');
  const r = bash(D, 'A', ['release', 'phone']);
  assert.strictEqual(r.code, 0);
  assert.strictEqual(r.stdout, 'released phone\n');
});
