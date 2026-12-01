const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { tmpRoot, runRmt } = require('./helpers');

const RUNNER = path.resolve(__dirname, '..', 'scripts', 'run-tests.js');

test('rmt help exits 0 and lists every command, goal budget statusline included', () => {
  const r = runRmt(['help']);
  assert.strictEqual(r.code, 0);
  for (const n of ['usage', 'coord', 'autopilot', 'broadcast', 'land', 'init', 'doctor', 'statusline', 'budget', 'goal', 'config', 'guard-commit', 'start', 'status', 'handoff']) assert.ok(r.stdout.includes(n), n);
});

test('rmt bogus exits 3', () => {
  assert.strictEqual(runRmt(['bogus']).code, 3);
});

test('scripts/run-tests.js fails on Node warnings and passes when clean', () => {
  const dir = tmpRoot();
  const clean = path.join(dir, 'clean.test.js');
  const warn = path.join(dir, 'warn.test.js');
  fs.writeFileSync(clean, "const test = require('node:test'); test('ok', () => {});\n");
  fs.writeFileSync(warn, "const test = require('node:test'); test('w', () => { process.emitWarning('bad'); });\n");
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const r1 = spawnSync(process.execPath, [RUNNER, clean], { encoding: 'utf8', env });
  assert.strictEqual(r1.status, 0, r1.stderr);
  const r2 = spawnSync(process.execPath, [RUNNER, warn], { encoding: 'utf8', env });
  assert.strictEqual(r2.status, 1, r2.stdout + r2.stderr);
});
