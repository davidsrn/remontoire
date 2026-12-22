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
  for (const n of ['usage', 'coord', 'autopilot', 'broadcast', 'land', 'init', 'doctor', 'statusline', 'budget', 'goal', 'config', 'guard-commit', 'start', 'status', 'handoff', 'upgrade', 'agy']) assert.ok(r.stdout.includes(n), n);
});

test('rmt --version prints the package version', () => {
  const r = runRmt(['--version']);
  assert.strictEqual(r.code, 0);
  assert.strictEqual(r.stdout.trim(), require('../package.json').version);
  assert.strictEqual(runRmt(['-v']).stdout.trim(), require('../package.json').version);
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

const HELP_COMMANDS = ['usage', 'autopilot', 'broadcast', 'land', 'init', 'doctor', 'statusline', 'budget', 'goal', 'config', 'guard-commit', 'start', 'status', 'handoff', 'plan', 'upgrade', 'report', 'agy'];

test('rmt <command> --help and -h print usage and exit 0 outside a repo', () => {
  const cwd = tmpRoot();
  for (const c of HELP_COMMANDS) {
    for (const flag of ['--help', '-h']) {
      const r = runRmt([c, flag], { cwd });
      assert.strictEqual(r.code, 0, c + ' ' + flag + ': ' + r.stderr);
      assert.ok(r.stdout.startsWith('Usage: rmt ' + c), c + ' ' + flag + ': ' + r.stdout);
    }
  }
});

test('rmt land --help in a git repo prints usage and does nothing else', () => {
  const repo = require('./helpers').tmpRepo();
  const r = runRmt(['land', '--help'], { cwd: repo });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.ok(r.stdout.startsWith('Usage: rmt land'), r.stdout);
  assert.strictEqual(r.stderr, '');
});

test('--help after -- is passed to the command', async () => {
  const { run } = require('../lib/cli');
  const mod = require('../lib/usage');
  const orig = mod.main;
  let got;
  mod.main = async (a) => {
    got = a;
    return 0;
  };
  try {
    assert.strictEqual(await run(['usage', '--', '--help']), 0);
  } finally {
    mod.main = orig;
  }
  assert.deepStrictEqual(got, ['--', '--help']);
});
